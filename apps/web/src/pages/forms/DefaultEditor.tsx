import { choicesOf, type Target } from '../../forms/draft'
import type { Definition, Item, Question } from '../../forms/model'
import { fromLocalInput, localDate, toLocalInput } from '../../lib/dateTime'
import { tx } from '../../i18n'

type Start = '' | 'now' | 'today' | 'fixed'

/** What a question starts with. Officers can still change it. */
export function DefaultEditor({
  item,
  definition,
  target,
  onChange
}: {
  item: Item
  definition: Definition
  target: Target | null
  onChange: (change: Partial<Question>, typing?: boolean) => void
}) {
  const label = tx('Nilai bawaan', 'Default value')
  const value = item.defaultValue ?? null
  const none = tx('Tanpa nilai bawaan', 'No default value')
  const set = (v: Question['defaultValue'], typing = true) =>
    onChange({ defaultValue: v === '' ? null : v }, typing)

  if (item.type === 'date') {
    const start: Start = item.autofill ?? (value === null ? '' : 'fixed')
    const pick = (next: Start) =>
      onChange(
        next === 'now' || next === 'today'
          ? // The dataset keeps its own default value; this one goes first.
            // Without a time, now and today are the same.
            { autofill: next, defaultValue: undefined, ...(next === 'now' && { time: true }) }
          : {
              autofill: undefined,
              defaultValue: next === 'fixed' ? localDate(new Date()) : null
            }
      )
    return (
      <>
        <label>
          <span>{label}</span>
          <select value={start} onChange={(e) => pick(e.target.value as Start)}>
            <option value="">{tx('Kosong, diisi petugas', 'Empty, officers fill it in')}</option>
            <option value="now">{tx('Sekarang (tanggal dan jam)', 'Now (date and time)')}</option>
            <option value="today">{tx('Hari ini', 'Today')}</option>
            <option value="fixed">{tx('Tanggal tertentu', 'A certain date')}</option>
          </select>
        </label>
        {start === 'fixed' && (
          <label>
            <span>{tx('Tanggal bawaan', 'Default date')}</span>
            <input
              type={item.time ? 'datetime-local' : 'date'}
              value={item.time ? toLocalInput(value) : String(value ?? '').slice(0, 10)}
              onChange={(e) => set(item.time ? fromLocalInput(e.target.value) : e.target.value)}
            />
          </label>
        )}
        {item.autofill && (
          <p className="gh-muted small fm-note">
            {tx(
              'Diisi saat formulir dibuka, menurut jam perangkat petugas. Petugas tetap bisa mengubahnya.',
              'Filled in when the form opens, by the clock of the device. Officers can still change it.'
            )}
          </p>
        )}
      </>
    )
  }

  const choices =
    item.type === 'choice'
      ? choicesOf(definition, item.id, target).filter((c) => c.code !== '')
      : item.type === 'yesno'
        ? [
            { code: true, label: tx('Ya', 'Yes') },
            { code: false, label: tx('Tidak', 'No') }
          ]
        : null
  return (
    <label>
      <span>{label}</span>
      {choices ? (
        <select
          value={value === null ? '' : String(value)}
          onChange={(e) =>
            set(choices.find((c) => String(c.code) === e.target.value)?.code ?? null, false)
          }
        >
          <option value="">{none}</option>
          {choices.map((c, i) => (
            <option key={i} value={String(c.code)}>
              {c.label || String(c.code)}
            </option>
          ))}
        </select>
      ) : item.type === 'number' ? (
        <input
          type="number"
          step={item.integer ? 1 : 'any'}
          placeholder={none}
          value={value === null ? '' : String(value)}
          onChange={(e) => set(e.target.value === '' ? null : Number(e.target.value))}
        />
      ) : item.type === 'longtext' ? (
        <textarea
          rows={2}
          placeholder={none}
          value={String(value ?? '')}
          onChange={(e) => set(e.target.value)}
        />
      ) : (
        <input
          placeholder={none}
          value={String(value ?? '')}
          onChange={(e) => set(e.target.value)}
        />
      )}
    </label>
  )
}
