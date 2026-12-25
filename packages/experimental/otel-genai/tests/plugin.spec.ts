import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResourceMetrics } from '@opentelemetry/sdk-metrics'
import { EnvironmentId, type EnvironmentRecord, type EnvironmentService, type EnvironmentStats } from '@moonweaveai/orsus-experimental-environment'
import { Context } from '@moonweaveai/cordis'
import { Config, apply, createOtelGenAiPlugin } from '../src/index.ts'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import { MemoryOTel, audit, boot, configWith, fakeOf, resetExporters, type Booted } from './support.ts'

let booted: Booted | undefined
beforeEach(() => { resetExporters() })
afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

function record(id: string, kind: 'resident' | 'project' = 'resident'): EnvironmentRecord {
  return fakeOf<EnvironmentRecord>({ id: EnvironmentId(id), owner: { kind, id: 'owner-secret-id' }, provider: 'docker', state: 'running' })
}

interface FakeEnvironments {
  readonly service: EnvironmentService
  readonly stats: Map<string, EnvironmentStats | Error>
}

function fakeEnvironments(ids: string[]): FakeEnvironments {
  const stats = new Map<string, EnvironmentStats | Error>()
  const service = fakeOf<EnvironmentService>({
    list: () => ids.map(id => record(id)),
    stats: (id: string) => {
      const value = stats.get(id)
      return value instanceof Error ? Promise.reject(value) : Promise.resolve(value ?? { memoryMiB: 0, cpuSeconds: 0, running: true })
    },
  })
  return { service, stats }
}

interface Point { name: string; value: number; attributes: Record<string, unknown> }

function points(batch: ResourceMetrics | undefined): Point[] {
  return (batch?.scopeMetrics.flatMap(scope => scope.metrics) ?? []).flatMap(metric =>
    metric.dataPoints.map(point => ({ name: metric.descriptor.name, value: Number(point.value), attributes: { ...point.attributes } })))
}

const metricsConfig = configWith({ tracesUrl: undefined, metricsUrl: 'http://127.0.0.1:1/v1/metrics', metrics: { intervalSeconds: 60 } })

