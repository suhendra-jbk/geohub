// Spatial analysis: a background job that writes a new dataset.
// Shapes follow apps/api/src/routes/analyses.rs and apps/api/src/analysis/mod.rs.

import type { PortalAsset } from '../../types/portal'
import { searchAssets } from './assets'
import { get, send } from './http'
import { isTable } from './relations'

export type StatOp = 'sum' | 'avg' | 'min' | 'max'
export interface Stat {
  field: string
  op: StatOp
}
export type AnalysisTool =
  | { tool: 'buffer'; input: string; distance_m: number; dissolve?: boolean }
  | { tool: 'summarize'; areas: string; features: string; stats?: Stat[] }

export interface Analysis {
  id: string
  status: 'queued' | 'running' | 'ok' | 'error'
  message: string | null
  result: { dataset_id: string; count: number } | null
}

/** What `config.analysis` of a result says about how it was made. */
export interface AnalysisRecord {
  settings: AnalysisTool
  at: string
}

/** The API's limits. */
export const MAX_DISTANCE_M = 100_000
export const MAX_STATS = 10

export const startAnalysis = (body: AnalysisTool & { title: string; folder?: string }) =>
  send<{ id: string }>('POST', '/api/analyses', body)

export const getAnalysis = (id: string) => get<Analysis>(`/api/analyses/${id}`)

export type Family = 'point' | 'line' | 'polygon'

/** The geometry a dataset says it holds; null when it does not say. */
export function familyOf(a: Pick<PortalAsset, 'config'>): Family | null {
  const t = String(a.config?.geometry_type ?? '').toLowerCase()
  if (t.includes('polygon')) return 'polygon'
  if (t.includes('line')) return 'line'
  return t.includes('point') ? 'point' : null
}

export interface NumberField {
  name: string
  label: string
}

/** The fields statistics can be made of. */
export function numberFields(a: Pick<PortalAsset, 'config'> | undefined): NumberField[] {
  const schema = a?.config?.schema
  if (!Array.isArray(schema)) return []
  return (schema as { name: string; alias?: string; dataType?: string }[])
    .filter((f) => ['integer', 'decimal'].includes(f.dataType ?? ''))
    .map((f) => ({ name: f.name, label: f.alias?.trim() || f.name }))
}

/** A distance as typed (`1,5` is as good as `1.5`), in metres; null when it cannot be used. */
export function metres(text: string, unit: 'm' | 'km'): number | null {
  const t = text.trim().replace(',', '.')
  const n = t ? Number(t) * (unit === 'km' ? 1000 : 1) : NaN
  return n > 0 && n <= MAX_DISTANCE_M ? n : null
}

/** Every dataset with geometry the user can open, by title. */
export async function analysisInputs(): Promise<PortalAsset[]> {
  const all: PortalAsset[] = []
  for (;;) {
    const { items, total } = await searchAssets({
      type: 'dataset',
      sort: 'title',
      limit: 200,
      offset: all.length
    })
    all.push(...items)
    if (items.length === 0 || all.length >= total) break
  }
  return all.filter((a) => !isTable(a))
}
