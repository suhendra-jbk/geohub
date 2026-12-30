// Makes the pictures of a model no finer than can be seen. Converters often simplify the shapes of
// the coarse levels but keep their pictures in full: the overview of one WebODM model of 60 ha took
// 4.5 GB of graphics memory, so most of it never appeared.

import { Mesh, Vector3, type BufferGeometry, type Object3D, type Texture } from 'three'

/** A tile gives way to finer ones once its error is this many pixels on the screen. */
export const ERROR_PIXELS = 16
/** Pixels of a picture for each pixel on a common screen: sharp screens have two. */
const SHARPNESS = 2
/** Metres to a pixel of the finest level; about what the closest zoom of the map shows. */
const FINEST = 0.025

/** The finest detail, in metres, that a tile with this error can show. */
export const visibleDetail = (geometricError: number) =>
  Math.max(geometricError / ERROR_PIXELS / SHARPNESS, FINEST)

/** Metres that a pixel of a picture covers on the surface, or null when it covers nothing. */
export function metresPerTexel(g: BufferGeometry, width: number, height: number): number | null {
  const { position, uv } = g.attributes
  if (!position || !uv) return null
  const corners = g.index?.count ?? position.count
  const at = (i: number) => (g.index ? g.index.getX(i) : i)
  const a = new Vector3()
  const b = new Vector3()
  const c = new Vector3()
  let surface = 0
  let picture = 0
  for (let i = 0; i + 2 < corners; i += 3) {
    const [p, q, r] = [at(i), at(i + 1), at(i + 2)]
    a.fromBufferAttribute(position, p)
    b.fromBufferAttribute(position, q).sub(a)
    c.fromBufferAttribute(position, r).sub(a)
    surface += b.cross(c).length()
    const u = uv.getX(p)
    const v = uv.getY(p)
    picture += Math.abs((uv.getX(q) - u) * (uv.getY(r) - v) - (uv.getX(r) - u) * (uv.getY(q) - v))
  }
  const texels = picture * width * height
  return texels > 0 && surface > 0 ? Math.sqrt(surface / texels) : null
}

/** Shrink the pictures of a tile to the detail it can show. */
export async function shrinkTextures(tile: Object3D, geometricError: number): Promise<void> {
  const finest = new Map<Texture, number>()
  tile.updateMatrixWorld()
  tile.traverse((o) => {
    if (!(o instanceof Mesh) || Array.isArray(o.material)) return
    const map = (o.material as { map?: Texture | null }).map
    if (!map || !(map.image instanceof ImageBitmap)) return
    const size = metresPerTexel(o.geometry, map.image.width, map.image.height)
    if (size === null) return
    const metres = size * o.matrixWorld.getMaxScaleOnAxis()
    finest.set(map, Math.min(finest.get(map) ?? Infinity, metres))
  })
  const detail = visibleDetail(geometricError)
  await Promise.all(
    [...finest].map(async ([map, metres]) => {
      const scale = metres / detail
      if (scale > 0.75) return
      const image = map.image as ImageBitmap
      map.image = await createImageBitmap(image, {
        resizeWidth: Math.max(4, Math.ceil(image.width * scale)),
        resizeHeight: Math.max(4, Math.ceil(image.height * scale)),
        resizeQuality: 'high',
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none'
      })
      image.close()
    })
  )
}
