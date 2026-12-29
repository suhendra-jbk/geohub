// A full-screen map to draw a line or polygon, for a collection without a map. Loaded lazily
// (pulls in MapLibre).
import { useCallback, useEffect, useRef, useState } from 'react'
import { LocateFixed, X } from 'lucide-react'
import type { StyleSpecification } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { maplibregl } from '../../lib/maplibre'
import { isComplete } from '../../lib/geometryEdit'
import { getGeoJsonBounds } from '../../services/gisUtils'
import { DEFAULT_BASEMAP } from '../../services/basemaps'
import { alertDialog, confirmDialog } from '../../components/dialogs'
import { tx } from '../../i18n'
import { useBackToClose } from './FieldSheet'
import { GeometryBar } from './GeometryBar'
import { EMPTY, OVERLAYS, PLAIN } from './overlays'
import { useReshape } from './useReshape'

const noSnap = () => null
const nothing = () => {}
const DRAWN = OVERLAYS.filter((l) => 'source' in l && l.source === 'field-draft')

/** Without a connection or a copy of the style there is still a map to draw on. */
async function basemap(): Promise<StyleSpecification> {
  const style = DEFAULT_BASEMAP.styleSpec
  if (typeof style !== 'string') return style as StyleSpecification
  try {
    const res = await fetch(style)
    return res.ok ? await res.json() : PLAIN
  } catch {
    return PLAIN
  }
}

export default function ShapeMap({
  geometry,
  extent,
  onDone,
  onClose
}: {
  geometry: GeoJSON.Geometry
  /** Where the map starts when nothing is drawn yet. */
  extent?: [number, number, number, number] | null
  onDone: (g: GeoJSON.Geometry) => void
  onClose: () => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const drawn = useRef(EMPTY)
  const show = useCallback((id: string, fc: GeoJSON.FeatureCollection) => {
    drawn.current = fc
    const src = mapRef.current?.getSource(id) as maplibregl.GeoJSONSource | undefined
    src?.setData(fc)
  }, [])
  const shape = useReshape(mapRef, show, noSnap, nothing)
  const [failed, setFailed] = useState(false)
  // Only what it starts with counts.
  const first = useRef({ geometry, extent, begin: shape.begin })

  useEffect(() => {
    let map: maplibregl.Map | undefined
    let alive = true
    void basemap().then((style) => {
      if (!alive || !container.current) return
      const { geometry, extent, begin } = first.current
      try {
        map = new maplibregl.Map({
          container: container.current,
          style,
          center: [106.8, -6.2],
          zoom: 10,
          attributionControl: { compact: true }
        })
      } catch {
        return setFailed(true) // no WebGL on this device
      }
      const m = map
      mapRef.current = m
      const box = isComplete(geometry)
        ? getGeoJsonBounds({
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: {}, geometry }]
          })
        : extent
      if (box) m.fitBounds(box, { padding: 48, maxZoom: 18, duration: 0 })
      m.on('style.load', () => {
        m.addSource('field-draft', { type: 'geojson', data: drawn.current })
        for (const layer of DRAWN) m.addLayer(layer)
      })
      m.on('error', nothing) // missing tiles are normal offline
      m.on('click', (e) => m.easeTo({ center: e.lngLat, duration: 300 }))
      begin(geometry, true)
    })
    return () => {
      alive = false
      mapRef.current = null
      map?.remove()
    }
  }, [])

  const close = async () => {
    if (
      shape.canUndo &&
      !(await confirmDialog({
        title: tx('Buang gambar ini?', 'Discard this drawing?'),
        confirmLabel: tx('Buang', 'Discard'),
        danger: true
      }))
    )
      return
    onClose()
  }
  useBackToClose(() => void close())
  const place = (how: 'add' | 'move') => {
    const c = mapRef.current?.getCenter()
    if (c) shape[how]([c.lng, c.lat], null)
  }
  const locate = () =>
    navigator.geolocation?.getCurrentPosition(
      ({ coords }) =>
        mapRef.current?.easeTo({ center: [coords.longitude, coords.latitude], zoom: 18 }),
      () => void alertDialog(tx('Lokasi GPS belum tersedia.', 'GPS location not available yet.')),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 }
    )
  const now = shape.step?.geometry

  return (
    <div className="field-shape" role="dialog" aria-label={tx('Gambar di peta', 'Draw on the map')}>
      <div className="field-sheet-head">
        <button
          type="button"
          className="field-icon"
          onClick={() => void close()}
          title={tx('Tutup', 'Close')}
          aria-label={tx('Tutup', 'Close')}
        >
          <X size={20} strokeWidth={1.75} />
        </button>
        <strong className="grow">{tx('Gambar di peta', 'Draw on the map')}</strong>
        <button
          type="button"
          className="field-btn"
          disabled={!now || !isComplete(now)}
          onClick={() => now && onDone(now)}
        >
          {tx('Selesai', 'Done')}
        </button>
      </div>
      <div className="field-shape-map">
        <div className="field-map" ref={container} />
        {failed && (
          <p className="field-note err">
            {tx('Peta tidak bisa dibuka di perangkat ini.', 'This device cannot open the map.')}
          </p>
        )}
        {!failed && !navigator.onLine && (
          <p className="field-note">
            {tx(
              'Offline, peta bisa kosong. Pakai tombol GPS untuk ke posisi Anda.',
              'Offline, the map can be empty. Use the GPS button to go to where you are.'
            )}
          </p>
        )}
        {shape.live && <div className="field-pin" aria-hidden />}
        <button
          type="button"
          className="field-round"
          onClick={locate}
          title={tx('Ke posisi GPS', 'Go to the GPS position')}
          aria-label={tx('Ke posisi GPS', 'Go to the GPS position')}
        >
          <LocateFixed size={20} strokeWidth={1.75} />
        </button>
      </div>
      <GeometryBar shape={shape} disabled={false} onPlace={place} onStart={shape.goLive} />
    </div>
  )
}
