// Draws the sheet on a canvas: the same code makes the preview and the file.
import { legendOf } from '../lib/layerView'
import { computeScaleBar } from '../lib/scaleBar'
import type { LayerItem } from '../types/map'
import { getLocale, tx } from '../i18n'
import {
  flowLegend,
  LEGEND_ROW as ROW,
  legendGrid,
  PX_PER_MM,
  type LegendLine,
  type Rect,
  type SheetLayout
} from './sheet'

const INK = '#111827'
const SOFT = '#4b5563'
const RULE = '#9ca3af'
const MM_PER_PT = 25.4 / 72

interface Mark {
  shape: 'dot' | 'line' | 'fill' | 'raster'
  color: string
  edge?: string
  /** CSS pixels, as on the map. */
  size?: number
  /** How opaque the colour and the edge are, as on the map (see `mapSync`). */
  alpha?: number
  edgeAlpha?: number
}

interface Line extends LegendLine {
  symbol?: Mark
  ramp?: [string, string]
}

function symbolOf(layer: LayerItem, color: string, size?: number): Mark {
  const s = layer.style
  const edgeAlpha = layer.opacity
  if (layer.geometryType.includes('Point'))
    return {
      shape: 'dot',
      color,
      edge: s.circleStrokeColor,
      size: size ?? s.circleRadius ?? 6,
      alpha: layer.opacity * (s.fillOpacity ?? 0.9),
      edgeAlpha
    }
  if (layer.geometryType.includes('Line'))
    return { shape: 'line', color, size: size ?? s.strokeWidth ?? 3, alpha: layer.opacity }
  const alpha = layer.opacity * (s.fillOpacity ?? 0.4)
  return { shape: 'fill', color, edge: s.strokeColor, alpha, edgeAlpha }
}

export function legendLines(layers: LayerItem[]): Line[] {
  return (
    layers
      // Paper is flat: 3D models are not printed.
      .filter((l) => l.visible && l.itemType !== 'model')
      .flatMap((l): Line[] => {
        if (l.itemType === 'raster')
          return [{ kind: 'single', text: l.name, symbol: { shape: 'raster', color: '' } }]
        const lg = legendOf(l)
        if (!lg.title && !lg.gradient && lg.entries.length === 1) {
          const [e] = lg.entries
          return [{ kind: 'single', text: l.name, symbol: symbolOf(l, e.color, e.size) }]
        }
        return [
          { kind: 'layer', text: l.name },
          ...(lg.title ? [{ kind: 'field' as const, text: lg.title }] : []),
          ...(lg.gradient
            ? [
                {
                  kind: 'ramp' as const,
                  text: `${lg.gradient.min} – ${lg.gradient.max}`,
                  ramp: [lg.gradient.from, lg.gradient.to] as [string, string]
                }
              ]
            : []),
          ...lg.entries.map((e) => ({
            kind: 'entry' as const,
            text: e.label,
            symbol: symbolOf(l, e.color, e.size)
          }))
        ]
      })
  )
}

export interface SheetContent {
  layout: SheetLayout
  title: string
  subtitle: string
  layers: LayerItem[]
  scaleBar: boolean
  north: boolean
  scale: number
  view: { lat: number; zoom: number; bearing: number }
  picture: HTMLCanvasElement | null
  /** How far the picture is dragged from its place, in millimetres. */
  shift?: { x: number; y: number }
  credits: string
  date: Date
}

