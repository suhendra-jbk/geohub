import type { ReactNode } from 'react'
import { Copy, Lock, Plus, Trash2, X } from 'lucide-react'
import type { FieldDomain } from '../../services/api'
import {
  choicesOf,
  codeIsFixed,
  codeType,
  kindLabel,
  patch,
  recodeChoice,
  relabel,
  relabelChoice,
  removeChoice,
  retype,
  retypeCodes,
  setChoices,
  type Problem,
  type Target
} from '../../forms/draft'
import {
  hasColumn,
  itemsOf,
  type CodeType,
  type Definition,
  type Kind,
  type Question
} from '../../forms/model'
import { hasTime } from '../../lib/dateTime'
import { tx } from '../../i18n'
import { ConditionEditor } from './ConditionEditor'
import { DefaultEditor } from './DefaultEditor'
import { KindIcon } from './kinds'

/** The properties of the selected question. */
export function QuestionPanel({
  question: q,
  definition,
  target,
  problems,
  removable,
  onCopy,
  onRemove,
  onChange,
  onClose
}: {
  question: Question
  definition: Definition
  target: Target | null
  problems: Problem[]
  removable: boolean
  onCopy: () => void
  onRemove: () => void
  /** `typing` changes that follow each other quickly are one step to undo. */
  onChange: (next: Definition, typing?: boolean) => void
  onClose: () => void
}) {
  const close = tx('Kembali ke pengaturan formulir', 'Back to the form settings')
  return (
    <div className="ab-panel-body">
      <div className="ab-panel-head">
        <span className="ui-icon-box">
          <KindIcon kind={q.type} />
        </span>
        <div className="grow">
          <h2>{kindLabel(q.type)}</h2>
          <span>{q.label || tx('(tanpa label)', '(no label)')}</span>
        </div>
        <button className="ui-icon-btn sm" onClick={onClose} title={close} aria-label={close}>
          <X size={16} strokeWidth={1.75} />
        </button>
      </div>
      <div className="fm-properties ds-form">
        {problems.map((p) => (
          <div key={p.text} className="gh-alert err">
            {p.text}
          </div>
        ))}
        <Properties q={q} definition={definition} target={target} onChange={onChange} />
        <div className="fm-panel-foot">
          {q.type !== 'location' && (
            <button type="button" className="gh-btn ghost" onClick={onCopy}>
              <Copy size={15} strokeWidth={1.75} /> {tx('Gandakan', 'Duplicate')}
            </button>
          )}
          {removable ? (
            <button type="button" className="gh-btn ghost fm-remove" onClick={onRemove}>
              <Trash2 size={15} strokeWidth={1.75} /> {tx('Hapus', 'Remove')}
            </button>
          ) : (
            <span className="gh-muted small">
              {tx(
                'Dataset ini punya geometri, jadi lokasinya selalu ditanyakan.',
                'This dataset has a geometry, so the location is always asked.'
              )}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

const geometryLabel = (g: string) =>
  g.endsWith('LineString')
    ? tx('Garis', 'Line')
    : g.endsWith('Polygon')
      ? tx('Poligon', 'Polygon')
      : tx('Titik', 'Point')

function Properties({
  q,
  definition: d,
  target,
  onChange
}: {
  q: Question
  definition: Definition
  target: Target | null
  onChange: (next: Definition, typing?: boolean) => void
}) {
  const field = target?.fields.find((f) => f.name === q.column)
  const item = itemsOf(d, target?.fields).find((x) => x.id === q.id)!
  const set = (change: Partial<Question>, typing = false) =>
    onChange(patch(d, q.id, change), typing)
  return (
    <>
      <label>
        <span>{q.type === 'section' ? tx('Judul', 'Title') : 'Label'} *</span>
        <input
          value={q.label}
          maxLength={200}
          onChange={(e) => onChange(relabel(d, q.id, e.target.value, target), true)}
        />
      </label>
      <label>
        <span>{tx('Petunjuk', 'Hint')}</span>
        <textarea
          rows={2}
          maxLength={1000}
          value={q.hint ?? ''}
          onChange={(e) => set({ hint: e.target.value || undefined }, true)}
        />
      </label>

      {hasColumn(q.type) && (
        <div className="fm-pair">
          <label>
            <span>{tx('Jenis', 'Type')}</span>
            {field ? (
              <select
                value={q.type}
                disabled={q.type !== 'text' && q.type !== 'longtext'}
                onChange={(e) => set({ type: e.target.value as Kind })}
              >
                {(q.type === 'text' || q.type === 'longtext'
                  ? (['text', 'longtext'] as Kind[])
                  : [q.type]
                ).map((k) => (
                  <option key={k} value={k}>
                    {kindLabel(k)}
                  </option>
                ))}
              </select>
            ) : (
              <select
                value={q.type}
                onChange={(e) => onChange(retype(d, q.id, e.target.value as Kind))}
              >
                {(['text', 'longtext', 'number', 'choice', 'yesno', 'date'] as Kind[]).map((k) => (
                  <option key={k} value={k}>
                    {kindLabel(k)}
                  </option>
                ))}
              </select>
            )}
          </label>
          <label>
            <span>{tx('Kolom di dataset', 'Dataset field')}</span>
            <input
              value={q.column ?? ''}
              disabled={!!field}
              maxLength={63}
              onChange={(e) => set({ column: e.target.value }, true)}
            />
          </label>
        </div>
      )}

      {q.type === 'location' && (
        <label>
          <span>{tx('Bentuk', 'Shape')}</span>
          {target ? (
            <input disabled value={geometryLabel(target.geometry ?? '')} />
          ) : (
            <select
              value={q.geometry ?? 'Point'}
              onChange={(e) => set({ geometry: e.target.value as Question['geometry'] })}
            >
              {(['Point', 'LineString', 'Polygon'] as const).map((g) => (
                <option key={g} value={g}>
                  {geometryLabel(g)}
                </option>
              ))}
            </select>
          )}
        </label>
      )}

      {q.type === 'number' && (
        <>
          {!field && (
            <label className="gh-check fm-check">
              <input
                type="checkbox"
                checked={!!q.integer}
                onChange={(e) => set({ integer: e.target.checked || undefined })}
              />{' '}
              {tx('Hanya bilangan bulat', 'Whole numbers only')}
            </label>
          )}
          <Range domain={item.domain} onChange={(domain) => set({ domain }, true)} />
        </>
      )}

      {q.type === 'choice' &&
        (field?.dataType === 'boolean' ? (
          <p className="gh-muted small">
            {tx(
              'Pilihannya diatur di tab Data pada dataset, karena kolomnya berjenis ya/tidak.',
              'Its choices are set in the Data tab of the dataset, because it is a yes/no field.'
            )}
          </p>
        ) : (
          <>
            <label>
              <span>{tx('Tipe data kode', 'Data type of the codes')}</span>
              <select
                value={codeType(d, q.id, target)}
                disabled={!!field}
                onChange={(e) => onChange(retypeCodes(d, q.id, e.target.value as CodeType))}
              >
                <option value="text">{tx('Teks', 'Text')}</option>
                <option value="integer">{tx('Angka bulat', 'Whole number')}</option>
                <option value="decimal">{tx('Angka desimal', 'Decimal number')}</option>
              </select>
            </label>
            <Choices
              d={d}
              id={q.id}
              target={target}
              type={codeType(d, q.id, target)}
              onChange={onChange}
            />
          </>
        ))}

      {q.type === 'date' && (
        <label className="gh-check fm-check">
          <input
            type="checkbox"
            checked={!!q.time}
            onChange={(e) =>
              set(
                e.target.checked
                  ? { time: true }
                  : {
                      time: undefined,
                      // Without a time, now is today.
                      ...(q.autofill && { autofill: 'today' }),
                      ...(hasTime(q.defaultValue) && {
                        defaultValue: String(q.defaultValue).slice(0, 10)
                      })
                    }
              )
            }
          />{' '}
          {tx('Tanyakan jamnya juga', 'Ask for the time too')}
        </label>
      )}

      {hasColumn(q.type) && (
        <DefaultEditor item={item} definition={d} target={target} onChange={set} />
      )}

      {q.type !== 'section' && q.type !== 'location' && (
        <>
          <label className="gh-check fm-check">
            <input
              type="checkbox"
              checked={!!q.required}
              onChange={(e) => set({ required: e.target.checked })}
            />{' '}
            {tx('Wajib diisi', 'Required')}
          </label>
          <ConditionEditor
            question={q}
            definition={d}
            target={target}
            onChange={(showIf) => set({ showIf })}
          />
        </>
      )}
    </>
  )
}

function Range({
  domain,
  onChange
}: {
  domain: FieldDomain | null | undefined
  onChange: (d: FieldDomain | null) => void
}) {
  const now = domain?.type === 'range' ? domain : { min: null, max: null }
  const edge = (key: 'min' | 'max', label: string): ReactNode => (
    <label>
      <span>{label}</span>
      <input
        type="number"
        step="any"
        value={now[key] ?? ''}
        onChange={(e) => {
          const next = {
            min: now.min ?? null,
            max: now.max ?? null,
            [key]: e.target.value === '' ? null : Number(e.target.value)
          }
          onChange(next.min == null && next.max == null ? null : { type: 'range', ...next })
        }}
      />
    </label>
  )
  return (
    <div className="fm-pair">
      {edge('min', tx('Paling kecil', 'Minimum'))}
      {edge('max', tx('Paling besar', 'Maximum'))}
    </div>
  )
}

/** The choices: a code that is stored, and the label that people see. */
function Choices({
  d,
  id,
  target,
  type,
  onChange
}: {
  d: Definition
  id: string
  target: Target | null
  type: CodeType
  onChange: (next: Definition, typing?: boolean) => void
}) {
  const values = choicesOf(d, id, target)
  const numeric = type !== 'text'
  const field = `fm-choice-${id}`
  const add = () => {
    onChange(setChoices(d, id, [...values, { code: '', label: '' }]))
    setTimeout(() => document.getElementById(`${field}-${values.length}`)?.focus())
  }
  const enter = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    add()
  }
  return (
    <div className="fm-choices">
      <span className="fm-label">{tx('Pilihan', 'Choices')}</span>
      <div className="fm-choice-head" aria-hidden>
        <span>{tx('Kode (disimpan)', 'Code (stored)')}</span>
        <span>{tx('Label (ditampilkan)', 'Label (shown)')}</span>
      </div>
      {values.map((v, i) => {
        const fixed = v.code !== '' && codeIsFixed(d, id, v.code, target)
        const n = { n: i + 1 }
        return (
          <div key={i} className="fm-choice">
            <input
              id={`${field}-${i}`}
              aria-label={tx('Kode pilihan {n}', 'Code of choice {n}', n)}
              type={numeric ? 'number' : 'text'}
              inputMode={type === 'integer' ? 'numeric' : numeric ? 'decimal' : undefined}
              step={type === 'integer' ? 1 : 'any'}
              aria-invalid={type === 'integer' && v.code !== '' && !Number.isInteger(v.code)}
              value={String(v.code)}
              disabled={fixed}
              title={
                fixed
                  ? tx(
                      'Kode ini sudah dipakai di dataset, jadi tidak bisa diubah.',
                      'The dataset uses this code already, so it cannot be changed.'
                    )
                  : undefined
              }
              maxLength={200}
              onChange={(e) => {
                const t = e.target.value
                onChange(recodeChoice(d, id, i, numeric && t !== '' ? Number(t) : t, target), true)
              }}
              onKeyDown={enter}
            />
            <input
              aria-label={tx('Label pilihan {n}', 'Label of choice {n}', n)}
              value={v.label}
              placeholder={String(v.code)}
              maxLength={200}
              onChange={(e) => onChange(relabelChoice(d, id, i, e.target.value, target), true)}
              onKeyDown={enter}
            />
            <button
              type="button"
              className="ui-icon-btn sm"
              title={tx('Hapus pilihan', 'Remove choice')}
              aria-label={tx('Hapus pilihan {n}', 'Remove choice {n}', n)}
              disabled={values.length === 1}
              onClick={() => onChange(removeChoice(d, id, i, target))}
            >
              <X size={16} strokeWidth={1.75} />
            </button>
          </div>
        )
      })}
      {values.some((v) => v.code !== '' && codeIsFixed(d, id, v.code, target)) && (
        <p className="gh-muted small">
          <Lock size={12} strokeWidth={2} aria-hidden />{' '}
          {tx(
            'Kode yang sudah dipakai dataset terkunci. Labelnya tetap bisa diubah.',
            'Codes the dataset uses are locked. Their labels can still be changed.'
          )}
        </p>
      )}
      <button type="button" className="gh-btn ghost fm-add-small" onClick={add}>
        <Plus size={15} strokeWidth={1.75} /> {tx('Tambah pilihan', 'Add choice')}
      </button>
    </div>
  )
}
