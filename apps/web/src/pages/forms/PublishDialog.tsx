import { useEffect, useState } from 'react'
import { fetchFolders, type ContentFolder } from '../../services/api'
import { changesTo, kindLabel, type Problem, type Target } from '../../forms/draft'
import type { Definition } from '../../forms/model'
import { errMsg } from '../../components/asset/AssetPanels'
import { Facts } from '../../components/catalogue/StepForm'
import { Modal } from '../../components/ui/Modal'
import { tx } from '../../i18n'

export function ProblemList({
  problems,
  definition,
  onOpen
}: {
  problems: Problem[]
  definition: Definition
  onOpen: (id: string) => void
}) {
  return (
    <ul className="fm-problems">
      {problems.map((p, i) => {
        const q = definition.questions.find((x) => x.id === p.id)
        return (
          <li key={i}>
            {q ? (
              <button type="button" onClick={() => onOpen(q.id)}>
                <strong>{q.label || tx('(tanpa label)', '(no label)')}</strong> {p.text}
              </button>
            ) : (
              p.text
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** What publishing does, before it is done. */
export function PublishDialog({
  title,
  definition,
  target,
  problems,
  version,
  canManageForm,
  canManageDataset,
  onOpenProblem,
  onPublish,
  onClose
}: {
  title: string
  definition: Definition
  target: Target | null
  problems: Problem[]
  /** The version it becomes. */
  version: number
  canManageForm: boolean
  canManageDataset: boolean
  onOpenProblem: (id: string) => void
  onPublish: (dataset?: { title: string; folder?: string }) => Promise<void>
  onClose: () => void
}) {
  const [name, setName] = useState(title)
  const [folder, setFolder] = useState('')
  const [folders, setFolders] = useState<ContentFolder[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    if (!target)
      fetchFolders()
        .then((r) => setFolders(r.folders))
        .catch(() => {})
  }, [target])

  const { added, changed } = changesTo(definition, target)
  const place = definition.questions.find((q) => q.type === 'location')
  const names = (list: { column?: string; type: Definition['questions'][number]['type'] }[]) =>
    list.map((q) => `${q.column} (${kindLabel(q.type).toLowerCase()})`).join(', ')
  const refused = !target
    ? !canManageForm &&
      tx(
        'Penerbitan pertama membuat dataset. Hanya pengelola formulir yang bisa melakukannya.',
        'Publishing for the first time creates a dataset. Only a manager of the form can do that.'
      )
    : (added.length > 0 || changed.length > 0) &&
      !canManageDataset &&
      tx(
        'Perubahan ini mengubah kolom dataset, jadi butuh izin kelola di dataset.',
        'This changes the fields of the dataset, which needs manage permission on the dataset.'
      )

  const publish = async () => {
    setBusy(true)
    setErr(null)
    try {
      await onPublish(target ? undefined : { title: name.trim(), folder: folder || undefined })
    } catch (e) {
      setErr(errMsg(e))
      setBusy(false)
    }
  }

  return (
    <Modal
      title={tx('Terbitkan versi {v}', 'Publish version {v}', { v: version })}
      busy={busy}
      onClose={onClose}
    >
      {problems.length > 0 ? (
        <>
          <p>{tx('Perbaiki ini dulu sebelum terbit:', 'Fix this before publishing:')}</p>
          <ProblemList problems={problems} definition={definition} onOpen={onOpenProblem} />
        </>
      ) : (
        <form
          id="fm-publish"
          className="ds-form"
          onSubmit={(e) => {
            e.preventDefault()
            void publish()
          }}
        >
          {target ? (
            <Facts
              rows={[
                ['Dataset', target.title],
                [tx('Kolom baru', 'New fields'), names(added)],
                [
                  tx(
                    'Pilihan, rentang, atau nilai bawaan berubah',
                    'Changed choices, ranges or default values'
                  ),
                  names(changed)
                ],
                [
                  tx('Perubahan dataset', 'Changes to the dataset'),
                  !added.length && !changed.length && tx('Tidak ada', 'None')
                ]
              ]}
            />
          ) : (
            <>
              <p>
                {tx(
                  'Dataset baru dibuat untuk menyimpan jawabannya.',
                  'A new dataset is created to store the answers.'
                )}
              </p>
              <label>
                <span>{tx('Nama dataset', 'Dataset name')} *</span>
                <input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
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
              <Facts
                rows={[
                  [
                    tx('Geometri', 'Geometry'),
                    !place
                      ? tx('Tanpa geometri (tabel)', 'None (table)')
                      : place.geometry === 'LineString'
                        ? tx('Garis', 'Line')
                        : place.geometry === 'Polygon'
                          ? tx('Poligon', 'Polygon')
                          : tx('Titik', 'Point')
                  ],
                  [tx('Kolom', 'Fields'), names(added) || tx('Tidak ada', 'None')]
                ]}
              />
              <p className="gh-muted small">
                {tx(
                  'Dataset ini privat dan dibagikan terpisah dari formulirnya. Setelah terbit, jenis geometri dan jenis kolom tidak bisa diubah dari sini.',
                  'The dataset is private and is shared separately from the form. Once published, the geometry and the types of the fields cannot be changed here.'
                )}
              </p>
            </>
          )}
          {refused && <div className="gh-alert err">{refused}</div>}
          {err && (
            <div className="gh-alert err" role="alert">
              {err}
            </div>
          )}
        </form>
      )}
      <div className="fm-dialog-foot">
        <button type="button" className="gh-btn ghost" disabled={busy} onClick={onClose}>
          {problems.length ? tx('Tutup', 'Close') : tx('Batal', 'Cancel')}
        </button>
        {!problems.length && (
          <button
            type="submit"
            form="fm-publish"
            className="gh-btn"
            disabled={busy || !!refused || (!target && !name.trim())}
          >
            {busy ? tx('Menerbitkan…', 'Publishing…') : tx('Terbitkan', 'Publish')}
          </button>
        )}
      </div>
    </Modal>
  )
}
