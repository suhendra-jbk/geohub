// The form of a record in a collection without a map. A location is set in the form itself.
import { lazy, Suspense, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { PenLine } from 'lucide-react'
import type { CachedFeature, DatasetMeta, DeployedForm } from '../../field/db'
import type { Draft, SavedForm } from '../../field/forms'
import { LocationField, type Place } from '../../forms/LocationField'
import { describeGeometry, emptyGeometry } from '../../lib/geometryEdit'
import { tx } from '../../i18n'
import { FeatureForm } from './FeatureForm'
import type { Step } from './useReshape'

const ShapeMap = lazy(() => import('./ShapeMap'))

const kindOf = (type: string) =>
  /Polygon/i.test(type) ? 'polygon' : /Line/i.test(type) ? 'line' : 'point'

export function RecordForm({
  dataset,
  features,
  form,
  draft,
  resumed,
  onClose,
  onSaved
}: {
  dataset: DatasetMeta
  features: CachedFeature[]
  form?: DeployedForm | null
  draft: Draft
  resumed?: SavedForm
  onClose: () => void
  onSaved: (id: string | null) => void
}) {
  const spatial = dataset.geometryType !== 'none'
  const empty = emptyGeometry(kindOf(dataset.geometryType))
  const [step, setStep] = useState<Step | undefined>(() =>
    !spatial
      ? undefined
      : (resumed?.step ??
        (draft.geometry
          ? { geometry: draft.geometry, picked: null }
          : draft.id
            ? undefined // it never had a location: not a reason to refuse other changes
            : { geometry: empty, picked: null }))
  )
  const [changed, setChanged] = useState(!!resumed?.step)
  const [drawing, setDrawing] = useState(false)
  const change = (next: Step | undefined) => {
    setStep(next)
    setChanged(true)
  }
  const at = useMemo(
    (): Place | undefined =>
      step?.geometry.type === 'Point' && step.geometry.coordinates.length
        ? { geometry: step.geometry as Place['geometry'], accuracy: step.accuracy ?? null }
        : undefined,
    [step]
  )
  const geometry = step?.geometry ?? empty
  const measured = describeGeometry(geometry)

  return (
    <FeatureForm
      dataset={dataset}
      features={features}
      form={form}
      draft={draft}
      resumed={resumed}
      record={tx('Catatan', 'record')}
      shape={{ step, canUndo: changed }}
      location={(saving) =>
        !spatial ? null : geometry.type === 'Point' ? (
          <LocationField
            value={at}
            extent={dataset.extent}
            disabled={!dataset.canWrite}
            onChange={(p) =>
              change(
                p
                  ? {
                      geometry: p.geometry,
                      accuracy: p.accuracy && Math.round(p.accuracy * 10) / 10,
                      picked: null
                    }
                  : draft.id && !draft.geometry
                    ? undefined
                    : { geometry: empty, picked: null }
              )
            }
          />
        ) : (
          <div className="field-geometry">
            {measured && (
              <div className="field-geometry-value">
                <span>{measured.label}</span>
                <strong>{measured.value}</strong>
              </div>
            )}
            {dataset.canWrite && (
              <button
                type="button"
                className="field-btn ghost"
                disabled={saving}
                onClick={() => setDrawing(true)}
              >
                <PenLine size={16} strokeWidth={1.75} /> {tx('Gambar di peta', 'Draw on the map')}
              </button>
            )}
            {drawing &&
              createPortal(
                <Suspense fallback={<div className="field-shape" />}>
                  <ShapeMap
                    geometry={geometry}
                    extent={dataset.extent}
                    onDone={(g) => {
                      change({ geometry: g, picked: null })
                      setDrawing(false)
                    }}
                    onClose={() => setDrawing(false)}
                  />
                </Suspense>,
                document.querySelector('.field-collect') ?? document.body
              )}
          </div>
        )
      }
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}
