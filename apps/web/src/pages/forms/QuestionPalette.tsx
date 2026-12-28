import type { CSSProperties } from 'react'
import { PanelLeftClose } from 'lucide-react'
import { typeColor } from '../../components/ui'
import { kindLabel, type Target } from '../../forms/draft'
import type { Definition, Kind } from '../../forms/model'
import { tx } from '../../i18n'
import { KindIcon } from './kinds'
import { dragNew } from './useArrange'

const groups = (): { label: string; color: string; kinds: Kind[] }[] => [
  {
    label: tx('Isian', 'Answers'),
    color: typeColor('dataset'),
    kinds: ['text', 'longtext', 'number', 'choice', 'yesno', 'date']
  },
  {
    label: tx('Lokasi dan bukti', 'Location and evidence'),
    color: typeColor('map'),
    kinds: ['location', 'photo', 'signature']
  },
  { label: tx('Susunan', 'Layout'), color: typeColor('app'), kinds: ['section'] }
]

/** The types of questions there are: drag one to the form, or click it to add it. */
export function QuestionPalette({
  definition,
  target,
  onAdd,
  onClose
}: {
  definition: Definition
  target: Target | null
  onAdd: (kind: Kind) => void
  onClose: () => void
}) {
  const close = tx('Tutup panel pertanyaan', 'Close the questions panel')
  const noPlace =
    target && !target.geometry
      ? tx('Datasetnya tabel tanpa lokasi', 'The dataset is a table without a location')
      : definition.questions.some((q) => q.type === 'location')
        ? tx('Formulir ini sudah punya lokasi', 'This form has a location already')
        : null
  return (
    <aside className="ab-palette" aria-label={tx('Pertanyaan', 'Questions')}>
      <div className="ab-palette-top">
        <div className="ab-side-head">
          <h2>{tx('Pertanyaan', 'Questions')}</h2>
          <button className="ui-icon-btn sm" onClick={onClose} title={close} aria-label={close}>
            <PanelLeftClose size={16} strokeWidth={1.75} />
          </button>
        </div>
      </div>
      {groups().map((g) => (
        <section
          key={g.label}
          className="ab-palette-group"
          style={{ '--cat': g.color } as CSSProperties}
        >
          <h3>{g.label}</h3>
          <div className="ab-palette-items">
            {g.kinds.map((k) => {
              const why = k === 'location' ? noPlace : null
              return (
                <button
                  key={k}
                  type="button"
                  className="ab-palette-item"
                  disabled={!!why}
                  title={why ?? undefined}
                  {...(!why && dragNew(k))}
                  onClick={() => onAdd(k)}
                >
                  <KindIcon kind={k} />
                  {/* May break after a slash, not inside a word. */}
                  <span>{kindLabel(k).replace('/', '/\u200b')}</span>
                </button>
              )
            })}
          </div>
        </section>
      ))}
      <p className="ab-palette-tip">
        {tx(
          'Seret pertanyaan ke formulir, atau klik untuk menaruhnya setelah pertanyaan yang dipilih.',
          'Drag a question to the form, or click it to add it after the selected question.'
        )}
      </p>
    </aside>
  )
}
