import { defineConfig } from 'vitest/config';

// Mostly logic that runs without a browser: storage, sync, geometry, formatting. The forms of
// GeoHub Field are also drawn, in a simulated page.
export default defineConfig({
  test: { include: ['src/**/*.test.{ts,tsx}'], setupFiles: ['src/test/setup.ts'], restoreMocks: true, css: { include: [/\?raw$/] } },
});
