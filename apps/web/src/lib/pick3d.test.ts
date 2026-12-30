import { describe, expect, it } from 'vitest'
import { buildingAt } from './pick3d'

// Seen from the south, tilted: north is up, and height moves a point up the screen.
const project = ([x, y]: GeoJSON.Position, z: number): [number, number, number] => [
  x,
  100 - y - z,
  1000 + y - z
]
const square = (y: number, hole = false) => [
  [[0, y], [10, y], [10, y + 10], [0, y + 10], [0, y]], // prettier-ignore
  ...(hole ? [[[3, y + 3], [7, y + 3], [7, y + 7], [3, y + 7], [3, y + 3]]] : []) // prettier-ignore
]

describe('buildings under a click', () => {
  it('finds walls and roofs where they are drawn', () => {
    expect(buildingAt(project, square(0), 0, 20, 5, 90)).not.toBeNull() // wall
    expect(buildingAt(project, square(0), 0, 20, 5, 75)).not.toBeNull() // roof
    expect(buildingAt(project, square(0), 0, 20, 5, 60)).toBeNull()
    expect(buildingAt(project, square(0), 0, 20, 11, 90)).toBeNull()
  })

  it('counts from the ground it stands on', () => {
    expect(buildingAt(project, square(0), 50, 70, 5, 90)).toBeNull()
    expect(buildingAt(project, square(0), 50, 70, 5, 40)).not.toBeNull()
  })

  it('puts the building in front first', () => {
    const front = buildingAt(project, square(0), 0, 40, 5, 70)!
    const behind = buildingAt(project, square(20), 0, 20, 5, 70)!
    expect(front).toBeLessThan(behind)
  })

  it('does not hit a flat courtyard', () => {
    expect(buildingAt(project, square(0, true), 0, 0, 5, 95)).toBeNull()
    expect(buildingAt(project, square(0, true), 0, 0, 1, 95)).not.toBeNull()
  })
})
