import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchFolders, type ContentFolder } from '../../services/api'
import {
  addTarget,
  createDeployment,
  editableCollections,
  withParents
} from '../../services/api/fieldDeployments'
import type { PortalAsset } from '../../types/portal'
import { tx } from '../../i18n'
import { Modal } from '../ui/Modal'
import { errMsg } from './AssetPanels'
import '../datasource/datasource.css'
import '../../styles/form-builder.css'

/** "Send to GeoHub Field": offers a published form without a map, in a new or existing collection. */
export function SendToFieldDialog({
  form,
  datasetId,
  onClose
}: {
  form: PortalAsset
  datasetId: string
  onClose: () => void
}) {
  const [into, setInto] = useState('')
  const [title, setTitle] = useState(form.title)
  const [desc, setDesc] = useState('')
  const [folder, setFolder] = useState('')
  const [folders, setFolders] = useState<ContentFolder[]>([])
  const [collections, setCollections] = useState<PortalAsset[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<PortalAsset | null>(null)
  useEffect(() => {
    editableCollections()
      .then(setCollections)
      .catch(() => {})
    fetchFolders()
      .then((r) => setFolders(r.folders))
      .catch(() => {})
  }, [])

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const targets = await withParents(datasetId)
      const formBindings = { [datasetId]: form.id }
      setDone(
        into
          ? await addTarget(into, targets, formBindings)
          : await createDeployment({ targets }, title.trim(), desc.trim(), folder, formBindings)
      )
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={tx('Kirim ke GeoHub Field', 'Send to GeoHub Field')}
      busy={busy}
      onClose={onClose}
    >
      {done ? (
        <p>
          {tx('Formulir ada di koleksi', 'The form is in the collection')}{' '}
          <Link to={`/catalogue/item/${done.id}`}>{done.title}</Link>.{' '}
          {tx(
            'Buka halamannya untuk membagikannya ke petugas dan mengambil kode QR.',
            'Open its page to share it with officers and to get the QR code.'
          )}
        </p>
      ) : (
        <form
          id="field-send"
          className="ds-form"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <p className="gh-muted">
            {tx(
              'Petugas mengisi formulir ini tanpa peta, juga saat offline. Untuk mengisinya di atas peta, pakai “Deploy ke Field” di Map Studio.',
              'Officers fill in this form without a map, also offline. To fill it in on a map, use “Deploy to Field” in Map Studio.'
            )}
          </p>
          {collections.length > 0 && (
            <label>
              <span>{tx('Koleksi Field', 'Field collection')}</span>
              <select value={into} disabled={busy} onChange={(e) => setInto(e.target.value)}>
                <option value="">{tx('Koleksi baru', 'New collection')}</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!into && (
            <>
              <label>
                <span>{tx('Judul koleksi', 'Collection title')} *</span>
                <input
                  value={title}
                  maxLength={200}
                  disabled={busy}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <label>
                <span>{tx('Deskripsi (opsional)', 'Description (optional)')}</span>
                <textarea
                  rows={2}
                  value={desc}
                  disabled={busy}
                  onChange={(e) => setDesc(e.target.value)}
                />
              </label>
              {folders.length > 0 && (
                <label>
                  <span>Folder</span>
                  <select
                    value={folder}
                    disabled={busy}
                    onChange={(e) => setFolder(e.target.value)}
                  >
                    <option value="">{tx('Tanpa folder', 'No folder')}</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          {error && (
            <div className="gh-alert err" role="alert">
              {error}
            </div>
          )}
        </form>
      )}
      <div className="fm-dialog-foot">
        <button type="button" className="gh-btn ghost" disabled={busy} onClick={onClose}>
          {done ? tx('Tutup', 'Close') : tx('Batal', 'Cancel')}
        </button>
        {!done && (
          <button
            type="submit"
            form="field-send"
            className="gh-btn"
            disabled={busy || (!into && !title.trim())}
          >
            {busy
              ? tx('Mengirim…', 'Sending…')
              : into
                ? tx('Tambahkan', 'Add')
                : tx('Buat koleksi', 'Create collection')}
          </button>
        )}
      </div>
    </Modal>
  )
}
