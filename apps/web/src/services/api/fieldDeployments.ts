// Field collections: assets of type `field` that offer a map, or datasets
// without a map, to GeoHub Field ("deployment" in code).
import type { AssetShare, PortalAsset } from '../../types/portal'
import type { LayerItem } from '../../types/map'
import { fieldLayerMode } from '../../lib/fieldLayers'
import {
  createAsset,
  effectiveAccess,
  fetchAsset,
  listPolicies,
  listShares,
  putShare,
  searchAssets,
  updateAsset
} from './assets'
import { ApiError } from './http'
import { listRelations } from './relations'
import { tx } from '../../i18n'

export const deploymentMapId = (a: PortalAsset): string => String(a.config?.mapId ?? '')
/** The datasets of a collection without a map; null when it has one. */
export const deploymentTargets = (a: PortalAsset): string[] | null =>
  Array.isArray(a.config?.targets)
    ? a.config.targets.map((t: { datasetId: string }) => t.datasetId)
    : null
const asTargets = (ids: string[]) => ids.map((datasetId) => ({ datasetId }))

export const fieldUrl = (id: string): string => `${window.location.origin}/field/${id}`

/** The form officers fill in, by dataset. */
export type FormBindings = Record<string, string>
export const formBindingsOf = (a: PortalAsset): FormBindings =>
  (a.config?.formBindings as FormBindings | undefined) ?? {}

export const createDeployment = (
  what: { mapId: string } | { targets: string[] },
  title: string,
  description: string,
  folder?: string,
  formBindings: FormBindings = {}
): Promise<PortalAsset> =>
  createAsset({
    title,
    description,
    type: 'field',
    folder: folder || undefined,
    tags: ['field'],
    config: {
      version: 1,
      ...('mapId' in what ? what : { targets: asTargets(what.targets) }),
      ...(Object.keys(formBindings).length > 0 && { formBindings })
    }
  })

/** Null goes back to the generated form. Reads the collection first: the config is stored whole. */
export async function bindForm(id: string, dataset: string, form: string | null) {
  const now = await fetchAsset(id)
  const formBindings = { ...formBindingsOf(now) }
  if (form) formBindings[dataset] = form
  else delete formBindings[dataset]
  return updateAsset(id, { config: { ...now.config, formBindings } })
}

export interface CollectedDataset {
  id: string
  title: string
}
/** The datasets behind the layers officers can edit. */
export const editableDatasets = (layers: LayerItem[]): CollectedDataset[] =>
  layers
    .filter((l) => l.fieldEditable && fieldLayerMode(l) === 'dataset')
    .map((l) => ({ id: l.assetId!, title: l.name }))

/** Everything officers can add to: these datasets and their related tables. */
export async function collectedDatasets(datasets: CollectedDataset[]): Promise<CollectedDataset[]> {
  const found = new Map<string, string>()
  for (const d of datasets) {
    const relations = await visible(listRelations(d.id))
    if (!relations) continue // no access: nothing to choose either
    found.set(d.id, d.title)
    for (const r of relations)
      if (r.role === 'parent' && !found.has(r.other.id)) found.set(r.other.id, r.other.title)
  }
  return [...found].map(([id, title]) => ({ id, title }))
}

async function deployments(keep: (a: PortalAsset) => boolean): Promise<PortalAsset[]> {
  const found: PortalAsset[] = []
  for (let offset = 0; ; offset += 200) {
    const { items, total } = await searchAssets({ type: 'field', limit: 200, offset })
    found.push(...items.filter(keep))
    if (!items.length || offset + items.length >= total) return found
  }
}
/** The deployments of a map that the user can see. */
export const deploymentsOf = (mapId: string) => deployments((a) => deploymentMapId(a) === mapId)

/** The collections without a map that the user can add a form to. */
export async function editableCollections(): Promise<PortalAsset[]> {
  // The list does not say what the user may do with an item.
  const found = await deployments((a) => !!deploymentTargets(a))
  const items = await Promise.all(found.map((a) => visible(fetchAsset(a.id))))
  return items.filter(
    (a) => a !== null && (a.permission === 'edit' || a.permission === 'manage')
  ) as PortalAsset[]
}

