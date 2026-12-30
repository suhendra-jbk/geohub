import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Plus, Trash2 } from 'lucide-react'
import { fetchFolders, type ContentFolder } from '../../services/api'
import {
  MAX_STATS,
  STAT_OPS,
  analysisInputs,
  familyOf,
  getAnalysis,
  metres,
  nextStat,
  fieldChoices,
  startAnalysis,
  toSettings,
  type AnalysisTool,
  type Family,
  type Stat,
  type StatOp,
  type ToolId
} from '../../services/api/analysis'
import type { PortalAsset } from '../../types/portal'
import { tx } from '../../i18n'
import { errMsg } from '../asset/AssetPanels'
import { Loading } from '../ui/Loading'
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
const familyLabel = (f: Family) =>
  ({
    point: tx('Titik', 'Point'),
    line: tx('Garis', 'Line'),
    polygon: tx('Poligon', 'Polygon')
  })[f]

/** Of what takes the place of the form, which had the focus, and of an error: it may be out of sight. */
const takeFocus = (el: HTMLElement | null) => el?.focus()

interface ToolText {
  name: string
  hint: string
  /** What the main dataset is called here. */
  main: string
  /** What the second dataset is called; none for tools with one. */
  other?: string
  /** The second dataset has to hold polygons. */
  polygons?: boolean
  stats?: boolean
}

const TOOLS: ToolId[] = ['buffer', 'summarize', 'clip', 'intersect', 'dissolve', 'join']
const toolText = (id: ToolId): ToolText =>
  ({
    buffer: {
      name: 'Buffer',
      hint: tx('Area dalam jarak tertentu dari setiap fitur', 'The area around each feature'),
      main: 'Dataset'
    },
    summarize: {
      name: tx('Ringkasan per area', 'Summary per area'),
      hint: tx(
        'Jumlah, panjang atau luas, dan total di dalam setiap poligon',
        'Count, length or area, and totals inside each polygon'
      ),
      main: tx('Yang diringkas', 'What to summarize'),
      other: tx('Area (poligon)', 'Areas (polygons)'),
      polygons: true,
      stats: true
    },
    clip: {
      name: 'Clip',
      hint: tx('Potong fitur menurut batas area', 'Cut features at the edge of areas'),
      main: tx('Yang dipotong', 'What to cut'),
      other: tx('Area pemotong (poligon)', 'Areas to cut with (polygons)'),
      polygons: true
    },
    intersect: {
      name: 'Intersect',
      hint: tx(
        'Potongan fitur di setiap area, dengan atribut keduanya',
        'A piece per area, with the attributes of both'
      ),
      main: 'Dataset',
      other: tx('Area (poligon)', 'Areas (polygons)'),
      polygons: true
    },
    dissolve: {
      name: 'Dissolve',
      hint: tx(
        'Gabungkan fitur yang nilai kolomnya sama',
        'Merge features with the same value in a field'
      ),
      main: 'Dataset',
      stats: true
    },
    join: {
      name: tx('Gabung atribut', 'Join attributes'),
      hint: tx(
        'Ambil atribut dari fitur di lokasi yang sama atau terdekat',
        'Take attributes from the feature at the same place or nearest'
      ),
      main: tx('Dataset yang dilengkapi', 'Dataset to complete'),
      other: tx('Sumber atribut', 'Where the attributes come from')
    }
  })[id]

/**
 * The spatial analysis tools. The job runs on the server and makes a new dataset, so the page or
 * dialog around this form can be left while it runs.
 */
