/** Marketplace catalog source parsing: which repository, ref, and subpath a typed source names. */
import { describe, expect, it } from 'vitest'
import { parseMarketplaceCatalogSource } from '../src/index-url.ts'

const RAW = 'https://raw.githubusercontent.com/acme/catalog'

describe('parseMarketplaceCatalogSource', () => {
  it('tries main then master for a bare repository', () => {
    const parsed = parseMarketplaceCatalogSource({ source: 'acme/catalog', branch: '  ' })
    expect(parsed).toMatchObject({ kind: 'github', owner: 'acme', repo: 'catalog', branch: 'main' })
    expect(parsed.subpath).toBeUndefined()
    expect(parsed.candidates).toContain(`${RAW}/main/marketplace.json`)
    expect(parsed.candidates).toContain(`${RAW}/master/marketplace.json`)
  })

  it('lets an explicit branch and subpath win over the ones in the source', () => {
    const parsed = parseMarketplaceCatalogSource({
      source: 'https://github.com/acme/catalog/tree/dev/inner', branch: ' release ', subpath: 'other',
    })
    expect(parsed).toMatchObject({ branch: 'release', subpath: 'other' })
    expect(parsed.candidates[0]).toBe(`${RAW}/release/other/.claude-plugin/marketplace.json`)
  })

  it('reads the branch from a tree URL or from a URL fragment', () => {
    expect(parseMarketplaceCatalogSource({ source: 'https://github.com/acme/catalog/tree/dev/inner' }))
      .toMatchObject({ branch: 'dev', subpath: 'inner' })
    expect(parseMarketplaceCatalogSource({ source: 'https://github.com/acme/catalog#v2' }))
      .toMatchObject({ branch: 'v2' })
  })

  it('reads the subpath and ref of a github: source', () => {
    const parsed = parseMarketplaceCatalogSource({ source: 'github:acme/catalog/plugins/list.json#v2' })
    expect(parsed).toMatchObject({ owner: 'acme', repo: 'catalog', branch: 'v2', subpath: 'plugins/list.json' })
    expect(parsed.candidates[0]).toBe(`${RAW}/v2/plugins/list.json`)
  })
})
