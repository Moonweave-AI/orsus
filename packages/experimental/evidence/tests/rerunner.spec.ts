/** Production branch-environment rerunner over `ctx.environments` and its remote-helper protocol. */

import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  type EnvironmentId,
  type EnvironmentProvider,
  type EnvironmentSpec,
  type RemoteHelperConnection,
} from '@moonweaveai/cantilune-experimental-environment'
import type { RemoteHelperConnection as HelperConnection } from '@moonweaveai/cantilune-remote-helper'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ContentHash,
  EvidenceError,
  REDACTED,
  createEnvironmentEvidenceRerunner,
  createEnvironmentEvidenceRerunnerPlugin,
  createEnvironmentRerunner,
  createEvidencePlugin,
  evaluateRerunOutcome,
  hashContent,
  resolveEnvironmentRerunnerOptions,
  verifyClaim,
  Config as EvidenceConfig,
  type EnvironmentRerunnerOptions,
  type Run,
} from '../src/index.ts'
import { ACTOR, claimInput, completeRun } from './support/harness.ts'

const contexts = new Set<Context>()

afterEach(async () => {
  for (const ctx of contexts) await ctx.fiber.dispose()
  contexts.clear()
})

const OPTIONS: EnvironmentRerunnerOptions = {
  imageRepository: 'cantilune/evidence-rerun',
  metricsPath: 'metrics.json',
  graceMs: 5_000,
  outputMaxBytes: 65_536,
  maxMetricsBytes: 4_000_000,
}

function fullRun(overrides: Partial<Run> = {}): Run {
  const base = completeRun()
  return {
    id: 'run-1' as Run['id'],
    commit: base.commit!,
    patchHash: base.patchHash,
    imageDigest: base.imageDigest!,
    lockfileHash: base.lockfileHash!,
    seed: base.seed!,
    command: base.command!,
    datasetHash: base.datasetHash!,
    metricsHash: base.metricsHash!,
    startedAt: base.startedAt!,
    endedAt: base.endedAt!,
    ...overrides,
  }
}

type DoneReply = { readonly outcome: { readonly exitCode: number | null; readonly signal: string | null } }

interface FakeHelperHandlers {
  readonly workspace?: string
  readonly onPrepare?: (params: Record<string, unknown>) => { id: string } | Promise<{ id: string }>
  readonly onStart?: (params: Record<string, unknown>) => Record<string, never> | Promise<Record<string, never>>
  readonly onDone?: (params: Record<string, unknown>, signal?: AbortSignal) => DoneReply | Promise<DoneReply>
  readonly onTerminate?: (params: Record<string, unknown>) => null | Promise<null>
  readonly onReadBytes?: (path: string) => Buffer | Promise<Buffer>
}

function fakeHelper(handlers: FakeHelperHandlers = {}) {
  const calls: { method: string; params: unknown }[] = []
  const resolvedPaths = new Map<string, string>()
  const workspace = handlers.workspace ?? '/workspace'
  const connection: HelperConnection = {
    ready: Promise.resolve({
      protocol: 2,
      hash: hashContent('helper'),
      kind: 'node-script',
      platform: 'linux',
      nodeVersion: 'v22.19.0',
      executable: '/usr/bin/node',
      root: '/',
      workspace,
    }),
    ptcLaunch: { kind: 'embedded', executable: '/usr/bin/node' },
    connectStream: () => Promise.reject(new Error('streams are not used by the rerunner')),
    dispose: () => Promise.resolve(),
    request: async <T>(
      method: string,
      params: unknown,
      resultSchema: { parse(value: unknown): T },
      signal?: AbortSignal,
    ): Promise<T> => {
      calls.push({ method, params })
      const body = (params ?? {}) as Record<string, unknown>
      switch (method) {
        case 'process.prepare': {
          const prepared = handlers.onPrepare ? await handlers.onPrepare(body) : { id: 'proc-1' }
          return resultSchema.parse(prepared)
        }
        case 'process.start': {
          const started = handlers.onStart ? await handlers.onStart(body) : {}
          return resultSchema.parse(started)
        }
        case 'process.done': {
          const done = handlers.onDone
            ? await handlers.onDone(body, signal)
            : { outcome: { exitCode: 0, signal: null } }
          return resultSchema.parse(done)
        }
        case 'process.terminate': {
          const terminated = handlers.onTerminate ? await handlers.onTerminate(body) : null
          return resultSchema.parse(terminated)
        }
        case 'fs.resolve': {
          const path = String(body.path)
          const targetKey = path.startsWith('/') ? path : `${workspace}/${path}`
          resolvedPaths.set(targetKey, path)
          return resultSchema.parse({ targetKey, displayPath: path })
        }
        case 'fs.readBytes': {
          const target = body.target as { targetKey: string }
          const path = resolvedPaths.get(target.targetKey) ?? target.targetKey
          const bytes = handlers.onReadBytes ? await handlers.onReadBytes(path) : Buffer.from('metrics')
          return resultSchema.parse(bytes.toString('base64'))
        }
        default:
          throw new Error(`unexpected helper method ${method}`)
      }
    },
  }
  return { connection, calls }
}

