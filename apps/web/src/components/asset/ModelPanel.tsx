// 3D model: processing status and what the archive holds.

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, Map as MapIcon, RefreshCw } from 'lucide-react'
import { getLocale, tx } from '../../i18n'
import type { PortalAsset } from '../../types/portal'
import { processModel, type ModelInfo } from '../../services/api/assets'
import { errMsg } from './AssetPanels'
import '../datasource/datasource.css'

const fmtNum = (n: number) => n.toLocaleString(getLocale())

export function ModelPanel({
  asset,
  canEdit,
  onChanged
}: {
  asset: PortalAsset
  canEdit: boolean
  onChanged: () => void
}) {
  const info = (asset.config as { model?: ModelInfo } | undefined)?.model
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const processing = info?.status === 'processing'

  useEffect(() => {
    if (!processing) return
    const t = setInterval(onChanged, 3000)
    return () => clearInterval(t)
  }, [processing, onChanged])

  async function run() {
    setBusy(true)
    setError(null)
    try {
      await processModel(asset.id)
      onChanged()
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="ad-section">
      <div className="ad-section-head">
        <h2>{tx('Model 3D', '3D model')}</h2>
        {info?.status === 'ready' && (
          <Link className="gh-btn" to={`/apps/map-studio?add=${asset.id}`}>
            <MapIcon size={15} strokeWidth={1.75} />{' '}
            {tx('Buka di Map Studio', 'Open in Map Studio')}
          </Link>
        )}
      </div>
      {processing && (
        <p className="gh-muted">
          <Loader2 size={14} className="spin" />{' '}
          {tx('Isi arsip sedang dibaca…', 'Reading the archive…')}
        </p>
      )}
      {info?.status === 'ready' && (
        <dl className="ad-facts-list">
          <dt>{tx('Format', 'Format')}</dt>
          <dd>3D Tiles {info.version}</dd>
          <dt>{tx('Isi', 'Contents')}</dt>
          <dd>{tx('{n} berkas', '{n} files', { n: fmtNum(info.files ?? 0) })}</dd>
          {info.heights && (
            <>
              <dt>{tx('Ketinggian', 'Height')}</dt>
              <dd>
                {tx(
                  '{a} sampai {b} m di atas elipsoid WGS84',
                  '{a} to {b} m above the WGS84 ellipsoid',
                  { a: fmtNum(Math.round(info.heights[0])), b: fmtNum(Math.round(info.heights[1])) }
                )}
              </dd>
            </>
          )}
        </dl>
      )}
      {info?.status === 'error' && <div className="gh-alert err">{info.message}</div>}
      {!info && (
        <p className="gh-muted">
          {tx('File belum diproses.', 'The file has not been processed yet.')}
        </p>
      )}
      {canEdit && !processing && info?.status !== 'ready' && (
        <button className="gh-btn" disabled={busy} onClick={() => void run()}>
          <RefreshCw size={16} strokeWidth={1.75} /> {tx('Proses', 'Process')}
        </button>
      )}
      {error && <div className="gh-alert err">{error}</div>}
    </section>
  )
}
