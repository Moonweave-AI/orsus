import { fileURLToPath } from 'node:url'
import { managedGui } from '../src/managed-gui.ts'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  EnvironmentError,
  ImageRef,
} from '@moonweaveai/orsus-experimental-environment'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  apply,
  Config,
  ImageCatalogService,
  inject,
  name,
  parseCatalog,
  sbomManifest,
  type CacheConfig,
  type ImageCatalog,
  type ImagePlatform,
} from '../src/index.ts'
import { canonicalJson } from '../src/recipe.ts'
import { fakeDigest, fakeHex } from './support.ts'

const CACHE: CacheConfig = { volumeName: 'cache', mountPath: '/cache', uvDir: 'uv', pixiDir: 'pixi' }

function catalog(platforms: ('linux/amd64' | 'linux/arm64')[] = ['linux/amd64', 'linux/arm64']): ImageCatalog {
  return parseCatalog({
    version: 1,
    images: [{
      name: 'env-core',
      ref: `orsus/env-core@${fakeDigest('index')}`,
      version: '0.1.0',
      platforms: Object.fromEntries(platforms.map(platform => [platform, {
        digest: fakeDigest(platform),
        sbom: { path: `sbom/${platform.replace('/', '-')}.json`, sha256: fakeHex(platform) },
      }])),
      recipeDigest: fakeHex('recipe'),
      buildDate: '2025-12-03T00:00:00.000Z',
    }],
  })
}

function expectInvalid(run: () => unknown, message: RegExp): void {
  try {
    run()
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EnvironmentError)
    expect((error as EnvironmentError).code).toBe('ENVIRONMENT_INPUT_INVALID')
    expect((error as EnvironmentError).message).toMatch(message)
    return
  }
  throw new Error('expected ENVIRONMENT_INPUT_INVALID')
}

describe('ImageCatalogService', () => {
  const settings = { registry: '', platforms: ['linux/amd64', 'linux/arm64'] as const, cache: CACHE }

  it('resolves an image to the index reference and the platform reference', () => {
    const service = new ImageCatalogService(catalog(), { ...settings, platforms: [...settings.platforms] })
    const resolved = service.resolve('env-core', 'linux/arm64')
    expect(resolved.ref).toBe(`orsus/env-core@${fakeDigest('index')}`)
    expect(resolved.platformRef).toBe(`orsus/env-core@${fakeDigest('linux/arm64')}`)
    expect(service.resolve('env-core').platform).toBe('linux/amd64')
    expect(service.list().map(entry => entry.name)).toEqual(['env-core'])
  })

  it('prefixes a configurable remote registry (GHCR or private) without hardcoding any host', () => {
    const ghcr = new ImageCatalogService(catalog(), { ...settings, registry: 'ghcr.io/moonweave-ai', platforms: [...settings.platforms] })
    expect(ghcr.resolve('env-core').ref).toBe(`ghcr.io/moonweave-ai/orsus/env-core@${fakeDigest('index')}`)
    expect(ghcr.resolve('env-core', 'linux/arm64').platformRef).toBe(`ghcr.io/moonweave-ai/orsus/env-core@${fakeDigest('linux/arm64')}`)

    const team = new ImageCatalogService(catalog(), { ...settings, registry: 'registry.example:5000/team', platforms: [...settings.platforms] })
    expect(team.resolve('env-core').ref).toBe(`registry.example:5000/team/orsus/env-core@${fakeDigest('index')}`)
  })

  it('rejects an image that is not built, and a platform that is not configured', () => {
    const service = new ImageCatalogService(catalog(), { ...settings, platforms: ['linux/arm64'] })
    expectInvalid(() => service.resolve('env-gui'), /env-gui is not in the catalog/)
    expectInvalid(() => service.resolve('env-core', 'linux/amd64'), /not available for env-core/)
  })

  it('fails at construction when an image lacks a configured platform', () => {
    expectInvalid(() => new ImageCatalogService(catalog(['linux/arm64']), { ...settings, platforms: [...settings.platforms] }), /no linux\/amd64 variant/)
  })

  it('describes the shared cache volume and tool locations', () => {
    const service = new ImageCatalogService(catalog(), { ...settings, platforms: [...settings.platforms] })
    expect(service.cachePlan()).toEqual({
      volume: { name: 'cache', mountPath: '/cache', readOnly: false, scope: 'owner' },
      env: { UV_CACHE_DIR: '/cache/uv', PIXI_CACHE_DIR: '/cache/pixi' },
    })
    expect(service.sbomManifest()).toHaveLength(2)
  })
})