interface ProviderRecorder {
  readonly created: { spec: EnvironmentSpec; id: EnvironmentId; instanceId: string }[]
  readonly removed: { instanceId: string; keepVolumes: boolean }[]
  readonly provider: EnvironmentProvider
}

function isolatedProvider(
  kind: string,
  connectFn: () => Promise<RemoteHelperConnection>,
  options: { readonly removeError?: Error } = {},
): ProviderRecorder {
  const created: { spec: EnvironmentSpec; id: EnvironmentId; instanceId: string }[] = []
  const removed: { instanceId: string; keepVolumes: boolean }[] = []
  let seq = 0
  const provider: EnvironmentProvider = {
    kind,
    isolation: 'container',
    probe: () => Promise.resolve({ available: true, isolation: 'container' }),
    create: (spec, id) => {
      const instanceId = `${kind}-inst-${++seq}`
      created.push({ spec, id, instanceId })
      return Promise.resolve({ instanceId })
    },
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    remove: (instanceId, keepVolumes) => {
      removed.push({ instanceId, keepVolumes })
      if (options.removeError !== undefined) return Promise.reject(options.removeError)
      return Promise.resolve()
    },
    connect: () => connectFn(),
    stats: () => Promise.resolve({ cpuSeconds: 0, memoryMiB: 16, running: true }),
  }
  return { created, removed, provider }
}

async function bootEnvironments(providers: string[] = ['mock-container']): Promise<Context> {
  const ctx = new Context()
  contexts.add(ctx)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const clock = createFakeClock(new Date(1_700_000_000_000))
  await ctx.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({ providers }))
  return ctx
}

