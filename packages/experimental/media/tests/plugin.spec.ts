import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import type { AutonomyService } from '@moonweaveai/orsus-experimental-autonomy'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import {
  Config, MEDIA_ACTION_CLASS, MEDIA_TOOL_NAMES, apply, createMediaPlugin, inject, name, type MediaPluginOptions,
} from '../src/index.ts'
import { createReplayProvider, Config as ReplayConfig } from '../src/replay.ts'
import { MemoryAttachments } from './support.ts'

interface Registered {
  readonly tools: ToolDefinition[]
  readonly attested: { name: string; plugin: string; effect: unknown }[]
  readonly unregistered: string[]
}

async function mount(
  config: Parameters<typeof Config>[0],
  options?: MediaPluginOptions,
): Promise<{ ctx: Context; registered: Registered }> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx)
  new MemoryAttachments(ctx)
  const registered: Registered = { tools: [], attested: [], unregistered: [] }
  ctx.provide('tools', {
    register: (tool: ToolDefinition) => { registered.tools.push(tool); return () => { registered.unregistered.push(tool.name) } },
    attestEffect: (tool: ToolDefinition, attestation: { plugin: string; effect: unknown }) => {
      registered.attested.push({ name: tool.name, plugin: attestation.plugin, effect: attestation.effect })
      return () => undefined
    },
  })
  const settings = Config(config)
  if (options === undefined) await apply(ctx, settings)
  else await createMediaPlugin(options).apply(ctx, settings)
  return { ctx, registered }
}

