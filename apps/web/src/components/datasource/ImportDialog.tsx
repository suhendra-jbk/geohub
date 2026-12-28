import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  createLiveDataset,
  type DsInfo,
  type GeometryCandidate,
  type GeometryColumns
} from '../../services/api'
import type { PortalAsset } from '../../types/portal'
import { tx } from '../../i18n'
import { Modal } from '../ui/Modal'
import { Facts, StepForm } from '../catalogue/StepForm'

type Mode = GeometryColumns['mode'] | 'native' | 'none'

const modeLabel = (m: GeometryColumns['mode']): string =>
  ({
    geojson: tx('Kolom GeoJSON', 'GeoJSON column'),
    lonlat: tx('Kolom longitude/latitude', 'Longitude/latitude columns'),
    wkt: tx('Kolom teks WKT', 'WKT text column'),
    wkb: tx('Kolom teks WKB', 'WKB text column')
  })[m]

/** The columns in words: "WKT: geom", "lon / lat". */
export const columnsText = (c: GeometryColumns): string =>
  c.mode === 'lonlat'
    ? `${c.lon} / ${c.lat}`
    : `${{ geojson: 'GeoJSON', wkt: 'WKT', wkb: 'WKB' }[c.mode]}: ${c.field}`

const sridText = (c?: GeometryCandidate) => (c ? String(c.srid ?? '') : '4326')

/**
 * "Impor sebagai dataset": geometry and title of a new view-only dataset that reads the source directly.
 * The geometry starts at what was found in the first rows; without any the dataset is a table.
 */
