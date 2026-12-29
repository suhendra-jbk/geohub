// Dates in the data are text: `2026-12-28`, or with a time and its offset
// `2026-12-28T08:30+07:00`. With the offset the first ten characters stay the local date, which is
// what most of the app reads, and the moment is still exact.

/** Whether a value has a time worth showing. Imported dates often have midnight. */
export const hasTime = (v: unknown) =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v) &&
  !/[T ]00:00(:00(\.0+)?)?(Z|[+-]|$)/.test(v)

const two = (n: number) => String(n).padStart(2, '0')

export const localDate = (d: Date) =>
  `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`

/** For an input of the type `datetime-local`, in the time zone of the device. */
export function toLocalInput(v: unknown): string {
  if (typeof v !== 'string' || !v) return ''
  // A date alone would be read as midnight in UTC.
  const d = new Date(v.length === 10 ? `${v}T00:00` : v)
  return Number.isNaN(d.getTime())
    ? ''
    : `${localDate(d)}T${two(d.getHours())}:${two(d.getMinutes())}`
}

/** What such an input gives, with the offset of the device on that day. */
export function fromLocalInput(v: string): string {
  if (!v) return ''
  const east = -new Date(v).getTimezoneOffset()
  const abs = Math.abs(east)
  return `${v.slice(0, 16)}${east < 0 ? '-' : '+'}${two(Math.floor(abs / 60))}:${two(abs % 60)}`
}
