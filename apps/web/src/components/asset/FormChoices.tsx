import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  collectedDatasets,
  type CollectedDataset,
  type FormBindings
} from '../../services/api/fieldDeployments'
import { publishedForms, type PublishedForm } from '../../services/api/forms'
import type { LayerItem } from '../../types/map'
import { tx } from '../../i18n'
import { errMsg } from './AssetPanels'

/** Which form officers fill in for each dataset they can edit; without one, the generated form. */
export function FormChoices({
  layers,
  value,
  disabled,
  onlyWithForms = false,
  onChange
}: {
  layers: LayerItem[]
  value: FormBindings
  disabled: boolean
  /** Leaves out datasets without a form to choose. */
  onlyWithForms?: boolean
  onChange: (dataset: string, form: string | null) => void
}) {
  const [found, setFound] = useState<(CollectedDataset & { forms: PublishedForm[] })[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  // The layers of a map are a new list on every render of the caller.
  const key = layers.map((l) => `${l.assetId}:${!!l.fieldEditable}`).join()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stable = useMemo(() => layers, [key])
  useEffect(() => {
    let alive = true
    collectedDatasets(stable)
      .then((list) =>
        Promise.all(list.map(async (d) => ({ ...d, forms: await publishedForms(d.id) })))
      )
      .then((list) => alive && setFound(list))
      .catch((e) => alive && setErr(errMsg(e)))
    return () => {
      alive = false
    }
  }, [stable])

  if (err) return <div className="gh-alert err">{err}</div>
  if (!found) return onlyWithForms ? null : <p className="gh-muted">{tx('Memuat…', 'Loading…')}</p>
  const rows = found.filter((d) => !onlyWithForms || d.forms.length)
  if (!rows.length)
    return onlyWithForms ? null : (
      <p className="gh-muted">
        {tx(
          'Belum ada layer yang bisa diedit di Field, jadi tidak ada yang diisi.',
          'No layer is editable in Field yet, so there is nothing to fill in.'
        )}
      </p>
    )
  return (
    <div className="ad-form-choices">
      {rows.map((d) => {
        const bound = value[d.id]
        const lost = !!bound && !d.forms.some((f) => f.id === bound)
        return (
          <div key={d.id}>
            <label>
              <span>{d.title}</span>
              <select
                className="ab-input"
                value={bound ?? ''}
                disabled={disabled}
                onChange={(e) => onChange(d.id, e.target.value || null)}
              >
                <option value="">
                  {tx('Form bawaan dari dataset', 'Form generated from the dataset')}
                </option>
                {lost && <option value={bound}>{tx('(tidak tersedia)', '(not available)')}</option>}
                {d.forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                  </option>
                ))}
              </select>
            </label>
            {lost && (
              <div className="gh-alert err">
                {tx(
                  'Formulir ini sudah dihapus atau Anda tidak punya akses. Pilih yang lain.',
                  'This form was deleted or you have no access to it. Choose another one.'
                )}
              </div>
            )}
            {!d.forms.length && !lost && (
              <Link className="small" to={`/catalogue/asset/add-form?dataset=${d.id}`}>
                {tx('Buat formulir untuk dataset ini', 'Make a form for this dataset')}
              </Link>
            )}
          </div>
        )
      })}
    </div>
  )
}
