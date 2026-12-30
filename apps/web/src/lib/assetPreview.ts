import type { PortalAsset } from '../types/portal'

interface Status {
  status?: string
}

/**
 * What a map preview of the asset can draw itself: its features, raster or model. Null for every other
 * asset (a map, app, service, file, table, …), which then gets no preview at all.
 */
export function previewKind(
  a: Pick<PortalAsset, 'type' | 'config'>
): 'features' | 'raster' | 'model' | null {
  const c = (a.config ?? {}) as { geometry_type?: string; raster?: Status; model?: Status }
  if (a.type === 'raster') return c.raster?.status === 'ready' ? 'raster' : null
  if (a.type === 'model') return c.model?.status === 'ready' ? 'model' : null
  if (a.type === 'dataset') return c.geometry_type === 'none' ? null : 'features'
  return null
}
