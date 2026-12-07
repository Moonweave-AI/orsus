/** Configuration schema, resolution, and plugin loading. */

import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { afterEach, describe, expect, it } from 'vitest'
import * as scholarPlugin from '../src/index.ts'
import { Config, DEFAULT_MIN_INTERVAL_MS, SCHOLAR_SOURCES, isScholarSource, resolveScholarSpec, type ConfigInput } from '../src/index.ts'
import { KNOWN_CONFIG_KEYS } from '../src/config.ts'
import { BASE_CONFIG, CONTACT, bootScholar, specFor } from './support/harness.ts'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

describe('Config schema', () => {
  it('requires a contact and supplies none by default', () => {
    expect(() => Config({})).toThrow()
    expect(Config({ contact: CONTACT }).contact).toBe(CONTACT)
  })

  it('applies the documented defaults', () => {
    expect(Config({ contact: CONTACT })).toEqual({
      contact: CONTACT,
      enabledSources: [...SCHOLAR_SOURCES],
      minIntervalMs: {},
      requestTimeoutMs: 30_000,
      maxResponseBytes: 5 * 1024 * 1024,
      maxArchiveBytes: 50 * 1024 * 1024,
      maxRetries: 3,
      baseBackoffMs: 1000,
      maxBackoffMs: 60_000,
      maxRedirects: 3,
      cacheTtlMs: 86_400_000,
      cacheMaxEntries: 5000,
      defaultLimit: 10,
      maxLimit: 50,
    })
  })

  it('lists every schema key in KNOWN_CONFIG_KEYS', () => {
    expect([...KNOWN_CONFIG_KEYS].sort()).toEqual(Object.keys(Config.dict ?? {}).sort())
  })

  it('rejects out-of-range numbers', () => {
    const patches: ConfigInput[] = [
      { requestTimeoutMs: 0 },
      { maxRetries: -1 },
      { minIntervalMs: { openalex: 3_600_001 } },
      { baseBackoffMs: 3_600_001 },
      { cacheMaxEntries: 0 },
      { defaultLimit: 1.5 },
    ]
    for (const patch of patches) {
      expect(() => Config({ ...BASE_CONFIG, ...patch })).toThrow()
    }
  })
})

describe('resolveScholarSpec', () => {
  it('fills the per-source spacing defaults and applies overrides', () => {
    const spec = specFor({ minIntervalMs: { arxiv: 5000, pubmed: 0 } })
    expect(spec.minIntervalMs).toEqual({ ...DEFAULT_MIN_INTERVAL_MS, arxiv: 5000, pubmed: 0 })
    expect(Object.keys(DEFAULT_MIN_INTERVAL_MS).sort()).toEqual([...SCHOLAR_SOURCES].sort())
  })

  it('orders enabled sources canonically and drops duplicates', () => {
    expect(specFor({ enabledSources: ['crossref', 'openalex', 'crossref'] }).enabledSources).toEqual(['openalex', 'crossref'])
  })

  it('fails loudly on a contact that is not an email address', () => {
    for (const contact of ['', 'nobody', 'a@b', 'two words@example.com', 'https://example.com/me', 'a@b.c, d@e.f']) {
      expect(() => resolveScholarSpec(Config({ contact }))).toThrow('"contact" must be an email address')
    }
  })

  it('fails loudly on unknown sources, no sources, and inconsistent limits', () => {
    expect(() => specFor({ enabledSources: ['openalex', 'google-scholar'] })).toThrow('unknown source "google-scholar"')
    expect(() => specFor({ enabledSources: [] })).toThrow('at least one source')
    expect(() => specFor({ minIntervalMs: { nope: 1 } })).toThrow('"minIntervalMs" names unknown source "nope"')
    expect(() => specFor({ defaultLimit: 60 })).toThrow('"defaultLimit" must not exceed "maxLimit"')
    expect(() => specFor({ baseBackoffMs: 90_000 })).toThrow('"baseBackoffMs" must not exceed "maxBackoffMs"')
  })

  it('fails loudly on an unknown key', () => {
    const misspelled = Object.assign({}, Config(BASE_CONFIG), { cacheTtl: 5 })
    expect(() => resolveScholarSpec(misspelled)).toThrow('unknown config key "cacheTtl"')
  })

  it('recognizes source ids', () => {
    expect(isScholarSource('openalex')).toBe(true)
    expect(isScholarSource('scholar')).toBe(false)
  })
})

describe('plugin', () => {
  it('mounts from the module over the production transport and clock', async () => {
    context = new Context()
    await mountMemoryStorageDomain(context)
    await context.plugin(scholarPlugin, Config(BASE_CONFIG))

    expect(context.scholar.sources).toEqual(SCHOLAR_SOURCES)
    expect(scholarPlugin.name).toBe('scholar')
    expect(scholarPlugin.inject).toEqual(['storageDomain'])
  })

  it('fails at load, before providing ctx.scholar, on an unusable configuration', async () => {
    const bad: ConfigInput = { contact: 'not an email' }
    await expect(bootScholar({ config: bad })).rejects.toThrow('"contact" must be an email address')
    const misspelled = { contact: CONTACT, cacheTtl: 5 }
    await expect(bootScholar({ config: misspelled })).rejects.toThrow('unknown config key "cacheTtl"')
  })

  it('withdraws ctx.scholar when the plugin is disposed', async () => {
    const booted = await bootScholar()
    expect(booted.ctx.get('scholar')).toBeDefined()
    await booted.dispose()
    expect(booted.ctx.get('scholar')).toBeUndefined()
  })
})
