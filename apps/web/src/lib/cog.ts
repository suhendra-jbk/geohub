// Hosted rasters: Cloud Optimized GeoTIFFs in EPSG:3857, read in the browser with range requests
// through the API (`/api/assets/{id}/raster/cog`), which checks the asset's access on each request.

import * as maplibregl from 'maplibre-gl'
import { cogProtocol, setColorFunction, setRequestHeaders } from '@geomatico/maplibre-cog-protocol'
import { getToken, onRefresh } from '../services/api/http'
import { encodeElevation, fillOutside } from './scene3d'

export { cogPath, isCogLayer } from './cogUrl'

let registered = false

const DEM = 'geohub-dem'

/** The `cog` protocol for elevations: every pixel of a tile has one, also beyond the raster. */
const demProtocol: maplibregl.AddProtocolAction = async (params) => {
  const { data } = await cogProtocol({ ...params, url: params.url.replace(DEM, 'cog') })
  if (!(data instanceof ImageBitmap)) {
    const json = data as { tiles: string[] }
    return { data: { ...json, tiles: json.tiles.map((t) => t.replace(/^cog/, DEM)) } }
  }
  const { width, height } = data
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(data, 0, 0)
  data.close()
  const tile = ctx.getImageData(0, 0, width, height)
  fillOutside(tile.data)
  return { data: await createImageBitmap(tile) }
}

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
    maplibregl.addProtocol(DEM, demProtocol)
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
  return `${DEM}://` + url
}
