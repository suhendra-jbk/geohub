// Print a map: choose the paper, see the sheet, download it as PDF or PNG.
import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent
} from 'react'
import { getLocale, tx } from '../i18n'
import type { LayerItem } from '../types/map'
import { drawSheet, legendLines, type SheetContent } from '../print/draw'
import { jpegToPdf } from '../print/pdf'
import { renderMap, type MapPicture } from '../print/render'
import {
  dragBetween,
  dragged,
  PX_PER_MM,
  scaleOfView,
  SCALES,
  sheetLayout,
  zoomForScale,
  type LngLat,
  type Orientation,
  type Paper
} from '../print/sheet'
import { Modal } from './ui/Modal'
import './datasource/datasource.css'
import '../styles/print.css'

const PRINT_DPI = 200
/** How far an arrow key moves the map on the paper. */
const STEP_MM = 10
const ARROWS: Record<string, [number, number]> = {
  // The view goes where the arrow points, so the map goes the other way.
  ArrowLeft: [1, 0],
  ArrowRight: [-1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1]
}

export interface PrintView {
  lng: number
  lat: number
  zoom: number
  bearing: number
  /** Size of the part of the map that no panel covers, in CSS pixels. */
  w: number
  h: number
}

const toBlob = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (b) =>
        b ? resolve(b) : reject(new Error(tx('Lembar gagal dibuat', 'Could not make the sheet'))),
      type,
      0.92
    )
  )

