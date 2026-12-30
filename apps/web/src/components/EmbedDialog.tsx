// The code that puts a public map or app in another site, and what its visitors will not see.
import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { tx } from '../i18n'
import { assetsUsedBy, embedCode, embedUrl } from '../lib/embed'
import { fetchAsset } from '../services/api'
import { BASE } from '../services/api/http'
import type { PortalAsset } from '../types/portal'
import { Modal } from './ui/Modal'
import './datasource/datasource.css'

const HEIGHTS = [360, 480, 600, 800]

/** Whether someone without an account can open the asset: asked the way they would, without a session. */
async function openToVisitors(id: string): Promise<boolean> {
  const res = await fetch(`${BASE}/api/assets/${id}`, { credentials: 'omit' })
  if (!res.ok && res.status >= 500) throw new Error(String(res.status))
  return res.ok
}

/** Titles of what the asset reads and visitors cannot, also through the maps an app shows. */
async function hiddenFromVisitors(asset: PortalAsset): Promise<string[]> {
  const ids = new Set(assetsUsedBy(asset.type, asset.config))
  if (asset.type === 'app')
    for (const id of [...ids]) {
      const used = await fetchAsset(id).catch(() => null)
      if (used?.type === 'map') assetsUsedBy('map', used.config).forEach((x) => ids.add(x))
    }
  const closed = await Promise.all(
    [...ids].map(async (id) => ((await openToVisitors(id)) ? null : id))
  )
  return Promise.all(
    closed
      .filter((id): id is string => !!id)
      .map((id) =>
        fetchAsset(id).then(
          (a) => a.title,
          () => tx('Data yang tidak dapat Anda buka', 'Data you cannot open')
        )
      )
  )
}

export function EmbedDialog({ asset, onClose }: { asset: PortalAsset; onClose: () => void }) {
  const type = asset.type as 'map' | 'app'
  const isPublic = asset.access === 'public'
  const [height, setHeight] = useState(480)
  const [legend, setLegend] = useState(true)
  const [hidden, setHidden] = useState<string[] | null>(null)
  const [unknown, setUnknown] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!isPublic) return
    let live = true
    hiddenFromVisitors(asset)
      .then((h) => live && setHidden(h))
      .catch(() => live && setUnknown(true))
    return () => {
      live = false
    }
  }, [asset, isPublic])

  const url = embedUrl(window.location.origin, type, asset.id, legend)
  const code = embedCode(url, asset.title, height)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      document.querySelector<HTMLTextAreaElement>('#embed-code')?.select()
    }
  }

  return (
    <Modal
      title={
        type === 'map' ? tx('Sematkan peta', 'Embed map') : tx('Sematkan aplikasi', 'Embed app')
      }
      onClose={onClose}
    >
      {!isPublic ? (
        <div className="gh-alert" role="status">
          {tx(
            'Hanya konten publik yang bisa disematkan. Ubah aksesnya menjadi Publik di tab Pengaturan, beserta data yang dipakainya.',
            'Only public content can be embedded. Change its access to Public in the Settings tab, and that of the data it uses.'
          )}
        </div>
      ) : (
        <div className="ds-form">
          {hidden && hidden.length > 0 && (
            <div className="gh-alert" role="status">
              {tx(
                'Belum publik, jadi tidak tampil untuk pengunjung:',
                'Not public yet, so visitors will not see:'
              )}{' '}
              {hidden.join(', ')}
            </div>
          )}
          {unknown && (
            <div className="gh-alert" role="status">
              {tx(
                'Tidak dapat memeriksa apakah datanya publik.',
                'Could not check whether the data is public.'
              )}
            </div>
          )}
          <label>
            <span>{tx('Tinggi', 'Height')}</span>
            <select value={height} onChange={(e) => setHeight(Number(e.target.value))}>
              {HEIGHTS.map((h) => (
                <option key={h} value={h}>
                  {h} px
                </option>
              ))}
            </select>
          </label>
          {type === 'map' && (
            <label className="ds-check">
              <span>{tx('Legenda', 'Legend')}</span>
              <input
                type="checkbox"
                checked={legend}
                onChange={(e) => setLegend(e.target.checked)}
              />
            </label>
          )}
          <label>
            <span>{tx('Kode untuk halaman web', 'Code for a web page')}</span>
            <textarea
              id="embed-code"
              className="gh-code"
              rows={5}
              readOnly
              value={code}
              onFocus={(e) => e.target.select()}
            />
          </label>
          <p className="gh-muted small" style={{ margin: 0 }}>
            {tx(
              'Pengunjung melihat versi terakhir yang disimpan, tanpa perlu akun.',
              'Visitors see the last saved version, without an account.'
            )}{' '}
            <a href={url} target="_blank" rel="noreferrer">
              {tx('Lihat hasilnya', 'See the result')}
            </a>
          </p>
        </div>
      )}
      <div className="ds-actions">
        <button type="button" className="gh-btn ghost" onClick={onClose}>
          {tx('Tutup', 'Close')}
        </button>
        {isPublic && (
          <button type="button" className="gh-btn" onClick={() => void copy()}>
            {copied ? <Check size={15} strokeWidth={2} /> : <Copy size={15} strokeWidth={1.75} />}{' '}
            {copied ? tx('Tersalin', 'Copied') : tx('Salin kode', 'Copy code')}
          </button>
        )}
      </div>
    </Modal>
  )
}
