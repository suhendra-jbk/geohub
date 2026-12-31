import { useState, type CSSProperties } from 'react'

/** A number as typed (`1,5` is as good as `1.5`), within the limits; null when it is not one. */
export function readNumber(text: string, min: number, max: number, digits: number): number | null {
  const t = text.trim().replace(',', '.')
  const n = t ? Number(t) : NaN
  return Number.isFinite(n) ? Number(Math.min(max, Math.max(min, n)).toFixed(digits)) : null
}

/** What can be typed on the way to a number: digits, one comma or point, and a minus in front. */
export function typable(text: string, min: number, digits: number): string | null {
  const t = text.replace(/[^\d.,-]/g, '')
  const ok = new RegExp(`^${min < 0 ? '-?' : ''}\\d*${digits ? '[.,]?\\d*' : ''}$`)
  return ok.test(t) ? t : null
}

/** Decimals that a step needs. */
export const digitsOf = (step: number) => (Number.isInteger(step) ? 0 : step < 0.1 ? 2 : 1)

/**
 * The number beside a slider, which can also be typed. It counts on Enter or when the box is left;
 * Escape brings the old one back, and the arrow keys go one step.
 */
export function NumberBox({
  value,
  min,
  max,
  step,
  unit,
  label,
  onChange
}: {
  value: number
  min: number
  max: number
  step: number
  unit?: string
  label: string
  onChange: (v: number) => void
}) {
  /** What is being typed; null when nothing is. */
  const [draft, setDraft] = useState<string | null>(null)
  const digits = digitsOf(step)
  const give = (n: number | null) => {
    setDraft(null)
    if (n !== null && n !== value) onChange(n)
  }
  const typed = () => (draft === null ? null : readNumber(draft, min, max, digits))
  return (
    <span
      className="ui-number"
      style={{ '--unit': `${unit?.trim().length ?? 0}ch` } as CSSProperties}
    >
      <input
        type="text"
        inputMode={min < 0 ? 'text' : digits ? 'decimal' : 'numeric'}
        autoComplete="off"
        aria-label={label}
        value={draft ?? (digits ? value.toFixed(digits) : value)}
        // Refused before it is there, so the cursor stays in its place.
        onBeforeInput={(e) => {
          const { value: text, selectionStart, selectionEnd } = e.currentTarget
          const added = (e as unknown as { data: string }).data.replace(/[^\d.,-]/g, '')
          const next = text.slice(0, selectionStart ?? 0) + added + text.slice(selectionEnd ?? 0)
          if (!added || typable(next, min, digits) === null) e.preventDefault()
        }}
        onChange={(e) => {
          const next = typable(e.target.value, min, digits)
          if (next !== null) setDraft(next)
        }}
        onBlur={() => give(typed())}
        onKeyDown={(e) => {
          const by = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0
          if (by) give(readNumber(String((typed() ?? value) + by), min, max, digits))
          else if (e.key === 'Enter') give(typed())
          else if (e.key === 'Escape' && draft !== null) {
            e.stopPropagation()
            setDraft(null)
          } else return
          e.preventDefault()
        }}
      />
      {unit && <span aria-hidden>{unit.trim()}</span>}
    </span>
  )
}
