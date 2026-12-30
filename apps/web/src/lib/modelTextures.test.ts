import { describe, expect, it } from 'vitest'
import { PlaneGeometry } from 'three'
import { metresPerTexel, visibleDetail } from './modelTextures'

describe('the pictures of a model', () => {
  it('knows how large a pixel is on the surface', () => {
    // 40 by 40 metres on a picture of 1000 by 1000 pixels.
    expect(metresPerTexel(new PlaneGeometry(40, 40), 1000, 1000)).toBeCloseTo(0.04)
  })
  it('leaves shapes without a picture alone', () => {
    const g = new PlaneGeometry(1, 1)
    g.deleteAttribute('uv')
    expect(metresPerTexel(g, 10, 10)).toBeNull()
  })
  it('asks less of coarse tiles, and never more than the map can show', () => {
    expect(visibleDetail(9.6)).toBeCloseTo(0.3)
    expect(visibleDetail(0)).toBe(0.025)
  })
})
