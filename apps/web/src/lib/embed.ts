// Pages under /embed/ are shown inside other sites. They always read as a visitor: a page that can
// be framed by anyone must not act for whoever happens to be signed in to GeoHub in that browser.

export const isEmbedPath = (pathname: string) => pathname.startsWith('/embed/')

/** Whether this page was opened as an embed. Fixed for the life of the page. */
export const EMBEDDED = isEmbedPath(globalThis.location?.pathname ?? '')

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const LAYER = /^map:([0-9a-f-]{36})\//i

/** Ids of the assets a saved map or app reads, without repeats. */
export function assetsUsedBy(type: string, config: unknown): string[] {
  const out = new Set<string>()
  if (type === 'map') {
    const layers = (config as { layers?: { assetId?: string }[] } | null)?.layers
    for (const l of Array.isArray(layers) ? layers : []) if (l?.assetId) out.add(l.assetId)
    return [...out]
  }
  // Widgets name their sources in different places, but always as a whole value.
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      const id = UUID.test(v) ? v : LAYER.exec(v)?.[1]
      if (id) out.add(id)
    } else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk((config as { widgets?: unknown } | null)?.widgets)
  return [...out]
}

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const embedUrl = (origin: string, type: 'map' | 'app', id: string, legend = true) =>
  `${origin}/embed/${type}/${id}${type === 'map' && !legend ? '?legend=0' : ''}`

export const embedCode = (url: string, title: string, height: number) =>
  `<iframe src="${escape(url)}" title="${escape(title)}" width="100%" height="${height}" style="border:0" loading="lazy" allowfullscreen></iframe>`
