import { Plus, Trash2 } from 'lucide-react'
import { choicesOf, usable, type Target } from '../../forms/draft'
import {
  conditionsOf,
  isFile,
  type Condition,
  type Definition,
  type Op,
  type Question,
  type ShowIf
} from '../../forms/model'
import { tx } from '../../i18n'

const opLabel = (op: Op) =>
  ({
    eq: tx('sama dengan', 'is'),
    ne: tx('tidak sama dengan', 'is not'),
    filled: tx('terisi', 'is filled in'),
    empty: tx('kosong', 'is empty')
  })[op]

/** When a question shows: a list of conditions on other answers. */
export function ConditionEditor({
  question,
  definition,
  target,
  onChange
}: {
  question: Question
  definition: Definition
  target: Target | null
  onChange: (showIf: ShowIf | undefined) => void
}) {
  const others = definition.questions.filter((q) => q.id !== question.id && usable(q))
  const list = conditionsOf(question.showIf)
  const any = !!question.showIf && 'any' in question.showIf
  const put = (next: Condition[], asAny = any) =>
    onChange(!next.length ? undefined : asAny ? { any: next } : { all: next })
  const edit = (i: number, c: Condition) => put(list.map((x, k) => (k === i ? c : x)))
  const first = (q: Question): Condition =>
    isFile(q.type) ? { question: q.id, op: 'filled' } : { question: q.id, op: 'eq' }

  if (!others.length && !list.length) return null
  return (
    <div className="fm-conditions">
      <span className="fm-label">{tx('Syarat tampil', 'When it shows')}</span>
      {!list.length && <p className="gh-muted small">{tx('Selalu tampil.', 'Always.')}</p>}
      {list.length > 1 && (
        <select
          aria-label={tx('Gabungan syarat', 'How the conditions are joined')}
          value={any ? 'any' : 'all'}
          onChange={(e) => put(list, e.target.value === 'any')}
        >
          <option value="all">{tx('Semua syarat terpenuhi', 'All conditions are met')}</option>
          <option value="any">{tx('Salah satu terpenuhi', 'Any condition is met')}</option>
        </select>
      )}
      {list.map((c, i) => {
        const other = others.find((q) => q.id === c.question)
        const compares = c.op === 'eq' || c.op === 'ne'
        const value = c.value === undefined ? '' : String(c.value)
        const label = tx('Nilai', 'Value')
        const choices =
          other?.type === 'choice'
            ? choicesOf(definition, other.id, target)
            : other?.type === 'yesno'
              ? [
                  { code: true, label: tx('Ya', 'Yes') },
                  { code: false, label: tx('Tidak', 'No') }
                ]
              : null
        return (
          <div key={i} className="fm-condition">
            <select
              aria-label={tx('Pertanyaan', 'Question')}
              value={other ? c.question : ''}
              onChange={(e) => {
                const q = others.find((x) => x.id === e.target.value)
                if (q) edit(i, first(q))
              }}
            >
              {!other && <option value="">{tx('— pilih —', '— choose —')}</option>}
              {others.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.label || tx('(tanpa label)', '(no label)')}
                </option>
              ))}
            </select>
            <select
              aria-label={tx('Perbandingan', 'Comparison')}
              value={c.op}
              onChange={(e) => {
                const op = e.target.value as Op
                edit(i, {
                  question: c.question,
                  op,
                  ...(op === 'eq' || op === 'ne' ? { value: c.value } : {})
                })
              }}
            >
              {(['eq', 'ne', 'filled', 'empty'] as Op[])
                .filter((op) => !other || !isFile(other.type) || op === 'filled' || op === 'empty')
                .map((op) => (
                  <option key={op} value={op}>
                    {opLabel(op)}
                  </option>
                ))}
            </select>
            {compares &&
              (choices ? (
                <select
                  aria-label={label}
                  value={value}
                  onChange={(e) =>
                    edit(i, {
                      ...c,
                      value: choices.find((v) => String(v.code) === e.target.value)?.code
                    })
                  }
                >
                  <option value="">{tx('— pilih —', '— choose —')}</option>
                  {choices.map((v) => (
                    <option key={String(v.code)} value={String(v.code)}>
                      {v.label || String(v.code)}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label={label}
                  type={other?.type === 'number' || other?.type === 'date' ? other.type : 'text'}
                  step="any"
                  value={value}
                  onChange={(e) => {
                    const v = e.target.value
                    edit(i, {
                      ...c,
                      value: v === '' ? undefined : other?.type === 'number' ? Number(v) : v
                    })
                  }}
                />
              ))}
            <button
              type="button"
              className="ui-icon-btn"
              title={tx('Hapus syarat', 'Remove condition')}
              aria-label={tx('Hapus syarat', 'Remove condition')}
              onClick={() => put(list.filter((_, k) => k !== i))}
            >
              <Trash2 size={16} strokeWidth={1.75} />
            </button>
          </div>
        )
      })}
      {others.length > 0 && (
        <button
          type="button"
          className="gh-btn ghost fm-add-small"
          onClick={() => put([...list, first(others[0])])}
        >
          <Plus size={15} strokeWidth={1.75} /> {tx('Tambah syarat', 'Add condition')}
        </button>
      )}
    </div>
  )
}
