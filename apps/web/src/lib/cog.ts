// Hosted rasters: Cloud Optimized GeoTIFFs in EPSG:3857, read in the browser with range requests
// through the API (`/api/assets/{id}/raster/cog`), which checks the asset's access on each request.

import * as maplibregl from 'maplibre-gl'
import { cogProtocol, setColorFunction, setRequestHeaders } from '@geomatico/maplibre-cog-protocol'
import { getToken, onRefresh } from '../services/api/http'
import { encodeElevation } from './scene3d'

export { cogPath, isCogLayer } from './cogUrl'

let registered = false

/** The protocol reads the COG with its own fetch, so it needs the session token as a header. */
export function syncCogAuth(): void {
  const token = getToken()
  setRequestHeaders(token ? { Authorization: `Bearer ${token}` } : {})
}

/** Registers the `cog://` protocol once per page and keeps its token current. */
export function registerCogProtocol(): void {
  if (!registered) {
    registered = true
    maplibregl.addProtocol('cog', cogProtocol)
    onRefresh(() => syncCogAuth())
  }
  syncCogAuth()
}

/** The MapLibre source URL of a hosted raster. */
export function cogSourceUrl(path: string): string {
  return 'cog://' + window.location.origin + path
}

/**
 * The `raster-dem` source URL of a hosted DEM. The protocol keeps one color function per URL, so the
 * elevations have a URL of their own (the API ignores the query) and the raster keeps its colors.
 */
export function demSourceUrl(path: string, lowest: number): string {
  const url = `${window.location.origin}${path.split('#')[0]}?dem`
  setColorFunction(url, (pixel, color, meta) => encodeElevation(pixel[0], meta, lowest, color))
  return 'cog://' + url
}