describe('createEnvironmentRerunner', () => {
  it('provisions an isolated branch environment, runs the command, hashes the metrics artifact, and destroys the environment', async () => {
    const ctx = await bootEnvironments()
    const metricsPayload = Buffer.from('{"accuracy":0.908}\n')
    const helper = fakeHelper({ onReadBytes: () => metricsPayload })
    const recorder = isolatedProvider('mock-container', () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: helper.connection,
      close: () => Promise.resolve(),
    }))
    ctx.environments.registerProvider(recorder.provider)

    const run = fullRun({ metricsHash: hashContent(metricsPayload) })
    const rerunner = createEnvironmentRerunner(ctx.environments, OPTIONS)
    const outcome = await rerunner.rerun(run, new AbortController().signal)

    expect(outcome).toEqual({ metricsHash: hashContent(metricsPayload) })
    expect(recorder.created).toHaveLength(1)
    expect(recorder.created[0]?.spec.image).toBe(`cantilune/evidence-rerun@${run.imageDigest}`)
    expect(recorder.removed).toEqual([{ instanceId: 'mock-container-inst-1', keepVolumes: false }])
    expect(ctx.environments.list({ state: 'destroyed' })).toHaveLength(1)

    const prepareCall = helper.calls.find(call => call.method === 'process.prepare')
    expect(prepareCall?.params).toMatchObject({
      argv: ['/bin/sh', '-c', run.command],
      cwd: '/workspace',
      env: {
        DSH_RUN_ID: run.id,
        DSH_RUN_COMMIT: run.commit,
        DSH_RUN_SEED: run.seed,
        DSH_METRICS_PATH: 'metrics.json',
      },
    })
  })

  it('reuses the repository name of an existing non-host environment carrying the same image digest', async () => {
    const ctx = await bootEnvironments()
    const helper = fakeHelper()
    const recorder = isolatedProvider('mock-container', () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: helper.connection,
      close: () => Promise.resolve(),
    }))
    ctx.environments.registerProvider(recorder.provider)

    const run = fullRun()
    const existingSpec = await ctx.environments.resolve({ profile: 'isolated', image: `ghcr.io/lab/trainer@${run.imageDigest}` })
    await ctx.environments.provision(existingSpec, { kind: 'project', id: 'proj-1' }, { kind: 'human', id: 'alice' })

    const rerunner = createEnvironmentRerunner(ctx.environments, OPTIONS)
    await rerunner.rerun(run, new AbortController().signal)
    expect(recorder.created[1]?.spec.image).toBe(`ghcr.io/lab/trainer@${run.imageDigest}`)
    expect(recorder.removed).toEqual([{ instanceId: 'mock-container-inst-2', keepVolumes: false }])
  })

  it('destroys the branch environment when the command exits non-zero or dies by signal', async () => {
    const ctx = await bootEnvironments()
    const helperFail = fakeHelper({
      onDone: () => ({ outcome: { exitCode: 2, signal: null } }),
    })
    const recorder = isolatedProvider('mock-container', () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: helperFail.connection,
      close: () => Promise.resolve(),
    }))
    ctx.environments.registerProvider(recorder.provider)

    const rerunner = createEnvironmentRerunner(ctx.environments, OPTIONS)
    await expect(rerunner.rerun(fullRun(), new AbortController().signal)).rejects.toThrow('exited with status 2')
    expect(recorder.removed).toEqual([{ instanceId: 'mock-container-inst-1', keepVolumes: false }])

    const helperSig = fakeHelper({
      onDone: () => ({ outcome: { exitCode: null, signal: 'SIGKILL' } }),
    })
    const ctxSig = await bootEnvironments()
    const sigRecorder = isolatedProvider('mock-container', () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: helperSig.connection,
      close: () => Promise.resolve(),
    }))
    ctxSig.environments.registerProvider(sigRecorder.provider)
    await expect(createEnvironmentRerunner(ctxSig.environments, OPTIONS).rerun(fullRun(), new AbortController().signal)).rejects.toThrow('SIGKILL')
    expect(sigRecorder.removed).toHaveLength(1)
  })

  it('terminates the remote process and destroys the branch environment on cancellation', async () => {
    const ctx = await bootEnvironments()
    const controller = new AbortController()
    const terminated = vi.fn(() => null)
    const helper = fakeHelper({
      onDone: (_params, signal) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
        }, { once: true })
        queueMicrotask(() => { controller.abort(new Error('user aborted rerun')) })
      }),
      onTerminate: terminated,
    })
    const recorder = isolatedProvider('mock-container', () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: helper.connection,
      close: () => Promise.resolve(),
    }))
    ctx.environments.registerProvider(recorder.provider)

    await expect(createEnvironmentRerunner(ctx.environments, OPTIONS).rerun(fullRun(), controller.signal)).rejects.toThrow('user aborted rerun')
    expect(terminated).toHaveBeenCalled()
    expect(recorder.removed).toEqual([{ instanceId: 'mock-container-inst-1', keepVolumes: false }])
  })

  it('refuses a same-world host connection and still destroys the provisioned environment', async () => {
    const ctx = await bootEnvironments(['host'])
    const rerunner = createEnvironmentRerunner(ctx.environments, { ...OPTIONS, providers: ['host'] })
    await expect(rerunner.rerun(fullRun(), new AbortController().signal)).rejects.toThrow('isolated environment')
    expect(ctx.environments.list({ state: 'destroyed' })).toHaveLength(1)
  })

  it('fails closed when no isolated environment provider is registered', async () => {
    const ctx = await bootEnvironments(['docker'])
    const rerunner = createEnvironmentRerunner(ctx.environments, OPTIONS)
    await expect(rerunner.rerun(fullRun(), new AbortController().signal)).rejects.toThrow()
  })

  it('surfaces destroy failures and aggregates body + destroy failures without hiding either', async () => {
    const ctx = await bootEnvironments()
    const helper = fakeHelper()
    const recorder = isolatedProvider('mock-container', () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: helper.connection,
      close: () => Promise.resolve(),
    }), { removeError: new Error('disk busy') })
    ctx.environments.registerProvider(recorder.provider)

    await expect(createEnvironmentRerunner(ctx.environments, OPTIONS).rerun(fullRun(), new AbortController().signal)).rejects.toThrow('disk busy')

    const ctxBoth = await bootEnvironments()
    const failingHelper = fakeHelper({ onDone: () => Promise.reject(new Error('helper crashed')) })
    const bothRecorder = isolatedProvider('mock-container', () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: failingHelper.connection,
      close: () => Promise.resolve(),
    }), { removeError: new Error('remove also failed') })
    ctxBoth.environments.registerProvider(bothRecorder.provider)

    const bothRerunner = createEnvironmentRerunner(ctxBoth.environments, OPTIONS)
    await expect(bothRerunner.rerun(fullRun(), new AbortController().signal)).rejects.toBeInstanceOf(AggregateError)
  })

  it('forwards optional patchHash and full reproducibility tuple env vars and evaluates match/mismatch outcomes', async () => {
    const ctx = await bootEnvironments()
    const metricsPayload = Buffer.from('{"accuracy":0.95}\n')
    const helper = fakeHelper({ onReadBytes: () => metricsPayload })
    const recorder = isolatedProvider('mock-container', () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: helper.connection,
      close: () => Promise.resolve(),
    }))
    ctx.environments.registerProvider(recorder.provider)

    const patchHash = hashContent('diff --git a/train.py b/train.py')
    const run = fullRun({ patchHash, metricsHash: hashContent(metricsPayload) })
    const rerunner = createEnvironmentEvidenceRerunner(ctx.environments, OPTIONS)
    const outcome = await rerunner.rerun(run, new AbortController().signal)

    expect(evaluateRerunOutcome(run, outcome)).toEqual({
      matched: true,
      expectedMetricsHash: run.metricsHash,
      actualMetricsHash: outcome.metricsHash,
    })
    expect(evaluateRerunOutcome({ metricsHash: hashContent('other') }, outcome).matched).toBe(false)

    const prepareCall = helper.calls.find(call => call.method === 'process.prepare')
    expect(prepareCall?.params).toMatchObject({
      env: {
        DSH_RUN_ID: run.id,
        DSH_RUN_COMMIT: run.commit,
        DSH_RUN_PATCH_HASH: patchHash,
        DSH_RUN_IMAGE_DIGEST: run.imageDigest,
        DSH_RUN_LOCKFILE_HASH: run.lockfileHash,
        DSH_RUN_DATASET_HASH: run.datasetHash,
        DSH_RUN_SEED: run.seed,
        DSH_METRICS_PATH: 'metrics.json',
      },
    })

    // Without patchHash, DSH_RUN_PATCH_HASH is omitted from env.
    await rerunner.rerun(fullRun({ patchHash: undefined }), new AbortController().signal)
    const secondPrepare = helper.calls.filter(call => call.method === 'process.prepare')[1]
    expect((secondPrepare?.params as { env: Record<string, string> }).env).not.toHaveProperty('DSH_RUN_PATCH_HASH')
  })

  it('refuses missing/unpinned image digests, invalid tuple fields, redacted commands, and invalid options before provisioning', async () => {
    const ctx = await bootEnvironments()
    const recorder = isolatedProvider('mock-container', () => Promise.reject(new Error('unreachable')))
    ctx.environments.registerProvider(recorder.provider)

    expect(() => resolveEnvironmentRerunnerOptions({ ...OPTIONS, imageRepository: 'bad repo!' })).toThrow(EvidenceError)
    expect(() => resolveEnvironmentRerunnerOptions({ ...OPTIONS, metricsPath: '../escape.json' })).toThrow(EvidenceError)
    expect(() => resolveEnvironmentRerunnerOptions({ ...OPTIONS, graceMs: 0 })).toThrow(EvidenceError)
    expect(() => resolveEnvironmentRerunnerOptions({ ...OPTIONS, outputMaxBytes: 0 })).toThrow(EvidenceError)
    expect(() => resolveEnvironmentRerunnerOptions({ ...OPTIONS, maxMetricsBytes: 0 })).toThrow(EvidenceError)
    expect(() => resolveEnvironmentRerunnerOptions({ ...OPTIONS, providers: [] })).toThrow(EvidenceError)
    expect(() => resolveEnvironmentRerunnerOptions({ ...OPTIONS, providers: ['   '] })).toThrow(EvidenceError)

    const rerunner = createEnvironmentEvidenceRerunner(ctx.environments, OPTIONS)
    for (const badDigest of ['', 'latest', 'ubuntu:24.04', 'sha256:short']) {
      await expect(rerunner.rerun(fullRun({ imageDigest: badDigest }), new AbortController().signal))
        .rejects.toMatchObject({ code: 'EVIDENCE_RUN_TUPLE_INCOMPLETE', missingFields: ['imageDigest'] })
    }
    await expect(rerunner.rerun(fullRun({ commit: 'not-a-commit', seed: '  ', command: '', metricsHash: 'bad' as ContentHash }), new AbortController().signal))
      .rejects.toMatchObject({ code: 'EVIDENCE_RUN_TUPLE_INCOMPLETE', missingFields: ['commit', 'seed', 'command', 'metricsHash'] })
    await expect(rerunner.rerun(fullRun({ patchHash: 'not-a-hash' as ContentHash }), new AbortController().signal))
      .rejects.toMatchObject({ code: 'EVIDENCE_INPUT_INVALID', field: 'patchHash' })
    await expect(rerunner.rerun(fullRun({ command: `API_KEY=${REDACTED} python train.py` }), new AbortController().signal))
      .rejects.toMatchObject({ code: 'EVIDENCE_VERIFY_COMMAND_REDACTED' })
    expect(recorder.created).toHaveLength(0)
  })

  it('aggregates lease release and destroy errors and destroys environments even when lease or terminate fails', async () => {
    const fakeEnvs = {
      list: () => [],
      resolve: () => Promise.resolve({ provider: 'mock-container', image: 'cantilune/evidence-rerun@sha256:0', resources: {} }),
      provision: () => Promise.resolve({ id: 'env-1' }),
      lease: () => Promise.resolve({
        environmentId: 'env-1',
        requireConnection: () => ({
          kind: 'remote-helper',
          transport: 'exec-stdio',
          connection: fakeHelper().connection,
          close: () => Promise.resolve(),
        }),
        release: () => Promise.reject(new Error('lease release failed')),
      }),
      destroy: () => Promise.reject(new Error('destroy failed')),
    } as never
    const rerunner = createEnvironmentEvidenceRerunner(fakeEnvs, OPTIONS)
    await expect(rerunner.rerun(fullRun(), new AbortController().signal)).rejects.toBeInstanceOf(AggregateError)

    // When lease itself fails (lease === undefined in finally), destroy still runs.
    const destroyed: string[] = []
    const failingLeaseEnvs = {
      list: () => [],
      resolve: () => Promise.resolve({ provider: 'mock-container', image: 'cantilune/evidence-rerun@sha256:0', resources: {} }),
      provision: () => Promise.resolve({ id: 'env-2' }),
      lease: () => Promise.reject(new Error('lease unavailable')),
      destroy: (id: string) => { destroyed.push(id); return Promise.resolve() },
    } as never
    await expect(createEnvironmentEvidenceRerunner(failingLeaseEnvs, OPTIONS).rerun(fullRun(), new AbortController().signal))
      .rejects.toThrow('lease unavailable')
    expect(destroyed).toEqual(['env-2'])

    // When process.terminate rejects during cleanup after a failed command, the command failure still surfaces cleanly.
    const ctxTerm = await bootEnvironments()
    const termHelper = fakeHelper({
      onDone: () => ({ outcome: { exitCode: 1, signal: null } }),
      onTerminate: () => Promise.reject(new Error('already exited')),
    })
    const termRecorder = isolatedProvider('mock-container', () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: termHelper.connection,
      close: () => Promise.resolve(),
    }))
    ctxTerm.environments.registerProvider(termRecorder.provider)
    await expect(createEnvironmentEvidenceRerunner(ctxTerm.environments, OPTIONS).rerun(fullRun(), new AbortController().signal))
      .rejects.toThrow('exited with status 1')
  })

  it('auto-registers ctx.evidenceRerunner via createEnvironmentEvidenceRerunnerPlugin only when enabled and ctx.environments is mounted', async () => {
    const plugin = createEnvironmentEvidenceRerunnerPlugin()

    // Without ctx.environments, ctx.evidenceRerunner stays unmounted and verifyClaim fails closed.
    const ctxNoEnv = new Context()
    contexts.add(ctxNoEnv)
    const clock = createFakeClock(new Date(1_700_000_000_000))
    await mountMemoryStorageDomain(ctxNoEnv, { media: new MemoryStorageMedia() })
    await ctxNoEnv.plugin(createEvidencePlugin({ clock }), EvidenceConfig({}))
    await ctxNoEnv.plugin(plugin, plugin.Config({}))
    expect(ctxNoEnv.get('evidenceRerunner')).toBeUndefined()

    const run = await ctxNoEnv.evidence.recordRun(completeRun())
    const source = await ctxNoEnv.evidence.addSource({ kind: 'experiment-run', locator: run.id, contentHash: run.metricsHash! })
    const claim = await ctxNoEnv.evidence.addClaim(claimInput('Accuracy is 90.8.', { kind: 'result', sources: [{ sourceId: source.id }] }))
    await expect(verifyClaim(ctxNoEnv.evidence, { rerunner: ctxNoEnv.get('evidenceRerunner') }, {
      claimId: claim.id,
      actor: ACTOR,
      maxSources: 4,
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'EVIDENCE_VERIFY_UNAVAILABLE', service: 'evidenceRerunner' })

    // When disabled in config, ctx.evidenceRerunner stays unmounted even if ctx.environments is mounted.
    const ctxDisabled = await bootEnvironments()
    await ctxDisabled.plugin(plugin, plugin.Config({ enabled: false }))
    expect(ctxDisabled.get('evidenceRerunner')).toBeUndefined()

    // When enabled and ctx.environments is mounted, ctx.evidenceRerunner verifies match (supported) and mismatch (contradicted).
    const ctxEnabled = await bootEnvironments()
    await ctxEnabled.plugin(createEvidencePlugin({ clock }), EvidenceConfig({}))
    let currentMetrics = Buffer.from('{"acc":0.908}\n')
    const helper = fakeHelper({ onReadBytes: () => currentMetrics })
    const recorder = isolatedProvider('mock-container', () => Promise.resolve({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: helper.connection,
      close: () => Promise.resolve(),
    }))
    ctxEnabled.environments.registerProvider(recorder.provider)

    const fiber = await ctxEnabled.plugin(plugin, plugin.Config({ enabled: true, providers: ['mock-container'] }))
    expect(ctxEnabled.get('evidenceRerunner')).toBeDefined()

    const recorded = await ctxEnabled.evidence.recordRun(completeRun({ metricsHash: hashContent(currentMetrics) }))
    const runSource = await ctxEnabled.evidence.addSource({ kind: 'experiment-run', locator: recorded.id, contentHash: recorded.metricsHash! })
    const resultClaim = await ctxEnabled.evidence.addClaim(claimInput('Accuracy is 90.8.', { kind: 'result', sources: [{ sourceId: runSource.id }] }))

    const matchedReport = await verifyClaim(ctxEnabled.evidence, { rerunner: ctxEnabled.get('evidenceRerunner') }, {
      claimId: resultClaim.id,
      actor: ACTOR,
      maxSources: 4,
      signal: new AbortController().signal,
    })
    expect(matchedReport).toMatchObject({ status: 'supported', recorded: true })

    currentMetrics = Buffer.from('{"acc":0.501}\n')
    const mismatchedReport = await verifyClaim(ctxEnabled.evidence, { rerunner: ctxEnabled.get('evidenceRerunner') }, {
      claimId: resultClaim.id,
      actor: ACTOR,
      maxSources: 4,
      signal: new AbortController().signal,
    })
    expect(mismatchedReport).toMatchObject({ status: 'contradicted', recorded: true })

    await fiber.dispose()
    expect(ctxEnabled.get('evidenceRerunner')).toBeUndefined()
  })
})
