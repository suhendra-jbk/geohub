import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  fetchAsset,
  isImported,
  isLiveDataset,
  isTable,
  listRelations,
  searchAssets,
  type AssetRelation,
  type SchemaField
} from '../../services/api'
import { createForm } from '../../services/api/forms'
import type { PortalAsset } from '../../types/portal'
import { fromDataset, kindLabel, type Target } from '../../forms/draft'
import type { Definition } from '../../forms/model'
import { formTemplates } from '../../forms/templates'
import { basicsStep, useAssetBasics } from '../../components/catalogue/AssetBasics'
import { CreatePage, Facts, StepForm, useCancel } from '../../components/catalogue/StepForm'
import { errMsg } from '../../components/asset/AssetPanels'
import { tx } from '../../i18n'
import '../../styles/form-builder.css'

export const targetOf = (a: PortalAsset): Target => ({
  title: a.title,
  fields: (a.config?.schema as SchemaField[] | undefined) ?? [],
  geometry: isTable(a) ? null : String(a.config?.geometry_type ?? 'Point'),
  extent: a.extent
})

/** Why no form can be made for a dataset, or null. A list does not tell the permission. */
const refused = (a: PortalAsset): string | null =>
  isLiveDataset(a)
    ? tx('dibaca langsung dari sumber data', 'read live from a data source')
    : isImported(a)
      ? tx('hasil impor, hanya-baca', 'imported, read-only')
      : a.permission && a.permission !== 'edit' && a.permission !== 'manage'
        ? tx('Anda tidak punya izin edit', 'you have no edit permission')
        : null

async function allDatasets(): Promise<PortalAsset[]> {
  const found: PortalAsset[] = []
  for (;;) {
    const { items, total } = await searchAssets({
      type: 'dataset',
      limit: 200,
      offset: found.length,
      sort: 'title'
    })
    found.push(...items)
    if (!items.length || found.length >= total) return found
  }
}