/** Null for a dataset that was deleted or that the user cannot see. */
export const targetDatasets = (ids: string[]) =>
  Promise.all(ids.map(async (id) => ({ id, asset: await visible(fetchAsset(id)) })))

/** A related table whose key may not stay empty can only be filled in from its parent. */
export async function withParents(dataset: string): Promise<string[]> {
  const [asset, relations] = await Promise.all([fetchAsset(dataset), listRelations(dataset)])
  const schema = (Array.isArray(asset.config?.schema) ? asset.config.schema : []) as {
    name: string
    nullable?: boolean
  }[]
  const parents = relations
    .filter(
      (r) =>
        r.role === 'child' && schema.some((f) => f.name === r.child_key && f.nullable === false)
    )
    .map((r) => r.other.id)
  return [...new Set([...parents, dataset])]
}

/** Reads the collection first: the config is stored whole. */
export async function addTarget(id: string, datasets: string[], forms: FormBindings) {
  const now = await fetchAsset(id)
  const targets = [...new Set([...(deploymentTargets(now) ?? []), ...datasets])]
  return updateAsset(id, {
    config: {
      ...now.config,
      targets: asTargets(targets),
      formBindings: { ...formBindingsOf(now), ...forms }
    }
  })
}
export async function removeTarget(id: string, dataset: string) {
  const now = await fetchAsset(id)
  const formBindings = { ...formBindingsOf(now) }
  delete formBindings[dataset]
  const targets = (deploymentTargets(now) ?? []).filter((t) => t !== dataset)
  return updateAsset(id, { config: { ...now.config, targets: asTargets(targets), formBindings } })
}

export interface MissingGrant {
  assetId: string
  title: string
  principalType: 'user' | 'team'
  principalId: string
  principalName: string
  need: 'view' | 'edit'
  expiresAt: string | null
  /**
   * A share cannot fix it. `owner`: only the item's owner can check and share. `limited`: shared, but the
   * person's role or the data policies refuse. `policies`: shared with the team, but the item has data
   * policies, which can only be checked per person.
   */
  blocked?: 'owner' | 'limited' | 'policies'
}

export interface AccessCheck {
  missing: MissingGrant[]
  /** Items that stay private while the deployment is open to the organization. */
  hidden: string[]
  /** Editable layers the organization can only view: visibility never gives edit. */
  viewOnly: string[]
  /** Items with data policies, while the deployment is open to the organization. */
  restricted: string[]
  /** Shared with nobody and private: only its owner can open it. */
  unshared: boolean
}

const RANK: Record<string, number> = { none: 0, view: 1, edit: 2, manage: 3 }
/** Null when the item is not there for the caller; any other failure is a failed check. */
const visible = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e) => {
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null
    throw e
  })
const live = (s: AssetShare) => !s.expires_at || new Date(s.expires_at) > new Date()
/** The later of two expiry dates; null never expires. */
const later = (a: string | null, b: string | null) =>
  a === null || b === null ? null : new Date(a) > new Date(b) ? a : b

interface Needed {
  id: string
  title: string
  need: 'view' | 'edit'
  data: boolean
}

/**
 * The map with its hosted datasets, or the datasets alone, their related tables, and the forms, with
 * the access needed.
 */
async function neededAssets(deployment: PortalAsset): Promise<Needed[]> {
  const out = new Map<string, Needed>()
  const add = (n: Needed) => {
    const had = out.get(n.id)
    if (!had || n.need === 'edit') out.set(n.id, n)
  }
  const datasets: Omit<Needed, 'data'>[] = []
  const targets = deploymentTargets(deployment)
  if (targets) for (const id of targets) datasets.push({ id, title: 'Dataset', need: 'edit' })
  else {
    const map = await fetchAsset(deploymentMapId(deployment))
    add({ id: map.id, title: map.title, need: 'view', data: false })
    const layers = (Array.isArray(map.config?.layers) ? map.config.layers : []) as LayerItem[]
    for (const l of layers)
      if (fieldLayerMode(l) === 'dataset')
        datasets.push({ id: l.assetId!, title: l.name, need: l.fieldEditable ? 'edit' : 'view' })
  }
  for (const { need, ...d } of datasets) {
    add({ ...d, need, data: true })
    const relations = (await visible(listRelations(d.id))) ?? []
    for (const r of relations)
      if (r.role === 'parent') add({ id: r.other.id, title: r.other.title, need, data: true })
  }
  for (const [dataset, id] of Object.entries(formBindingsOf(deployment)))
    if (out.get(dataset)?.need === 'edit')
      add({ id, title: tx('Formulir', 'Form'), need: 'view', data: false })
  return [...out.values()]
}

