import { AlertTriangle, ChevronRight, Paperclip, Pencil, Plus, Trash2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { UnsentItem } from '../../field/unsent'
import { tx } from '../../i18n'
import { Pager, usePages } from '../../components/ui'
import { fmtTime } from './MapsTab'

const KIND = {
  new: { icon: Plus, label: () => tx('Baru', 'New') },
  changed: { icon: Pencil, label: () => tx('Diubah', 'Changed') },
  deleted: { icon: Trash2, label: () => tx('Dihapus', 'Deleted') },
  file: { icon: Paperclip, label: () => tx('Lampiran', 'Attachment') }
}

/** The edits and attachments that have not reached the server yet. */
export function UnsentTab({
  items,
  linkOf
}: {
  items: UnsentItem[]
  /** Where a change can be looked at on this device. */
  linkOf: (item: UnsentItem) => string | undefined
}) {
  const pages = usePages(items)
  return (
    <section className="field-list">
      {items.length === 0 && (
        <p className="muted">{tx('Semua perubahan sudah terkirim.', 'All changes are sent.')}</p>
      )}
      {pages.shown.map((item) => {
        const { icon: Icon, label } = KIND[item.kind]
        const link = linkOf(item)
        const parts = [...item.fields, ...(item.reshaped ? [tx('geometri', 'geometry')] : [])]
        const body = (
          <>
            <span className={`field-card-icon ${item.kind === 'deleted' ? 'off' : ''}`}>
              <Icon size={20} strokeWidth={1.75} />
            </span>
            <span className="grow">
              <strong>{item.name}</strong>
              <span className="field-state">
                {label()} · {item.dataset}
              </span>
              {item.filename && <span className="field-state wrap">{item.filename}</span>}
              {parts.length > 0 && <span className="field-state wrap">{parts.join(', ')}</span>}
              <span className="field-state">{fmtTime(item.at)}</span>
            </span>
            {link && <ChevronRight size={18} strokeWidth={1.75} className="muted" />}
          </>
        )
        return (
          <div key={item.key} className="field-card column">
            {link ? (
              <Link
                className="field-card-open"
                to={link}
                aria-label={tx('Buka {t}', 'Open {t}', { t: item.name })}
              >
                {body}
              </Link>
            ) : (
              <div className="field-card-open">{body}</div>
            )}
            {item.issue && (
              <Link to="/field?view=issues" className="field-state warn wrap">
                <AlertTriangle size={14} strokeWidth={1.75} />
                <span>{item.issue.message}</span>
              </Link>
            )}
          </div>
        )
      })}
      <Pager {...pages.pager} />
    </section>
  )
}