export function drawSheet(canvas: HTMLCanvasElement, c: SheetContent, pxPerMm: number) {
  const { layout: s } = c
  canvas.width = Math.round(s.w * pxPerMm)
  canvas.height = Math.round(s.h * pxPerMm)
  const g = canvas.getContext('2d')!
  g.scale(canvas.width / s.w, canvas.height / s.h)
  const family = getComputedStyle(document.body).fontFamily || 'sans-serif'
  const font = (pt: number, weight = 400) => {
    g.font = `${weight} ${pt * MM_PER_PT}px ${family}`
  }
  /** Text on one line, cut with an ellipsis when it is wider than `max`. */
  const text = (t: string, x: number, y: number, max: number) => {
    let cut = t
    if (g.measureText(t).width > max) {
      let lo = 0
      let hi = t.length
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        if (g.measureText(t.slice(0, mid) + '…').width <= max) lo = mid
        else hi = mid - 1
      }
      cut = t.slice(0, lo).trimEnd() + '…'
    }
    g.fillText(cut, x, y)
  }
  const frame = (r: Rect) => {
    g.strokeStyle = RULE
    g.lineWidth = 0.25
    g.strokeRect(r.x, r.y, r.w, r.h)
  }

  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, s.w, s.h)
  g.textBaseline = 'alphabetic'
  g.textAlign = 'left'
  g.fillStyle = INK
  font(18, 700)
  text(c.title, s.title.x, s.title.y + 6.5, s.title.w)
  if (c.subtitle) {
    font(11)
    g.fillStyle = SOFT
    text(c.subtitle, s.title.x, s.title.y + 13, s.title.w)
  }

  g.fillStyle = '#f3f4f6'
  g.fillRect(s.map.x, s.map.y, s.map.w, s.map.h)
  if (c.picture) {
    const { x, y } = c.shift ?? { x: 0, y: 0 }
    g.save()
    g.beginPath()
    g.rect(s.map.x, s.map.y, s.map.w, s.map.h)
    g.clip()
    g.drawImage(c.picture, s.map.x + x, s.map.y + y, s.map.w, s.map.h)
    g.restore()
  }
  frame(s.map)

  if (c.north) {
    const r = 6
    g.save()
    g.translate(s.map.x + s.map.w - r - 4, s.map.y + r + 4)
    g.fillStyle = 'rgba(255,255,255,0.9)'
    g.beginPath()
    g.arc(0, 0, r, 0, Math.PI * 2)
    g.fill()
    g.lineWidth = 0.2
    g.strokeStyle = RULE
    g.stroke()
    g.rotate((-c.view.bearing * Math.PI) / 180)
    g.fillStyle = INK
    g.beginPath()
    g.moveTo(0, -1.4)
    g.lineTo(1.9, 4.2)
    g.lineTo(0, 3)
    g.lineTo(-1.9, 4.2)
    g.fill()
    font(8, 700)
    g.textAlign = 'center'
    g.fillText(tx('U', 'N'), 0, -2)
    g.restore()
  }

  if (s.legend) drawLegend(s.legend, legendLines(c.layers))

  // ---- footer: scale on the left, date on the right, credits below them
  const top = s.footer.y
  g.textAlign = 'left'
  let x = s.footer.x
  if (c.scaleBar) {
    const bar = computeScaleBar(c.view.lat, c.view.zoom, 45 * PX_PER_MM)
    const w = bar.width / PX_PER_MM
    g.fillStyle = INK
    g.fillRect(x, top + 1.5, w / 2, 1.2)
    g.lineWidth = 0.2
    g.strokeStyle = INK
    g.strokeRect(x, top + 1.5, w, 1.2)
    font(8)
    g.fillText(bar.label, x + w + 1.5, top + 3.2)
    x += w + 1.5 + g.measureText(bar.label).width + 6
    font(9, 700)
    g.fillText(`1:${c.scale.toLocaleString(getLocale())}`, x, top + 3.3)
  }
  font(8)
  g.fillStyle = SOFT
  g.textAlign = 'right'
  g.fillText(
    c.date.toLocaleDateString(getLocale(), { dateStyle: 'long' }),
    s.footer.x + s.footer.w,
    top + 3.2
  )
  g.textAlign = 'left'
  font(6.5)
  text(c.credits, s.footer.x, top + 8.5, s.footer.w)

  function drawLegend(box: Rect, lines: Line[]) {
    frame(box)
    const pad = 3
    g.fillStyle = INK
    font(10, 700)
    g.fillText(tx('Legenda', 'Legend'), box.x + pad, box.y + 5.5)
    const y0 = box.y + 8
    const { columns, rows } = legendGrid(box)
    const cw = (box.w - pad) / columns
    const flow = flowLegend(
      lines,
      rows,
      columns,
      (n) => ({ kind: 'more', text: tx('+{n} baris lainnya', '+{n} more rows', { n }) }),
      (l) => ({ ...l, text: tx('{t} (lanjutan)', '{t} (continued)', { t: l.text }) })
    )
    flow.forEach((column, i) =>
      column.forEach((l, k) => {
        const lx = box.x + pad + i * cw
        const mid = y0 + k * ROW + ROW / 2
        const base = mid + 1.1
        const room = cw - pad
        if (l.kind === 'layer' || l.kind === 'field' || l.kind === 'more') {
          font(l.kind === 'layer' ? 8.5 : 7.5, l.kind === 'layer' ? 700 : 400)
          g.fillStyle = l.kind === 'layer' ? INK : SOFT
          text(l.text, lx, base, room)
          return
        }
        if (l.ramp) {
          const fill = g.createLinearGradient(lx, 0, lx + 16, 0)
          fill.addColorStop(0, l.ramp[0])
          fill.addColorStop(1, l.ramp[1])
          g.fillStyle = fill
          g.fillRect(lx, mid - 1.3, 16, 2.6)
        }
        if (l.symbol) drawSymbol(l.symbol, lx, mid)
        const offset = l.ramp ? 18 : 8
        // The name of a layer, not one more entry of the layer above it.
        if (l.kind === 'single') font(8.5, 700)
        else font(8)
        g.fillStyle = INK
        text(l.text, lx + offset, base, room - offset)
      })
    )
  }

  function drawSymbol(s: Mark, x: number, mid: number) {
    g.save()
    g.globalAlpha = s.alpha ?? 1
    g.lineWidth = 0.3
    if (s.shape === 'dot') {
      const r = Math.min(2.2, Math.max(0.7, (s.size ?? 6) / PX_PER_MM))
      g.beginPath()
      g.arc(x + 3, mid, r, 0, Math.PI * 2)
      g.fillStyle = s.color
      g.fill()
      g.globalAlpha = s.edgeAlpha ?? 1
      g.strokeStyle = s.edge && s.edge !== '#ffffff' && s.edge !== '#fff' ? s.edge : RULE
      g.stroke()
    } else if (s.shape === 'line') {
      const h = Math.min(2.4, Math.max(0.4, (s.size ?? 3) / PX_PER_MM))
      g.fillStyle = s.color
      g.fillRect(x, mid - h / 2, 6, h)
    } else {
      if (s.shape === 'raster') {
        const fill = g.createLinearGradient(x, mid, x + 5, mid)
        fill.addColorStop(0, '#a3e635')
        fill.addColorStop(0.5, '#22d3ee')
        fill.addColorStop(1, '#6366f1')
        g.fillStyle = fill
      } else g.fillStyle = s.color
      g.fillRect(x + 0.5, mid - 1.6, 5, 3.2)
      g.globalAlpha = s.edgeAlpha ?? 1
      g.strokeStyle = s.edge || RULE
      g.strokeRect(x + 0.5, mid - 1.6, 5, 3.2)
    }
    g.restore()
  }
}
