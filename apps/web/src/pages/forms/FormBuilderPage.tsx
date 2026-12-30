// Form Builder, laid out like the App Builder: the types of questions at the left, the form on a phone in the
// middle, and the properties of what is selected at the right.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  MousePointer2,
  Play,
  Plus,
  Redo2,
  Save,
  Send,
  Settings2,
  Smartphone,
  Undo2
} from 'lucide-react'
import { ApiError, fetchAsset } from '../../services/api'
import { fetchForm, publishForm, saveFormDraft, type FormInfo } from '../../services/api/forms'
import { can, type PortalAsset } from '../../types/portal'
import { useAuth } from '../../auth'
import { copyOf, insertAfter, moveTo, newQuestion, problems as problemsOf } from '../../forms/draft'
import type { Definition, Kind } from '../../forms/model'
import { useHistory } from '../../lib/useHistory'
import { useMedia } from '../../lib/useMedia'
import { confirmDialog } from '../../components/dialogs'
import { errMsg } from '../../components/asset/AssetPanels'
import { SendToFieldDialog } from '../../components/asset/SendToFieldDialog'
import { Modal } from '../../components/ui/Modal'
import { Loading } from '../../components/ui/Loading'
import { ThemeCycleButton } from '../../theme'
import { tx } from '../../i18n'
import { targetOf } from './AddFormPage'
import { FormPreview } from './FormPreview'
import { PublishDialog } from './PublishDialog'
import { FormDesigner } from './FormDesigner'
import { FormSettings } from './FormSettings'
import { QuestionPalette } from './QuestionPalette'
import { QuestionPanel } from './QuestionPanel'
import '../../styles/appbuilder.css'
import '../../components/datasource/datasource.css'
import '../../styles/create.css'
import '../../styles/form-builder.css'

