// The printed sheet: where things go on the paper and how far the map is zoomed. All sizes are
// in millimetres; a CSS pixel is 1/96 inch, so symbols have the size on paper they have on screen.
import { metersPerPixel } from '../lib/scaleBar'

export type Paper = 'a4' | 'a3'
export type Orientation = 'portrait' | 'landscape'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface SheetLayout {
  w: number
  h: number
  title: Rect
  map: Rect
  legend: Rect | null
  footer: Rect
}

const SHORT_LONG: Record<Paper, [number, number]> = { a4: [210, 297], a3: [297, 420] }
const MARGIN = 10
const GAP = 4

export const PX_PER_MM = 96 / 25.4
export const SCALES = [500, 1000, 2500, 5000, 10_000, 25_000, 50_000, 100_000, 250_000, 1_000_000]

/** Space for the heading and the edges of the legend, and the height of a row. */
const LEGEND_HEAD = 10
export const LEGEND_ROW = 5

/** The columns and rows of text that fit in a legend box. */
export const legendGrid = (box: { w: number; h: number }) => ({
  columns: Math.max(1, Math.floor((box.w - 3) / 58)),
  rows: Math.max(1, Math.floor((box.h - LEGEND_HEAD) / LEGEND_ROW + 1e-6))
})

/** The legend is a column beside the map on a wide sheet and a strip below it on a tall one. */
export function sheetLayout(
  paper: Paper,
  orientation: Orientation,
  has: { subtitle: boolean; /** Rows of the legend; 0 leaves it out. */ legend: number }
): SheetLayout {
  const [short, long] = SHORT_LONG[paper]
  const wide = orientation === 'landscape'
  const [w, h] = wide ? [long, short] : [short, long]
  const inner = w - 2 * MARGIN
  const title = { x: MARGIN, y: MARGIN, w: inner, h: has.subtitle ? 15 : 9 }
  const footer = { x: MARGIN, y: h - MARGIN - 10, w: inner, h: 10 }
  const top = title.y + title.h + GAP
  const body = { x: MARGIN, y: top, w: inner, h: footer.y - GAP - top }
  if (!has.legend) return { w, h, title, map: body, legend: null, footer }
  if (wide) {
    const lw = paper === 'a3' ? 70 : 55
    return {
      w,
      h,
      title,
      map: { ...body, w: body.w - lw - GAP },
      legend: { ...body, x: body.x + body.w - lw, w: lw },
      footer
    }
  }
  // As high as its rows need, up to a limit; not so low that every layer is split over columns.
  // Every column but the first may start with the name of its layer.
  const { columns } = legendGrid({ w: inner, h: 0 })
  const rows = Math.max(4, Math.ceil((has.legend + columns - 1) / columns))
  const lh = Math.min(paper === 'a3' ? 70 : 50, LEGEND_HEAD + rows * LEGEND_ROW)
  return {
    w,
    h,
    title,
    map: { ...body, h: body.h - lh - GAP },
    legend: { ...body, y: body.y + body.h - lh, h: lh },
    footer
  }
}

/** The zoom at which a map drawn at 96 dpi is 1:n on paper, at this latitude. */
export function zoomForScale(n: number, lat: number): number {
  const metres = n / (PX_PER_MM * 1000)
  return Math.log2(metersPerPixel(lat, 0) / metres)
}

/** The scale (two digits, rounded up) at which a view of `w` x `h` CSS pixels fits in the frame. */
export function scaleOfView(
  view: { w: number; h: number; zoom: number; lat: number },
  frame: Rect
) {
  const ground = metersPerPixel(view.lat, view.zoom)
  const n = Math.max((view.w * ground) / frame.w, (view.h * ground) / frame.h) * 1000
  const step = Math.pow(10, Math.max(0, Math.floor(Math.log10(n)) - 1))
  return Math.ceil(n / step - 1e-6) * step
}

export interface LngLat {
  lng: number
  lat: number
}

/** Web Mercator, with the world from 0 to 1 and north at 0. */
const toWorld = ({ lng, lat }: LngLat) => [
  lng / 360 + 0.5,
  0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)
]
const fromWorld = (x: number, y: number): LngLat => ({
  lng: (x - 0.5) * 360,
  // As far as the map goes: beyond it there is nothing to print.
  lat: Math.max(
    -85,
    Math.min(85, (Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) * 360) / Math.PI - 90)
  )
})
const worldSize = (zoom: number) => 512 * Math.pow(2, zoom)

/** The centre after the map was dragged by `x` and `y` CSS pixels, right and down. */
export function dragged(c: LngLat, x: number, y: number, zoom: number, bearing: number): LngLat {
  const [cos, sin] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)]
  const [wx, wy] = toWorld(c)
  const size = worldSize(zoom)
  return fromWorld(wx - (x * cos - y * sin) / size, wy - (x * sin + y * cos) / size)
}

/** How far a map drawn around `from` has to be dragged to have `to` in its centre. */
export function dragBetween(from: LngLat, to: LngLat, zoom: number, bearing: number) {
  const [cos, sin] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)]
  const [a, b] = [toWorld(from), toWorld(to)]
  const size = worldSize(zoom)
  const [east, south] = [(a[0] - b[0]) * size, (a[1] - b[1]) * size]
  return { x: east * cos + south * sin, y: south * cos - east * sin }
}

export interface LegendLine {
  /** `layer` heads the lines below it; `single` is a layer with one symbol. */
  kind: 'layer' | 'single' | 'field' | 'entry' | 'ramp' | 'more'
  text: string
}

/**
 * Rows and columns of the legend. A layer that goes on in the next column has its name there again
 * (`again`). What does not fit is counted in a last line, never dropped silently.
 */
export function flowLegend<T extends LegendLine>(
  lines: T[],
  rows: number,
  columns: number,
  more: (n: number) => T,
  again: (layer: T) => T
): T[][] {
  const out: T[][] = [[]]
  let layer: T | null = null
  for (const [i, line] of lines.entries()) {
    let column = out[out.length - 1]
    if (column.length === rows) {
      if (out.length === columns) {
        // Its last line makes room for the count, which includes it.
        column[rows - 1] = more(lines.length - i + 1)
        return out
      }
      out.push((column = []))
      if (layer && rows > 1 && line.kind !== 'layer' && line.kind !== 'single')
        column.push(again(layer))
    }
    if (line.kind === 'layer') layer = line
    if (line.kind === 'single') layer = null
    column.push(line)
  }
  return out
}
