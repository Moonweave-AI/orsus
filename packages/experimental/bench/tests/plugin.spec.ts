import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import {
  apply, benchResultDomainSpec, benchResultKey, benchRunDomainSpec, BenchRunId, Config, inject, name, resolveSettings, TraceConfig,
  type BenchRunRecord, type SettingsInput,
} from '../src/index.ts'
import { disposeHosts, host, twoTaskSuite } from './support.ts'

afterEach(disposeHosts)

const input: SettingsInput = {
  costCapUsd: 1, capWindowHours: 24, regressionTolerance: 0.03, taskTimeoutSeconds: 60, providers: undefined, network: 'disabled', workspacePath: '/workspace', suites: [], datasets: {}, suiteOptions: {},
  runner: 'external', agentPreset: undefined, artifactDirectory: undefined, artifactMaxBytes: 1024, execOutputMaxBytes: 1024, execGraceSeconds: 5,
}

describe('configuration', () => {
  it('requires the cost cap and defaults the other settings', () => {
    expect(name).toBe('bench')
    expect(inject).toEqual(['storageDomain', 'environments'])
    expect(Config({ costCapUsd: 3 })).toEqual({
      costCapUsd: 3, capWindowHours: 24, regressionTolerance: 0.03, taskTimeoutSeconds: 3600, providers: undefined, network: 'disabled', workspacePath: '/workspace', suites: [], datasets: {}, suiteOptions: {},
      runner: 'bound-session', agentPreset: undefined, artifactDirectory: undefined, artifactMaxBytes: 8_388_608, execOutputMaxBytes: 1_048_576, execGraceSeconds: 5,
      traces: TraceConfig({}),
    })
    // @ts-expect-error costCapUsd is required.
    expect(() => Config({})).toThrow()
    expect(() => Config({ costCapUsd: -1 })).toThrow()
    expect(() => Config({ costCapUsd: 1, regressionTolerance: 1.5 })).toThrow()
    expect(() => Config({ costCapUsd: 1, taskTimeoutSeconds: 0 })).toThrow()
  })

  it('resolves the cap window and task timeout to milliseconds', () => {
    expect(resolveSettings({ ...input, capWindowHours: 2, taskTimeoutSeconds: 3 }))
      .toMatchObject({ capWindowMs: 7_200_000, taskTimeoutMs: 3_000, providers: undefined })
  })

  it.each([
    ['an empty provider list', { providers: [] }, 'at least one provider'],
    ['a repeated provider', { providers: ['docker', 'docker'] }, 'repeats provider "docker"'],
    ['the host provider', { providers: ['host'] }, 'must not name "host"'],
    ['a relative workspace path', { workspacePath: 'workspace' }, 'absolute POSIX path'],
    ['a Windows workspace path', { workspacePath: '/work\\space' }, 'absolute POSIX path'],
    ['a repeated suite module', { suites: ['a', 'a'] }, 'repeats "a"'],
    ['a dataset key that is not a suite id', { datasets: { 'Not Kebab': '/data' } }, 'not a kebab-case suite id'],
    ['a relative dataset path', { datasets: { 'two-task': 'data' } }, 'must be an absolute path'],
  ])('refuses %s at load', async (_case, config, message) => {
    expect(() => resolveSettings({ ...input, ...config })).toThrow(message)
    await expect(host({ config })).rejects.toThrow(message)
  })

  it('refuses an unknown key at load', async () => {
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx)
    await expect(apply(ctx, Object.assign(Config({ costCapUsd: 1 }), { surprise: 1 }))).rejects.toThrow('unknown config key "surprise"')
    await ctx.fiber.dispose()
  })

  it('mounts the external runner choice with no runner, so a run is refused until a provider registers one', async () => {
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx)
    ctx.provide('environments', {} as Partial<Context['environments']> as Context['environments'])
    await ctx.plugin({ name, inject, Config, apply }, { costCapUsd: 1, runner: 'external' })
    expect(ctx.bench.suites()).toEqual([])
    ctx.bench.register(twoTaskSuite())
    await expect(ctx.bench.run({ suite: 'two-task' })).rejects.toMatchObject({ code: 'BENCH_RUNNER_MISSING' })
    await ctx.fiber.dispose()
  })
})

