// The map of a location question. Loaded lazily (pulls in MapLibre).
import { useEffect, useRef } from 'react'
import { maplibregl } from '../lib/maplibre'
import { BASEMAPS, DEFAULT_BASEMAP } from '../services/basemaps'
import { useTheme } from '../theme'
import { tx } from '../i18n'
import type { Place } from './LocationField'
import 'maplibre-gl/dist/maplibre-gl.css'

const CLOSE = 17
/** Further out than this a finger covers more than about 50 metres: too rough to place the pin. */
const PRECISE = 15

export default function PlaceMap({
  value,
  extent,
  disabled,
  onChange,
  onFar,
  onFail
}: {
  value: Place | undefined
  extent?: [number, number, number, number] | null
  disabled: boolean
  onChange: (p: Place) => void
  /** The map was tapped too far out: it zoomed in there instead of placing the pin. */
  onFar: () => void
  onFail: () => void
}) {
  const el = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const pin = useRef<maplibregl.Marker | null>(null)
  const { theme } = useTheme()
  const style = (
    BASEMAPS.find((b) => b.id === (theme === 'dark' ? 'ofm-dark' : 'ofm-positron')) ??
    DEFAULT_BASEMAP
  ).styleSpec
  // The map outlives a render, so its events read what is current.
  const now = useRef({ value, onChange, onFar, onFail })
  useEffect(() => {
    now.current = { value, onChange, onFar, onFail }
  })

  useEffect(() => {
    if (!el.current) return
    const at = now.current.value?.geometry.coordinates
    const help = tx('Pakai dua jari untuk menggeser peta', 'Use two fingers to move the map')
    const wheel = tx('Tahan Ctrl sambil menggulir untuk zoom', 'Hold Ctrl and scroll to zoom')
    let map: maplibregl.Map
    try {
      map = new maplibregl.Map({
        container: el.current,
        style,
        interactive: !disabled,
        center: at ?? [106.82, -6.2],
        zoom: at ? CLOSE : 8,
        attributionControl: { compact: true },
        // The map lies in a form that scrolls.
        cooperativeGestures: true,
        locale: {
          'CooperativeGesturesHandler.WindowsHelpText': wheel,
          'CooperativeGesturesHandler.MacHelpText': tx(
            'Tahan ⌘ sambil menggulir untuk zoom',
            'Hold ⌘ and scroll to zoom'
          ),
          'CooperativeGesturesHandler.MobileHelpText': help
        }
      })
    } catch {
      return now.current.onFail() // no WebGL on this device
    }
    if (!disabled)
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    if (!at && extent) map.fitBounds(extent, { padding: 24, duration: 0, maxZoom: 16 })
    const put = (p: maplibregl.LngLat) => {
      const { lng, lat } = p.wrap()
      now.current.onChange({
        geometry: { type: 'Point', coordinates: [lng, lat] },
        accuracy: null
      })
    }
    // On a map this small the open attribution hides too much; its button stays.
    map.once('load', () => {
      const credits = map.getContainer().querySelector('.maplibregl-ctrl-attrib')
      credits?.classList.remove('maplibregl-compact-show')
      credits?.removeAttribute('open')
    })
    map.on('click', (e) => {
      if (disabled) return
      if (map.getZoom() >= PRECISE) return put(e.lngLat)
      // In steps: straight to the end, the spot people meant could be off the map.
      map.easeTo({ center: e.lngLat, zoom: Math.min(map.getZoom() + 3, CLOSE), duration: 400 })
      now.current.onFar()
    })
    const color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    const marker = new maplibregl.Marker({ color, draggable: !disabled })
    marker.on('dragend', () => put(marker.getLngLat()))
    if (at) marker.setLngLat(at).addTo(map)
    mapRef.current = map
    pin.current = marker
    const ro = new ResizeObserver(() => map.resize())
    ro.observe(el.current)
    return () => {
      ro.disconnect()
      map.remove()
      mapRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [style, disabled, extent?.join(',')])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !pin.current) return
    if (!value) return void pin.current.remove()
    pin.current.setLngLat(value.geometry.coordinates).addTo(map)
    // From GPS it can be anywhere; a place that was tapped is on screen already.
    if (value.accuracy != null)
      map.easeTo({ center: value.geometry.coordinates, zoom: Math.max(map.getZoom(), CLOSE) })
  }, [value])

  return <div ref={el} className="field-place-map" />
}