export function AnalysisForm({
  initialFolder = '',
  selected = '',
  onMap = [],
  onAddToMap,
  onClose
}: {
  initialFolder?: string
  /** In Map Studio: the dataset of the selected layer, to start with. */
  selected?: string
  /** In Map Studio: the datasets on the open map, listed first. */
  onMap?: string[]
  /** In Map Studio: puts the result on the open map. */
  onAddToMap?: (datasetId: string) => Promise<void>
  onClose: () => void
}) {
  const [datasets, setDatasets] = useState<PortalAsset[] | null>(null)
  const [folders, setFolders] = useState<ContentFolder[]>([])
  const [tool, setTool] = useState<ToolId>('buffer')
  /** Null until the user chooses one: then it is the dataset of the selected layer. */
  const [ownMain, setMain] = useState<string | null>(null)
  const [other, setOther] = useState('')
  /** Join: the nearest within a distance instead of what it meets. */
  const [nearest, setNearest] = useState(false)
  const [field, setField] = useState('')
  const [distance, setDistance] = useState('100')
  const [unit, setUnit] = useState<'m' | 'km'>('m')
  const [dissolve, setDissolve] = useState(false)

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
  const main = ownMain ?? all.find((d) => d.id === selected)?.id ?? ''
  const titleOf = (id: string) => all.find((d) => d.id === id)?.title ?? ''
  const text = toolText(tool)
  const chosen = all.find((d) => d.id === main)
  const numbers = fieldChoices(chosen, true)
  const fields = fieldChoices(chosen)
  const wantsDistance = tool === 'buffer' || (tool === 'join' && nearest)
  const distanceM = metres(distance, unit)

  const suggest = (): string => {
    if (!main || (text.other && !other)) return ''
    const [a, b] = [titleOf(main), titleOf(other)]
    if (tool === 'buffer') return distanceM ? `Buffer ${distance.trim()} ${unit}: ${a}` : ''
    if (tool === 'summarize') return tx('{a} per {b}', '{a} by {b}', { a, b })
    if (tool === 'join') return tx('{a} dengan atribut {b}', '{a} with {b}', { a, b })
    if (tool !== 'dissolve') return `${text.name}: ${a}, ${b}`
    const by = fields.find((f) => f.name === field)?.label
    return by ? tx('{a} per {b}', '{a} by {b}', { a, b: by }) : `Dissolve: ${a}`
  }
  const title = (ownTitle ?? suggest()).slice(0, 200)

  const missing: string[] = []
  if (!main) missing.push(text.main.toLowerCase())
  if (text.other && !other) missing.push(text.other.toLowerCase())
  if (wantsDistance && !distanceM)
    missing.push(tx('jarak (paling jauh 100 km)', 'distance (at most 100 km)'))
  if (!title.trim()) missing.push(tx('judul', 'title'))
  const twice =
    !!text.stats &&
    stats.some((s, i) => stats.findIndex((o) => o.field === s.field && o.op === s.op) !== i)
  const newStat = stats.length < MAX_STATS ? nextStat(stats, numbers) : undefined

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || twice || missing.length > 0) return
    setBusy(true)
    setError(null)
    try {
      const settings: AnalysisTool = toSettings({
        tool,
        main,
        other,
        distanceM: wantsDistance ? distanceM : null,
        merge: dissolve,
        field,
        stats
      })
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
    <div className="gh-alert err" role="alert" ref={takeFocus} tabIndex={-1}>
      {error}
    </div>
  )

  if (done)
    return (
      <div key="done" className="an-state" ref={takeFocus} tabIndex={-1}>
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

  if (busy)
    return (
      <div key="busy" className="an-state" ref={takeFocus} tabIndex={-1}>
        <Loading label={tx('Analisis sedang diproses…', 'The analysis is running…')} />
        <p>
          {tx('Sedang membuat dataset', 'Making the dataset')} <strong>{title.trim()}</strong>
        </p>
        <p className="gh-muted small">
          {tx(
            'Anda boleh menutup ini. Kalau berhasil, hasilnya muncul di Katalog.',
            'You can close this. If it succeeds, the result will be in the Catalogue.'
          )}
        </p>
        <div className="fm-dialog-foot">
          <button type="button" className="gh-btn ghost" onClick={onClose}>
            {tx('Tutup', 'Close')}
          </button>
        </div>
      </div>
    )

  const option = (d: PortalAsset) => {
    const family = familyOf(d)
    return (
      <option key={d.id} value={d.id}>
        {d.title}
        {family && ` (${familyLabel(family).toLowerCase()})`}
      </option>
    )
  }
  const options = (from: PortalAsset[]) => {
    const here = from.filter((d) => onMap.includes(d.id))
    if (!here.length) return from.map(option)
    const others = from.filter((d) => !onMap.includes(d.id))
    return (
      <>
        <optgroup label={tx('Di peta ini', 'On this map')}>{here.map(option)}</optgroup>
        {others.length > 0 && (
          <optgroup label={tx('Dataset lain', 'Other datasets')}>{others.map(option)}</optgroup>
        )}
      </>
    )
  }
  const pick = (label: string, value: string, set: (v: string) => void, from: PortalAsset[]) => (
    <label>
      <span>{label} *</span>
      <select value={value} disabled={!datasets} onChange={(e) => set(e.target.value)}>
        <option value="">
          {datasets ? tx('Pilih dataset', 'Choose a dataset') : tx('Memuat…', 'Loading…')}
        </option>
        {options(from)}
      </select>
    </label>
  )

  return (
    <form className="ds-form" onSubmit={(e) => void submit(e)} noValidate>
      <fieldset className="ds-form">
        <fieldset>
          <legend>{tx('Alat', 'Tool')}</legend>
          <div className="ds-options">
            {TOOLS.map((id) => (
              <label key={id} className="ds-radio">
                <input
                  type="radio"
                  name="analysis-tool"
                  checked={tool === id}
                  onChange={() => setTool(id)}
                />
                <span>
                  <strong>{toolText(id).name}</strong>
                  <br />
                  <span className="gh-muted small">{toolText(id).hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {pick(text.main, main, (v) => (setMain(v), setStats([]), setField('')), all)}
        {text.other && pick(text.other, other, setOther, text.polygons ? polygons : all)}

        {tool === 'join' && (
          <label>
            <span>{tx('Cocokkan dengan', 'Match with')}</span>
            <select
              value={nearest ? 'nearest' : 'meets'}
              onChange={(e) => setNearest(e.target.value === 'nearest')}
            >
              <option value="meets">{tx('Fitur yang berpotongan', 'The feature it meets')}</option>
              <option value="nearest">
                {tx('Fitur terdekat dalam jarak tertentu', 'The nearest within a distance')}
              </option>
            </select>
          </label>
        )}
        {wantsDistance && (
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
        )}
        {tool === 'buffer' && (
          <label className="ds-check">
            <span>
              {tx('Gabungkan area yang bertumpukan', 'Merge areas that overlap')}
              <br />
              <span className="gh-muted small">
                {tx(
                  'Atribut tetap terisi kalau nilainya sama di semua fitur yang digabung. Jumlah fiturnya ikut dicatat.',
                  'An attribute stays filled in when all merged features have the same value. Their number is recorded too.'
                )}
              </span>
            </span>
            <input
              type="checkbox"
              checked={dissolve}
              onChange={(e) => setDissolve(e.target.checked)}
            />
          </label>
        )}
        {tool === 'dissolve' && fields.length > 0 && (
          <label>
            <span>{tx('Berdasarkan kolom', 'By field')}</span>
            <select value={field} onChange={(e) => setField(e.target.value)}>
              <option value="">{tx('Semua menjadi satu fitur', 'All into one feature')}</option>
              {fields.map((f) => (
                <option key={f.name} value={f.name}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        )}

        {text.stats && numbers.length > 0 && (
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
                    {STAT_OPS.map((op) => (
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
            {newStat && (
              <button
                type="button"
                className="gh-btn ghost small"
                style={{ justifySelf: 'start' }}
                onClick={() => setStats([...stats, newStat])}
              >
                <Plus size={14} strokeWidth={1.75} /> {tx('Tambah statistik', 'Add a statistic')}
              </button>
            )}
          </fieldset>
        )}
        {tool === 'summarize' && (
          <p className="gh-muted small">
            {tx(
              'Fitur yang melewati beberapa area dihitung di setiap area itu; panjang dan luasnya hanya bagian yang ada di dalam.',
              'A feature that crosses several areas counts in each of them; of its length and area only the part inside.'
            )}
          </p>
        )}
        {tool === 'join' && (
          <p className="gh-muted small">
            {nearest
              ? tx(
                  'Fitur tanpa pasangan tetap ada, tanpa atribut tambahan. Jaraknya ikut dicatat.',
                  'Features without a match stay, without extra attributes. The distance is recorded.'
                )
              : tx(
                  'Kalau ada beberapa yang cocok, dipakai yang bagiannya paling besar. Fitur tanpa pasangan tetap ada.',
                  'Of several matches the one with the largest part counts. Features without a match stay.'
                )}
          </p>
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
        {missing.length > 0
          ? tx('Lengkapi: {list}', 'Still needed: {list}', { list: missing.join(', ') })
          : twice
            ? tx(
                'Ada statistik yang sama. Ubah atau hapus salah satunya.',
                'Two statistics are the same. Change or remove one.'
              )
            : tx(
                'Hasilnya dataset baru yang tidak ikut berubah dengan sumbernya.',
                'The result is a new dataset that does not follow changes of its sources.'
              )}
      </p>
      {alert}
      <div className="fm-dialog-foot">
        <button type="button" className="gh-btn ghost" onClick={onClose}>
          {tx('Batal', 'Cancel')}
        </button>
        <button type="submit" className="gh-btn" disabled={twice || missing.length > 0}>
          {tx('Jalankan', 'Run')}
        </button>
      </div>
    </form>
  )
}
