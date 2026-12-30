import { describe, expect, it } from 'vitest'
import { Matrix4, PerspectiveCamera, Vector3 } from 'three'
import type { LayerItem } from '../types/map'
import type { PortalAsset } from '../types/portal'
import { assetToDataset } from '../services/datasets'
import { fieldLayerMode } from './fieldLayers'
import { viewCamera } from './modelCamera'
import { isModelLayer } from './modelLayer'
import { flatLayers } from './scene3d'

const id = '3f0c9a4e-1111-4222-8333-444455556666'
const asset = (model: object) =>
  ({
    id,
    type: 'model',
    title: 'Gedung',
    description: '',
    tags: [],
    config: { model }
  }) as unknown as PortalAsset
const ready = { status: 'ready', bounds: [107.1, -6.4, 107.2, -6.3], heights: [31.7, 74.6] }

describe('a 3D model as a layer', () => {
  it('stands with its lowest point on the ground', () => {
    const d = assetToDataset(asset(ready))!
    expect(d).toMatchObject({ itemType: 'model', bounds: ready.bounds, model: { lowest: 31.7 } })
    expect(isModelLayer(d)).toBe(true)
  })
  it('is offered once it is processed', () => {
    expect(assetToDataset(asset({ status: 'processing' }))).toBeNull()
  })
  it('never reads a model from another address', () => {
    expect(isModelLayer({ itemType: 'model', url: 'https://example.com/tileset.json' })).toBe(false)
    expect(isModelLayer({ itemType: 'model', url: `/api/assets/${id}/model/../data` })).toBe(false)
  })
  it('is left out of flat maps, and has nothing to edit in Field', () => {
    const layer = { id: 'm', itemType: 'model', assetId: id } as LayerItem
    expect(flatLayers([layer])).toEqual([])
    expect(fieldLayerMode(layer)).toBe('online')
  })
})

describe('viewCamera', () => {
  it('sees what the map sees, from its place in metres', () => {
    // A map view with 4 pixels to the metre, 800 pixels from the ground.
    const projection = new Matrix4().makePerspective(-0.5, 0.5, 0.4, -0.4, 1, 5000)
    const view = new Matrix4()
      .makeTranslation(0, 0, -800)
      .multiply(new Matrix4().makeRotationX(-0.9))
      .multiply(new Matrix4().makeScale(4, 4, 4))
    const toClip = projection.clone().multiply(view)
    const camera = new PerspectiveCamera()
    viewCamera(camera, projection, toClip)

    const from = new Vector3().setFromMatrixPosition(camera.matrixWorld)
    expect(from.length()).toBeCloseTo(200)
    expect(new Vector3().setFromMatrixScale(camera.matrixWorld).x).toBeCloseTo(1)
    expect(camera.projectionMatrix.elements[5]).toBeCloseTo(projection.elements[5])
    const p = new Vector3(12, -7, 30)
    const seen = p
      .clone()
      .applyMatrix4(camera.matrixWorldInverse)
      .applyMatrix4(camera.projectionMatrix)
    const expected = p.clone().applyMatrix4(toClip)
    expect(seen.distanceTo(expected)).toBeLessThan(1e-9)
  })
})
