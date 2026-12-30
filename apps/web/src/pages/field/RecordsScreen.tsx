// A collection without a map: fill in a form, and look up or change what is there.
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ChevronRight, Plus, Search, UploadCloud } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { db, type CachedFeature, type DatasetMeta, type DeploymentMeta } from '../../field/db'
import { dropForm, savedForms, type Draft, type SavedForm } from '../../field/forms'
import { filledIn, shortId } from '../../field/records'
import { syncAll } from '../../field/sync'
import { confirmDialog } from '../../components/dialogs'
import { Pager, usePages } from '../../components/ui'
import { Loading } from '../../components/ui/Loading'
import { tx } from '../../i18n'
import { announceSaved } from './announce'
import { draftOf } from './FeatureForm'
import { fmtTime } from './MapsTab'
import { RecordForm } from './RecordForm'
import { FormPlace } from './useSavedForm'

interface Local {
  meta: DatasetMeta
  /** Newest first. */
  rows: CachedFeature[]
}
/** With its own copy of the dataset: a sync may take it away while someone is typing. */
interface Open extends Local {
  n: number
  draft: Draft
  resumed?: SavedForm
  /** The unsaved form of a related record to continue with. */
  child?: SavedForm
}

const collectedAt = (r: CachedFeature) => String(r.feature.properties?._collected_at ?? '')
const NO_ROWS: CachedFeature[] = []
const BLANK: Draft = { id: null, geometry: null, props: {} }
/** Its key may not stay empty, and only the form of the parent knows it. */
const keyNeeded = (m: DatasetMeta) => m.schema.some((f) => f.relation && f.nullable === false)
const canAdd = (m: DatasetMeta) => m.canWrite && !keyNeeded(m)

