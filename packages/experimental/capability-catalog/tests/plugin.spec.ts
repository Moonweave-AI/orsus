import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { BenchRunId, type BenchService } from '@moonweaveai/cantilune-experimental-bench'
import type { EnvironmentImageService } from '@moonweaveai/cantilune-experimental-environment-images'
import type PluginMarket from '@moonweaveai/cantilune-plugin-market'
import type { SkillRegistry } from '@moonweaveai/cantilune-skill'
import { afterEach, describe, expect, it } from 'vitest'
import { apply, Config, createCapabilityCatalogPlugin, inject, name, type CapabilityCatalogService } from '../src/index.ts'
import { fixture, recordedRegistry, registryConfig } from './fixtures.ts'

const NOW = new Date('2026-12-04T10:00:00.000Z')

function configFailure(input: Parameters<typeof Config>[0]): unknown {
  const ctx = new Context()
  try {
    apply(ctx, Config(input))
  } catch (error: unknown) {
    return error instanceof Error ? error.message : error
  }
  return undefined
}

describe('Config', () => {
  it('fills the documented defaults', () => {
    expect(Config({})).toEqual({
      refreshIntervalSeconds: 3600,
      sourceTimeoutSeconds: 30,
      registry: undefined,
      packs: [],
      trust: {
        publishers: { cantilune: 'official', moonweaveai: 'official' },
        defaultLevel: 'unknown',
        weights: { official: 1, verified: 0.75, listed: 0.4, unknown: 0 },
      },
      ranking: {
        relevance: 0.6,
        evaluator: 0.2,
        trust: 0.2,
        fields: { nameToken: 1, nameSubstring: 0.8, description: 0.5, publisher: 0.4 },
      },
      find: { maxResults: 10 },
      install: { allowDeploymentScope: false, timeoutSeconds: 600 },
    })
    expect(Config({ registry: registryConfig('https://r.example.test', ['a/b']) }).registry).toEqual({
      url: 'https://r.example.test', allow: ['a/b'], pageSize: 100, maxPages: 50, maxBytes: 4_194_304,
    })
    expect(name).toBe('capability-catalog')
    expect(inject).toEqual([])
  })

  it('fails at load for every misconfiguration, before anything registers', () => {
    const registry = registryConfig('https://r.example.test', ['a/b'])
    expect(configFailure({ registry: { ...registry, url: 'not a url' } })).toBe('capability-catalog: `registry.url` must be an absolute URL')
    expect(configFailure({ registry: { ...registry, url: 'http://r.example.test' } })).toBe('capability-catalog: `registry.url` must use https')
    expect(configFailure({ registry: { ...registry, url: 'https://user:pw@r.example.test' } })).toMatch(/must not carry credentials/)
    expect(configFailure({ registry: { ...registry, url: 'https://r.example.test/?q=1' } })).toMatch(/must not carry credentials/)
    expect(configFailure({ registry: { ...registry, allow: [] } })).toMatch(/at least one server name/)
    expect(configFailure({ registry: { ...registry, allow: ['a/b', 'a/b'] } })).toMatch(/repeats a server name/)
    expect(configFailure({ registry: { ...registry, allow: [' a/b'] } })).toMatch(/surrounding whitespace/)
    expect(configFailure({ packs: ['relative/pack'] })).toMatch(/absolute directories/)
    expect(configFailure({ packs: [join(tmpdir(), 'p'), join(tmpdir(), 'p')] })).toMatch(/repeats a directory/)
    expect(configFailure({ trust: { publishers: {}, defaultLevel: 'unknown', weights: { official: 0.2, verified: 0.75, listed: 0.4, unknown: 0 } } }))
      .toBe('capability-catalog: `trust.weights.official` must not be below `trust.weights.verified`')
    expect(configFailure({ trust: { publishers: {}, defaultLevel: 'unknown', weights: { official: 1, verified: 0.5, listed: 0.6, unknown: 0 } } }))
      .toMatch(/`trust.weights.verified` must not be below `trust.weights.listed`/)
    expect(configFailure({ trust: { publishers: { ' ': 'listed' }, defaultLevel: 'unknown', weights: { official: 1, verified: 0.75, listed: 0.4, unknown: 0 } } }))
      .toMatch(/names must not be empty/)
    const fields = { nameToken: 1, nameSubstring: 0.8, description: 0.5, publisher: 0.4 }
    expect(configFailure({ ranking: { relevance: 0, evaluator: 0, trust: 0, fields } })).toMatch(/must not all be zero/)
    expect(configFailure({ ranking: { relevance: 1, evaluator: 0, trust: 0, fields: { ...fields, nameToken: 0.5 } } }))
      .toBe('capability-catalog: `ranking.fields.nameToken` must not be below `ranking.fields.nameSubstring`')
    expect(configFailure({ ranking: { relevance: 1, evaluator: 0, trust: 0, fields: { ...fields, description: 0.2 } } }))
      .toMatch(/`ranking.fields.description` must not be below `ranking.fields.publisher`/)
    const zero = { nameToken: 0, nameSubstring: 0, description: 0, publisher: 0 }
    expect(configFailure({ ranking: { relevance: 1, evaluator: 0, trust: 0, fields: zero } }))
      .toBe('capability-catalog: `ranking.fields` weights must not all be zero')
    expect(() => Config({ ranking: { relevance: 1, evaluator: 0, trust: 0, fields: { ...fields, nameToken: 1.5 } } })).toThrow()
    expect(() => { apply(new Context(), Object.assign(Config({}), { bogus: 1 })) }).toThrow('capability-catalog: unknown config key "bogus"')
  })
})

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function packDirectory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'capability-plugin-'))
  directories.push(root)
  const directory = join(root, 'pack-demo')
  await mkdir(join(directory, 'eval'), { recursive: true })
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: '@moonweaveai/cantilune-experimental-pack-demo', version: '0.1.0' }))
  await writeFile(join(directory, 'eval', 'manifest.json'), JSON.stringify({
    suite: 'pack-demo', image: 'x', costPerTaskUsd: 0.1, thresholds: { minPassRate: 0.5, maxCostUsd: 2 },
  }))
  return directory
}

