import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Plus, Trash2 } from 'lucide-react'
import { fetchFolders, type ContentFolder } from '../../services/api'
import {
  MAX_STATS,
  analysisInputs,
  familyOf,
  getAnalysis,
  metres,
  numberFields,
  startAnalysis,
  type AnalysisTool,
  type Stat,
  type StatOp
} from '../../services/api/analysis'
import type { PortalAsset } from '../../types/portal'
import { tx } from '../../i18n'
import { errMsg } from '../asset/AssetPanels'
import '../datasource/datasource.css'
import '../../styles/form-builder.css'

const POLL_MS = 1000

const statLabel = (op: StatOp) =>
  ({
    sum: tx('Total', 'Sum'),
    avg: tx('Rata-rata', 'Average'),
    min: tx('Minimum', 'Minimum'),
    max: tx('Maksimum', 'Maximum')
  })[op]
const OPS: StatOp[] = ['sum', 'avg', 'min', 'max']

/**
 * Buffer and summary per area. The job runs on the server and makes a new dataset, so the page or
 * dialog around this form can be left while it runs.
 */
export function AnalysisForm({
  initialFolder = '',
  onAddToMap,
  onClose
}: {
  initialFolder?: string
  /** In Map Studio: puts the result on the open map. */
  onAddToMap?: (datasetId: string) => Promise<void>
  onClose: () => void
}) {
  const [datasets, setDatasets] = useState<PortalAsset[] | null>(null)
  const [folders, setFolders] = useState<ContentFolder[]>([])
  const [tool, setTool] = useState<AnalysisTool['tool']>('buffer')
  const [input, setInput] = useState('')
  const [distance, setDistance] = useState('100')
  const [unit, setUnit] = useState<'m' | 'km'>('m')
  const [dissolve, setDissolve] = useState(false)
  const [areas, setAreas] = useState('')
  const [features, setFeatures] = useState('')
  const [stats, setStats] = useState<Stat[]>([])
  /** Null until the user types one: then the title follows the settings. */
  const [ownTitle, setOwnTitle] = useState<string | null>(null)
  const [folder, setFolder] = useState(initialFolder)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ dataset_id: string; count: number; title: string } | null>(
    null
  )

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    analysisInputs()
      .then((d) => alive.current && setDatasets(d))
      .catch((e) => alive.current && (setDatasets([]), setError(errMsg(e))))
    fetchFolders()
      .then((r) => alive.current && setFolders(r.folders))
      .catch(() => {})
    return () => {
      alive.current = false
    }
  }, [])

  const all = useMemo(() => datasets ?? [], [datasets])
  // A dataset that does not say what it holds is offered too; the server looks at its features.
  const polygons = useMemo(() => all.filter((d) => [null, 'polygon'].includes(familyOf(d))), [all])
  const titleOf = (id: string) => all.find((d) => d.id === id)?.title ?? ''
  const numbers = numberFields(all.find((d) => d.id === features))
  const distanceM = metres(distance, unit)

  const suggested =
    tool === 'buffer'
      ? input && distanceM
        ? `Buffer ${distance.trim()} ${unit}: ${titleOf(input)}`
        : ''
      : areas && features
        ? tx('{a} per {b}', '{a} by {b}', { a: titleOf(features), b: titleOf(areas) })
        : ''
  const title = (ownTitle ?? suggested).slice(0, 200)

  const missing: string[] = []
  if (tool === 'buffer') {
    if (!input) missing.push(tx('dataset', 'dataset'))
    if (!distanceM) missing.push(tx('jarak (paling jauh 100 km)', 'distance (at most 100 km)'))
  } else {
    if (!areas) missing.push(tx('dataset area', 'area dataset'))
    if (!features) missing.push(tx('dataset yang diringkas', 'dataset to summarize'))
    if (stats.some((s, i) => stats.findIndex((o) => o.field === s.field && o.op === s.op) !== i))
      missing.push(tx('statistik yang berbeda-beda', 'statistics that differ'))
  }
  if (!title.trim()) missing.push(tx('judul', 'title'))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || missing.length > 0) return
    setBusy(true)
    setError(null)
    try {
      const settings: AnalysisTool =
        tool === 'buffer'
          ? { tool, input, distance_m: distanceM!, dissolve }
          : { tool, areas, features, stats }
      const { id } = await startAnalysis({
        ...settings,
        title: title.trim(),
        ...(folder ? { folder } : {})
      })
      for (;;) {
        await new Promise((r) => setTimeout(r, POLL_MS))
        if (!alive.current) return
        const a = await getAnalysis(id)
        if (a.status === 'error')
          throw new Error(a.message || tx('Analisis gagal.', 'The analysis failed.'))
        if (a.status === 'ok' && a.result) {
          setDone({ ...a.result, title: title.trim() })
          break
        }
      }
    } catch (err) {
      if (alive.current) setError(errMsg(err))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const addToMap = async () => {
    if (!done || !onAddToMap) return
    setBusy(true)
    setError(null)
    try {
      await onAddToMap(done.dataset_id)
      onClose()
    } catch (err) {
      setError(errMsg(err))
      setBusy(false)
    }
  }

  const alert = error && (
    <div className="gh-alert err" role="alert">
      {error}
    </div>
  )

  if (done)
    return (
      <div className="ds-form">
        <p role="status">
          {tx('Selesai: {n} fitur di dataset', 'Finished: {n} features in the dataset', {
            n: done.count
          })}{' '}
          <strong>{done.title}</strong>.
        </p>
        <p className="gh-muted small">
          {tx(
            'Dataset ini pribadi. Kalau dibagikan, penerimanya melihat data turunan dari sumbernya, juga bila mereka tidak punya akses ke sumber itu.',
            'This dataset is private. If you share it, people see data derived from its sources, even without access to those sources.'
          )}
        </p>
        {alert}
        <div className="fm-dialog-foot">
          <button
            type="button"
            className="gh-btn ghost"
            disabled={busy}
            onClick={() => (setDone(null), setOwnTitle(null), setError(null))}
          >
            {tx('Analisis lagi', 'Another analysis')}
          </button>
          {onAddToMap ? (
            <button
              type="button"
              className="gh-btn"
              disabled={busy}
              onClick={() => void addToMap()}
            >
              {tx('Tambahkan ke peta', 'Add to the map')}
            </button>
          ) : (
            <Link className="gh-btn" to={`/catalogue/item/${done.dataset_id}`}>
              {tx('Buka dataset', 'Open the dataset')}
            </Link>
          )}
        </div>
      </div>
    )

  const pick = (label: string, value: string, set: (v: string) => void, from: PortalAsset[]) => (
    <label>
      <span>{label} *</span>
      <select value={value} disabled={!datasets} onChange={(e) => set(e.target.value)}>
        <option value="">
          {datasets ? tx('Pilih dataset', 'Choose a dataset') : tx('Memuat…', 'Loading…')}
        </option>
        {from.map((d) => (
          <option key={d.id} value={d.id}>
            {d.title}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <form className="ds-form" onSubmit={(e) => void submit(e)} noValidate>
      <fieldset className="ds-form" disabled={busy}>
        <fieldset className="ds-form">
          <legend>{tx('Alat', 'Tool')}</legend>
          {(
            [
              [
                'buffer',
                'Buffer',
                tx('Area dalam jarak tertentu dari setiap fitur', 'The area around each feature')
              ],
              [
                'summarize',
                tx('Ringkasan per area', 'Summary per area'),
                tx(
                  'Jumlah, panjang atau luas, dan total di dalam setiap poligon',
                  'Count, length or area, and totals inside each polygon'
                )
              ]
            ] as const
          ).map(([id, name, hint]) => (
            <label key={id} className="ds-radio">
              <input
                type="radio"
                name="analysis-tool"
                checked={tool === id}
                onChange={() => setTool(id)}
              />
              <span>
                <strong>{name}</strong>
                <br />
                <span className="gh-muted small">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {tool === 'buffer' ? (
          <>
            {pick(tx('Dataset', 'Dataset'), input, setInput, all)}
            <div className="ds-row">
              <label>
                <span>{tx('Jarak', 'Distance')} *</span>
                <input
                  inputMode="decimal"
                  value={distance}
                  onChange={(e) => setDistance(e.target.value)}
                />
              </label>
              <label>
                <span>{tx('Satuan', 'Unit')}</span>
                <select value={unit} onChange={(e) => setUnit(e.target.value as 'm' | 'km')}>
                  <option value="m">{tx('Meter', 'Metres')}</option>
                  <option value="km">{tx('Kilometer', 'Kilometres')}</option>
                </select>
              </label>
            </div>
            <label className="ds-check">
              <span>
                {tx('Gabungkan area yang bertumpukan', 'Merge areas that overlap')}
                <br />
                <span className="gh-muted small">
                  {tx(
                    'Atribut sumber diganti dengan jumlah fitur di tiap area.',
                    'The number of features in each area replaces the attributes.'
                  )}
                </span>
              </span>
              <input
                type="checkbox"
                checked={dissolve}
                onChange={(e) => setDissolve(e.target.checked)}
              />
            </label>
          </>
        ) : (
          <>
            {pick(tx('Area (poligon)', 'Areas (polygons)'), areas, setAreas, polygons)}
            {pick(
              tx('Yang diringkas', 'What to summarize'),
              features,
              (v) => (setFeatures(v), setStats([])),
              all
            )}
            {numbers.length > 0 && (
              <fieldset className="ds-form">
                <legend>{tx('Statistik kolom (opsional)', 'Field statistics (optional)')}</legend>
                {stats.map((s, i) => {
                  const change = (part: Partial<Stat>) =>
                    setStats(stats.map((o, k) => (k === i ? { ...o, ...part } : o)))
                  return (
                    <div className="an-stat" key={i}>
                      <select
                        aria-label={tx('Statistik', 'Statistic')}
                        value={s.op}
                        onChange={(e) => change({ op: e.target.value as StatOp })}
                      >
                        {OPS.map((op) => (
                          <option key={op} value={op}>
                            {statLabel(op)}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label={tx('Kolom', 'Field')}
                        value={s.field}
                        onChange={(e) => change({ field: e.target.value })}
                      >
                        {numbers.map((f) => (
                          <option key={f.name} value={f.name}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="ui-icon-btn"
                        title={tx('Hapus statistik', 'Remove the statistic')}
                        aria-label={tx('Hapus statistik', 'Remove the statistic')}
                        onClick={() => setStats(stats.filter((_, k) => k !== i))}
                      >
                        <Trash2 size={15} strokeWidth={1.75} />
                      </button>
                    </div>
                  )
                })}
                {stats.length < MAX_STATS && (
                  <button
                    type="button"
                    className="gh-btn ghost small"
                    style={{ justifySelf: 'start' }}
                    onClick={() => setStats([...stats, { field: numbers[0].name, op: 'sum' }])}
                  >
                    <Plus size={14} strokeWidth={1.75} />{' '}
                    {tx('Tambah statistik', 'Add a statistic')}
                  </button>
                )}
              </fieldset>
            )}
            <p className="gh-muted small">
              {tx(
                'Fitur yang melewati beberapa area dihitung di setiap area itu; panjang dan luasnya hanya bagian yang ada di dalam.',
                'A feature that crosses several areas counts in each of them; of its length and area only the part inside.'
              )}
            </p>
          </>
        )}

        <label>
          <span>{tx('Judul dataset hasil', 'Title of the result dataset')} *</span>
          <input value={title} maxLength={200} onChange={(e) => setOwnTitle(e.target.value)} />
        </label>
        {folders.length > 0 && (
          <label>
            <span>Folder</span>
            <select value={folder} onChange={(e) => setFolder(e.target.value)}>
              <option value="">{tx('Tanpa folder', 'No folder')}</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.title}
                </option>
              ))}
            </select>
          </label>
        )}
      </fieldset>
      <p className="gh-muted small" role="status">
        {busy
          ? tx(
              'Sedang diproses. Anda boleh menutup ini; hasilnya akan muncul di Katalog.',
              'Working on it. You can close this; the result will be in the Catalogue.'
            )
          : missing.length > 0
            ? tx('Lengkapi: {list}', 'Still needed: {list}', { list: missing.join(', ') })
            : tx(
                'Hasilnya dataset baru yang tidak ikut berubah dengan sumbernya.',
                'The result is a new dataset that does not follow changes of its sources.'
              )}
      </p>
      {alert}
      <div className="fm-dialog-foot">
        <button type="button" className="gh-btn ghost" onClick={onClose}>
          {busy ? tx('Tutup', 'Close') : tx('Batal', 'Cancel')}
        </button>
        <button type="submit" className="gh-btn" disabled={busy || missing.length > 0}>
          {busy ? tx('Memproses…', 'Working…') : tx('Jalankan', 'Run')}
        </button>
      </div>
    </form>
  )
}
