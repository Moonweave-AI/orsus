import { describe, expect, it } from 'vitest'
import { isFrozenUpgradeGuidePath } from './doc-typecheck-scope.ts'

const current = '0.2.1-rc.2'

describe('current-API documentation scope', () => {
  it('reports only canonical guides from strictly older semantic versions as frozen', () => {
    expect(isFrozenUpgradeGuidePath('docs/upgrade-guide/v0.2.1-alpha.1/subagent-activations/guide.md', current)).toBe(true)
    expect(isFrozenUpgradeGuidePath('docs/upgrade-guide/v0.2.1-alpha.1/subagent-activations/guide.zh.md', current)).toBe(true)
    expect(isFrozenUpgradeGuidePath('docs\\upgrade-guide\\v0.2.1-alpha.1\\subagent-activations\\guide.md', current)).toBe(true)
    expect(isFrozenUpgradeGuidePath('docs/upgrade-guide/v0.2.0/example/guide.md', current)).toBe(true)
  })

  it.each([
    'docs/upgrade-guide/v0.2.1-rc.2/example/guide.md',
    'docs/upgrade-guide/v0.2.1-rc.3/example/guide.md',
    'docs/upgrade-guide/v0.2.1/example/guide.md',
    'docs/upgrade-guide/v0.2.2/example/guide.md',
    'docs/upgrade-guide/vinvalid/example/guide.md',
    'docs/upgrade-guide/v00.2.1/example/guide.md',
    'docs/upgrade-guide/v0.2.0+build/example/guide.md',
    'docs/upgrade-guide/v0.2.0/Bad_Item/guide.md',
    'docs/upgrade-guide/v0.2.0/example/other.md',
    'docs/upgrade-guide/v0.2.0/example/guide.i18n.yaml',
    'docs/cookbook/v0.2.0/example/guide.md',
    'packages/example/README.md',
    '../docs/upgrade-guide/v0.2.0/example/guide.md',
  ])('keeps %s in the current compilation scope', (path) => {
    expect(isFrozenUpgradeGuidePath(path, current)).toBe(false)
  })

  it('compares prerelease components semantically rather than lexically', () => {
    const guide = 'docs/upgrade-guide/v0.2.1-alpha.10/example/guide.md'
    expect(isFrozenUpgradeGuidePath(guide, '0.2.1-alpha.2')).toBe(false)
    expect(isFrozenUpgradeGuidePath('docs/upgrade-guide/v0.2.1-alpha.2/example/guide.md', '0.2.1-alpha.10')).toBe(true)
  })

  it('allows canonical root build metadata without changing semantic precedence', () => {
    expect(isFrozenUpgradeGuidePath('docs/upgrade-guide/v0.2.1-rc.2/example/guide.md', `${current}+build.1`)).toBe(false)
    expect(isFrozenUpgradeGuidePath('docs/upgrade-guide/v0.2.0/example/guide.md', `${current}+build.1`)).toBe(true)
  })

  it.each(['', 'not-a-version', 'v0.2.1', '0.02.1'])('rejects an invalid root version %j', (version) => {
    expect(() => isFrozenUpgradeGuidePath('docs/upgrade-guide/v0.2.0/example/guide.md', version))
      .toThrow('root version must be a canonical semver')
  })
})
