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
/** In the order they are offered. */
export const STAT_OPS: StatOp[] = ['sum', 'avg', 'min', 'max']

/** A statistic that is not chosen yet: another one of the last field, else of the next field. */
export function nextStat(stats: Stat[], fields: FieldChoice[]): Stat | undefined {
  const last = fields.filter((f) => f.name === stats[stats.length - 1]?.field)
  return [...last, ...fields]
    .flatMap((f) => STAT_OPS.map((op) => ({ field: f.name, op })))
    .find((n) => !stats.some((s) => s.field === n.field && s.op === n.op))
}

export type AnalysisTool =
  | { tool: 'buffer'; input: string; distance_m: number; dissolve?: boolean }
  | { tool: 'summarize'; areas: string; features: string; stats?: Stat[] }
  | { tool: 'clip'; input: string; areas: string }
  | { tool: 'intersect'; input: string; areas: string }
  | { tool: 'dissolve'; input: string; field?: string | null; stats?: Stat[] }
  | { tool: 'join'; input: string; source: string; distance_m?: number | null }
export type ToolId = AnalysisTool['tool']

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

export interface FieldChoice {
  name: string
  label: string
}

/** The fields of a dataset, to choose from. */
export function fieldChoices(
  a: Pick<PortalAsset, 'config'> | undefined,
  numbersOnly = false
): FieldChoice[] {
  const schema = a?.config?.schema
  if (!Array.isArray(schema)) return []
  return (schema as { name: string; alias?: string; dataType?: string }[])
    .filter((f) => !numbersOnly || ['integer', 'decimal'].includes(f.dataType ?? ''))
    .map((f) => ({ name: f.name, label: f.alias?.trim() || f.name }))
}

/** A distance as typed (`1,5` is as good as `1.5`), in metres; null when it cannot be used. */
export function metres(text: string, unit: 'm' | 'km'): number | null {
  const t = text.trim().replace(',', '.')
  const n = t ? Number(t) * (unit === 'km' ? 1000 : 1) : NaN
  return n > 0 && n <= MAX_DISTANCE_M ? n : null
}

/** What the form holds: the main dataset, the second one, and the settings of all tools. */
export interface AnalysisChoice {
  tool: ToolId
  main: string
  other: string
  distanceM: number | null
  merge: boolean
  field: string
  stats: Stat[]
}

/** The request for a choice: only what its tool uses. */
export function toSettings(c: AnalysisChoice): AnalysisTool {
  const { tool, main, other, stats } = c
  switch (tool) {
    case 'buffer':
      return { tool, input: main, distance_m: c.distanceM ?? 0, dissolve: c.merge }
    case 'summarize':
      return { tool, features: main, areas: other, stats }
    case 'clip':
    case 'intersect':
      return { tool, input: main, areas: other }
    case 'dissolve':
      return { tool, input: main, field: c.field || null, stats }
    case 'join':
      return { tool, input: main, source: other, distance_m: c.distanceM }
  }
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
