import { AlertTriangle, ArrowDown, ArrowUp, Copy, Settings2, Trash2 } from 'lucide-react'
import type { Problem, Target } from '../../forms/draft'
import { LocationField } from '../../forms/LocationField'
import { itemsOf, startValues, type Definition, type Kind, type Question } from '../../forms/model'
import { Questions } from '../../forms/Questions'
import { tx } from '../../i18n'
import { asksPoint, PlaceHint } from './FormPreview'
import { useArrange } from './useArrange'
import '../../styles/field.css'

const NOTHING = () => {}

/**
 * The form on a phone, to work on: click a question to select it; drag it, or press Alt and an arrow,
 * to move it. Every question shows here, also one with a condition, and none can be filled in.
 */
export function FormDesigner({
  title,
  definition: d,
  target,
  problems,
  selected,
  removable,
  onSelect,
  onMove,
  onCopy,
  onRemove,
  onAdd,
  onSettings
}: {
  title: string
  definition: Definition
  target: Target | null
  problems: Problem[]
  selected: string | null
  removable: (q: Question) => boolean
  onSelect: (id: string) => void
  onMove: (id: string, index: number) => void
  onCopy: (id: string) => void
  onRemove: (id: string) => void
  /** A type of question was dropped here. */
  onAdd: (kind: Kind, index: number) => void
  /** Shown as a button on the selected question while the properties are closed. */
  onSettings?: () => void
}) {
  const items = itemsOf(d, target?.fields)
  const order = useArrange(
    items.map((q) => q.id),
    onMove,
    onAdd
  )
  const tool = (label: string, Icon: typeof Copy, run: () => void, disabled = false) => (
    <button type="button" title={label} aria-label={label} disabled={disabled} onClick={run}>
      <Icon size={14} strokeWidth={1.75} />
    </button>
  )
  return (
    <div className="fm-phone editing">
      <header>
        <strong>{title}</strong>
      </header>
      <ol className="fm-canvas" {...order.list}>
        {items.map((q, i) => (
          <li
            key={q.id}
            id={`fm-item-${q.id}`}
            className={`fm-item ${selected === q.id ? 'on' : ''} ${order.mark(i)}`}
            {...order.drag(q.id)}
          >
            <div
              className="fm-item-hit"
              role="button"
              tabIndex={0}
              aria-pressed={selected === q.id}
              aria-label={tx('Pilih pertanyaan {n}', 'Select question {n}', {
                n: q.label || i + 1
              })}
              onClick={() => onSelect(q.id)}
              onKeyDown={(e) => {
                if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                  e.preventDefault()
                  const hit = e.currentTarget
                  onMove(q.id, i + (e.key === 'ArrowUp' ? -1 : 1))
                  // Moving it on the page may take the focus away.
                  setTimeout(() => hit.focus())
                  return
                }
                if (e.key !== 'Enter' && e.key !== ' ') return
                e.preventDefault()
                onSelect(q.id)
              }}
            />
            <span className="fm-marks">
              {q.showIf && <span className="fm-when">{tx('Bersyarat', 'Conditional')}</span>}
              {problems.some((p) => p.id === q.id) && (
                <AlertTriangle
                  className="fm-warn"
                  size={16}
                  strokeWidth={1.75}
                  aria-label={tx('Perlu diperbaiki', 'Needs fixing')}
                />
              )}
            </span>
            {/* Not to be filled in, or reached with Tab. */}
            <div className="field-form" ref={(el) => el?.setAttribute('inert', '')}>
              <Questions
                items={[{ ...q, showIf: undefined }]}
                answers={{ values: startValues([q]), files: {} }}
                location={() =>
                  asksPoint(q, target) ? (
                    <LocationField
                      disabled
                      value={undefined}
                      extent={target?.extent}
                      onChange={NOTHING}
                    />
                  ) : (
                    <PlaceHint />
                  )
                }
                onValue={NOTHING}
                onFiles={NOTHING}
              />
            </div>
            {selected === q.id && (
              <div className="fm-tools">
                {onSettings && tool(tx('Properti', 'Properties'), Settings2, onSettings)}
                {tool(tx('Naikkan', 'Move up'), ArrowUp, () => onMove(q.id, i - 1), i === 0)}
                {tool(
                  tx('Turunkan', 'Move down'),
                  ArrowDown,
                  () => onMove(q.id, i + 1),
                  i === items.length - 1
                )}
                {q.type !== 'location' &&
                  tool(tx('Gandakan', 'Duplicate'), Copy, () => onCopy(q.id))}
                {removable(q) && tool(tx('Hapus', 'Remove'), Trash2, () => onRemove(q.id))}
              </div>
            )}
          </li>
        ))}
        {!items.length && (
          <li className={`fm-empty ${order.mark(0)}`}>
            {tx(
              'Belum ada pertanyaan. Seret ke sini dari panel Pertanyaan, atau klik salah satunya.',
              'No questions yet. Drag one here from the Questions panel, or click it.'
            )}
          </li>
        )}
      </ol>
    </div>
  )
}
