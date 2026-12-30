// Print a map: choose the paper, see the sheet, download it as PDF or PNG.
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { getLocale, tx } from '../i18n'
import type { LayerItem } from '../types/map'
import { drawSheet, legendLines, type SheetContent } from '../print/draw'
import { jpegToPdf } from '../print/pdf'
import { renderMap, type MapPicture } from '../print/render'
import {
  PX_PER_MM,
  scaleOfView,
  SCALES,
  sheetLayout,
  zoomForScale,
  type Orientation,
  type Paper
} from '../print/sheet'
import { Modal } from './ui/Modal'
import './datasource/datasource.css'
import '../styles/print.css'

const PRINT_DPI = 200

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
  const [picture, setPicture] = useState<MapPicture | null>(null)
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
  const zoom = zoomForScale(scale, view.lat)

  const request = {
    layers,
    basemapId,
    center: { lng: view.lng, lat: view.lat },
    zoom,
    bearing: view.bearing,
    frame: layout.map
  }
  const { w: frameW, h: frameH } = layout.map
  useEffect(() => {
    const c = new AbortController()
    setPicture(null)
    setError(null)
    const timer = window.setTimeout(() => {
      renderMap({ ...request, ratio: 1, signal: c.signal })
        .then((p) => !c.signal.aborted && setPicture(p))
        .catch((e) => !c.signal.aborted && setError((e as Error).message))
    }, 250)
    return () => {
      window.clearTimeout(timer)
      c.abort()
    }
    // The view and the layers do not change while the dialog is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameW, frameH, zoom])

  const sheet = (p: MapPicture | null): SheetContent => ({
    layout,
    title: title.trim(),
    subtitle: subtitle.trim(),
    layers,
    scaleBar,
    north,
    scale,
    view: { lat: view.lat, zoom, bearing: view.bearing },
    picture: p?.canvas ?? null,
    credits: p?.credits ?? '',
    date
  })
  const shown = useDeferredValue(sheet(picture))
  useEffect(() => {
    if (preview.current) drawSheet(preview.current, shown, PX_PER_MM)
  })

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
            role="img"
            aria-label={tx('Pratinjau lembar cetak', 'Preview of the printed sheet')}
          />
          <p className="gh-muted small" role="status">
            {picture
              ? picture.incomplete
                ? tx(
                    'Sebagian peta tidak dapat dimuat, jadi hasilnya mungkin tidak lengkap.',
                    'Part of the map could not be loaded, so the result may be incomplete.'
                  )
                : ''
              : error
                ? ''
                : tx('Memuat pratinjau…', 'Loading preview…')}
          </p>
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