export function ImportDialog({
  source,
  resource,
  info,
  candidates,
  onClose
}: {
  source: PortalAsset
  resource: { id: string; name: string }
  info: DsInfo
  candidates: GeometryCandidate[]
  onClose: () => void
}) {
  const navigate = useNavigate()
  const [title, setTitle] = useState(resource.name)
  const names = info.fields.map((f) => f.name)
  const of = (m: Mode) => candidates.find((c) => c.mode === m)
  const best = (info.geometry ? 'native' : (candidates[0]?.mode ?? 'none')) as Mode
  const start = of(best)
  const [mode, setMode] = useState<Mode>(best)
  const [field, setField] = useState(start && start.mode !== 'lonlat' ? start.field : '')
  const [lon, setLon] = useState(start?.mode === 'lonlat' ? start.lon : '')
  const [lat, setLat] = useState(start?.mode === 'lonlat' ? start.lat : '')
  const [srid, setSrid] = useState(sridText(start))
  const pickMode = (m: Mode) => {
    const c = of(m)
    setMode(m)
    setField(c && c.mode !== 'lonlat' ? c.field : '')
    setLon(c?.mode === 'lonlat' ? c.lon : '')
    setLat(c?.mode === 'lonlat' ? c.lat : '')
    setSrid(sridText(c))
  }
  const columns: GeometryColumns | null =
    mode === 'native' || mode === 'none'
      ? null
      : mode === 'lonlat'
        ? { mode, lon, lat }
        : { mode, field }
  const sridOk = /^[1-9]\d{3,5}$/.test(srid.trim())
  const geometryMissing = !columns
    ? []
    : [
        ...(columns.mode === 'lonlat'
          ? [
              ...(lon ? [] : [tx('kolom longitude', 'longitude column')]),
              ...(lat ? [] : [tx('kolom latitude', 'latitude column')])
            ]
          : field
            ? []
            : [tx('kolom geometri', 'geometry column')]),
        ...(sridOk ? [] : [tx('kode EPSG', 'EPSG code')])
      ]
  const columnSelect = (label: string, value: string, set: (v: string) => void) => (
    <label>
      <span>{label} *</span>
      <select value={value} onChange={(e) => set(e.target.value)}>
        <option value="">{tx('Pilih kolom…', 'Choose a field…')}</option>
        {names.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  )
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const go = async () => {
    setBusy(true)
    setErr(null)
    try {
      const r = await createLiveDataset(source.id, {
        title: title.trim(),
        resource: resource.id,
        geometry_field: mode === 'native' ? info.geometry?.field : undefined,
        geometry_from: columns ? { ...columns, srid: Number(srid) } : undefined
      })
      navigate(`/catalogue/item/${r.dataset_id}`)
    } catch (e) {
      setErr((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal title={tx('Impor sebagai dataset', 'Import as dataset')} onClose={onClose} busy={busy}>
      {err && <div className="gh-alert err">{err}</div>}
      <StepForm
        busy={busy}
        submitLabel={tx('Impor', 'Import')}
        busyLabel={tx('Mengimpor…', 'Importing…')}
        onSubmit={() => void go()}
        onCancel={onClose}
        steps={[
          {
            id: 'geometry',
            title: tx('Geometri', 'Geometry'),
            missing: geometryMissing,
            body: (
              <div className="ds-form">
                <label>
                  <span>{tx('Sumber geometri', 'Geometry source')}</span>
                  <select value={mode} onChange={(e) => pickMode(e.target.value as Mode)}>
                    {info.geometry && (
                      <option value="native">
                        {tx('Kolom geometri: {f} ({g})', 'Geometry column: {f} ({g})', {
                          f: info.geometry.field,
                          g: info.geometry.geometry_type
                        })}
                      </option>
                    )}
                    {(['geojson', 'lonlat', 'wkt', 'wkb'] as const).map((m) => (
                      <option key={m} value={m}>
                        {modeLabel(m)}
                        {of(m) ? ` (${tx('terdeteksi', 'found')})` : ''}
                      </option>
                    ))}
                    <option value="none">
                      {tx('Tanpa geometri (tabel)', 'No geometry (table)')}
                    </option>
                  </select>
                  <small className="gh-muted">
                    {best === 'none'
                      ? tx(
                          'Tidak ada informasi geometri di baris pertama, jadi data diimpor sebagai tabel.',
                          'The first rows have no geometry, so the data is imported as a table.'
                        )
                      : tx(
                          'Dipilih otomatis dari isi baris pertama; tidak bisa diubah setelah impor.',
                          'Chosen from the first rows; it cannot change after the import.'
                        )}
                  </small>
                </label>
                {columns?.mode === 'lonlat' && (
                  <div className="ds-row">
                    {columnSelect(tx('Longitude (X)', 'Longitude (X)'), lon, setLon)}
                    {columnSelect(tx('Latitude (Y)', 'Latitude (Y)'), lat, setLat)}
                  </div>
                )}
                {columns &&
                  columns.mode !== 'lonlat' &&
                  columnSelect(tx('Kolom geometri', 'Geometry column'), field, setField)}
                {columns && (
                  <label>
                    <span>{tx('Sistem koordinat (EPSG)', 'Coordinate system (EPSG)')} *</span>
                    <input
                      inputMode="numeric"
                      value={srid}
                      maxLength={6}
                      onChange={(e) => setSrid(e.target.value)}
                    />
                    <small className="gh-muted">
                      {tx(
                        '4326 untuk derajat longitude/latitude, mis. 32748 untuk UTM 48S.',
                        '4326 for degrees of longitude/latitude, e.g. 32748 for UTM 48S.'
                      )}
                    </small>
                  </label>
                )}
              </div>
            ),
            review: (
              <Facts
                rows={[
                  [
                    tx('Geometri', 'Geometry'),
                    columns
                      ? `${columnsText(columns)} · EPSG:${srid.trim()}`
                      : mode === 'native' && info.geometry
                        ? `${info.geometry.field} (${info.geometry.geometry_type})`
                        : tx('Tanpa geometri (tabel)', 'No geometry (table)')
                  ]
                ]}
              />
            )
          },
          {
            id: 'info',
            title: tx('Informasi', 'Details'),
            missing: title.trim() ? [] : [tx('judul', 'title')],
            body: (
              <div className="ds-form">
                <label>
                  <span>{tx('Judul dataset', 'Dataset title')} *</span>
                  <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
                </label>
                <p className="gh-muted small">
                  {tx(
                    'Hanya-baca: data dibaca langsung dari sumber setiap kali dibuka dan tidak disalin ke GeoHub.',
                    'View-only: the data is read from the source each time it is opened and is not copied to GeoHub.'
                  )}
                </p>
              </div>
            ),
            review: (
              <Facts
                rows={[
                  [tx('Judul dataset', 'Dataset title'), title.trim()],
                  [tx('Sumber', 'Source'), `${source.title} · ${resource.name}`]
                ]}
              />
            ),
            lead: true
          }
        ]}
      />
    </Modal>
  )
}
