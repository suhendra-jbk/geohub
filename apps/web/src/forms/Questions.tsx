// Draws the questions of a form: the one made from a dataset schema, a form of the Form Builder,
// and its preview. Its parent has the class `field-form`.
import type { ReactNode } from 'react'
import { tx } from '../i18n'
import { fromLocalInput, hasTime, toLocalInput } from '../lib/dateTime'
import type { Item } from './model'
import { isFile, visibleIds, type Answers } from './model'
import { PhotoPicker } from './PhotoPicker'
import { SignatureField } from './SignatureField'

/** Few and short choices are buttons; the rest is a list. */
const asButtons = (values: { code: unknown; label: string }[]) =>
  values.length <= 5 && values.every((v) => (v.label || String(v.code)).length <= 18)

const shown = (v: unknown) => (v === undefined || v === null ? '' : String(v))

/** Keeps Enter from adding a line: on a phone that is mostly a slip. */
const enterEnds = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
  e.preventDefault()
  e.currentTarget.blur()
}

export function Questions({
  items,
  answers,
  bad = [],
  disabled = false,
  stored = () => false,
  location,
  onValue,
  onFiles
}: {
  items: Item[]
  answers: Answers
  /** The questions the last attempt to save complained about. */
  bad?: string[]
  disabled?: boolean
  /** Already queued by an attempt to save that failed halfway. */
  stored?: (file: File) => boolean
  /** What stands at the location question. */
  location?: (q: Item) => ReactNode
  onValue: (key: string, value: unknown) => void
  onFiles: (question: string, files: File[]) => void
}) {
  const visible = visibleIds(items, answers)
  return (
    <>
      {items
        .filter((q) => visible.has(q.id))
        .map((q) => {
          const name = (
            <>
              {q.label}
              {q.required && <b className="field-required"> *</b>}
            </>
          )
          const wrong = bad.includes(q.id)
          const value = answers.values[q.key]
          const set = (v: unknown) => onValue(q.key, v)
          const { kept } = answers
          const already = !isFile(q.type)
            ? null
            : kept === 'unknown'
              ? tx(
                  'Lampiran yang sudah terkirim tidak bisa diperiksa saat ini.',
                  'Attachments that were sent cannot be checked now.'
                )
              : kept?.[q.id]
                ? q.type === 'signature'
                  ? tx(
                      'Sudah ditandatangani. Tanda tangan baru menggantikannya.',
                      'Already signed. A new signature takes its place.'
                    )
                  : tx('{n} file sudah tersimpan.', '{n} files are stored already.', {
                      n: kept[q.id]
                    })
                : null
          const hint = (q.hint || already) && (
            <>
              {already && <small className="muted small">{already}</small>}
              {q.hint && <small className="muted small">{q.hint}</small>}
            </>
          )

          if (q.type === 'section')
            return (
              <div key={q.id} className="field-section">
                <h3>{q.label}</h3>
                {q.hint && <p className="muted small">{q.hint}</p>}
              </div>
            )
          if (q.type === 'location')
            return location ? (
              <div key={q.id} className={`field-block ${wrong ? 'bad' : ''}`}>
                <span className="field-label">{name}</span>
                {location(q)}
                {hint}
              </div>
            ) : null
          if (q.type === 'photo')
            return (
              <div key={q.id} className={wrong ? 'bad' : undefined}>
                {!disabled && (
                  <PhotoPicker
                    label={name}
                    files={answers.files[q.id] ?? []}
                    stored={stored}
                    onChange={(files) => onFiles(q.id, files)}
                  >
                    {hint}
                  </PhotoPicker>
                )}
              </div>
            )
          if (q.type === 'signature')
            return (
              <div key={q.id} className={`field-block ${wrong ? 'bad' : ''}`}>
                <span className="field-label">{name}</span>
                <SignatureField
                  label={q.label}
                  file={answers.files[q.id]?.[0]}
                  disabled={disabled || (answers.files[q.id] ?? []).some(stored)}
                  onChange={(f) => onFiles(q.id, f ? [f] : [])}
                />
                {hint}
              </div>
            )

          const choices =
            q.domain?.type === 'coded'
              ? q.domain.values
              : q.type === 'yesno' && !q.toggle
                ? [
                    { code: true, label: tx('Ya', 'Yes') },
                    { code: false, label: tx('Tidak', 'No') }
                  ]
                : q.type === 'choice'
                  ? []
                  : null
          if (choices?.length && asButtons(choices))
            return (
              <fieldset
                key={q.id}
                className={`field-choice ${wrong ? 'bad' : ''}`}
                disabled={disabled}
              >
                <legend className="field-label">{name}</legend>
                <div>
                  {choices.map((v) => {
                    const on = shown(value) === String(v.code)
                    return (
                      <label key={String(v.code)} className={on ? 'on' : ''}>
                        <input
                          type="radio"
                          className="sr-only"
                          name={q.id}
                          checked={on}
                          onChange={() => set(v.code)}
                          // Tapping the chosen one takes the choice back.
                          onClick={() => on && !q.required && set(null)}
                        />
                        {v.label || String(v.code)}
                      </label>
                    )
                  })}
                </div>
                {q.hint && <small className="muted">{q.hint}</small>}
              </fieldset>
            )
          const toggle = q.type === 'yesno' && !choices
          const range = q.domain?.type === 'range' ? q.domain : null
          return (
            <label key={q.id} className={`${toggle ? 'check' : ''} ${wrong ? 'bad' : ''}`}>
              <span>{name}</span>
              {choices ? (
                <select
                  disabled={disabled}
                  value={shown(value)}
                  onChange={(e) => {
                    const hit = choices.find((v) => String(v.code) === e.target.value)
                    set(hit ? hit.code : e.target.value === '' ? null : e.target.value)
                  }}
                >
                  <option value="">{tx('— pilih —', '— choose —')}</option>
                  {choices.map((v) => (
                    <option key={String(v.code)} value={String(v.code)}>
                      {v.label || String(v.code)}
                    </option>
                  ))}
                </select>
              ) : toggle ? (
                <input
                  type="checkbox"
                  className="field-switch"
                  disabled={disabled}
                  checked={Boolean(value)}
                  onChange={(e) => set(e.target.checked)}
                />
              ) : q.type === 'date' ? (
                // A time that is there already stays in sight, also when the form does not ask it.
                q.time || hasTime(value) ? (
                  <input
                    type="datetime-local"
                    aria-invalid={wrong}
                    disabled={disabled}
                    value={toLocalInput(value)}
                    onChange={(e) => set(fromLocalInput(e.target.value))}
                  />
                ) : (
                  <input
                    type="date"
                    aria-invalid={wrong}
                    disabled={disabled}
                    value={shown(value).slice(0, 10)}
                    onChange={(e) => set(e.target.value)}
                  />
                )
              ) : q.type === 'number' ? (
                <input
                  type="number"
                  aria-invalid={wrong}
                  step={q.integer ? undefined : 'any'}
                  min={range?.min ?? undefined}
                  max={range?.max ?? undefined}
                  disabled={disabled}
                  value={shown(value)}
                  onChange={(e) => set(e.target.value)}
                />
              ) : (
                // Grows with long text.
                <textarea
                  rows={q.type === 'longtext' ? 3 : 1}
                  enterKeyHint={q.type === 'longtext' ? undefined : 'done'}
                  aria-invalid={wrong}
                  disabled={disabled}
                  value={String(value ?? '')}
                  onChange={(e) => set(e.target.value)}
                  onKeyDown={q.type === 'longtext' ? undefined : enterEnds}
                />
              )}
              {hint}
            </label>
          )
        })}
    </>
  )
}
