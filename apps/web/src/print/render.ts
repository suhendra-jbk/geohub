// Draws a map again for paper: off screen, at the size of its frame and the density of the print.
import { maplibregl, transformRequest } from '../lib/maplibre'
import { syncLayersToMap } from '../lib/mapSync'
import { flatLayers } from '../lib/scene3d'
import { basemapFor } from '../services/basemaps'
import type { LayerItem } from '../types/map'
import { tx } from '../i18n'
import { PX_PER_MM, type Rect } from './sheet'

const TIMEOUT_MS = 45_000

export interface MapPicture {
  canvas: HTMLCanvasElement
  /** Who made the data, as plain text. */
  credits: string
  /** Some tiles or layers could not be loaded. */
  incomplete: boolean
}

export interface MapRequest {
  layers: LayerItem[]
  basemapId: string
  center: { lng: number; lat: number }
  zoom: number
  bearing: number
  frame: Rect
  /** Pixels per CSS pixel: 1 is 96 dpi. */
  ratio: number
  signal: AbortSignal
}

const plain = (html: string) =>
  new DOMParser().parseFromString(html, 'text/html').body.textContent?.trim() ?? ''

export async function renderMap(r: MapRequest): Promise<MapPicture> {
  const box = document.createElement('div')
  // Off screen but laid out: MapLibre needs a real size.
  box.style.cssText = `position:fixed;left:-20000px;top:0;width:${r.frame.w * PX_PER_MM}px;height:${r.frame.h * PX_PER_MM}px`
  box.setAttribute('aria-hidden', 'true')
  document.body.appendChild(box)
  let map: maplibregl.Map | null = null
  let timer = 0
  let onAbort = () => {}
  try {
    const m = new maplibregl.Map({
      container: box,
      // Paper is white, so the automatic basemap is the light one whatever the theme.
      style: basemapFor(r.basemapId, false).styleSpec as maplibregl.StyleSpecification | string,
      center: r.center,
      zoom: r.zoom,
      bearing: r.bearing,
      // A tilted map has no scale.
      pitch: 0,
      pixelRatio: r.ratio,
      maxCanvasSize: [8192, 8192],
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
      canvasContextAttributes: { preserveDrawingBuffer: true },
      transformRequest
    })
    map = m
    let incomplete = false
    m.on('error', () => {
      incomplete = true
    })
    await new Promise<void>((resolve, reject) => {
      timer = window.setTimeout(
        () =>
          reject(
            new Error(
              tx(
                'Peta terlalu lama dimuat. Periksa koneksi, lalu coba lagi.',
                'The map took too long to load. Check the connection and try again.'
              )
            )
          ),
        TIMEOUT_MS
      )
      onAbort = () => reject(new DOMException('aborted', 'AbortError'))
      if (r.signal.aborted) return onAbort()
      r.signal.addEventListener('abort', onAbort)
      m.once('style.load', () => {
        syncLayersToMap(m, flatLayers(r.layers))
        m.once('idle', () => resolve())
      })
    })
    const gl = m.getCanvas()
    const canvas = document.createElement('canvas')
    canvas.width = gl.width
    canvas.height = gl.height
    canvas.getContext('2d')!.drawImage(gl, 0, 0)
    const credits = new Set<string>()
    for (const id of Object.keys(m.getStyle().sources)) {
      const text = (m.getSource(id) as { attribution?: string } | undefined)?.attribution
      if (text) credits.add(plain(text))
    }
    return { canvas, credits: [...credits].filter(Boolean).join(' · '), incomplete }
  } finally {
    window.clearTimeout(timer)
    r.signal.removeEventListener('abort', onAbort)
    map?.remove()
    box.remove()
  }
}
