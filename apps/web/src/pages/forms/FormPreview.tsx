import { useEffect, useRef, useState } from 'react'
import { MapPin } from 'lucide-react'
import type { Target } from '../../forms/draft'
import { LocationField, type Place } from '../../forms/LocationField'
import {
  check,
  itemsOf,
  startValues,
  type Answers,
  type Definition,
  type Question
} from '../../forms/model'
import { Questions } from '../../forms/Questions'
import { tx } from '../../i18n'
import '../../styles/field.css'

/** Lines and areas are only drawn on the map of GeoHub Field. */
export const asksPoint = (q: Question, target: Target | null) =>
  (target?.geometry ?? q.geometry ?? 'Point').endsWith('Point')

export const PlaceHint = () => (
  <div className="fm-place">
    <MapPin size={20} strokeWidth={1.75} />
    {tx('Digambar di peta GeoHub Field', 'Drawn on the map of GeoHub Field')}
  </div>
)

/** The form as officers see it, on a phone. Nothing that is filled in here is stored. */
export function FormPreview({
  title,
  definition,
  target
}: {
  title: string
  definition: Definition
  target: Target | null
}) {
  const items = itemsOf(definition, target?.fields)
  const [answers, setAnswers] = useState<Answers>(() => ({ values: startValues(items), files: {} }))
  const [said, setSaid] = useState<{ bad: string[]; why: string } | 'ok' | null>(null)
  const phone = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (said && said !== 'ok')
      phone.current?.querySelector('.bad')?.scrollIntoView({ block: 'nearest' })
  }, [said])
  const change = (next: Partial<Answers>) => {
    setAnswers((a) => ({ ...a, ...next }))
    setSaid(null)
  }
  // GPS answers later, when other questions may have been filled in.
  const set = (key: string, v: unknown) => {
    setAnswers((a) => ({ ...a, values: { ...a.values, [key]: v } }))
    setSaid(null)
  }
  return (
    <section className="fm-preview" aria-label={tx('Pratinjau', 'Preview')}>
      <div className="fm-phone" ref={phone}>
        <header>
          <strong>{title}</strong>
          <button
            type="button"
            className="field-btn"
            onClick={() => setSaid(check(items, answers, (q) => asksPoint(q, target)) ?? 'ok')}
          >
            {tx('Coba simpan', 'Try to save')}
          </button>
        </header>
        <div className="field-form">
          {said && said !== 'ok' && (
            <div className="field-note err" role="alert">
              {said.why}
            </div>
          )}
          {said === 'ok' && (
            <div className="field-note" role="status">
              {tx(
                'Isian ini lengkap. Pratinjau tidak menyimpannya.',
                'This is complete. The preview does not store it.'
              )}
            </div>
          )}
          {!items.length && (
            <p className="muted small">
              {tx('Pertanyaannya tampil di sini.', 'The questions show here.')}
            </p>
          )}
          <Questions
            items={items}
            answers={answers}
            bad={said && said !== 'ok' ? said.bad : []}
            location={(q) =>
              asksPoint(q, target) ? (
                <LocationField
                  value={answers.values[q.key] as Place | undefined}
                  extent={target?.extent}
                  onChange={(p) => set(q.key, p)}
                />
              ) : (
                <PlaceHint />
              )
            }
            onValue={set}
            onFiles={(id, files) => change({ files: { ...answers.files, [id]: files } })}
          />
        </div>
      </div>
      <div className="fm-preview-foot">
        <span className="gh-muted small">
          {tx('Pratinjau tidak menyimpan data.', 'The preview stores nothing.')}
        </span>
        <button
          type="button"
          className="gh-btn ghost"
          onClick={() => change({ values: startValues(items), files: {} })}
        >
          {tx('Kosongkan', 'Clear')}
        </button>
      </div>
    </section>
  )
}
