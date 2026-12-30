import type { PerspectiveCamera } from 'three'
import { Matrix4 } from 'three'

/**
 * Set a camera to the view of the map. `projection` is the map's, whose unit is a pixel;
 * `toClip` takes a point of the scene, in metres, to the screen. The camera gets both in metres,
 * so that its place is a place in the scene: the choice of tiles depends on the distance to it.
 */
export function viewCamera(camera: PerspectiveCamera, projection: Matrix4, toClip: Matrix4): void {
  const view = projection.clone().invert().multiply(toClip)
  const pixelsPerMetre = Math.cbrt(view.determinant())
  // Clip coordinates may be scaled freely; dividing them keeps the field of view as it was.
  const p = projection.elements
  camera.projectionMatrix.copy(projection)
  for (const i of [12, 13, 14, 15]) camera.projectionMatrix.elements[i] = p[i] / pixelsPerMetre
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
  const scale = 1 / pixelsPerMetre
  camera.matrixWorldInverse.copy(new Matrix4().makeScale(scale, scale, scale).multiply(view))
  camera.matrixWorld.copy(camera.matrixWorldInverse).invert()
}
