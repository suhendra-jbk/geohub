// The location question where a form is filled in on its own, without the map of GeoHub Field:
// tap the map, drag the pin, or take the position from GPS.
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { LocateFixed, X } from 'lucide-react'
import { tx } from '../i18n'

const PlaceMap = lazy(() => import('./PlaceMap'))

export interface Place {
  geometry: { type: 'Point'; coordinates: [number, number] }
  /** In metres when it came from GPS, null when it was placed by hand. */
  accuracy: number | null
}

const gpsProblem = (e: GeolocationPositionError) =>
  e.code === e.PERMISSION_DENIED
    ? tx(
        'Izin lokasi ditolak. Izinkan di pengaturan browser, atau ketuk peta.',
        'Location permission was denied. Allow it in the browser settings, or tap the map.'
      )
    : tx(
        'Lokasi GPS belum didapat. Coba lagi di tempat terbuka, atau ketuk peta.',
        'No GPS position yet. Try again in the open, or tap the map.'
      )

export function LocationField({
  value,
  extent,
  disabled = false,
  onChange
}: {
  value: Place | undefined
  /** Where the map starts: `[west, south, east, north]`. */
  extent?: [number, number, number, number] | null
  disabled?: boolean
  onChange: (p: Place | undefined) => void
}) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [noMap, setNoMap] = useState(false)
  // A fix that comes in after the officer tapped the map must not move the pin.
  const asked = useRef(0)
  useEffect(() => () => void asked.current++, [])
  const change = (p: Place | undefined) => {
    asked.current++
    setBusy(false)
    setNote(null)
    onChange(p)
  }
  const locate = () => {
    if (!('geolocation' in navigator))
      return setNote(tx('Perangkat ini tidak punya GPS.', 'This device has no GPS.'))
    const mine = ++asked.current
    setBusy(true)
    setNote(null)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        mine === asked.current &&
        change({
          geometry: { type: 'Point', coordinates: [coords.longitude, coords.latitude] },
          accuracy: coords.accuracy
        }),
      (e) => {
        if (mine !== asked.current) return
        setBusy(false)
        setNote(gpsProblem(e))
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    )
  }
  const [lng, lat] = value?.geometry.coordinates ?? []
  return (
    <div className="field-place">
      {noMap ? (
        <p className="muted small">
          {tx('Peta tidak bisa dibuka di perangkat ini.', 'This device cannot open the map.')}
        </p>
      ) : (
        <Suspense fallback={<div className="field-place-map" />}>
          <PlaceMap
            value={value}
            extent={extent}
            disabled={disabled}
            onChange={change}
            onFar={() =>
              setNote(
                tx(
                  'Peta diperbesar. Ketuk lagi sampai pin tertaruh di tempatnya.',
                  'The map zoomed in. Tap again until the pin is on the spot.'
                )
              )
            }
            onFail={() => setNoMap(true)}
          />
        </Suspense>
      )}
      <div className="field-place-foot">
        <span className="muted small" role="status">
          {note ??
            (busy
              ? tx('Mencari GPS…', 'Finding GPS…')
              : value
                ? `${lat!.toFixed(6)}, ${lng!.toFixed(6)}${
                    value.accuracy != null ? ` (±${Math.round(value.accuracy)} m)` : ''
                  }`
                : navigator.onLine
                  ? tx('Ketuk peta untuk menaruh pin.', 'Tap the map to place the pin.')
                  : tx(
                      'Offline, peta bisa kosong. Pakai GPS agar lokasinya tepat.',
                      'Offline, the map can be empty. Use GPS to get the right place.'
                    ))}
        </span>
        {value && !disabled && (
          <button
            type="button"
            className="field-btn ghost"
            aria-label={tx('Hapus lokasi', 'Remove the location')}
            title={tx('Hapus lokasi', 'Remove the location')}
            onClick={() => change(undefined)}
          >
            <X size={16} strokeWidth={1.75} />
          </button>
        )}
        <button
          type="button"
          className="field-btn ghost"
          disabled={disabled || busy}
          onClick={locate}
        >
          <LocateFixed size={16} strokeWidth={1.75} /> {tx('Pakai GPS', 'Use GPS')}
        </button>
      </div>
    </div>
  )
}