describe('configuration', () => {
  it('is off by default and loads without a URL', async () => {
    expect(Config({})).toMatchObject({ enabled: false, captureContent: false, maxContentChars: 4096, metrics: { intervalSeconds: 60 } })
    booted = await boot({})
    await booted.clock.advance(3_600_000)
    expect(MemoryOTel.metricBatches).toEqual([])
  })

  it('runs the module plugin over the system clock and reports a failed span export', async () => {
    const ctx = new Context()
    ctx.plugin(MemoryOTel)
    await ctx.plugin(SessionStore)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    MemoryOTel.failSpanExport = true
    const fiber = ctx.plugin({ name: 'otel-genai', inject: ['otel', 'sessions'], Config, apply }, configWith({ processor: { maxQueueSize: 8, maxExportBatchSize: 1, scheduledDelayMillis: 1 } }))
    await new Promise(resolve => setImmediate(resolve))
    const session = ctx.sessions.create(SessionId('module-clock'))
    session.append('turn/start', { turn: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await fiber.dispose()
    expect(warn).toHaveBeenCalledWith('Span export failed', expect.anything())
  })

  it.each([
    [{ enabled: true }, '`enabled` needs `tracesUrl`, `metricsUrl`, or both'],
    [{ enabled: true, tracesUrl: 'not a url' }, '`tracesUrl` is not a valid URL'],
    [{ enabled: true, metricsUrl: 'ftp://collector/v1/metrics' }, '`metricsUrl` must be an http(s) URL'],
    [{ enabled: true, metricsUrl: 'http://127.0.0.1:1/m', captureContent: true }, '`captureContent` needs `tracesUrl`'],
    [{ enabled: true, tracesUrl: 'http://127.0.0.1:1/t', processor: { maxQueueSize: 4, maxExportBatchSize: 8, scheduledDelayMillis: 10 } }, '`processor.maxExportBatchSize` must not exceed'],
    [{ enabled: false, surprise: true }, 'unknown config key "surprise"'],
  ])('fails loud at load: %j', async (input, message) => {
    const plugin = createOtelGenAiPlugin({ clock: (await boot({})).clock })
    const base = {
      enabled: false, headers: {}, timeoutMillis: 1, captureContent: false, maxContentChars: 1,
      processor: { maxQueueSize: 8, maxExportBatchSize: 4, scheduledDelayMillis: 1 }, metrics: { intervalSeconds: 1 },
    }
    const raw = fakeOf<Config>({ ...base, ...input })
    expect(() => { plugin.apply(fakeOf({}), raw) }).toThrow(message)
  })
})

describe('environment metrics', () => {
  it('samples running environments on the clock and counts egress decisions', async () => {
    booted = await boot(metricsConfig)
    const environments = fakeEnvironments(['env-a', 'env-b'])
    environments.stats.set('env-a', { memoryMiB: 512, cpuSeconds: 12.5, diskMiB: 100, running: true })
    environments.stats.set('env-b', { memoryMiB: 64, cpuSeconds: 3, running: true })
    booted.ctx.provide('environments', environments.service)
    booted.ctx.emit('egress/audit', audit({ decision: 'deny', component: 'dns', posture: 'strict' }))
    booted.ctx.emit('egress/audit', audit())

    await booted.clock.advance(59_999)
    expect(MemoryOTel.metricBatches).toHaveLength(0)
    await booted.clock.advance(1)
    expect(MemoryOTel.metricBatches).toHaveLength(1)
    const first = points(MemoryOTel.metricBatches[0])
    const env = (id: string) => ({ 'orsus.environment.id': id, 'orsus.environment.owner.kind': 'resident', 'orsus.environment.provider': 'docker' })
    expect(first).toEqual(expect.arrayContaining([
      { name: 'orsus.environment.cpu.time', value: 12.5, attributes: env('env-a') },
      { name: 'orsus.environment.memory.usage', value: 512 * 1048576, attributes: env('env-a') },
      { name: 'orsus.environment.disk.usage', value: 100 * 1048576, attributes: env('env-a') },
      { name: 'orsus.environment.cpu.time', value: 3, attributes: env('env-b') },
      { name: 'orsus.environment.memory.usage', value: 64 * 1048576, attributes: env('env-b') },
      { name: 'orsus.environment.egress.decisions', value: 1, attributes: { 'orsus.environment.id': 'env-1', 'orsus.egress.decision': 'deny', 'orsus.egress.component': 'dns', 'orsus.egress.posture': 'strict' } },
      { name: 'orsus.environment.egress.decisions', value: 1, attributes: { 'orsus.environment.id': 'env-1', 'orsus.egress.decision': 'allow', 'orsus.egress.component': 'forward-proxy', 'orsus.egress.posture': 'balanced' } },
    ]))
    expect(first.filter(point => point.name === 'orsus.environment.disk.usage')).toHaveLength(1)
    expect(JSON.stringify(first)).not.toContain('owner-secret-id')

    environments.stats.set('env-a', { memoryMiB: 600, cpuSeconds: 20, diskMiB: 100, running: true })
    await booted.clock.advance(60_000)
    expect(MemoryOTel.metricBatches).toHaveLength(2)
    expect(points(MemoryOTel.metricBatches[1])).toContainEqual({ name: 'orsus.environment.cpu.time', value: 7.5, attributes: env('env-a') })
  })

  it('reports a failed statistics read or export and keeps collecting', async () => {
    booted = await boot(metricsConfig)
    const warn = vi.spyOn(booted.ctx.logger, 'warn').mockImplementation(() => undefined)
    const environments = fakeEnvironments(['env-a', 'env-b'])
    environments.stats.set('env-a', new Error('provider unreachable'))
    environments.stats.set('env-b', { memoryMiB: 8, cpuSeconds: 1, running: true })
    booted.ctx.provide('environments', environments.service)
    await booted.clock.advance(60_000)
    expect(warn).toHaveBeenCalledWith("Could not read statistics of environment 'env-a'.", expect.objectContaining({ message: 'provider unreachable' }))
    expect(points(MemoryOTel.metricBatches[0]).filter(point => point.name === 'orsus.environment.memory.usage')).toHaveLength(1)

    MemoryOTel.failMetricExport = true
    await booted.clock.advance(60_000)
    expect(warn).toHaveBeenCalledWith('Environment metric export failed', expect.anything())
    MemoryOTel.failMetricExport = false
    await booted.clock.advance(60_000)
    expect(MemoryOTel.metricBatches).toHaveLength(3)
  })

  it('stops reading statistics when the environment service leaves and exports nothing after teardown', async () => {
    booted = await boot(metricsConfig)
    const environments = fakeEnvironments(['env-a'])
    const provided = booted.ctx.plugin({ name: 'fake-environments', apply: (scope) => { scope.provide('environments', environments.service) } })
    await new Promise(resolve => setImmediate(resolve))
    await booted.clock.advance(60_000)
    expect(points(MemoryOTel.metricBatches[0]).some(point => point.name === 'orsus.environment.cpu.time')).toBe(true)
    await provided.dispose()
    await new Promise(resolve => setImmediate(resolve))
    await booted.clock.advance(60_000)
    expect(points(MemoryOTel.metricBatches[1]).some(point => point.name === 'orsus.environment.cpu.time')).toBe(false)
    const { clock } = booted
    await booted.dispose()
    booted = undefined
    const exported = MemoryOTel.metricBatches.length
    await clock.advance(600_000)
    expect(MemoryOTel.metricBatches).toHaveLength(exported)
  })

  it('does not re-arm the timer when teardown begins during a collection', async () => {
    booted = await boot(metricsConfig)
    let release: () => void = () => undefined
    MemoryOTel.metricGate = new Promise<void>((resolve) => { release = resolve })
    await booted.clock.advance(60_000)
    const { clock } = booted
    const disposing = booted.dispose()
    booted = undefined
    release()
    await disposing
    const exported = MemoryOTel.metricBatches.length
    await clock.advance(600_000)
    expect(MemoryOTel.metricBatches).toHaveLength(exported)
  })

  it('reports a refused channel shutdown', async () => {
    booted = await boot(configWith({ metricsUrl: 'http://127.0.0.1:1/v1/metrics' }))
    const warn = vi.spyOn(booted.ctx.logger, 'warn').mockImplementation(() => undefined)
    MemoryOTel.failShutdown = true
    await booted.dispose()
    booted = undefined
    expect(warn).toHaveBeenCalledWith('OpenTelemetry channel shutdown failed', expect.objectContaining({ message: 'shutdown refused' }))
  })

  it('abandons a drain that outlasts shutdownTimeoutMillis and warns', async () => {
    booted = await boot(configWith({ shutdownTimeoutMillis: 2_000 }))
    const warn = vi.spyOn(booted.ctx.logger, 'warn').mockImplementation(() => undefined)
    let release: () => void = () => undefined
    MemoryOTel.shutdownGate = new Promise<void>((resolve) => { release = resolve })
    const { clock } = booted
    let settled = false
    const disposing = booted.dispose().then(() => { settled = true })
    booted = undefined
    await new Promise(resolve => setImmediate(resolve))
    await clock.advance(1_999)
    expect(settled).toBe(false)
    await clock.advance(1)
    await disposing
    expect(warn).toHaveBeenCalledWith('OpenTelemetry drain exceeded 2000ms; remaining exports were abandoned', undefined)
    release()
  })

  it('does not warn when the drain finishes inside the deadline', async () => {
    booted = await boot(configWith({}))
    const warn = vi.spyOn(booted.ctx.logger, 'warn').mockImplementation(() => undefined)
    await booted.dispose()
    booted = undefined
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([0, 600_001, 1.5])('rejects shutdownTimeoutMillis %s', (value) => {
    expect(() => Config({ shutdownTimeoutMillis: value })).toThrow()
  })

  it('mounts the environment service after the plugin', async () => {
    booted = await boot(metricsConfig)
    await booted.clock.advance(60_000)
    expect(points(MemoryOTel.metricBatches[0])).toEqual([])
    booted.ctx.provide('environments', fakeEnvironments(['env-a']).service)
    await booted.clock.advance(60_000)
    expect(points(MemoryOTel.metricBatches[1]).length).toBeGreaterThan(0)
  })
})
