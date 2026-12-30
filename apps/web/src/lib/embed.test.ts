import { describe, expect, it } from 'vitest'
import caddyfile from '../../Caddyfile?raw'
import themeInit from '../../public/theme-init.js?raw'
import { assetsUsedBy, embedCode, embedUrl, isEmbedPath } from './embed'

const A = '0b2f3a52-6c1d-4c55-9f0e-0a1b2c3d4e5f'
const B = '1b2f3a52-6c1d-4c55-9f0e-0a1b2c3d4e5f'
const M = '2b2f3a52-6c1d-4c55-9f0e-0a1b2c3d4e5f'

describe('embed', () => {
  it('knows its own pages only', () => {
    expect(isEmbedPath('/embed/map/x')).toBe(true)
    expect(isEmbedPath('/embedded')).toBe(false)
    expect(isEmbedPath('/catalogue/embed/')).toBe(false)
  })

  it('lists what a map and an app read', () => {
    const layers = [{ id: M, assetId: A }, { id: 'x', assetId: A }, { id: 'y' }]
    expect(assetsUsedBy('map', { layers })).toEqual([A])
    const widgets = {
      w1: { type: 'map', props: { mapId: M, sources: [{ id: B }] } },
      w2: { type: 'chart', props: { source: `map:${M}/layer-1`, title: `about ${A}` } }
    }
    expect(assetsUsedBy('app', { widgets }).sort()).toEqual([B, M])
    expect(assetsUsedBy('app', null)).toEqual([])
  })

  it('escapes the title in the code', () => {
    const url = embedUrl('https://gis.example.com', 'map', A, false)
    expect(url).toBe(`https://gis.example.com/embed/map/${A}?legend=0`)
    const code = embedCode(url, 'Peta "A" <b>', 480)
    expect(code).toContain('title="Peta &quot;A&quot; &lt;b&gt;"')
    expect(code).toContain('height="480"')
  })

  it('keeps working where the browser refuses storage', () => {
    const refuse = () => {
      throw new DOMException('denied', 'SecurityError')
    }
    const page = Object.defineProperties({} as Record<string, Storage>, {
      localStorage: { get: refuse, configurable: true },
      sessionStorage: { get: refuse, configurable: true },
      matchMedia: { value: () => ({ matches: false }) }
    })
    const doc = { documentElement: { dataset: {} } }
    new Function('window', 'document', themeInit)(page, doc)
    page.localStorage.setItem('a', '1')
    expect(page.localStorage.getItem('a')).toBe('1')
    expect(page.localStorage.getItem('b')).toBeNull()
    expect(page.sessionStorage.length).toBe(0)
  })

  it('is the only part of the site the web server lets others frame', () => {
    expect(caddyfile).toContain('~^/embed/')
    expect(caddyfile).toMatch(/default\s+"'none'"/)
    expect(caddyfile).toMatch(/@closed not path_regexp \^\/embed\//)
  })
})
