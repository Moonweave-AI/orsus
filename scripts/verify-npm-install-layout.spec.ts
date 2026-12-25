import { describe, expect, it } from 'vitest'
import type { NpmPackageLock, RegistryIndex } from './benchmark-npm-resolution.ts'
import {
  assertDualOrsusInstallLayout,
  assertResolutionWorkBudget,
  buildDualOrsusRegistry,
  MAX_RESOLUTION_WORK_UNITS,
} from './verify-npm-install-layout.ts'

function validLayout(): NpmPackageLock {
  return {
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { '@moonweaveai/orsus': '0.2.0', 'orsus-previous': 'npm:@moonweaveai/orsus@0.1.0' } },
      'node_modules/@moonweaveai/cordis': { version: '4.0.1' },
      'node_modules/@moonweaveai/orsus': {
        version: '0.2.0',
        dependencies: { '@moonweaveai/orsus-child': '^0.2.0' },
        peerDependencies: { '@moonweaveai/cordis': '^4.0.1' },
      },
      'node_modules/@moonweaveai/orsus-child': {
        version: '0.2.0',
        dependencies: { '@moonweaveai/orsus-leaf': '^0.2.0' },
      },
      'node_modules/@moonweaveai/orsus-leaf': { version: '0.2.0' },
      'node_modules/orsus-previous': {
        name: '@moonweaveai/orsus',
        version: '0.1.0',
        dependencies: { '@moonweaveai/orsus-child': '^0.1.0' },
        peerDependencies: { '@moonweaveai/cordis': '^4.0.1' },
      },
      'node_modules/orsus-previous/node_modules/@moonweaveai/orsus-child': {
        version: '0.1.0',
        dependencies: { '@moonweaveai/orsus-leaf': '^0.1.0' },
      },
      'node_modules/orsus-previous/node_modules/@moonweaveai/orsus-leaf': { version: '0.1.0' },
    },
  }
}

describe('npm install layout verifier', () => {
  it('creates two incompatible versions of every Orsus package', () => {
    const index: RegistryIndex = new Map([
      ['@moonweaveai/orsus', new Map([['0.1.1-rc.2', {
        name: '@moonweaveai/orsus',
        version: '0.1.1-rc.2',
        dependencies: { '@moonweaveai/orsus-child': '^0.1.1-rc.2' },
        peerDependencies: { '@moonweaveai/cordis': '^4.0.1' },
      }]])],
      ['@moonweaveai/orsus-child', new Map([['0.1.1-rc.2', {
        name: '@moonweaveai/orsus-child',
        version: '0.1.1-rc.2',
      }]])],
      ['@moonweaveai/cordis', new Map([['4.0.1', {
        name: '@moonweaveai/cordis',
        version: '4.0.1',
      }]])],
    ])

    const dual = buildDualOrsusRegistry(index, '0.1.1-rc.2')

    expect([...dual.get('@moonweaveai/orsus')?.keys() ?? []]).toEqual(['0.1.0', '0.2.0'])
    expect(dual.get('@moonweaveai/orsus')?.get('0.1.0')).toMatchObject({
      version: '0.1.0',
      dependencies: { '@moonweaveai/orsus-child': '^0.1.0' },
      peerDependencies: { '@moonweaveai/cordis': '^4.0.1' },
    })
    expect(dual.get('@moonweaveai/orsus')?.get('0.2.0')).toMatchObject({
      version: '0.2.0',
      dependencies: { '@moonweaveai/orsus-child': '^0.2.0' },
    })
    expect(dual.get('@moonweaveai/cordis')).toBe(index.get('@moonweaveai/cordis'))
  })

  it('accepts isolated Orsus releases with one shared Cordis installation', () => {
    expect(assertDualOrsusInstallLayout(validLayout())).toEqual({
      orsusPackagesPerVersion: 3,
      checkedOrsusEdges: 4,
    })
  })

  it.each([
    ['react', 'node_modules/react'],
    ['react-dom', 'node_modules/react-dom'],
    ['react', 'node_modules/orsus-previous/node_modules/react'],
    ['react-dom', 'node_modules/orsus-previous/node_modules/react-dom'],
  ])('rejects browser runtime %s installed at %s in the Orsus-only consumer', (name, path) => {
    const layout = validLayout()
    const packages = { ...layout.packages, [path]: { version: '18.3.1' } }
    expect(() => assertDualOrsusInstallLayout({ ...layout, packages })).toThrow(
      `${path}: ${name} is a browser build input`,
    )
  })

  it('rejects an internal edge that crosses release versions', () => {
    const layout = validLayout()
    const packages = { ...layout.packages }
    Reflect.deleteProperty(packages, 'node_modules/orsus-previous/node_modules/@moonweaveai/orsus-leaf')

    expect(() => assertDualOrsusInstallLayout({ ...layout, packages })).toThrow(
      'node_modules/orsus-previous/node_modules/@moonweaveai/orsus-child: dependencies '
      + '@moonweaveai/orsus-leaf resolves to node_modules/@moonweaveai/orsus-leaf@0.2.0, expected 0.1.0',
    )
  })

  it('rejects a second Cordis installation', () => {
    const layout = validLayout()
    const packages = {
      ...layout.packages,
      'node_modules/orsus-previous/node_modules/@moonweaveai/cordis': { version: '4.0.1' },
    }

    expect(() => assertDualOrsusInstallLayout({ ...layout, packages })).toThrow(
      'expected one shared @moonweaveai/cordis',
    )
  })
})

describe('resolution work budget', () => {
  it('accepts the measured dual-release graph', () => {
    expect(assertResolutionWorkBudget({ orsusPackagesPerVersion: 277, checkedOrsusEdges: 2524 }))
      .toBe(699_148)
  })

  it('accepts a graph exactly at the budget and rejects one internal edge above it', () => {
    const packages = 350
    const edgesAtBudget = Math.floor(MAX_RESOLUTION_WORK_UNITS / packages)

    expect(packages * edgesAtBudget).toBe(MAX_RESOLUTION_WORK_UNITS)
    expect(assertResolutionWorkBudget({ orsusPackagesPerVersion: packages, checkedOrsusEdges: edgesAtBudget }))
      .toBe(MAX_RESOLUTION_WORK_UNITS)
    expect(() => assertResolutionWorkBudget({
      orsusPackagesPerVersion: packages,
      checkedOrsusEdges: edgesAtBudget + 1,
    })).toThrow(`= ${String(MAX_RESOLUTION_WORK_UNITS + packages)} unit(s), budget ${String(MAX_RESOLUTION_WORK_UNITS)} unit(s)`)
  })

  it('accepts the headroom and rejects a runaway graph with its own measured counts', () => {
    expect(assertResolutionWorkBudget({ orsusPackagesPerVersion: 300, checkedOrsusEdges: 2800 }))
      .toBe(840_000)
    expect(() => assertResolutionWorkBudget({ orsusPackagesPerVersion: 400, checkedOrsusEdges: 3000 }))
      .toThrow('400 package(s) per release x 3000 internal edge(s) = 1200000 unit(s), budget 875000 unit(s)')
  })
})
