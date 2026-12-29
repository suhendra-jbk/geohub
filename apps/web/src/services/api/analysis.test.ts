import { describe, expect, it } from 'vitest'
import { familyOf, metres, numberFields } from './analysis'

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
    expect(numberFields({ config: { schema } })).toEqual([
      { name: 'daya', label: 'Daya (W)' },
      { name: 'unit', label: 'unit' }
    ])
    expect(numberFields(undefined)).toEqual([])
  })
})
