import { describe, expect, it } from 'vitest'
import {
  familyOf,
  fieldChoices,
  metres,
  nextStat,
  toSettings,
  type AnalysisChoice,
  type Stat
} from './analysis'

describe('metres', () => {
  it('reads a distance with a point or a comma', () => {
    expect(metres('150', 'm')).toBe(150)
    expect(metres(' 1,5 ', 'km')).toBe(1500)
    expect(metres('100', 'km')).toBe(100_000)
  })
  it('refuses what the API refuses', () => {
    for (const t of ['', '0', '-5', 'abc', '1.000,5']) expect(metres(t, 'm')).toBeNull()
    expect(metres('101', 'km')).toBeNull()
  })
})

it('adds a statistic that is not there yet', () => {
  const fields = [
    { name: 'a', label: 'A' },
    { name: 'b', label: 'B' }
  ]
  const stats: Stat[] = []
  for (let s = nextStat(stats, fields); s; s = nextStat(stats, fields)) stats.push(s)
  expect(stats.map((s) => s.field + s.op).join()).toBe('asum,aavg,amin,amax,bsum,bavg,bmin,bmax')
  expect(nextStat([{ field: 'b', op: 'sum' }], fields)).toEqual({ field: 'b', op: 'avg' })
})

describe('datasets', () => {
  it('knows the geometry, single or multi', () => {
    const f = (geometry_type?: string) => familyOf({ config: { geometry_type } })
    expect([f('MultiPolygon'), f('LineString'), f('Point')]).toEqual(['polygon', 'line', 'point'])
    expect([f('Geometry'), f()]).toEqual([null, null])
  })
  it('offers number fields only, by their alias', () => {
    const schema = [
      { name: 'nama', dataType: 'text' },
      { name: 'daya', alias: 'Daya (W)', dataType: 'decimal' },
      { name: 'unit', alias: ' ', dataType: 'integer' }
    ]
    expect(fieldChoices({ config: { schema } })).toHaveLength(3)
    expect(fieldChoices({ config: { schema } }, true)).toEqual([
      { name: 'daya', label: 'Daya (W)' },
      { name: 'unit', label: 'unit' }
    ])
    expect(fieldChoices(undefined)).toEqual([])
  })
})

describe('toSettings', () => {
  const choice: AnalysisChoice = {
    tool: 'buffer',
    main: 'm',
    other: 'o',
    distanceM: 50,
    merge: true,
    field: '',
    stats: [{ field: 'daya', op: 'sum' }]
  }
  const of = (part: Partial<AnalysisChoice>) => toSettings({ ...choice, ...part })
  it('sends only what the tool uses', () => {
    expect(of({})).toEqual({ tool: 'buffer', input: 'm', distance_m: 50, dissolve: true })
    expect(of({ tool: 'clip' })).toEqual({ tool: 'clip', input: 'm', areas: 'o' })
    expect(of({ tool: 'summarize' })).toEqual({
      tool: 'summarize',
      features: 'm',
      areas: 'o',
      stats: choice.stats
    })
  })
  it('leaves out a field or distance that was not chosen', () => {
    expect(of({ tool: 'dissolve' })).toMatchObject({ input: 'm', field: null })
    expect(of({ tool: 'dissolve', field: 'blok' })).toMatchObject({ field: 'blok' })
    expect(of({ tool: 'join', distanceM: null })).toEqual({
      tool: 'join',
      input: 'm',
      source: 'o',
      distance_m: null
    })
  })
})