export function RecordsScreen({
  deployment: d,
  unsent,
  issues,
  onChanged,
  onMessage
}: {
  deployment: DeploymentMeta
  /** Edits and attachments of this collection waiting to be sent. */
  unsent: number
  issues: number
  onChanged: () => void
  onMessage: (text: string, done?: boolean) => void
}) {
  const [local, setLocal] = useState<Record<string, Local> | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [find, setFind] = useState('')
  const [open, setOpen] = useState<Open | null>(null)
  /** Null until they are read. */
  const [unsaved, setUnsaved] = useState<SavedForm[] | null>(null)
  const forms = useRef(0)

  const reload = useCallback(async () => {
    const next: Record<string, Local> = {}
    for (const id of Object.keys(d.datasets)) {
      const meta = await db.get<DatasetMeta>('datasets', id)
      if (!meta) continue
      const rows = await db.byIndex<CachedFeature>('features', 'assetId', id)
      rows.sort((a, b) => collectedAt(b).localeCompare(collectedAt(a)))
      const canWrite = meta.canWrite && !meta.imported && d.status !== 'unavailable'
      next[id] = { meta: { ...meta, canWrite }, rows }
    }
    setLocal(next)
  }, [d])
  useEffect(() => void reload(), [reload])
  const loadForms = useCallback(
    () =>
      savedForms(d.id)
        .then(setUnsaved)
        .catch(() => setUnsaved((f) => f ?? [])),
    [d.id]
  )
  useEffect(() => {
    if (!open) void loadForms()
  }, [open, loadForms])

  const ids = Object.keys(d.datasets)
  const id = chosen && ids.includes(chosen) ? chosen : ids[0]
  const here = local?.[id]
  const rows = here?.rows ?? NO_ROWS
  const query = useDeferredValue(find.trim().toLowerCase())
  const found = useMemo(
    () =>
      query
        ? rows.filter((r) =>
            filledIn(r.feature.properties ?? {}, here?.meta.schema).some((v) =>
              v.toLowerCase().includes(query)
            )
          )
        : rows,
    [rows, here?.meta.schema, query]
  )
  const pages = usePages(found, `${id}:${query}`)
  const nameOf = (x: string) => d.forms?.[x]?.title ?? local?.[x]?.meta.title ?? shortId(x)

  const openForm = (of: Local, draft: Draft, more: Pick<Open, 'resumed' | 'child'> = {}) =>
    setOpen({ ...of, n: ++forms.current, draft, ...more })

  // Opened for one record (`?feature=<dataset>:<id>`, from the list of unsent changes).
  const [params, setParams] = useSearchParams()
  const wanted = params.get('feature')
  useEffect(() => {
    if (!wanted || !local) return
    setParams({}, { replace: true })
    const [dataset, fid] = wanted.split(':')
    const row = local[dataset]?.rows.find((r) => r.id === fid)
    if (!row) return
    setChosen(dataset)
    openForm(local[dataset], draftOf(row))
  }, [wanted, local, setParams])

  // Opened to fill in its only form (`?fill=1`, from the list of collections).
  const fill = params.has('fill')
  useEffect(() => {
    if (!fill || !local || !unsaved) return
    setParams({}, { replace: true })
    const of = local[ids[0]]
    // A form that was not saved comes first: it is offered above the list.
    if (of && !unsaved.length && d.datasets[ids[0]] === 'ready' && canAdd(of.meta))
      openForm(of, BLANK)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fill, local, unsaved])

  const waiting = local ? unsaved?.[0] : undefined
  const resume = (f: SavedForm) => {
    const of = local?.[f.layerId]
    const parent = f.relation && of?.rows.find((r) => r.id === f.relation!.parentId)
    if (!of || (f.relation && !parent))
      return onMessage(
        tx(
          'Data untuk isian ini tidak ada lagi di koleksi.',
          'The data of this form is no longer in the collection.'
        )
      )
    setChosen(f.layerId)
    if (parent) openForm(of, draftOf(parent), { child: f })
    else openForm(of, f.draft, { resumed: f })
  }
  const discard = async (f: SavedForm) => {
    const ok = await confirmDialog({
      title: tx('Buang isian ini?', 'Discard this form?'),
      message: tx('Yang Anda isi belum disimpan.', 'What you entered is not saved.'),
      confirmLabel: tx('Buang', 'Discard'),
      danger: true
    })
    if (!ok) return
    await dropForm(f.key)
    await loadForms()
  }
  const saved = async (record: string | null) => {
    setOpen(null)
    await reload()
    onChanged()
    const sync = syncAll()
    if (record) announceSaved(record, sync, onMessage)
    else onMessage(tx('Catatan dihapus.', 'Record deleted.'), true)
  }

  const place = useMemo(
    () =>
      open && {
        deploymentId: d.id,
        layerId: open.meta.id,
        forms: d.forms,
        open: open.child
      },
    [d.id, d.forms, open]
  )
  if (!local) return <Loading />
  const state = d.datasets[id]
  const needsParent = !!here && keyNeeded(here.meta)

  return (
    <section className="field-list">
      {d.status === 'unavailable' && (
        <div className="field-note">
          {tx(
            'Koleksi ini tidak tersedia lagi untuk Anda. Data di perangkat hanya bisa dilihat.',
            'This collection is no longer available to you. The data on this device is read-only.'
          )}
        </div>
      )}
      {waiting && (
        <div className="field-resume">
          <span>
            <strong>{tx('Isian belum disimpan', 'Unsaved form')}</strong>
            <small>
              {waiting.title} · {fmtTime(waiting.at)}
              {unsaved!.length > 1 &&
                ` · ${tx('{n} lainnya', '{n} more', { n: unsaved!.length - 1 })}`}
            </small>
          </span>
          <button className="field-btn ghost" onClick={() => void discard(waiting)}>
            {tx('Buang', 'Discard')}
          </button>
          <button className="field-btn" onClick={() => resume(waiting)}>
            {tx('Lanjutkan', 'Continue')}
          </button>
        </div>
      )}
      {unsent > 0 && (
        <Link to={`/field?view=unsent&map=${d.id}`} className="field-card-unsent">
          <UploadCloud size={16} strokeWidth={1.75} />
          <span className="grow">
            {tx('{n} perubahan belum terkirim', '{n} changes not sent', { n: unsent })}
          </span>
          <ChevronRight size={16} strokeWidth={1.75} />
        </Link>
      )}
      {issues > 0 && (
        <Link to="/field?view=issues" className="field-card-unsent warn">
          <AlertTriangle size={16} strokeWidth={1.75} />
          <span className="grow">
            {tx('{n} perubahan perlu diperiksa', '{n} changes need a look', { n: issues })}
          </span>
          <ChevronRight size={16} strokeWidth={1.75} />
        </Link>
      )}
      {ids.length > 1 && (
        <label className="field-which">
          <span>{tx('Formulir', 'Form')}</span>
          <select
            value={id}
            onChange={(e) => {
              setChosen(e.target.value)
              setFind('')
            }}
          >
            {ids.map((x) => (
              <option key={x} value={x}>
                {nameOf(x)}
              </option>
            ))}
          </select>
        </label>
      )}
      {here && canAdd(here.meta) && (
        <button className="field-btn field-fill" onClick={() => openForm(here, BLANK)}>
          <Plus size={18} strokeWidth={1.75} /> {tx('Isi {t}', 'Fill in {t}', { t: nameOf(id) })}
        </button>
      )}
      {here?.meta.canWrite && needsParent && (
        <p className="muted">
          {tx(
            'Catatan ini ditambahkan dari data induknya. Buka induknya lebih dulu.',
            'These records are added from their parent. Open the parent first.'
          )}
        </p>
      )}
      {!here || state !== 'ready' ? (
        <p className="muted">
          {state === 'no-access'
            ? tx(
                'Anda tidak punya akses ke data ini. Hubungi pengelolanya.',
                'You have no access to this data. Contact its manager.'
              )
            : state === 'too-large'
              ? tx('Data ini terlalu besar untuk offline.', 'This data is too large for offline.')
              : tx('Data ini belum selesai diunduh.', 'This data is not fully downloaded yet.')}
        </p>
      ) : (
        <>
          {!here.meta.canWrite && d.status !== 'unavailable' && (
            <p className="muted">
              {tx('Anda hanya bisa melihat data ini.', 'You can only view this data.')}
            </p>
          )}
          <h3>
            {tx('Catatan', 'Records')} ({rows.length})
          </h3>
          {rows.length > 5 && (
            <label className="field-search">
              <Search size={18} strokeWidth={1.75} />
              <input
                type="search"
                value={find}
                placeholder={tx('Cari catatan', 'Find a record')}
                aria-label={tx('Cari catatan', 'Find a record')}
                onChange={(e) => setFind(e.target.value)}
              />
            </label>
          )}
          {!found.length && (
            <p className="muted" role="status">
              {query
                ? tx('Tidak ada yang cocok.', 'Nothing matches.')
                : tx('Belum ada catatan.', 'No records yet.')}
            </p>
          )}
          {pages.shown.map((r) => {
            const [name, ...more] = filledIn(r.feature.properties ?? {}, here.meta.schema)
            const at = collectedAt(r)
            return (
              <div key={r.id} className="field-card">
                <button className="field-card-open" onClick={() => openForm(here, draftOf(r))}>
                  <span className="grow">
                    <strong>{name ?? shortId(r.id)}</strong>
                    <span className="field-state wrap">
                      {[...more.slice(0, 2), ...(at ? [fmtTime(at)] : [])].join(' · ')}
                    </span>
                  </span>
                  {r.dirty && (
                    <span className="ui-badge warning">{tx('belum terkirim', 'not sent')}</span>
                  )}
                  <ChevronRight size={18} strokeWidth={1.75} className="muted" />
                </button>
              </div>
            )
          })}
          <Pager {...pages.pager} />
        </>
      )}
      {open && (
        <div className="field-collect field-paper">
          <FormPlace.Provider value={place}>
            <RecordForm
              key={open.n}
              dataset={open.meta}
              features={open.rows}
              form={d.forms?.[open.meta.id]}
              draft={open.draft}
              resumed={open.resumed}
              onClose={() => setOpen(null)}
              onSaved={(x) => void saved(x)}
            />
          </FormPlace.Provider>
        </div>
      )}
    </section>
  )
}
