// What is still on this device only: queued edits and attachments, described for people.
import {
  db,
  featureKey,
  type CachedFeature,
  type ConflictRecord,
  type DatasetMeta,
  type DeploymentMeta,
  type PendingBlob,
  type QueuedOp
} from './db'
import { filledIn, shortId } from './records'

/** Something on this device that can be opened. */
interface Spot {
  assetId: string
  featureId: string
  onMap: boolean
}

export interface UnsentItem {
  key: string
  assetId: string
  featureId: string
  kind: 'new' | 'changed' | 'deleted' | 'file'
  /** Dataset title. */
  dataset: string
  /** First filled-in attribute of the feature, or a short id. */
  name: string
  /** `changed`: the fields that were edited. */
  fields: string[]
  /** `changed`: the geometry was edited too. */
  reshaped: boolean
  filename?: string
  /** The record itself, then the parents it is reached through. Empty when it is deleted. */
  spots: Spot[]
  /** The server refused it, or it waits for its parent. */
  issue?: ConflictRecord
  at: string
}

/** What came of a saved feature after a sync: on the server, still here, or stopped by a problem. */
export async function outcomeOf(featureId: string): Promise<'sent' | 'waiting' | 'issue'> {
  if ((await db.all<ConflictRecord>('conflicts')).some((c) => c.id === featureId)) return 'issue'
  const queued =
    (await db.all<QueuedOp>('queue')).some((q) => q.id === featureId) ||
    (await db.all<PendingBlob>('blobs')).some((b) => b.featureId === featureId)
  return queued ? 'waiting' : 'sent'
}

/** Where it can be opened: a map only shows what has a place on it. */
export function linkOf(item: UnsentItem, deployments: DeploymentMeta[]): string | undefined {
  for (const s of item.spots) {
    const d = deployments.find(
      (x) => x.status !== 'partial' && s.assetId in x.datasets && (x.targets || s.onMap)
    )
    if (d) return `/field/${d.id}?feature=${s.assetId}:${s.featureId}`
  }
}

/** Everything waiting to be sent, newest first. */
export async function listUnsent(): Promise<UnsentItem[]> {
  const metas = new Map((await db.all<DatasetMeta>('datasets')).map((m) => [m.id, m]))
  const issues = new Map((await db.all<ConflictRecord>('conflicts')).map((c) => [c.key, c]))

  const describe = async (assetId: string, id: string, was?: Record<string, unknown> | null) => {
    const meta = metas.get(assetId)
    const cached = await db.get<CachedFeature>('features', featureKey(assetId, id))
    const props = cached?.feature.properties ?? was ?? {}
    const spots: Spot[] = []
    const add = (dataset: string, row: CachedFeature | undefined) => {
      if (row) spots.push({ assetId: dataset, featureId: row.id, onMap: !!row.feature.geometry })
    }
    add(assetId, cached)
    if (cached)
      for (const parent of metas.values())
        for (const r of parent.relations ?? [])
          if (r.childId === assetId && props[r.childKey])
            add(
              parent.id,
              await db.get('features', featureKey(parent.id, String(props[r.childKey])))
            )
    return {
      assetId,
      featureId: id,
      dataset: meta?.title ?? assetId.slice(0, 8),
      name: filledIn(props, meta?.schema)[0] ?? shortId(id),
      spots
    }
  }

  const items: UnsentItem[] = []
  for (const op of await db.all<QueuedOp>('queue')) {
    const schema = metas.get(op.assetId)?.schema ?? []
    const changed = op.op === 'upsert' && op.base_version !== null
    items.push({
      ...(await describe(op.assetId, op.id, op.op === 'delete' ? op.was : null)),
      key: `op:${op.seq}`,
      kind: op.op === 'delete' ? 'deleted' : changed ? 'changed' : 'new',
      fields: changed
        ? Object.keys(op.properties)
            .filter((k) => !k.startsWith('_'))
            .map((k) => schema.find((f) => f.name === k)?.alias || k)
        : [],
      reshaped: changed && !!op.geometry,
      issue: issues.get(`held:${op.id}`) ?? issues.get(`wait:${op.id}`),
      at: op.at
    })
  }
  for (const b of await db.all<PendingBlob>('blobs'))
    items.push({
      ...(await describe(b.assetId, b.featureId)),
      key: `file:${b.id}`,
      kind: 'file',
      fields: [],
      reshaped: false,
      filename: b.filename,
      issue: issues.get(`blob:${b.id}`),
      at: b.at
    })
  return items.sort((a, b) => b.at.localeCompare(a.at))
}