describe('media plugin', () => {
  it('declares its identity and Stage 2 action class', () => {
    expect(name).toBe('media')
    expect(inject).toEqual(['storageDomain', 'attachments', 'tools'])
    expect(MEDIA_ACTION_CLASS).toBe('media-generate')
    expect(createMediaPlugin({ clock: { now: () => new Date(0) }, newId: () => 'x' })).toMatchObject({ name, inject, Config })
  })

  it('is a load error when no provider is configured', async () => {
    await expect(mount({ provider: ' ' })).rejects.toThrow('`provider` is required')
    await expect(mount({ provider: 'x', refuseNamedPersons: [''] })).rejects.toThrow('empty name')
  })

  it('provides ctx.media, registers three write tools, and tears down', async () => {
    const { ctx, registered } = await mount({ provider: 'replay' })
    expect(registered.tools.map(tool => tool.name)).toEqual([...MEDIA_TOOL_NAMES])
    expect(registered.attested.map(entry => entry.effect)).toEqual(['write', 'write', 'write'])
    expect(registered.attested[0]?.plugin).toBe('@moonweaveai/orsus-experimental-media')
    ctx.media.registerProvider(createReplayProvider(ReplayConfig({})))
    const result = await ctx.media.generateImage({ prompt: 'p' }, { signal: new AbortController().signal })
    expect(result.jobId).toMatch(/^media-[0-9a-f-]{36}$/u)
    await ctx.fiber.dispose()
    expect(ctx.get('media')).toBeUndefined()
    expect(registered.unregistered.sort()).toEqual([...MEDIA_TOOL_NAMES].sort())
  })

  it('takes its clock and ids from createMediaPlugin options', async () => {
    const { ctx } = await mount({ provider: 'replay' }, { clock: { now: () => new Date(5) }, newId: () => 'fixed' })
    ctx.media.registerProvider(createReplayProvider(ReplayConfig({})))
    const result = await ctx.media.generateImage({ prompt: 'p' }, { signal: new AbortController().signal })
    expect(result.jobId).toBe('media-fixed')
    expect(ctx.media.job(result.jobId)?.at).toBe(5)
  })

  it('declares every tool as media-generate when autonomy is mounted, and withdraws them', async () => {
    const declared: { tool: string; actionClass: string }[] = []
    const withdrawn: string[] = []
    const unused = (): never => { throw new Error('unused autonomy method') }
    const autonomy: AutonomyService = {
      declare: (tool, actionClass) => { declared.push({ tool, actionClass }); return () => { withdrawn.push(tool) } },
      registerClassifier: unused, registerWriteScope: unused, registerInbox: unused, classify: unused, approvalScopes: unused,
      turnToken: () => undefined, bindTurn: () => false, noteInput: () => false, evaluate: unused, inbox: () => undefined,
      requestMemoryConfirmation: unused, registerMemoryConfirmation: unused, turnUntrusted: () => false, turnInputTrust: unused,
      registerSinkGate: unused, sinkAskOf: unused, noteSinkApproved: unused, sinkApproved: unused,
      registerActionClass: unused, actionClassPolicy: unused, activationOf: () => undefined,
      limitsFullAccess: () => false, promptedByOwner: () => false,
    }
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx)
    new MemoryAttachments(ctx)
    ctx.provide('autonomy', autonomy)
    ctx.provide('tools', { register: () => () => undefined, attestEffect: () => () => undefined })
    await apply(ctx, Config({ provider: 'replay' }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(declared).toEqual(MEDIA_TOOL_NAMES.map(tool => ({ tool, actionClass: 'media-generate' })))
    await ctx.fiber.dispose()
    expect(withdrawn.sort()).toEqual([...MEDIA_TOOL_NAMES].sort())
  })

  it('persists an admitted job before plugin disposal closes its domain', async () => {
    const ctx = new Context()
    const { media: storage } = await mountMemoryStorageDomain(ctx)
    new MemoryAttachments(ctx)
    ctx.provide('tools', { register: () => () => undefined, attestEffect: () => () => undefined })
    const fiber = ctx.plugin({ name, inject, apply }, Config({ provider: 'replay' }))
    await fiber.await()
    const media = ctx.media
    const close = vi.spyOn(media, 'close')
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const replay = createReplayProvider(ReplayConfig({}))
    media.registerProvider({
      ...replay,
      async generateImage(request, signal) {
        started.resolve(undefined)
        await release.promise
        return replay.generateImage(request, signal)
      },
    })
    const call = { signal: new AbortController().signal }
    const result = media.generateImage({ prompt: 'in flight' }, call)
    await started.promise
    const disposed = fiber.dispose()
    try {
      await vi.waitFor(() => { expect(close).toHaveBeenCalledOnce() })
      await expect(media.generateImage({ prompt: 'new call' }, call)).rejects.toMatchObject({
        code: 'MEDIA_PROVIDER_NOT_CONFIGURED',
      })
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([result, disposed])
    }
    expect(storage.records('media_job', 'jobs')[(await result).jobId]).toMatchObject({ status: 'succeeded' })
    await ctx.fiber.dispose()
  })

  it('withdraws media while a provider shutdown is waiting for its pending call', async () => {
    const ctx = new Context()
    const { media: storage } = await mountMemoryStorageDomain(ctx)
    new MemoryAttachments(ctx)
    ctx.provide('tools', { register: () => () => undefined, attestEffect: () => () => undefined })
    const fiber = ctx.plugin({ name, inject, apply }, Config({ provider: 'replay' }))
    await fiber.await()
    const started = Promise.withResolvers<undefined>()
    const channel = Promise.withResolvers<never>()
    const stop = vi.fn(async () => { await Promise.allSettled([channel.promise]) })
    const replay = createReplayProvider(ReplayConfig({}))
    const providerFiber = ctx.plugin({
      inject: ['media'],
      apply(scope: Context) {
        scope.effect(function* () {
          yield scope.media.registerProvider({
            ...replay,
            generateImage() {
              started.resolve(undefined)
              return channel.promise
            },
          })
          yield stop
        })
      },
    })
    await providerFiber.await()
    const outcome = ctx.media.generateImage({ prompt: 'in flight' }, { signal: new AbortController().signal })
      .catch((error: unknown) => error)
    await started.promise
    const disposed = fiber.dispose()
    try {
      // The strict lookup already hides services owned by a fiber that has begun unloading.
      await vi.waitFor(() => {
        expect(stop).toHaveBeenCalledOnce()
        expect(ctx.get('media', false) === undefined).toBe(true)
      })
    } finally {
      channel.reject(new Error('provider channel closed'))
      await Promise.all([outcome, disposed])
      await ctx.fiber.dispose()
    }
    expect(await outcome).toMatchObject({ code: 'MEDIA_PROVIDER_FAILED' })
    expect(Object.values(storage.records('media_job', 'jobs'))).toEqual([
      expect.objectContaining({ status: 'failed' }),
    ])
  })
})