describe('environment-images plugin', () => {
  let ctx: Context

  beforeEach(() => {
    ctx = new Context()
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('exposes plugin identity and schema defaults', () => {
    expect(name).toBe('environment-images')
    expect(inject).toEqual([])
    expect(Config({ catalogPath: '/c/images.json' })).toMatchObject({
      registry: '',
      platforms: ['linux/arm64'],
      cache: CACHE,
    })
    expect(() => Config({})).toThrow()
  })

  it('mounts ctx.environmentImages from the shipped catalog and removes it on dispose', async () => {
    ctx = new Context()
    const catalogPath = fileURLToPath(new URL('../images/images.json', import.meta.url))
    apply(ctx, Config({ catalogPath }))
    expect(ctx.get('environmentImages')?.list().map(entry => entry.name)).toEqual(['env-core', 'env-docparse-grobid', 'env-gui'])
    expect(ctx.get('environmentImages')?.cachePlan().volume.mountPath).toBe('/cache')
    await ctx.fiber.dispose()
    expect(ctx.get('environmentImages')).toBeUndefined()
  })

  it.each([
    ['an unknown key', { extra: 1 }, /unknown config key "extra"/],
    ['a relative catalog path', { catalogPath: 'images.json' }, /absolute/],
    ['a registry with a trailing slash', { registry: 'r.example/' }, /trailing slash/],
    ['a registry with a leading slash', { registry: '/r.example' }, /leading or trailing slash/],
    ['a registry with a URL scheme', { registry: 'https://ghcr.io/moonweave-ai' }, /URL scheme/],
    ['a registry with whitespace', { registry: ' r.example' }, /whitespace/],
    ['a registry with internal whitespace', { registry: 'ghcr.io /moonweave-ai' }, /whitespace/],
    ['no platforms', { platforms: [] }, /at least one platform/],
    ['a repeated platform', { platforms: ['linux/arm64', 'linux/arm64'] }, /repeats/],
    ['an unknown image override', { imageOverrides: { 'env-unknown': `orsus/env-unknown@${fakeDigest('u')}` } }, /unknown image override/],
    ['an unbuilt required platform against the shipped catalog', { platforms: ['linux/amd64', 'linux/arm64'] }, /no linux\/amd64 variant/],
    ['a bad volume name', { cache: { ...CACHE, volumeName: '' } }, /volumeName/],
    ['a relative mount path', { cache: { ...CACHE, mountPath: 'cache' } }, /mountPath/],
    ['a mount path with a trailing slash', { cache: { ...CACHE, mountPath: '/cache/' } }, /mountPath/],
    ['a nested uv directory', { cache: { ...CACHE, uvDir: 'a/b' } }, /single directory/],
    ['a nested pixi directory', { cache: { ...CACHE, pixiDir: '../x' } }, /single directory/],
    ['equal cache directories', { cache: { ...CACHE, pixiDir: 'uv' } }, /must differ/],
  ])('fails at load for %s', (_label, override, message) => {
    ctx = new Context()
    const catalogPath = fileURLToPath(new URL('../images/images.json', import.meta.url))
    const config = { catalogPath, registry: '', platforms: ['linux/arm64'], cache: CACHE, documentParsing: { serverName: 'docparse' }, ...override }
    expect(() => { apply(ctx, config as never) }).toThrow(message)
    expect(ctx.get('environmentImages')).toBeUndefined()
  })

  it('fails at load when the catalog file is missing', () => {
    ctx = new Context()
    expect(() => { apply(ctx, Config({ catalogPath: '/nonexistent/images.json' })) }).toThrow(/cannot be read as JSON/)
  })
})

describe('on-demand services', () => {
  const lazy = [{ name: 'display', argv: ['Xvfb', ':99'], settleMs: 500 }]

  function withLazy(): ImageCatalog {
    const base = catalog()
    return { ...base, images: base.images.map(entry => ({ ...entry, lazyServices: lazy })) }
  }

  it('lists the services of an image by its index reference, platform reference, and registry prefix', () => {
    const settings = { registry: 'r.example', platforms: ['linux/amd64', 'linux/arm64'] as ImagePlatform[], cache: CACHE }
    const service = new ImageCatalogService(withLazy(), settings)
    const resolved = service.resolve('env-core', 'linux/arm64')
    expect(service.lazyServicesOf(resolved.ref)).toEqual(lazy)
    expect(service.lazyServicesOf(resolved.platformRef)).toEqual(lazy)
    expect(service.lazyServicesOf(ImageRef(`orsus/env-core@${fakeDigest('other')}`))).toEqual([])
    const bare = new ImageCatalogService(withLazy(), { ...settings, registry: '' })
    expect(bare.lazyServicesOf(bare.resolve('env-core').ref)).toEqual(lazy)
  })

  it('registers the catalog with the environment service and withdraws it on dispose', async () => {
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date(0)) }), EnvironmentConfig({}))
    const withdrawn = vi.fn()
    const register = vi.spyOn(ctx.environments, 'registerLazyServiceSource').mockReturnValue(withdrawn)
    const catalogPath = fileURLToPath(new URL('../images/images.json', import.meta.url))
    apply(ctx, Config({ catalogPath }))
    await Promise.resolve()
    expect(register).toHaveBeenCalledTimes(1)
    expect(register.mock.calls[0]?.[0].lazyServicesOf(ImageRef(`orsus/env-core@${fakeDigest('x')}`))).toEqual([])
    await ctx.fiber.dispose()
    expect(withdrawn).toHaveBeenCalledTimes(1)
  })
})

