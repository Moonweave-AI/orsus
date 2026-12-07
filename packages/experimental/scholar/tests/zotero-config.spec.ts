/** Zotero configuration schema, resolution, and plugin loading. */

import { Context } from '@moonweaveai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import * as zoteroPlugin from '../src/zotero.ts'
import { Config, resolveZoteroSpec, type ConfigInput } from '../src/zotero.ts'
import { KNOWN_CONFIG_KEYS } from '../src/zotero/config.ts'
import { BASE_CONFIG, bootZotero } from './support/zotero-harness.ts'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

const MINIMAL: ConfigInput = { libraryId: 1, apiKeyRef: 'ZOTERO_API_KEY' }

describe('Config schema', () => {
  it('requires a library id and a key reference and supplies neither by default', () => {
    expect(() => Config({})).toThrow()
    expect(() => Config({ libraryId: 1 })).toThrow()
    expect(() => Config({ apiKeyRef: 'ZOTERO_API_KEY' })).toThrow()
  })

  it('applies the documented defaults', () => {
    expect(Config(MINIMAL)).toEqual({
      baseUrl: 'https://api.zotero.org',
      libraryType: 'user',
      libraryId: 1,
      apiKeyRef: 'ZOTERO_API_KEY',
      pageSize: 50,
      maxResults: 500,
      minIntervalMs: 200,
      requestTimeoutMs: 30_000,
      maxResponseBytes: 5 * 1024 * 1024,
      maxRetries: 3,
      baseBackoffMs: 1000,
      maxBackoffMs: 60_000,
      maxWriteChars: 20_000,
      maxTags: 50,
      maxCreators: 50,
      maxCollections: 20,
      maxAbstractChars: 20_000,
      notePreviewChars: 300,
      maxPendingApprovals: 16,
    })
  })

  it('lists every schema key in KNOWN_CONFIG_KEYS', () => {
    expect([...KNOWN_CONFIG_KEYS].sort()).toEqual(Object.keys(Config.dict ?? {}).sort())
  })

  it('rejects out-of-range values', () => {
    const patches: ConfigInput[] = [
      { libraryId: 0 },
      { libraryId: 1.5 },
      { pageSize: 0 },
      { pageSize: 101 },
      { maxResults: 0 },
      { minIntervalMs: -1 },
      { requestTimeoutMs: 0 },
      { maxRetries: -1 },
      { baseBackoffMs: 0 },
      { maxBackoffMs: 3_600_001 },
      { maxWriteChars: 0 },
      { requestTimeoutMs: 2 ** 31 },
      { maxTags: 0 },
      { maxCreators: 0 },
      { maxCollections: 0 },
      { maxAbstractChars: 0 },
      { notePreviewChars: 0 },
      { maxPendingApprovals: 0 },
    ]
    for (const patch of patches) expect(() => Config({ ...MINIMAL, ...patch }), JSON.stringify(patch)).toThrow()
    expect(() => Config({ ...MINIMAL, libraryType: 'team' as 'user' })).toThrow()
  })
})