function save(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

const fileName = (title: string) =>
  title
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'peta'

export function PrintDialog({
  title: initialTitle,
  layers,
  basemapId,
  view,
  onClose
}: {
  title: string
  layers: LayerItem[]
  basemapId: string
  view: PrintView
  onClose: () => void
}) {
  const [title, setTitle] = useState(initialTitle)
  const [subtitle, setSubtitle] = useState('')
  const [paper, setPaper] = useState<Paper>('a4')
  const [orientation, setOrientation] = useState<Orientation>('landscape')
  const [scaleChoice, setScaleChoice] = useState('view')
  const legendRows = useMemo(() => legendLines(layers).length, [layers])
  const [legend, setLegend] = useState(true)
  const [scaleBar, setScaleBar] = useState(true)
  const [north, setNorth] = useState(true)
  const [start] = useState<LngLat>(() => ({ lng: view.lng, lat: view.lat }))
  const [center, setCenter] = useState(start)
  /** While the map is dragged: by how much, in millimetres of paper. */
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  const dragFrom = useRef<{ x: number; y: number } | null>(null)
  /** The last map drawn, and what for. */
  const [drawn, setDrawn] = useState<{ map: MapPicture; frame: string; center: LngLat } | null>(
    null
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<'pdf' | 'png' | null>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const closed = useRef(new AbortController())
  const [date] = useState(() => new Date())

  useEffect(() => {
    const c = new AbortController()
    closed.current = c
    return () => c.abort()
  }, [])

  const layout = useMemo(
    () =>
      sheetLayout(paper, orientation, {
        subtitle: !!subtitle.trim(),
        legend: legend ? legendRows : 0
      }),
    [paper, orientation, subtitle, legend, legendRows]
  )
  const fitted = scaleOfView(view, layout.map)
  const scale = scaleChoice === 'view' ? fitted : Number(scaleChoice)
  const zoom = zoomForScale(scale, center.lat)

  const request = {
    layers,
    basemapId,
    center,
    zoom,
    bearing: view.bearing,
    frame: layout.map
  }
  const { w: frameW, h: frameH } = layout.map
  const frame = `${frameW} ${frameH} ${scale}`
  // Another paper or scale needs another map; after a drag the old one stays until the new one is there.
  const last = drawn?.frame === frame ? drawn : null
  const picture = last?.center === center ? last.map : null
  useEffect(() => {
    const c = new AbortController()
    setError(null)
    const timer = window.setTimeout(() => {
      renderMap({ ...request, ratio: 1, signal: c.signal })
        .then((map) => !c.signal.aborted && setDrawn({ map, frame, center }))
        .catch((e) => !c.signal.aborted && setError((e as Error).message))
    }, 250)
    return () => {
      window.clearTimeout(timer)
      c.abort()
    }
    // The view and the layers do not change while the dialog is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, center])

  const sheet = (p: MapPicture | null): SheetContent => ({
    layout,
    title: title.trim(),
    subtitle: subtitle.trim(),
    layers,
    scaleBar,
    north,
    scale,
    view: { lat: center.lat, zoom, bearing: view.bearing },
    picture: p?.canvas ?? null,
    credits: p?.credits ?? '',
    date
  })
  const moved = last && dragBetween(last.center, center, zoom, view.bearing)
  const shown = useDeferredValue({
    ...sheet(last?.map ?? null),
    shift: {
      x: (moved?.x ?? 0) / PX_PER_MM + (drag?.x ?? 0),
      y: (moved?.y ?? 0) / PX_PER_MM + (drag?.y ?? 0)
    }
  })
  useEffect(() => {
    if (preview.current) drawSheet(preview.current, shown, PX_PER_MM)
  })

  const move = (mm: { x: number; y: number }) =>
    setCenter((c) => dragged(c, mm.x * PX_PER_MM, mm.y * PX_PER_MM, zoom, view.bearing))
  /** Where the pointer is on the paper, in millimetres. */
  const onPaper = (e: PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const mm = layout.w / box.width
    return { x: (e.clientX - box.left) * mm, y: (e.clientY - box.top) * mm }
  }
  const onMap = (at: { x: number; y: number }) => {
    const m = layout.map
    return at.x >= m.x && at.x <= m.x + m.w && at.y >= m.y && at.y <= m.y + m.h
  }
  const grab = (e: PointerEvent<HTMLCanvasElement>) => {
    if (saving || !e.isPrimary || e.button !== 0) return
    const at = onPaper(e)
    if (!onMap(at)) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragFrom.current = at
  }
  const pull = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!e.isPrimary) return
    const at = onPaper(e)
    if (!dragFrom.current) {
      // Only the map on the sheet can be dragged.
      e.currentTarget.style.cursor = saving || !onMap(at) ? 'default' : ''
      return
    }
    setDrag({ x: at.x - dragFrom.current.x, y: at.y - dragFrom.current.y })
  }
  const drop = () => {
    if (drag) move(drag)
    dragFrom.current = null
    setDrag(null)
  }
  const nudge = (e: KeyboardEvent) => {
    const by = ARROWS[e.key]
    if (!by || saving) return
    e.preventDefault()
    move({ x: by[0] * STEP_MM, y: by[1] * STEP_MM })
  }

  const download = async (format: 'pdf' | 'png') => {
    setSaving(format)
    setError(null)
    const { signal } = closed.current
    try {
      const p = await renderMap({ ...request, ratio: PRINT_DPI / 96, signal })
      const canvas = document.createElement('canvas')
      drawSheet(canvas, sheet(p), PRINT_DPI / 25.4)
      if (format === 'png') save(await toBlob(canvas, 'image/png'), `${fileName(title)}.png`)
      else {
        const jpeg = new Uint8Array(await (await toBlob(canvas, 'image/jpeg')).arrayBuffer())
        const pdf = jpegToPdf({
          jpeg,
          px: [canvas.width, canvas.height],
          mm: [layout.w, layout.h],
          title: title.trim()
        })
        save(new Blob([pdf as BlobPart], { type: 'application/pdf' }), `${fileName(title)}.pdf`)
      }
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message)
    } finally {
      if (!signal.aborted) setSaving(null)
    }
  }

  const n = (v: number) => `1:${v.toLocaleString(getLocale())}`
  const check = (label: string, on: boolean, set: (v: boolean) => void) => (
    <label className="ds-check">
      <span>{label}</span>
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
    </label>
  )

  return (
    <Modal
      title={tx('Cetak peta', 'Print map')}
      onClose={onClose}
      busy={!!saving}
      className="print-dialog"
    >
      <div className="print-body">
        <fieldset className="ds-form" disabled={!!saving}>
          <label>
            <span>{tx('Judul', 'Title')}</span>
            <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            <span>{tx('Subjudul', 'Subtitle')}</span>
            <input
              value={subtitle}
              maxLength={160}
              placeholder={tx('Opsional', 'Optional')}
              onChange={(e) => setSubtitle(e.target.value)}
            />
          </label>
          <div className="print-pair">
            <label>
              <span>{tx('Kertas', 'Paper')}</span>
              <select value={paper} onChange={(e) => setPaper(e.target.value as Paper)}>
                <option value="a4">A4</option>
                <option value="a3">A3</option>
              </select>
            </label>
            <label>
              <span>{tx('Arah', 'Orientation')}</span>
              <select
                value={orientation}
                onChange={(e) => setOrientation(e.target.value as Orientation)}
              >
                <option value="landscape">{tx('Mendatar', 'Landscape')}</option>
                <option value="portrait">{tx('Tegak', 'Portrait')}</option>
              </select>
            </label>
          </div>
          <label>
            <span>{tx('Skala', 'Scale')}</span>
            <select value={scaleChoice} onChange={(e) => setScaleChoice(e.target.value)}>
              <option value="view">
                {tx('Sesuai tampilan ({n})', 'Current view ({n})', { n: n(fitted) })}
              </option>
              {SCALES.map((s) => (
                <option key={s} value={s}>
                  {n(s)}
                </option>
              ))}
            </select>
          </label>
          {legendRows > 0 && check(tx('Legenda', 'Legend'), legend, setLegend)}
          {check(tx('Skala dan batang skala', 'Scale and scale bar'), scaleBar, setScaleBar)}
          {check(tx('Arah utara', 'North arrow'), north, setNorth)}
        </fieldset>
        <div className="print-preview" aria-busy={!picture && !error}>
          <canvas
            ref={preview}
            role="application"
            tabIndex={0}
            aria-label={tx(
              'Pratinjau lembar cetak. Tombol panah menggeser peta.',
              'Preview of the printed sheet. The arrow keys move the map.'
            )}
            className={drag ? 'dragging' : ''}
            onPointerDown={grab}
            onPointerMove={pull}
            onPointerUp={drop}
            onPointerCancel={() => ((dragFrom.current = null), setDrag(null))}
            onKeyDown={nudge}
          />
          <div className="print-note">
            <p className="gh-muted small" role="status">
              {picture
                ? picture.incomplete
                  ? tx(
                      'Sebagian peta tidak dapat dimuat, jadi hasilnya mungkin tidak lengkap.',
                      'Part of the map could not be loaded, so the result may be incomplete.'
                    )
                  : tx('Geser peta untuk mengatur posisinya.', 'Drag the map to place it.')
                : error
                  ? ''
                  : tx('Memuat pratinjau…', 'Loading preview…')}
            </p>
            {center !== start && (
              <button
                type="button"
                className="gh-btn ghost small"
                disabled={!!saving}
                onClick={() => {
                  setCenter(start)
                  preview.current?.focus()
                }}
              >
                {tx('Posisi awal', 'Reset position')}
              </button>
            )}
          </div>
        </div>
      </div>
      {error && (
        <div className="gh-alert err" role="alert">
          {error}
        </div>
      )}
      <div className="ds-actions">
        <button type="button" className="gh-btn ghost" disabled={!!saving} onClick={onClose}>
          {tx('Tutup', 'Close')}
        </button>
        <button
          type="button"
          className="gh-btn ghost"
          disabled={!!saving}
          onClick={() => void download('png')}
        >
          {saving === 'png' ? tx('Menyiapkan…', 'Preparing…') : tx('Unduh PNG', 'Download PNG')}
        </button>
        <button
          type="button"
          className="gh-btn"
          disabled={!!saving}
          onClick={() => void download('pdf')}
        >
          {saving === 'pdf' ? tx('Menyiapkan…', 'Preparing…') : tx('Unduh PDF', 'Download PDF')}
        </button>
      </div>
    </Modal>
  )
}