describe('catalog and recipe helpers', () => {
  it('rejects a catalog document that is not a catalog', () => {
    expect(() => parseCatalog({ version: 2, images: [] })).toThrow(EnvironmentError)
  })

  it('lists only the platforms an image was built for', () => {
    expect(sbomManifest(catalog(['linux/arm64'])).map(row => row.platform)).toEqual(['linux/arm64'])
  })

  it('orders object keys in both directions for the canonical form', () => {
    expect(canonicalJson({ b: 1, a: 2, c: { z: 1, y: 2 } })).toBe('{"a":2,"b":1,"c":{"y":2,"z":1}}')
  })
})

describe('multi-arch resolution, shipped catalog, imageOverrides, and default image registration', () => {
  it('resolves both linux/amd64 and linux/arm64 for a multi-arch catalog and exposes defaultImageRef', () => {
    const multiArch = parseCatalog({
      version: 1,
      images: [
        {
          name: 'env-core',
          ref: `orsus/env-core@${fakeDigest('core-index')}`,
          version: '0.1.0',
          platforms: {
            'linux/amd64': { digest: fakeDigest('core-amd64'), sbom: { path: 'sbom/env-core/linux-amd64.spdx.json', sha256: fakeHex('core-sbom-amd64') } },
            'linux/arm64': { digest: fakeDigest('core-arm64'), sbom: { path: 'sbom/env-core/linux-arm64.spdx.json', sha256: fakeHex('core-sbom-arm64') } },
          },
          recipeDigest: fakeHex('core-recipe'),
          buildDate: '2026-12-01T00:00:00.000Z',
        },
        {
          name: 'env-gui',
          ref: `orsus/env-gui@${fakeDigest('gui-index')}`,
          version: '0.1.0',
          platforms: {
            'linux/amd64': { digest: fakeDigest('gui-amd64'), sbom: { path: 'sbom/env-gui/linux-amd64.spdx.json', sha256: fakeHex('gui-sbom-amd64') } },
            'linux/arm64': { digest: fakeDigest('gui-arm64'), sbom: { path: 'sbom/env-gui/linux-arm64.spdx.json', sha256: fakeHex('gui-sbom-arm64') } },
          },
          recipeDigest: fakeHex('gui-recipe'),
          buildDate: '2026-12-01T00:00:00.000Z',
        },
      ],
    })
    const images = new ImageCatalogService(multiArch, {
      registry: 'ghcr.io/moonweave-ai',
      platforms: ['linux/amd64', 'linux/arm64'],
      cache: CACHE,
    })
    const amd64Gui = images.resolve('env-gui', 'linux/amd64')
    const arm64Gui = images.resolve('env-gui', 'linux/arm64')
    expect(amd64Gui.platform).toBe('linux/amd64')
    expect(arm64Gui.platform).toBe('linux/arm64')
    expect(amd64Gui.platformRef).not.toBe(arm64Gui.platformRef)
    expect(images.defaultImageRef('gui', 'linux/amd64')).toBe(amd64Gui.ref)
    expect(images.defaultImageRef('core', 'linux/arm64')).toBe(images.resolve('env-core', 'linux/arm64').ref)
  })

  it('loads shipped images.json for linux/arm64, exposes defaultImageRef, and rejects unbuilt linux/amd64 without imageOverrides', () => {
    const catalogPath = fileURLToPath(new URL('../images/images.json', import.meta.url))
    const ctx = new Context()
    try {
      apply(ctx, Config({ catalogPath }))
      const images = ctx.get('environmentImages')
      expect(images).toBeDefined()
      if (images === undefined) return
      const arm64Gui = images.resolve('env-gui', 'linux/arm64')
      const arm64Core = images.resolve('env-core', 'linux/arm64')
      expect(arm64Gui.platform).toBe('linux/arm64')
      expect(arm64Gui.ref).toBe(managedGui.ref)
      expect(arm64Gui.platformRef).toBe(managedGui.platformRef)
      expect(images.lazyServicesOf(arm64Gui.platformRef)).toEqual(images.lazyServicesOf(arm64Gui.ref))
      const services = images.lazyServicesOf(arm64Gui.ref)
      const desktop = services.find(service => service.name === 'desktop')
      if (desktop === undefined) throw new Error('Missing desktop service')
      expect(services.at(-1)?.name).toBe('desktop-web')
      expect(services.at(-1)?.argv).toEqual([
        ...desktop.argv.slice(0, -1), '/usr/local/bin/orsus-web', '--first-run',
      ])
      expect(services.filter(service => service.name === 'browser')).toHaveLength(1)
      for (const ref of [managedGui.catalogRef, ...managedGui.previousRefs]) {
        expect(images.lazyServicesOf(ImageRef(ref))).toEqual(services.slice(0, -1))
      }
      expect(images.defaultImageRef('gui', 'linux/arm64')).toBe(arm64Gui.ref)
      expect(images.defaultImageRef('core', 'linux/arm64')).toBe(arm64Core.ref)
      const expectedSbomCount = images.list().reduce((total, entry) => total + Object.keys(entry.platforms).length, 0)
      expect(images.sbomManifest()).toHaveLength(expectedSbomCount)
      expectInvalid(() => images.resolve('env-gui', 'linux/amd64'), /platform linux\/amd64 is not available/)
    } finally {
      void ctx.fiber.dispose()
    }
  })

  it('retains explicit registry selection for the shipped catalog', () => {
    const ctx = new Context()
    try {
      const catalogPath = fileURLToPath(new URL('../images/images.json', import.meta.url))
      apply(ctx, Config({ catalogPath, registry: 'registry.example.org' }))
      expect(ctx.get('environmentImages')?.defaultImageRef('gui')).toBe('registry.example.org/' + managedGui.catalogRef)
    } finally {
      void ctx.fiber.dispose()
    }
  })

  it('rejects unpinned and placeholder imageOverrides with IMAGE_NOT_PINNED', () => {
    const catalogPath = fileURLToPath(new URL('../images/images.json', import.meta.url))
    for (const badRef of [
      'custom/env-gui:local',
      `custom/env-gui@sha256:${'f'.repeat(64)}`,
      'custom/env-gui@sha256:2a1b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809',
    ]) {
      const ctx = new Context()
      try {
        try {
          apply(ctx, Config({ catalogPath, imageOverrides: { 'env-gui': badRef } }))
        } catch (error: unknown) {
          expect(error).toBeInstanceOf(EnvironmentError)
          expect((error as EnvironmentError).code).toBe('IMAGE_NOT_PINNED')
          continue
        }
        throw new Error(`expected IMAGE_NOT_PINNED for ${badRef}`)
      } finally {
        void ctx.fiber.dispose()
      }
    }
  })

  it('honors imageOverrides (including on unbuilt platforms) and lets ctx.environments.resolve omit defaultImage without IMAGE_NOT_PINNED', async () => {
    const overrideGui = ImageRef(`custom/env-gui@${fakeDigest('override-gui')}`)
    const catalogPath = fileURLToPath(new URL('../images/images.json', import.meta.url))
    const ctx = new Context()
    try {
      await mountMemoryStorageDomain(ctx)
      await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date(0)) }), EnvironmentConfig({
        providers: ['docker'],
      }))
      ctx.environments.registerProvider({
        kind: 'docker',
        isolation: 'container',
        probe: async () => ({ available: true, isolation: 'container', runtime: 'stub-docker' }),
        create: async (_spec, id) => ({ instanceId: `stub-${id}`, workspacePath: '/workspace' }),
        start: async () => undefined,
        stop: async () => undefined,
        remove: async () => undefined,
        connect: async () => ({
          kind: 'host',
          isolation: 'same-world',
          providers: { fs: undefined, subprocess: undefined, sandbox: undefined },
          close: async () => undefined,
        }),
        stats: async () => ({ memoryMiB: 0, cpuSeconds: 0, running: false }),
      })
      apply(ctx, Config({ catalogPath, registry: 'ghcr.io/moonweave-ai', imageOverrides: { 'env-gui': overrideGui } }))
      await Promise.resolve()

      const images = ctx.get('environmentImages')
      expect(images?.resolve('env-gui').ref).toBe(overrideGui)
      expect(images?.resolve('env-gui', 'linux/amd64').ref).toBe(overrideGui)
      expect(images?.resolve('env-core').ref).toMatch(/^ghcr\.io\/moonweave-ai\/orsus\/env-core@sha256:[0-9a-f]{64}$/)
      expect(images?.defaultImageRef('gui')).toBe(overrideGui)
      expect(images?.lazyServicesOf(overrideGui).map(service => service.name)).toEqual([
        'display',
        'dbus',
        'desktop',
        'vnc',
        'novnc',
        'browser',
      ])

      const spec = await ctx.environments.resolve({ provider: 'docker', desktopProfile: 'gui' })
      expect(spec.image).toBe(overrideGui)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
