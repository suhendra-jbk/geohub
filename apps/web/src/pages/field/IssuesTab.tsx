import { AlertCircle, Ban, GitMerge, Hourglass } from 'lucide-react'
import { db, type ConflictRecord, type DatasetMeta } from '../../field/db'
import { discardQueued, isQueued } from '../../field/sync'
import { confirmDialog } from '../../components/dialogs'
import { tx } from '../../i18n'
import { Pager, usePages } from '../../components/ui'

const HEAD = {
  waiting: { icon: Hourglass, label: () => tx('Menunggu induk', 'Waiting for parent') },
  conflict: { icon: GitMerge, label: () => tx('Konflik', 'Conflict') },
  denied: { icon: Ban, label: () => tx('Ditolak', 'Rejected') },
  error: { icon: AlertCircle, label: () => tx('Galat', 'Error') }
}

/** Edits that did not reach the server as they were. Nothing goes away without the officer. */
export function IssuesTab({
  issues,
  datasetOf,
  onChanged
}: {
  issues: ConflictRecord[]
  datasetOf: (assetId: string) => DatasetMeta | undefined
  onChanged: () => Promise<void>
}) {
  const pages = usePages(issues)
  const discard = async (c: ConflictRecord) => {
    const ok = await confirmDialog({
      title: tx('Buang catatan ini?', 'Discard this record?'),
      message: tx(
        'Catatan ini belum terkirim dan akan dihapus dari perangkat.',
        'This record has not been sent and will be removed from the device.'
      ),
      confirmLabel: tx('Buang', 'Discard'),
      danger: true
    })
    if (!ok) return
    await discardQueued(c)
    await onChanged()
  }

  return (
    <section className="field-list">
      {issues.length === 0 && (
        <p className="muted">{tx('Tidak ada masalah sinkronisasi.', 'No sync issues.')}</p>
      )}
      {pages.shown.map((c) => {
        const { icon: Icon, label } = HEAD[c.status]
        const dataset = datasetOf(c.assetId)
        const edited = Object.entries(c.local ?? {}).filter(([k]) => !k.startsWith('_'))
        return (
          <div key={c.key} className="field-card column">
            <div className="title">
              <Icon size={14} strokeWidth={1.75} /> {label()} · {dataset?.title ?? c.id.slice(0, 8)}
            </div>
            <div className="muted small">
              {c.status === 'conflict'
                ? tx(
                    'Fitur ini diubah orang lain. Versi server dipertahankan; edit ulang bila perlu.',
                    'Someone else changed this feature. The server version was kept; edit again if needed.'
                  )
                : (c.message ??
                  tx('Di luar baris yang boleh Anda ubah.', 'Outside the rows you may edit.'))}
            </div>
            {c.reshaped && (
              <div className="muted small">
                {tx(
                  'Perubahan ini juga mengubah geometri.',
                  'This edit also changed the geometry.'
                )}
              </div>
            )}
            {edited.length > 0 && (
              <div className="field-edited">
                <span className="muted small">{tx('Isian Anda', 'What you entered')}</span>
                <dl>
                  {edited.map(([k, v]) => {
                    const f = dataset?.schema.find((x) => x.name === k)
                    const label =
                      f?.domain?.type === 'coded' &&
                      f.domain.values.find((x) => x.code === v)?.label
                    return (
                      <div key={k}>
                        <dt>{f?.alias || k}</dt>
                        <dd>{label || String(v ?? '—')}</dd>
                      </div>
                    )
                  })}
                </dl>
              </div>
            )}
            {isQueued(c) ? (
              <button className="field-btn ghost small" onClick={() => void discard(c)}>
                {tx('Buang', 'Discard')}
              </button>
            ) : (
              <button
                className="field-btn ghost small"
                onClick={() => void db.del('conflicts', c.key).then(onChanged)}
              >
                {tx('Tutup', 'Close')}
              </button>
            )}
          </div>
        )
      })}
      <Pager {...pages.pager} />
    </section>
  )
}
