import { Link } from 'react-router-dom'
import { ClipboardList, PanelRightClose, Smartphone } from 'lucide-react'
import type { FormInfo } from '../../services/api/forms'
import type { PortalAsset } from '../../types/portal'
import type { Problem } from '../../forms/draft'
import type { Definition } from '../../forms/model'
import { Facts } from '../../components/catalogue/StepForm'
import { tx } from '../../i18n'
import { ProblemList } from './PublishDialog'

/** About the form as a whole, shown while no question is selected. */
export function FormSettings({
  form,
  status,
  dataset,
  definition,
  problems,
  onSelect,
  onSend,
  onClose
}: {
  form: FormInfo
  status: string
  dataset: PortalAsset | null
  definition: Definition
  problems: Problem[]
  onSelect: (id: string) => void
  /** Offers the published form to officers; not there when it cannot be. */
  onSend?: () => void
  onClose: () => void
}) {
  const close = tx('Tutup panel properti', 'Close the properties panel')
  return (
    <div className="ab-panel-body">
      <div className="ab-panel-head">
        <span className="ui-icon-box">
          <ClipboardList size={16} strokeWidth={1.75} />
        </span>
        <div className="grow">
          <h2>{tx('Formulir', 'Form')}</h2>
          <span>{tx('Klik pertanyaan untuk mengubahnya.', 'Click a question to change it.')}</span>
        </div>
        <button className="ui-icon-btn sm" onClick={onClose} title={close} aria-label={close}>
          <PanelRightClose size={16} strokeWidth={1.75} />
        </button>
      </div>
      <Facts
        rows={[
          [tx('Status', 'Status'), status],
          [
            'Dataset',
            dataset ? (
              <Link to={`/catalogue/item/${dataset.id}`}>{dataset.title}</Link>
            ) : form.dataset_state === 'none' ? (
              tx('Dibuat saat formulir terbit', 'Created when the form is published')
            ) : (
              tx('Tidak tersedia', 'Not available')
            )
          ]
        ]}
      />
      {onSend && (
        <button type="button" className="gh-btn ghost fm-send" onClick={onSend}>
          <Smartphone size={15} strokeWidth={1.75} />{' '}
          {tx('Kirim ke GeoHub Field', 'Send to GeoHub Field')}
        </button>
      )}
      {problems.length > 0 && (
        <>
          <h3 className="fm-panel-title">
            {tx('Perlu diperbaiki sebelum terbit', 'To fix before publishing')}
          </h3>
          <ProblemList problems={problems} definition={definition} onOpen={onSelect} />
        </>
      )}
    </div>
  )
}