export function FormBuilderPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [asset, setAsset] = useState<PortalAsset | null>(null)
  const [form, setForm] = useState<FormInfo | null>(null)
  /** The dataset; null when there is none yet or it cannot be seen. */
  const [dataset, setDataset] = useState<PortalAsset | null>(null)
  const [error, setError] = useState<string | null>(null)
  const h = useHistory<Definition>(null)
  const [saved, setSaved] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [preview, setPreview] = useState(false)
  // Side by side on a wide screen; on a narrow one they lie over the form, one at a time.
  const narrow = useMedia('(max-width: 1100px)')
  const [panels, setPanels] = useState({ left: !narrow, right: !narrow })
  useEffect(() => setPanels({ left: !narrow, right: !narrow }), [narrow])
  const show = (side: 'left' | 'right', on: boolean) =>
    setPanels((p) => ({ ...(on && narrow ? { left: false, right: false } : p), [side]: on }))
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [publishing, setPublishing] = useState(false)
  /** `offer`: just published for the first time, so no officer has it yet. */
  const [sending, setSending] = useState<'offer' | 'send' | null>(null)
  const { user } = useAuth()
  const [toast, setToast] = useState<string | null>(null)
  /** Keys for the selected question; needs what is on screen, so it is set below. */
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {})
  const reset = useRef(h.reset)

  const say = (text: string) => {
    setToast(text)
    setTimeout(() => setToast(null), 2600)
  }
  /** Shows a form as the server has it. */
  const take = useCallback(async (f: FormInfo) => {
    const d = f.dataset_state === 'ok' && f.dataset_id ? await fetchAsset(f.dataset_id) : null
    const draft = f.draft ?? { questions: [] }
    setDataset(d)
    setForm(f)
    reset.current(draft)
    setSaved(JSON.stringify(draft))
    setStale(false)
    setFailed(null)
  }, [])
  const load = useCallback(async () => {
    try {
      const a = await fetchAsset(id)
      if (a.type !== 'form')
        throw new Error(tx('Aset ini bukan formulir.', 'This asset is not a form.'))
      if (a.permission !== 'edit' && a.permission !== 'manage')
        throw new Error(
          tx(
            'Anda tidak punya izin mengedit formulir ini.',
            'You do not have permission to edit this form.'
          )
        )
      setAsset(a)
      await take(await fetchForm(id))
    } catch (e) {
      setError(errMsg(e))
    }
  }, [id, take])
  useEffect(() => void load(), [load])

  const d = h.now
  const dirty = !!d && JSON.stringify(d) !== saved

  /** Gives the revision that holds what is on screen, or null when it was refused. */
  const save = useCallback(async (): Promise<number | null> => {
    if (!d || !form?.revision) return null
    if (!dirty) return form.revision
    setBusy(true)
    setFailed(null)
    try {
      const { revision } = await saveFormDraft(id, form.revision, d.questions)
      setForm({ ...form, revision, changed: true })
      setSaved(JSON.stringify(d))
      return revision
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setStale(true)
      else setFailed(errMsg(e))
      return null
    } finally {
      setBusy(false)
    }
  }, [d, dirty, form, id])
  const saveNow = useCallback(
    async () => void ((await save()) !== null && say(tx('Tersimpan', 'Saved'))),
    [save]
  )

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (publishing || sending) return
      if (!(e.ctrlKey || e.metaKey)) return onKey.current(e)
      const k = e.key.toLowerCase()
      if (k === 's') {
        e.preventDefault()
        void saveNow()
      } else if (!/input|textarea|select/i.test((e.target as HTMLElement).tagName ?? '')) {
        if (k !== 'z' && k !== 'y') return onKey.current(e)
        e.preventDefault()
        if (k === 'y' || e.shiftKey) h.redo()
        else h.undo()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [saveNow, h, publishing, sending])

  if (error)
    return (
      <div className="app-loading">
        <div className="panel" style={{ maxWidth: 460 }}>
          <div className="panel-head">
            {tx('Tidak dapat membuka Form Builder', 'Cannot open the Form Builder')}
          </div>
          <p className="gh-muted">{error}</p>
          <Link className="gh-btn ghost" to="/catalogue">
            {tx('Kembali ke Katalog', 'Back to Catalogue')}
          </Link>
        </div>
      </div>
    )
  if (!asset || !form || !d)
    return <Loading size="page" label={tx('Memuat formulir…', 'Loading form…')} />

  const target = dataset && targetOf(dataset)
  const mayCreate = can(user, 'content:create') // a collection is an asset of its own
  const sendable = !!form.published && form.dataset_state === 'ok' && mayCreate
  const before = form.published?.definition ?? null
  const problems = problemsOf(d, target, before)
  const blocked = form.dataset_state === 'deleted' || form.dataset_state === 'no_access'
  const question = d.questions.find((q) => q.id === selected) ?? null
  const removable = (q: Definition['questions'][number]) =>
    q.type !== 'location' || !target?.geometry

  /** At a place in the form, or after the selected question. */
  const add = (kind: Kind, index?: number) => {
    const q = newQuestion(kind, d, target)
    h.set((x) =>
      index === undefined
        ? insertAfter(x, selected, q)
        : { questions: [...x.questions.slice(0, index), q, ...x.questions.slice(index)] }
    )
    setSelected(q.id)
    show('right', true)
    setTimeout(() => {
      document.getElementById(`fm-item-${q.id}`)?.scrollIntoView({ block: 'nearest' })
      const label = document.querySelector<HTMLInputElement>('.fm-properties input')
      label?.focus()
      label?.select()
    })
  }
  const remove = (qid: string) => {
    const i = d.questions.findIndex((q) => q.id === qid)
    if (i < 0 || !removable(d.questions[i])) return
    h.set((x) => ({ questions: x.questions.filter((q) => q.id !== qid) }))
    setSelected(null)
    say(
      tx('Pertanyaan dihapus. Ctrl+Z mengembalikannya.', 'Question removed. Ctrl+Z brings it back.')
    )
  }
  const copy = (qid: string) => {
    const q = copyOf(d, qid, target)
    if (!q) return
    h.set((x) => insertAfter(x, qid, q))
    setSelected(q.id)
  }
  const move = (qid: string, index: number) => h.set((x) => moveTo(x, qid, index))
  onKey.current = (e) => {
    const on = e.target as HTMLElement
    if (!selected || preview || /input|textarea|select/i.test(on.tagName ?? '')) return
    if (e.key === 'Escape') setSelected(null)
    else if (e.key === 'Delete' || e.key === 'Backspace') remove(selected)
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') copy(selected)
    else return
    e.preventDefault()
  }
  const publish = async (into?: { title: string; folder?: string }) => {
    const revision = await save()
    if (revision === null) return setPublishing(false) // the reason is above the form
    try {
      const f = await publishForm(id, revision, into)
      await take(f)
      setPublishing(false)
      if (!form.published && mayCreate) return setSending('offer')
      say(tx('Versi {v} terbit', 'Version {v} published', { v: f.published?.version ?? 1 }))
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e
      setPublishing(false)
      setStale(true)
    }
  }
  const status = dirty
    ? tx('Belum disimpan', 'Unsaved')
    : !form.published
      ? tx('Draf', 'Draft')
      : form.changed
        ? tx('Versi {v} terbit, ada perubahan', 'Version {v} published, with changes', {
            v: form.published.version
          })
        : tx('Versi {v} terbit', 'Version {v} published', { v: form.published.version })
  const leave = async () => {
    if (
      dirty &&
      !(await confirmDialog({
        title: tx('Tinggalkan editor?', 'Leave the editor?'),
        message: tx('Ada perubahan yang belum disimpan.', 'You have unsaved changes.'),
        confirmLabel: tx('Tinggalkan', 'Leave'),
        danger: true
      }))
    )
      return
    navigate(`/catalogue/item/${id}`)
  }

  return (
    <div className="ab-editor-shell fm-shell">
      <header className="ab-topbar fm-topbar">
        <div>
          <button
            className="ui-icon-btn"
            title={tx('Kembali ke halaman formulir', 'Back to the page of the form')}
            aria-label={tx('Kembali ke halaman formulir', 'Back to the page of the form')}
            onClick={() => void leave()}
          >
            <ArrowLeft size={17} strokeWidth={1.75} />
          </button>
          <h1>{asset.title}</h1>
          <span className={`ab-saved${dirty || form.changed ? ' dirty' : ''}`} role="status">
            {status}
          </span>
        </div>
        <div className="ab-topbar-mid">
          <div className="ab-seg" role="group" aria-label={tx('Mode', 'Mode')}>
            <button
              className={!preview ? 'active' : ''}
              aria-pressed={!preview}
              onClick={() => setPreview(false)}
            >
              <MousePointer2 size={14} strokeWidth={1.75} /> {tx('Desain', 'Design')}
            </button>
            <button
              className={preview ? 'active' : ''}
              aria-pressed={preview}
              onClick={() => setPreview(true)}
              title={tx(
                'Coba isi formulirnya, tanpa menyimpan',
                'Fill in the form, without saving'
              )}
            >
              <Play size={14} strokeWidth={1.75} /> {tx('Pratinjau', 'Preview')}
            </button>
          </div>
        </div>
        <div className="ab-topbar-end">
          <button
            className="ui-icon-btn"
            title={tx('Urungkan (Ctrl+Z)', 'Undo (Ctrl+Z)')}
            aria-label={tx('Urungkan', 'Undo')}
            disabled={!h.canUndo}
            onClick={h.undo}
          >
            <Undo2 size={16} strokeWidth={1.75} />
          </button>
          <button
            className="ui-icon-btn"
            title={tx('Ulangi (Ctrl+Y)', 'Redo (Ctrl+Y)')}
            aria-label={tx('Ulangi', 'Redo')}
            disabled={!h.canRedo}
            onClick={h.redo}
          >
            <Redo2 size={16} strokeWidth={1.75} />
          </button>
          <ThemeCycleButton />
          <button
            className="gh-btn ghost small"
            disabled={busy || !dirty || stale}
            onClick={() => void saveNow()}
          >
            <Save size={14} strokeWidth={1.75} /> {tx('Simpan', 'Save')}
          </button>
          <button
            className="gh-btn small"
            disabled={busy || stale || blocked || (!dirty && !form.changed)}
            onClick={() => setPublishing(true)}
          >
            <Send size={14} strokeWidth={1.75} /> {tx('Terbitkan', 'Publish')}
          </button>
        </div>
      </header>

      <div className="fm-alerts">
        {stale && (
          <div className="gh-alert err" role="alert">
            <span>
              {tx(
                'Formulir ini diubah di tempat lain, jadi perubahan Anda tidak bisa disimpan.',
                'This form was changed somewhere else, so your changes cannot be saved.'
              )}{' '}
              <button type="button" className="fm-link" onClick={() => void load()}>
                {tx('Muat versi terbaru', 'Load the latest version')}
              </button>{' '}
              {tx('(perubahan Anda di sini hilang)', '(your changes here are lost)')}
            </span>
          </div>
        )}
        {failed && (
          <div className="gh-alert err" role="alert">
            {tx('Gagal menyimpan: {m}', 'Could not save: {m}', { m: failed })}
          </div>
        )}
        {form.dataset_state === 'deleted' && (
          <div className="gh-alert err">
            {tx(
              'Dataset formulir ini sudah dihapus, jadi formulirnya tidak bisa diisi atau diterbitkan lagi.',
              'The dataset of this form was deleted, so the form can no longer be filled in or published.'
            )}
          </div>
        )}
        {form.dataset_state === 'no_access' && (
          <div className="gh-alert err">
            {tx(
              'Anda tidak punya akses ke dataset formulir ini, jadi pilihannya tidak terlihat dan formulirnya tidak bisa diterbitkan.',
              'You have no access to the dataset of this form, so its choices are not shown and it cannot be published.'
            )}
          </div>
        )}
      </div>

      <div className="ab-editor-main">
        {!preview && panels.left && (
          <QuestionPalette
            definition={d}
            target={target}
            onAdd={(kind) => add(kind)}
            onClose={() => show('left', false)}
          />
        )}
        {!preview && !panels.left && (
          <button className="ab-side-open left" onClick={() => show('left', true)}>
            <Plus size={16} strokeWidth={1.75} /> {tx('Pertanyaan', 'Questions')}
          </button>
        )}

        <main
          className="ab-stage"
          onMouseDown={(e) => e.target === e.currentTarget && setSelected(null)}
        >
          {preview ? (
            <FormPreview title={asset.title} definition={d} target={target} />
          ) : (
            <FormDesigner
              title={asset.title}
              definition={d}
              target={target}
              problems={problems}
              selected={selected}
              removable={removable}
              onSelect={setSelected}
              onMove={move}
              onCopy={copy}
              onRemove={remove}
              onAdd={add}
              onSettings={panels.right ? undefined : () => show('right', true)}
            />
          )}
        </main>

        {!preview && !panels.right && (
          <button className="ab-side-open right" onClick={() => show('right', true)}>
            <Settings2 size={16} strokeWidth={1.75} /> {tx('Properti', 'Properties')}
          </button>
        )}
        {!preview && panels.right && (
          <aside className="ab-settings" aria-label={tx('Properti', 'Properties')}>
            {question ? (
              <QuestionPanel
                key={question.id}
                question={question}
                definition={d}
                target={target}
                problems={problems.filter((p) => p.id === question.id)}
                removable={removable(question)}
                onCopy={() => copy(question.id)}
                onRemove={() => remove(question.id)}
                onChange={(next, typing) => h.set(() => next, typing ? 'merge' : 'push')}
                onClose={() => (narrow ? show('right', false) : setSelected(null))}
              />
            ) : (
              <FormSettings
                form={form}
                status={status}
                dataset={dataset}
                definition={d}
                problems={problems}
                onSelect={setSelected}
                onSend={sendable ? () => setSending('send') : undefined}
                onClose={() => show('right', false)}
              />
            )}
          </aside>
        )}
      </div>

      {publishing && (
        <PublishDialog
          title={asset.title}
          definition={d}
          target={target}
          problems={problems}
          version={(form.published?.version ?? 0) + 1}
          canManageForm={asset.permission === 'manage'}
          canManageDataset={dataset?.permission === 'manage'}
          onOpenProblem={(qid) => {
            setPublishing(false)
            setPreview(false)
            setSelected(qid)
            show('right', true)
          }}
          onPublish={publish}
          onClose={() => setPublishing(false)}
        />
      )}
      {sending === 'offer' && (
        <Modal
          title={tx('Formulir sudah terbit', 'The form is published')}
          onClose={() => setSending(null)}
        >
          <p>
            {tx(
              'Petugas baru bisa mengisinya setelah formulir ini ada di sebuah koleksi GeoHub Field.',
              'Officers can fill it in once this form is in a GeoHub Field collection.'
            )}
          </p>
          <div className="fm-dialog-foot">
            <button type="button" className="gh-btn ghost" onClick={() => setSending(null)}>
              {tx('Nanti saja', 'Later')}
            </button>
            <button type="button" className="gh-btn" onClick={() => setSending('send')}>
              <Smartphone size={15} strokeWidth={1.75} />{' '}
              {tx('Kirim ke GeoHub Field', 'Send to GeoHub Field')}
            </button>
          </div>
        </Modal>
      )}
      {sending === 'send' && form.dataset_id && (
        <SendToFieldDialog
          form={asset}
          datasetId={form.dataset_id}
          onClose={() => setSending(null)}
        />
      )}
      {toast && (
        <div className="ab-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}
