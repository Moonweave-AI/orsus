import { Context } from '@moonweaveai/cordis'
import { EnvironmentError } from '@moonweaveai/dsh-experimental-environment'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  apply,
  Config,
  ImageCatalogService,
  inject,
  name,
  parseCatalog,
  type CacheConfig,
  type ImageCatalog,
} from '../src/index.ts'
import { fakeDigest, fakeHex } from './support.ts'

const CACHE: CacheConfig = { volumeName: 'cache', mountPath: '/cache', uvDir: 'uv', pixiDir: 'pixi' }

function catalog(platforms: ('linux/amd64' | 'linux/arm64')[] = ['linux/amd64', 'linux/arm64']): ImageCatalog {
  return parseCatalog({
    version: 1,
    images: [{
      name: 'env-core',
      ref: `cantilune/env-core@${fakeDigest('index')}`,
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
    expect(resolved.ref).toBe(`cantilune/env-core@${fakeDigest('index')}`)
    expect(resolved.platformRef).toBe(`cantilune/env-core@${fakeDigest('linux/arm64')}`)
    expect(service.resolve('env-core').platform).toBe('linux/amd64')
    expect(service.list().map(entry => entry.name)).toEqual(['env-core'])
  })

  it('prefixes the configured registry', () => {
    const service = new ImageCatalogService(catalog(), { ...settings, registry: 'registry.example/team', platforms: [...settings.platforms] })
    expect(service.resolve('env-core').ref).toBe(`registry.example/team/cantilune/env-core@${fakeDigest('index')}`)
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
      volume: { name: 'cache', mountPath: '/cache', readOnly: false },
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
      platforms: ['linux/amd64', 'linux/arm64'],
      cache: CACHE,
    })
    expect(() => Config({})).toThrow()
  })

  it('mounts ctx.environmentImages from the shipped catalog and removes it on dispose', async () => {
    ctx = new Context()
    const catalogPath = new URL('../images/images.json', import.meta.url).pathname
    apply(ctx, Config({ catalogPath }))
    expect(ctx.get('environmentImages')?.list()).toEqual([])
    expect(ctx.get('environmentImages')?.cachePlan().volume.mountPath).toBe('/cache')
    await ctx.fiber.dispose()
    expect(ctx.get('environmentImages')).toBeUndefined()
  })

  it.each([
    ['an unknown key', { extra: 1 }, /unknown config key "extra"/],
    ['a relative catalog path', { catalogPath: 'images.json' }, /absolute/],
    ['a registry with a trailing slash', { registry: 'r.example/' }, /trailing slash/],
    ['a registry with whitespace', { registry: ' r.example' }, /whitespace/],
    ['no platforms', { platforms: [] }, /at least one platform/],
    ['a repeated platform', { platforms: ['linux/arm64', 'linux/arm64'] }, /repeats/],
    ['a bad volume name', { cache: { ...CACHE, volumeName: '' } }, /volumeName/],
    ['a relative mount path', { cache: { ...CACHE, mountPath: 'cache' } }, /mountPath/],
    ['a mount path with a trailing slash', { cache: { ...CACHE, mountPath: '/cache/' } }, /mountPath/],
    ['a nested uv directory', { cache: { ...CACHE, uvDir: 'a/b' } }, /single directory/],
    ['a nested pixi directory', { cache: { ...CACHE, pixiDir: '../x' } }, /single directory/],
    ['equal cache directories', { cache: { ...CACHE, pixiDir: 'uv' } }, /must differ/],
  ])('fails at load for %s', (_label, override, message) => {
    ctx = new Context()
    const catalogPath = new URL('../images/images.json', import.meta.url).pathname
    const config = { catalogPath, registry: '', platforms: ['linux/amd64', 'linux/arm64'], cache: CACHE, ...override }
    expect(() => { apply(ctx, config as never) }).toThrow(message)
    expect(ctx.get('environmentImages')).toBeUndefined()
  })

  it('fails at load when the catalog file is missing', () => {
    ctx = new Context()
    expect(() => { apply(ctx, Config({ catalogPath: '/nonexistent/images.json' })) }).toThrow(/cannot be read as JSON/)
  })
})
