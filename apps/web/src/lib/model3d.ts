// Draws a 3D Tiles model inside MapLibre, with three.js on the map's own WebGL context.
// Heavy: import it only through lib/modelLayer.ts.

import * as maplibregl from 'maplibre-gl'
import {
  AmbientLight,
  DirectionalLight,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
  type Material,
  type Object3D
} from 'three'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import dracoJs from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url'
import dracoWasm from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url'
import { TilesRenderer, WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/plugins'
import { BASE, raw } from '../services/api/http'
import { viewCamera } from './modelCamera'
import { ERROR_PIXELS, shrinkTextures } from './modelTextures'

export interface ModelView {
  visible: boolean
  opacity: number
  /** Height of the model's lowest point, in metres above the ellipsoid. It is put on the ground. */
  lowest: number
  /** Metres to raise the model from there; negative lowers it. */
  offset: number
}

/** Bytes for the tiles of all models: less where the device tells it has little. */
const MEMORY = ((navigator as { deviceMemory?: number }).deviceMemory ?? 4) >= 8 ? 1e9 : 5e8

type Bounds = [number, number, number, number]

/** One per map: every model of a map draws with the same renderer. */
const renderers = new WeakMap<maplibregl.Map, WebGLRenderer>()
function rendererOf(map: maplibregl.Map, gl: WebGL2RenderingContext): WebGLRenderer {
  let r = renderers.get(map)
  if (!r) {
    r = new WebGLRenderer({ canvas: map.getCanvas(), context: gl })
    r.autoClear = false
    const made = r
    map.once('remove', () => made.dispose())
    renderers.set(map, r)
  }
  return r
}

let draco: DRACOLoader | undefined
const dracoLoader = () =>
  (draco ??= new DRACOLoader().setDecoderPath({ js: dracoJs, wasm: dracoWasm }))

/** The lowest ground under the model, so that a slope does not leave it in the air. */
function groundUnder(map: maplibregl.Map, [w, s, e, n]: Bounds): number {
  if (!map.getTerrain()) return 0
  let low = Infinity
  for (const x of [0, 0.5, 1])
    for (const y of [0, 0.5, 1]) {
      const h = map.queryTerrainElevation([w + (e - w) * x, s + (n - s) * y])
      if (h !== null && h < low) low = h
    }
  return Number.isFinite(low) ? low : 0
}

/** Photographed surfaces already hold their light and shade: show them as they are. */
function asPhotographed(m: Material): Material {
  if (!(m instanceof MeshStandardMaterial)) return m
  if (!m.map) {
    // Metal without surroundings to reflect would be black.
    m.metalness = 0
    return m
  }
  const { map, side, alphaTest, vertexColors, transparent, opacity } = m
  return new MeshBasicMaterial({ map, side, alphaTest, vertexColors, transparent, opacity })
}

export class ModelLayer implements maplibregl.CustomLayerInterface {
  readonly type = 'custom'
  readonly renderingMode = '3d'
  private view: ModelView = { visible: true, opacity: 1, lowest: 0, offset: 0 }
  private map?: maplibregl.Map
  private renderer?: WebGLRenderer
  private tiles?: TilesRenderer
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera()
  private readonly models = new Set<Object3D>()
  private readonly bounds: Bounds

  constructor(
    readonly id: string,
    readonly url: string,
    bounds: Bounds | undefined
  ) {
    this.bounds = bounds ?? [0, 0, 0, 0]
    this.camera.matrixAutoUpdate = false
    this.camera.matrixWorldAutoUpdate = false
    // Only for models without photographs.
    const sun = new DirectionalLight(0xffffff, 2)
    sun.position.set(-0.6, -0.5, 1)
    this.scene.add(new AmbientLight(0xffffff, 1.6), sun)
  }

  show(view: ModelView): void {
    const faded = view.opacity !== this.view.opacity
    this.view = view
    if (faded) for (const m of this.models) this.fade(m)
    this.map?.triggerRepaint()
  }

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map
    // MapLibre does not remove the layers of a map that is closed. Tiles share one cache, so what
    // a closed map leaves there would keep the next map from loading its own.
    map.once('remove', this.release)
    this.renderer = rendererOf(map, gl as WebGL2RenderingContext)
    const origin = new URL(BASE || '/', window.location.href).origin
    const tiles = new TilesRenderer(origin + this.url)
    tiles.registerPlugin(
      new GLTFExtensionsPlugin({
        dracoLoader: dracoLoader(),
        meshoptDecoder: MeshoptDecoder,
        autoDispose: false
      })
    )
    // Files of the model go through the API client, which signs them in. Nothing else gets the token.
    const own = origin + this.url.replace(/tileset\.json$/, '')
    tiles.registerPlugin({
      fetchData: (url: string, init: RequestInit) =>
        url.startsWith(own)
          ? raw(url.slice(origin.length), { signal: init.signal })
          : fetch(url, init)
    })
    tiles.registerPlugin({
      processTileModel: (scene: Object3D, tile: { geometricError: number }) => {
        scene.traverse((o) => {
          if (!(o instanceof Mesh)) return
          o.material = Array.isArray(o.material)
            ? o.material.map(asPhotographed)
            : asPhotographed(o.material)
        })
        return shrinkTextures(scene, tile.geometricError)
      }
    })
    tiles.errorTarget = ERROR_PIXELS
    // Tiles beyond this do not appear at all, so it is what a map with a few models needs.
    tiles.lruCache.maxBytesSize = MEMORY
    tiles.lruCache.minBytesSize = MEMORY * 0.75
    tiles.setCamera(this.camera)

    // The scene is in metres east, north and up from the middle of the model.
    const [w, s, e, n] = this.bounds
    WGS84_ELLIPSOID.getEastNorthUpFrame(
      MathUtils.degToRad((s + n) / 2),
      MathUtils.degToRad((w + e) / 2),
      0,
      tiles.group.matrix
    )
    tiles.group.matrix.invert()
    tiles.group.matrixAutoUpdate = false
    this.scene.add(tiles.group)
    this.scene.updateMatrixWorld(true)

    const repaint = () => map.triggerRepaint()
    tiles.addEventListener('needs-update', repaint)
    tiles.addEventListener('load-tileset', repaint)
    tiles.addEventListener('load-model', ({ scene }: { scene: Object3D }) => {
      this.models.add(scene)
      this.fade(scene)
      repaint()
    })
    tiles.addEventListener('dispose-model', ({ scene }: { scene: Object3D }) => {
      this.models.delete(scene)
    })
    tiles.addEventListener('load-error', ({ url, error }: { url: string | URL; error: Error }) =>
      console.warn('3D model: ' + url, error)
    )
    this.tiles = tiles
  }

  onRemove(): void {
    this.map?.off('remove', this.release)
    this.tiles?.dispose()
    this.tiles = undefined
    this.map = undefined
  }

  private readonly release = () => this.onRemove()

  render(_gl: unknown, args: maplibregl.CustomRenderMethodInput): void {
    const { map, renderer, tiles, view } = this
    if (!map || !renderer || !tiles || !view.visible || view.opacity <= 0) return
    const [w, s, e, n] = this.bounds
    const at = maplibregl.MercatorCoordinate.fromLngLat([(w + e) / 2, (s + n) / 2])
    const k = at.meterInMercatorCoordinateUnits()
    const up = groundUnder(map, this.bounds) - view.lowest + view.offset
    const toMap = new Matrix4()
      .makeTranslation(at.x, at.y, up * k)
      .multiply(new Matrix4().makeScale(k, -k, k))
    viewCamera(
      this.camera,
      new Matrix4().fromArray(args.projectionMatrix),
      new Matrix4().fromArray(args.defaultProjectionData.mainMatrix).multiply(toMap)
    )

    const { width, height } = map.getCanvas()
    tiles.setResolution(
      this.camera,
      map.getContainer().clientWidth,
      map.getContainer().clientHeight
    )
    tiles.update()
    renderer.resetState()
    renderer.setPixelRatio(1)
    renderer.setViewport(0, 0, width, height)
    renderer.render(this.scene, this.camera)
    renderer.resetState()
  }

  private fade(model: Object3D): void {
    const { opacity } = this.view
    eachMaterial(model, (m) => {
      const own = (m.userData.own ??= { opacity: m.opacity, transparent: m.transparent })
      m.opacity = own.opacity * opacity
      const transparent = own.transparent || opacity < 1
      if (transparent !== m.transparent) {
        m.transparent = transparent
        m.needsUpdate = true
      }
    })
  }
}

function eachMaterial(root: Object3D, f: (m: Material) => void): void {
  root.traverse((o) => {
    const m = (o as Mesh).material as Material | Material[] | undefined
    if (m) (Array.isArray(m) ? m : [m]).forEach(f)
  })
}