describe('plugin', () => {
  it('mounts ctx.capabilities with a source per present service and the configured registry and packs', async () => {
    const clock = createFakeClock(NOW)
    const { transport, requests } = recordedRegistry({ '': fixture('registry-page-1.json'), c2: fixture('registry-page-2.json') })
    const ctx = new Context()
    const directory = await packDirectory()
    ctx.provide('skills', {
      snapshot: () => Promise.resolve({ complete: true, skills: [{ name: 'note-taker', description: 'Takes notes', invocation: { modelInvocable: true, userInvocable: true }, source: 'bundled', provider: 'fs' }] }),
    } as SkillRegistry)
    ctx.provide('environmentImages', {
      list: () => [{
        name: 'env-core', ref: `cantilune/env-core@sha256:${'d'.repeat(64)}`, version: '0.1.0', platforms: {},
        recipeDigest: 'e'.repeat(64), buildDate: '2026-12-04T00:00:00.000Z', lazyServices: [],
      }],
    } as Partial<EnvironmentImageService> as EnvironmentImageService)
    ctx.provide('pluginMarket', {
      listIndexes: () => [],
      search: () => Promise.reject(new Error('no index is configured')),
    } as Partial<PluginMarket> as PluginMarket)
    ctx.provide('bench', {
      listRuns: () => [{
        id: BenchRunId('run-9'), suite: 'pack-demo', suiteVersion: '1', preset: 'p', model: 'm', packVersion: '0.1.0', status: 'complete',
        startedAt: 1, taskCount: 2, executed: 2, passed: 2, passRate: 1, costUsd: 0.2, estimateUsd: 0.2, durationMs: 1,
      }],
    } as Partial<BenchService> as BenchService)
    await ctx.plugin(createCapabilityCatalogPlugin({ clock, transport }), Config({
      refreshIntervalSeconds: 600,
      registry: registryConfig('https://registry.example.test', ['io.github.acme/search', 'io.github.acme/mail']),
      packs: [directory],
    }))
    const capabilities: CapabilityCatalogService = ctx.capabilities
    const snapshot = await capabilities.refresh()
    expect(snapshot.reports.map(report => [report.source, report.status, report.entries]).sort()).toEqual([
      ['environment-images', 'ok', 1],
      ['mcp-registry', 'ok', 2],
      ['packs', 'ok', 1],
      ['plugin-market', 'ok', 0],
      ['skills', 'ok', 1],
    ])
    expect(snapshot.entries.map(entry => entry.kind).sort()).toEqual(['environment-image', 'mcp-server', 'mcp-server', 'pack', 'skill'])
    expect(snapshot.entries.find(entry => entry.kind === 'pack')?.evaluator).toMatchObject({ runId: 'run-9', passed: true })
    expect(requests.length).toBeGreaterThan(0)
    expect(capabilities.find({ text: 'acme', kind: 'mcp-server' }).map(result => result.entry.name)).toEqual(['io.github.acme/mail', 'io.github.acme/search'])
    expect(clock.pendingTimers).toBe(1)
    await clock.advance(600_000)
    await ctx.fiber.dispose()
    expect(clock.pendingTimers).toBe(0)
  })

  it('serves an empty catalog without sources, and starts a source when its service appears later', async () => {
    const clock = createFakeClock(NOW)
    const ctx = new Context()
    await ctx.plugin(createCapabilityCatalogPlugin({ clock, transport: recordedRegistry({}).transport }), Config({}))
    expect((await ctx.capabilities.refresh()).reports).toEqual([])
    ctx.provide('environmentImages', { list: () => [] } as Partial<EnvironmentImageService> as EnvironmentImageService)
    await Promise.resolve()
    expect((await ctx.capabilities.refresh()).reports.map(report => report.source)).toEqual(['environment-images'])
    await ctx.fiber.dispose()
    expect(clock.pendingTimers).toBe(0)
  })

  it('exports an apply that uses the system clock and the fetch transport, and releases its timer', async () => {
    const ctx = new Context()
    apply(ctx, Config({ refreshIntervalSeconds: 1 }))
    const capabilities = ctx.capabilities
    expect(capabilities.snapshot().entries).toEqual([])
    await ctx.fiber.dispose()
    await expect(capabilities.refresh()).rejects.toMatchObject({ code: 'CAPABILITY_CLOSED' })
  })
})
