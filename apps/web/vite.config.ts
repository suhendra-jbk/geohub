import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * A built app that ran on the same address leaves its service worker behind, which would keep serving
 * that old app instead of the dev server. This one takes its place and removes itself and its caches.
 */
const dropOldServiceWorker: Plugin = {
  name: 'drop-old-service-worker',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/sw.js', (_req, res) => {
      res.setHeader('Content-Type', 'text/javascript');
      res.setHeader('Cache-Control', 'no-store');
      res.end(`self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('workbox-precache')) await caches.delete(key);
  await self.registration.unregister();
  for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url);
})()));`);
    });
  },
};

/** Packages that get a chunk of their own, with what only they need. */
const CHUNKS: Record<string, string> = {
  react: 'react',
  'react-dom': 'react',
  'react-router-dom': 'react',
  'maplibre-gl': 'maplibre',
  'maplibre-gl-geo-editor': 'editor',
  '@geoman-io/maplibre-geoman-free': 'editor',
  echarts: 'echarts',
  'react-grid-layout': 'grid',
  three: 'three',
  '3d-tiles-renderer': 'three',
};

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Same-origin in the browser; the dev server proxies /api to the Rust API.
  const apiTarget = env.VITE_API_PROXY_TARGET || 'http://localhost:8080';
  const proxy = {
    '/api': { target: apiTarget, changeOrigin: true },
    '/health': { target: apiTarget, changeOrigin: true },
    '/ogc': { target: apiTarget, changeOrigin: true },
  };

  return {
    plugins: [
      react(),
      dropOldServiceWorker,
      VitePWA({
        registerType: 'prompt',
        injectRegister: false,
        includeAssets: ['favicon.svg', 'icons/apple-touch-icon.png'],
        manifest: {
          name: 'GeoHub',
          short_name: 'GeoHub',
          description: 'Platform GIS: peta, dataset, berbagi aman, dan pengumpulan data lapangan offline.',
          lang: 'id',
          start_url: '/field',
          scope: '/',
          display: 'standalone',
          orientation: 'any',
          background_color: '#0f172a',
          theme_color: '#0f172a',
          icons: [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
          shortcuts: [
            { name: 'Field', url: '/field', description: 'Pengumpulan data lapangan' },
            { name: 'Map Studio', url: '/apps/map-studio' },
            { name: 'Catalogue', url: '/catalogue' },
          ],
        },
        workbox: {
          // App shell is precached; API data is never cached by the SW
          // (the field app keeps its own IndexedDB copy, scoped per user).
          globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
          // 3D models need a connection anyway, so what draws them is not kept on every device.
          globIgnores: ['**/{three,model3d,draco}*'],
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
          navigateFallback: '/index.html',
          // /embed/ comes from the server: the cached shell carries headers that forbid framing.
          navigateFallbackDenylist: [/^\/api\//, /^\/health/, /^\/ogc/, /^\/embed\//],
          cleanupOutdatedCaches: true,
          runtimeCaching: [
            {
              // Organization logo, hero image and tab icon: URLs carry ?v=, so a cached copy is never stale.
              urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/api\/branding\/[^/]+\/(logo|hero|favicon)$/.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'branding',
                expiration: { maxEntries: 8 },
                cacheableResponse: { statuses: [200] },
              },
            },
            {
              // Basemap styles, glyphs, sprites and tiles (OpenFreeMap / OSM / Esri):
              // keep what the user has viewed so maps still render offline.
              // `no-store`: an area being downloaded for offline use, which Field keeps itself.
              urlPattern: ({ url, request }) =>
                request.cache !== 'no-store' &&
                /(^|\.)openfreemap\.org$|(^|\.)tile\.openstreetmap\.org$|(^|\.)arcgisonline\.com$|(^|\.)cartocdn\.com$|(^|\.)opentopomap\.org$|^demotiles\.maplibre\.org$/.test(url.hostname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'basemap',
                expiration: { maxEntries: 4000, maxAgeSeconds: 30 * 24 * 3600 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
          ],
        },
      }),
    ],
    build: {
      target: 'es2020',
      sourcemap: false,
      chunkSizeWarningLimit: 1500,
      rollupOptions: {
        output: {
          manualChunks(id) {
            // Every page with a lazy part needs this helper. Left alone, it ends up in one of the
            // big chunks below, and every such page then loads the map engine.
            if (id.includes('vite/preload-helper')) return 'preload';
            const pkg = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(id)?.[1];
            return pkg && CHUNKS[pkg];
          },
        },
      },
    },
    server: { port: 5173, host: '0.0.0.0', proxy },
    preview: { port: 5173, host: '0.0.0.0', proxy },
  };
});