/** Who the deployment is shared with but cannot reach its map or datasets. */
export async function checkAccess(deployment: PortalAsset): Promise<AccessCheck> {
  const [needed, allShares] = await Promise.all([
    neededAssets(deployment),
    listShares(deployment.id)
  ])
  const shares = allShares.filter(live)
  const missing: MissingGrant[] = []
  const hidden: string[] = []
  const viewOnly: string[] = []
  const restricted: string[] = []
  const orgWide = deployment.access !== 'private'

  for (const n of needed) {
    const asset = await visible(fetchAsset(n.id))
    const open = !!asset && asset.access !== 'private'
    const manage = asset?.permission === 'manage'
    const existing = manage ? await listShares(n.id) : []
    const policies = manage && n.data ? await listPolicies(n.id) : []
    if (orgWide) {
      const title = asset?.title ?? n.title
      if (!open) hidden.push(title)
      else if (n.need === 'edit') viewOnly.push(title)
      if (open && policies.length) restricted.push(title)
    }

    const checks = shares.map(async (s): Promise<MissingGrant | null> => {
      const had = existing.find(
        (e) => e.principal_type === s.principal_type && e.principal_id === s.principal_id && live(e)
      )
      const grant: MissingGrant = {
        assetId: n.id,
        title: asset?.title ?? n.title,
        principalType: s.principal_type,
        principalId: s.principal_id,
        principalName: s.principal_name ?? s.principal_id.slice(0, 8),
        need: n.need,
        // Never shorten a share that is already there.
        expiresAt: had ? later(had.expires_at, s.expires_at) : s.expires_at
      }
      const byVisibility = open && n.need === 'view'
      if (!manage) return byVisibility ? null : { ...grant, blocked: 'owner' }
      if (s.principal_type === 'team') {
        if (!byVisibility && !(had && RANK[had.permission] >= RANK[n.need])) return grant
        return policies.length ? { ...grant, blocked: 'policies' } : null
      }
      const access = await effectiveAccess(n.id, s.principal_id)
      const shared = RANK[access.permission ?? 'none'] >= RANK[n.need]
      if (!shared) return grant
      const works = !n.data || (n.need === 'edit' ? access.can_write : access.can_read)
      return works ? null : { ...grant, blocked: 'limited' }
    })
    missing.push(...(await Promise.all(checks)).filter((g) => g !== null))
  }
  return { missing, hidden, viewOnly, restricted, unshared: !orgWide && !shares.length }
}

const grantKey = (g: MissingGrant) => [g.assetId, g.principalType, g.principalId, g.need].join('/')

/**
 * Add the grants the user confirmed. Checks again first: a share given since the list was drawn
 * would otherwise be replaced by a lower one.
 */
export async function addAccess(deployment: PortalAsset, confirmed: MissingGrant[]): Promise<void> {
  const keys = new Set(confirmed.map(grantKey))
  const { missing } = await checkAccess(deployment)
  const failed: string[] = []
  for (const g of missing) {
    if (g.blocked || !keys.has(grantKey(g))) continue
    try {
      await putShare(g.assetId, {
        principal_type: g.principalType,
        principal_id: g.principalId,
        permission: g.need,
        expires_at: g.expiresAt
      })
    } catch (e) {
      // One refused share must not hold back the others.
      failed.push(`${g.principalName}, ${g.title} (${(e as Error).message})`)
    }
  }
  if (failed.length)
    throw new Error(tx('Gagal menambahkan: ', 'Could not add: ') + failed.join('; '))
}
