// Makes an integration key: an API key that only reads the chosen datasets, for other programs.
import { useEffect, useState } from 'react'
import { ApiError, createIntegrationKey, searchAssets } from '../../services/api'
import { tx } from '../../i18n'
import type { PortalAsset } from '../../types/portal'
import { Modal } from '../ui/Modal'
import { Copyable } from './Copyable'

const MAX_DATASETS = 50
const DAYS = [7, 30, 90, 180, 365]
type Choice = Pick<PortalAsset, 'id' | 'title'>

export function IntegrationKeyDialog({ asset, onClose }: { asset: Choice; onClose: () => void }) {
  const [name, setName] = useState(asset.title.slice(0, 80))
  const [days, setDays] = useState(90)
  const [q, setQ] = useState('')
  const [found, setFound] = useState<Choice[]>([])
  // What was ticked stays in the list after another search, also when it is unticked again.
  const [kept, setKept] = useState<Choice[]>([{ id: asset.id, title: asset.title }])
  const [ids, setIds] = useState<string[]>([asset.id])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [key, setKey] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    const timer = window.setTimeout(
      () => {
        searchAssets({ type: 'dataset', q: q.trim() || undefined, sort: 'title', limit: 30 })
          .then((r) => {
            // Tables have no geometry, so /ogc does not serve them.
            if (live) setFound(r.items.filter((a) => a.config?.kind !== 'table'))
          })
          .catch(() => {
            if (live) setError(tx('Daftar dataset gagal dimuat.', 'Could not load the datasets.'))
          })
      },
      q ? 250 : 0
    )
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [q])

  const toggle = (c: Choice, on: boolean) => {
    setIds((v) => (on ? [...v, c.id] : v.filter((id) => id !== c.id)))
    if (on) setKept((v) => (v.some((k) => k.id === c.id) ? v : [...v, c]))
  }
  const create = async () => {
    setBusy(true)
    setError(null)
    try {
      setKey((await createIntegrationKey(name.trim(), ids, days)).key)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  if (key)
    return (
      <Modal title={tx('Key integrasi dibuat', 'Integration key created')} onClose={onClose}>
        <div className="ds-form">
          <div className="gh-alert" role="status">
            {tx(
              'Salin sekarang. Key ini hanya ditampilkan sekali.',
              'Copy it now. This key is shown only once.'
            )}
          </div>
          <Copyable text={key} label={tx('Salin key', 'Copy key')} />
          <p className="gh-muted small">
            {tx(
              'Di ArcGIS Pro atau QGIS, isi sebagai kata sandi WFS; nama pengguna boleh apa saja. Di skrip, kirim di header Authorization: Bearer.',
              'In ArcGIS Pro or QGIS, enter it as the WFS password; any user name will do. In a script, send it in the header Authorization: Bearer.'
            )}
          </p>
        </div>
        <div className="ds-actions">
          <button type="button" className="gh-btn" onClick={onClose}>
            {tx('Selesai', 'Done')}
          </button>
        </div>
      </Modal>
    )

  const rows = [...kept, ...found.filter((f) => !kept.some((k) => k.id === f.id))]
  return (
    <Modal title={tx('Buat key integrasi', 'Create integration key')} onClose={onClose} busy={busy}>
      <form
        className="ds-form"
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
      >
        <p className="gh-muted small">
          {tx(
            'Key ini hanya bisa membaca dataset yang Anda pilih, sesuai izin Anda.',
            'This key can only read the datasets you choose, within your own permissions.'
          )}
        </p>
        <label>
          <span>{tx('Nama key', 'Key name')}</span>
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          <span>{tx('Berlaku selama', 'Valid for')}</span>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {DAYS.map((d) => (
              <option key={d} value={d}>
                {tx('{n} hari', '{n} days', { n: d })}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>{tx('Dataset ({n} dipilih)', 'Datasets ({n} chosen)', { n: ids.length })}</legend>
          <input
            type="search"
            value={q}
            placeholder={tx('Cari dataset lain', 'Search other datasets')}
            aria-label={tx('Cari dataset lain', 'Search other datasets')}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="ad-key-datasets">
            {rows.map((c) => {
              const on = ids.includes(c.id)
              return (
                <label key={c.id} className="gh-check">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!on && ids.length >= MAX_DATASETS}
                    onChange={(e) => toggle(c, e.target.checked)}
                  />
                  <span>{c.title}</span>
                </label>
              )
            })}
          </div>
        </fieldset>
        {error && (
          <div className="gh-alert err" role="alert">
            {error}
          </div>
        )}
        <div className="ds-actions">
          <button type="button" className="gh-btn ghost" onClick={onClose} disabled={busy}>
            {tx('Batal', 'Cancel')}
          </button>
          <button className="gh-btn" disabled={busy || !name.trim() || ids.length === 0}>
            {tx('Buat key', 'Create key')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