describe('resolveZoteroSpec', () => {
  const resolve = (patch: ConfigInput = {}) => resolveZoteroSpec(Config({ ...MINIMAL, ...patch }))

  it('derives the origin and keeps the other settings', () => {
    expect(resolve()).toEqual({
      origin: 'https://api.zotero.org',
      libraryType: 'user',
      libraryId: 1,
      apiKeyRef: 'ZOTERO_API_KEY',
      pageSize: 50,
      maxResults: 500,
      minIntervalMs: 200,
      requestTimeoutMs: 30_000,
      maxResponseBytes: 5 * 1024 * 1024,
      maxRetries: 3,
      baseBackoffMs: 1000,
      maxBackoffMs: 60_000,
      maxWriteChars: 20_000,
      maxTags: 50,
      maxCreators: 50,
      maxCollections: 20,
      maxAbstractChars: 20_000,
      notePreviewChars: 300,
      maxPendingApprovals: 16,
    })
    expect(resolve({ libraryType: 'group', libraryId: 77 })).toMatchObject({ libraryType: 'group', libraryId: 77 })
  })

  it('accepts https origins and http only for loopback hosts', () => {
    expect(resolve({ baseUrl: 'https://zotero.example.invalid:8443' }).origin).toBe('https://zotero.example.invalid:8443')
    expect(resolve({ baseUrl: 'http://127.0.0.1:8080' }).origin).toBe('http://127.0.0.1:8080')
    expect(resolve({ baseUrl: 'http://localhost:9' }).origin).toBe('http://localhost:9')
    expect(resolve({ baseUrl: 'http://[::1]:9' }).origin).toBe('http://[::1]:9')
    expect(() => resolve({ baseUrl: 'http://api.zotero.org' })).toThrow('must use https')
    expect(() => resolve({ baseUrl: 'ftp://127.0.0.1' })).toThrow('must use https')
  })

  it('refuses a base URL that is not an origin, without echoing it', () => {
    expect(() => resolve({ baseUrl: 'not a url' })).toThrow('"baseUrl" must be an absolute URL')
    for (const baseUrl of ['https://api.zotero.org/v3', 'https://user:hunter2@api.zotero.org', 'https://api.zotero.org/?key=hunter2', 'https://api.zotero.org/#hunter2']) {
      const attempt = (): unknown => resolve({ baseUrl })
      expect(attempt).toThrow('must be an origin with no path')
      expect(attempt).not.toThrow(/hunter2/)
    }
  })

  it('fails loudly on a key reference that is not a credential reference name', () => {
    for (const apiKeyRef of ['', 'zotero key', 'zotero-key', '1KEY', 'zk_live_value/with/slash']) {
      expect(() => resolve({ apiKeyRef })).toThrow('"apiKeyRef" must be a credential reference name')
    }
  })

  it('fails loudly on inconsistent limits and unknown keys', () => {
    expect(() => resolve({ baseBackoffMs: 90_000 })).toThrow('"baseBackoffMs" must not exceed "maxBackoffMs"')
    expect(() => resolve({ pageSize: 100, maxResults: 50 })).toThrow('"pageSize" must not exceed "maxResults"')
    const misspelled = Object.assign({}, Config(MINIMAL), { pageSise: 5 })
    expect(() => resolveZoteroSpec(misspelled)).toThrow('unknown config key "pageSise"')
  })
})

describe('plugin', () => {
  it('exposes the plugin identity and mounts the service', async () => {
    const world = await bootZotero()
    context = world.ctx
    expect(zoteroPlugin.name).toBe('scholar-zotero')
    expect(zoteroPlugin.inject).toEqual(['credentials', 'tools'])
    expect(world.zotero.library).toEqual({ type: 'user', id: 12345 })
  })

  it('loads the module itself as a plugin', async () => {
    const world = await bootZotero({ config: { ...BASE_CONFIG, libraryType: 'group', libraryId: 9 } })
    await world.dispose()
    const ctx = new Context()
    context = ctx
    const { mountAgentLoopTestDependencies } = await import('@moonweaveai/cantilune-agent-loop-testkit')
    const { MemoryCredentials } = await import('../../../credentials/credentials/tests/memory.ts')
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(MemoryCredentials, {})
    await ctx.plugin(zoteroPlugin, Config({ ...BASE_CONFIG, libraryType: 'group', libraryId: 9 }))
    expect(ctx.zotero.library).toEqual({ type: 'group', id: 9 })
  })

  it('fails at load, before providing ctx.zotero or tools, on an unusable configuration', async () => {
    await expect(bootZotero({ config: { ...BASE_CONFIG, apiKeyRef: 'not a reference' } })).rejects.toThrow('"apiKeyRef" must be a credential reference name')
    await expect(bootZotero({ config: { ...BASE_CONFIG, baseUrl: 'http://api.zotero.org' } })).rejects.toThrow('must use https')
  })

  it('withdraws ctx.zotero and the tools when the plugin is disposed', async () => {
    const world = await bootZotero()
    expect(world.ctx.get('zotero')).toBeDefined()
    expect(world.ctx.tools.get('zotero_read')).toBeDefined()
    await world.dispose()
    expect(world.ctx.get('zotero')).toBeUndefined()
    expect(world.ctx.get('tools')).toBeUndefined()
  })
})
