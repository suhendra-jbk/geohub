import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { fetchLiveStatus, type LiveStatus } from '../../services/api'
import type { PortalAsset } from '../../types/portal'
import { tx } from '../../i18n'
import { Facts } from '../catalogue/StepForm'
import './datasource.css'

/** Settings → Sumber data: where a live dataset is read from, and how the last read went. */
export function LivePanel({ asset }: { asset: PortalAsset }) {
  const [data, setData] = useState<LiveStatus | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const load = useCallback(() => {
    setErr(null)
    setData(null)
    fetchLiveStatus(asset.id)
      .then(setData)
      .catch((e) => setErr((e as Error).message))
  }, [asset.id])
  useEffect(load, [load])

  return (
    <>
      <h2 className="ad-h">{tx('Sumber data', 'Data source')}</h2>
      <p className="gh-muted small">
        {tx(
          'Dataset ini hanya-baca. Datanya dibaca langsung dari sumber dan tidak disimpan di GeoHub; hasil baca dipakai bersama paling lama 30 detik.',
          'This dataset is view-only. Its data is read from the source and not stored in GeoHub; one read is shared for at most 30 seconds.'
        )}
      </p>
      {err && <div className="gh-alert err">{err}</div>}
      {!data && !err && <p className="gh-muted">{tx('Membaca sumber…', 'Reading the source…')}</p>}
      {data?.error && (
        <div className="gh-alert err">
          {tx('Sumber tidak bisa dibaca: {e}', 'The source cannot be read: {e}', {
            e: data.error
          })}
        </div>
      )}
      {data?.truncated && (
        <div className="gh-alert err">
          {tx(
            'Sumber punya lebih banyak baris; hanya {n} baris pertama yang tampil.',
            'The source has more rows; only the first {n} are shown.',
            { n: (data.rows ?? 0).toLocaleString() }
          )}
        </div>
      )}
      {data && (
        <Facts
          rows={[
            [
              tx('Sumber', 'Source'),
              data.source ? (
                <Link to={`/catalogue/item/${data.source.id}?tab=source`}>{data.source.title}</Link>
              ) : (
                tx('Dihapus atau tidak bisa Anda lihat', 'Deleted, or hidden from you')
              )
            ],
            ...(data.error
              ? []
              : ([
                  [tx('Jumlah baris', 'Rows'), (data.rows ?? 0).toLocaleString()],
                  [
                    tx('Geometri tidak terbaca', 'Unreadable geometries'),
                    (data.unreadable ?? 0).toLocaleString()
                  ],
                  [
                    tx('Dibaca pada', 'Read at'),
                    data.read_at ? new Date(data.read_at).toLocaleString() : ''
                  ]
                ] as [string, string][]))
          ]}
        />
      )}
      <div className="ds-actions">
        <button className="gh-btn" disabled={!data && !err} onClick={load}>
          <RefreshCw size={14} strokeWidth={1.75} /> {tx('Baca lagi', 'Read again')}
        </button>
      </div>
    </>
  )
}