describe('suite modules', () => {
  const suite = twoTaskSuite()

  it('loads the default export of each configured module and unregisters it on unload', async () => {
    const seen: string[] = []
    const h = await host({
      suites: [],
      config: { suites: ['@example/suite-one'] },
      plugin: { importModule: (specifier) => { seen.push(specifier); return Promise.resolve({ default: suite }) } },
    })
    expect(seen).toEqual(['@example/suite-one'])
    expect(h.ctx.bench.suites()).toEqual(['two-task'])
    await h.plugin.dispose()
    expect(h.ctx.get('bench')).toBeUndefined()
  })

  it('imports with the module loader of the runtime by default', async () => {
    await expect(host({ suites: [], config: { suites: ['file:///nonexistent-bench-suite.mjs'] } })).rejects.toMatchObject({ code: 'BENCH_SUITE_INVALID' })
  })

  it.each([
    ['a module that fails to import', () => Promise.reject(new Error('cannot find module')), /could not be loaded/],
    ['a module without a default export', () => Promise.resolve({ other: 1 }), /default export/],
    ['a module that is not an object', () => Promise.resolve('text'), /default export/],
    ['a null module', () => Promise.resolve(null), /default export/],
    ['a null default export', () => Promise.resolve({ default: null }), /default export/],
    ['a default export that is not a suite', () => Promise.resolve({ default: { id: 'x' } }), /invalid/],
  ])('fails the load for %s and releases the domains', async (_case, importModule, message) => {
    const media = new MemoryStorageMedia()
    await expect(host({ media, suites: [], config: { suites: ['m'] }, plugin: { importModule } })).rejects.toThrow(message)
    await disposeHosts()
    const ok = await host({ media, suites: [] })
    expect(ok.ctx.bench.suites()).toEqual([])
  })

  it('releases the first domain when the second cannot open', async () => {
    const media = new MemoryStorageMedia()
    const blocker = new Context()
    await mountMemoryStorageDomain(blocker, { media })
    const held = await blocker.storageDomain.open(benchResultDomainSpec)
    await expect(host({ media })).rejects.toThrow()
    await held.close()
    const reopened = await blocker.storageDomain.open(benchRunDomainSpec)
    await reopened.close()
    await blocker.fiber.dispose()
  })
})

describe('restart', () => {
  it('marks a run a previous process left running as interrupted with counters from its stored results', async () => {
    const media = new MemoryStorageMedia()
    const first = await host({ media })
    const run = await first.ctx.bench.run({ suite: 'two-task' })
    const stale: BenchRunRecord = { ...run, id: BenchRunId('stale'), status: 'running', executed: 0, passed: 0, passRate: 0, costUsd: 0, durationMs: 0, finishedAt: undefined }
    const empty: BenchRunRecord = { ...stale, id: BenchRunId('empty') }
    await first.plugin.dispose()
    const runs = await first.ctx.storageDomain.open(benchRunDomainSpec)
    await runs.table('bench_runs').put(stale.id, stale)
    await runs.table('bench_runs').put(empty.id, empty)
    const results = await first.ctx.storageDomain.open(benchResultDomainSpec)
    const source = [...results.table('bench_results').entries()][0]?.[1]
    if (source === undefined) throw new Error('the first run stored no result')
    await results.table('bench_results').put(benchResultKey(stale.id, source.taskId), { ...source, runId: stale.id })
    await runs.close()
    await results.close()
    await first.ctx.fiber.dispose()

    const second = await host({ media, idPrefix: 'second' })
    expect(second.ctx.bench.getRun(BenchRunId('stale'))).toMatchObject({ status: 'interrupted', executed: 1, passed: 1, passRate: 1, costUsd: 0.5 })
    expect(second.ctx.bench.getRun(BenchRunId('stale'))?.finishedAt).toBeTypeOf('number')
    expect(second.ctx.bench.getRun(BenchRunId('empty'))).toMatchObject({ status: 'interrupted', executed: 0, passRate: 0 })
    expect(second.ctx.bench.getRun(run.id)?.status).toBe('complete')
  })
})