/** Catalogue → Create → Form: from nothing, a template or a dataset. */
export function AddFormPage() {
  const navigate = useNavigate()
  const cancel = useCancel()
  const [params] = useSearchParams()
  const basics = useAssetBasics()
  const templates = useMemo(formTemplates, [])
  const [start, setStart] = useState(params.get('dataset') ? 'dataset' : 'blank')
  const [datasets, setDatasets] = useState<PortalAsset[] | null>(null)
  const [chosen, setChosen] = useState(params.get('dataset') ?? '')
  const [tables, setTables] = useState<AssetRelation[]>([])
  /** The chosen dataset or one of its tables. */
  const [forId, setForId] = useState('')
  const [target, setTarget] = useState<PortalAsset | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (start !== 'dataset' || datasets) return
    allDatasets()
      .then(setDatasets)
      .catch((e) => setErr(errMsg(e)))
  }, [start, datasets])
  useEffect(() => {
    let alive = true
    setTables([])
    setForId(chosen)
    if (chosen)
      listRelations(chosen)
        .then((r) => alive && setTables(r.filter((x) => x.role === 'parent')))
        .catch((e) => alive && setErr(errMsg(e)))
    return () => {
      alive = false
    }
  }, [chosen])
  useEffect(() => {
    let alive = true
    setTarget(null)
    if (forId)
      fetchAsset(forId)
        .then((a) => alive && setTarget(a))
        .catch((e) => alive && setErr(errMsg(e)))
    return () => {
      alive = false
    }
  }, [forId])

  const why = target && refused(target)
  const template = templates.find((t) => t.id === start)
  const definition = useMemo<Definition>(
    () =>
      start === 'dataset'
        ? target
          ? fromDataset(targetOf(target))
          : { questions: [] }
        : (template?.build() ?? { questions: [] }),
    [start, target, template]
  )
  // A table reached from its parent: its key says whether a record may stand alone.
  const relation = tables.find((r) => r.other.id === forId)
  const strictKey =
    relation &&
    targetOf(target ?? ({} as PortalAsset)).fields.some(
      (f) => f.name === relation.child_key && f.nullable === false
    )

  const save = async () => {
    setErr(null)
    setSaving(true)
    try {
      const f = await createForm({
        title: basics.title.trim(),
        description: basics.description.trim(),
        folder: basics.folder || undefined,
        dataset_id: start === 'dataset' ? forId : undefined,
        questions: definition.questions
      })
      navigate(`/apps/form-builder/${f.id}`, { replace: true })
    } catch (e) {
      setErr(errMsg(e))
      setSaving(false)
    }
  }

  const option = (id: string, name: string, description: string) => (
    <label key={id} className={`fm-start ${start === id ? 'on' : ''}`}>
      <input type="radio" name="start" checked={start === id} onChange={() => setStart(id)} />
      <span>
        <strong>{name}</strong>
        <span>{description}</span>
      </span>
    </label>
  )

  return (
    <CreatePage
      title={tx('Formulir baru', 'New form')}
      subtitle={tx(
        'Tentukan apa yang ditanyakan ke petugas di GeoHub Field.',
        'Decide what officers are asked in GeoHub Field.'
      )}
      error={err}
    >
      <StepForm
        busy={saving}
        submitLabel={tx('Buat formulir', 'Create form')}
        busyLabel={tx('Membuat…', 'Creating…')}
        onSubmit={() => void save()}
        onCancel={cancel}
        steps={[
          {
            id: 'start',
            title: tx('Mulai dari', 'Start from'),
            missing:
              start === 'dataset' && (!target || why) ? [tx('dataset', 'dataset')] : undefined,
            body: (
              <>
                <div className="fm-starts">
                  {option(
                    'blank',
                    tx('Kosong', 'Blank'),
                    tx('Susun sendiri semua pertanyaannya.', 'Write all the questions yourself.')
                  )}
                  {option(
                    'dataset',
                    tx('Dataset yang sudah ada', 'An existing dataset'),
                    tx(
                      'Pertanyaan dibuat dari kolomnya, dan jawabannya masuk ke dataset itu.',
                      'Questions are made from its fields, and the answers go to that dataset.'
                    )
                  )}
                  {start === 'dataset' && (
                    <div className="ds-form">
                      <label>
                        <span>Dataset *</span>
                        <select value={chosen} onChange={(e) => setChosen(e.target.value)}>
                          <option value="">
                            {datasets
                              ? tx('— pilih dataset —', '— choose a dataset —')
                              : tx('Memuat…', 'Loading…')}
                          </option>
                          {datasets?.map((a) => {
                            const no = refused(a)
                            return (
                              // A dataset that cannot be used itself can still have tables that can.
                              <option key={a.id} value={a.id} disabled={!!no && isTable(a)}>
                                {no ? `${a.title} (${no})` : a.title}
                              </option>
                            )
                          })}
                        </select>
                      </label>
                      {tables.length > 0 && (
                        <label>
                          <span>{tx('Yang diisi', 'What is filled in')}</span>
                          <select value={forId} onChange={(e) => setForId(e.target.value)}>
                            <option value={chosen}>
                              {tx('Dataset utama', 'The main dataset')}
                            </option>
                            {tables.map((r) => (
                              <option key={r.id} value={r.other.id}>
                                {tx('Tabel terkait: {n}', 'Related table: {n}', { n: r.name })}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      {why && (
                        <div className="gh-alert err">
                          {tx('Tidak bisa dipakai: {w}.', 'Cannot be used: {w}.', { w: why })}
                        </div>
                      )}
                      {relation && !why && (
                        <p className="gh-muted small">
                          {strictKey
                            ? tx(
                                'Formulir ini diisi lewat fitur induknya, karena tabelnya mewajibkan induk.',
                                'This form is filled in through the parent feature, because the table requires one.'
                              )
                            : tx(
                                'Formulir ini diisi lewat fitur induknya, atau berdiri sendiri tanpa induk.',
                                'This form is filled in through the parent feature, or on its own without one.'
                              )}
                        </p>
                      )}
                    </div>
                  )}
                  <h3 className="fm-panel-title">
                    {tx('Atau dari templat', 'Or from a template')}
                  </h3>
                  {templates.map((t) => option(t.id, t.name, t.description))}
                </div>
              </>
            ),
            review: (
              <Facts
                rows={[
                  [
                    tx('Mulai dari', 'Start from'),
                    start === 'dataset' ? target?.title : (template?.name ?? tx('Kosong', 'Blank'))
                  ],
                  [
                    tx('Pertanyaan', 'Questions'),
                    definition.questions.length
                      ? definition.questions
                          .map((q) => `${q.label} (${kindLabel(q.type).toLowerCase()})`)
                          .join(', ')
                      : tx(
                          'Belum ada; ditambah di Form Builder',
                          'None yet; add them in the Form Builder'
                        )
                  ],
                  [
                    'Dataset',
                    start !== 'dataset' &&
                      tx('Dibuat saat formulir terbit', 'Created when the form is published')
                  ]
                ]}
              />
            )
          },
          basicsStep(basics, 'form', {
            titleLabel: tx('Nama formulir', 'Form name'),
            placeholder: tx('mis. Inspeksi hidran', 'e.g. Hydrant inspection'),
            noAccess: true
          })
        ]}
      />
    </CreatePage>
  )
}
