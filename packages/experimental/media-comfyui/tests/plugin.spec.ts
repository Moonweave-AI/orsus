import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { apply as applyMedia, Config as MediaConfig } from '@moonweaveai/cantilune-experimental-media'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'
import { Config, apply, createComfyuiPlugin, inject, name, type ComfyuiPluginOptions } from '../src/index.ts'
import type { ChannelOpener } from '../src/channel.ts'
import type { ComfyTransport } from '../src/transport.ts'
import { leasedWorldOpener } from '../src/world.ts'
import { MemoryAttachments } from './support/attachments.ts'
import { fakeHelper, mountEnvironment, newContext } from './support/environment.ts'
import { FakeComfyui, relayRuntime } from './support/fake-comfyui.ts'
import { recorded, replay } from './support/replay.ts'

const signal = (): AbortSignal => new AbortController().signal

async function mountMedia(ctx: Context): Promise<MemoryAttachments> {
  const attachments = new MemoryAttachments(ctx)
  ctx.provide('tools', { register: (_tool: ToolDefinition) => () => undefined, attestEffect: () => () => undefined })
  await applyMedia(ctx, MediaConfig({ provider: 'comfyui', maxJobCostUsd: 1 }))
  return attachments
}

describe('plugin over relay processes in an environment', () => {
  let ctx: Context
  let fake: FakeComfyui
  beforeEach(async () => {
    ctx = await newContext()
    fake = new FakeComfyui({ pendingChecks: 1, images: 2 })
  })
  afterEach(async () => {
    await ctx.fiber.dispose()
    await fake.close()
  })

  it('declares its identity', () => {
    expect(name).toBe('media-comfyui')
    expect(inject).toEqual(['media', 'environments', 'remoteHelper'])
    expect(createComfyuiPlugin()).toMatchObject({ name, inject, Config })
  })

  it('generates, edits, and inpaints through ctx.media with every request carried by relay processes', async () => {
    const port = await fake.listen()
    const attachments = await mountMedia(ctx)
    const relay = relayRuntime()
    const id = await mountEnvironment(ctx, { connection: { kind: 'host', subprocess: relay.runtime } })
    await apply(ctx, Config({ environment: id, port, pollIntervalMs: 50, imageMicros: 30_000, relayGraceMs: 50 }))

    const generated = await ctx.media.generateImage({ prompt: 'a lighthouse', size: '512x512', count: 2 }, { signal: signal() })
    expect(generated).toMatchObject({ provider: 'comfyui', model: 'sd15', units: 2, costMicros: 60_000 })
    expect(generated.images).toHaveLength(2)
    expect(attachments.images.size).toBeGreaterThan(0)

    fake.options.images = 1
    const edited = await ctx.media.editImage({ image: generated.images[0]!.attachment, prompt: 'at night' }, { signal: signal() })
    expect(edited.costMicros).toBe(30_000)
    const masked = await ctx.media.editImage({ image: generated.images[0]!.attachment, mask: generated.images[1]!.attachment, prompt: 'add a boat' }, { signal: signal() })
    expect(masked.images.length).toBeGreaterThan(0)

    const uploads = fake.requests.filter(request => request.url === '/upload/image')
    expect(uploads).toHaveLength(3)
    expect(fake.requests.filter(request => request.url === '/prompt')).toHaveLength(3)
    expect(relay.specs.length).toBe(fake.requests.length)
    for (const spec of relay.specs) {
      expect(spec.argv[0]).toBe('node')
      expect(spec.argv.slice(-2)).toEqual(['127.0.0.1', String(port)])
      expect(spec.cwd).toBe(process.cwd())
    }
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })

  it('reports a timed-out provider failure and checks the server queue without interrupting it', async () => {
    await mountMedia(ctx)
    const id = await mountEnvironment(ctx, { connection: { kind: 'host', subprocess: relayRuntime().runtime } })
    const slow = new FakeComfyui({ pendingChecks: Number.MAX_SAFE_INTEGER, images: 1 })
    const slowPort = await slow.listen()
    await apply(ctx, Config({ environment: id, port: slowPort, pollIntervalMs: 50, jobTimeoutMs: 200 }))
    await expect(ctx.media.generateImage({ prompt: 'x' }, { signal: signal() })).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_FAILED' })
    expect(slow.requests).toContainEqual(expect.objectContaining({ method: 'GET', url: '/queue' }))
    expect(slow.requests).not.toContainEqual(expect.objectContaining({ method: 'POST', url: '/interrupt' }))
    await slow.close()
  })

  it('fails loud at load for a bad setting or an unreadable template directory, and registers nothing', async () => {
    await mountMedia(ctx)
    const id = await mountEnvironment(ctx, { connection: { kind: 'host', subprocess: relayRuntime().runtime } })
    await expect(apply(ctx, Config({ environment: ' ' }))).rejects.toThrow('`environment` is required')
    await expect(apply(ctx, Config({ environment: id, templateDirectory: process.platform === 'win32' ? 'C:\\no\\such\\dir' : '/no/such/dir' }))).rejects.toThrow('cannot read the template directory')
    await expect(ctx.media.generateImage({ prompt: 'x' }, { signal: signal() })).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_NOT_CONFIGURED' })
  })

  it('unregisters the provider and stops running jobs on teardown', async () => {
    await mountMedia(ctx)
    await mountEnvironment(ctx, { connection: { kind: 'host', subprocess: relayRuntime().runtime } })
    const channels: ChannelOpener = guard => new Promise((_resolve, reject) => {
      guard.addEventListener('abort', () => { reject(guard.reason as Error) }, { once: true })
    })
    const options: ComfyuiPluginOptions = { channels }
    const child = ctx.plugin(createComfyuiPlugin(options), Config({ environment: 'env' }))
    await child
    const running = ctx.media.generateImage({ prompt: 'x' }, { signal: signal() })
    const caught = running.then(() => undefined, (error: unknown) => error)
    await new Promise(resolve => setTimeout(resolve, 20))
    await child.dispose()
    expect(await caught).toMatchObject({ code: 'MEDIA_PROVIDER_FAILED' })
    await expect(ctx.media.generateImage({ prompt: 'x' }, { signal: signal() })).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_NOT_CONFIGURED' })
  })

  it('keeps the leased remote subprocess runtime alive for queue removal during plugin disposal', async () => {
    await mountMedia(ctx)
    const helper = fakeHelper()
    const id = await mountEnvironment(ctx, { connection: { kind: 'remote-helper', helper } })
    const waiting = Promise.withResolvers<undefined>()
    let removed = false
    let spawnFailure: unknown
    const child = ctx.plugin({
      name, inject, Config,
      apply: async (scope: Context, config: Config) => {
        const open = leasedWorldOpener(scope, id)
        const plugin = createComfyuiPlugin({
          wait: (_ms, guard) => new Promise((_resolve, reject) => {
            guard.addEventListener('abort', () => { reject(guard.reason as Error) }, { once: true })
            waiting.resolve(undefined)
          }),
          channels: async (guard) => {
            const world = await open(guard)
            const transport: ComfyTransport = (request, requestSignal) => {
              let response: object = {}
              if (request.path === '/prompt') response = { prompt_id: 'p1' }
              if (request.path === '/queue' && request.method === 'GET') response = { queue_running: [], queue_pending: removed ? [] : [[1, 'p1']] }
              if (request.path === '/queue' && request.method === 'POST') {
                try {
                  world.subprocess.spawn({
                    argv: ['node'], cwd: world.workspace, graceMs: 20, env: {}, signal: requestSignal,
                    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
                  })
                } catch (error) {
                  spawnFailure = error
                  throw error
                }
                removed = true
              }
              return Promise.resolve({ status: 200, body: Buffer.from(JSON.stringify(response)) })
            }
            return { transport, close: () => world.close() }
          },
        })
        await plugin.apply(scope, config)
      },
    }, Config({ environment: id }))
    await child
    const running = ctx.media.generateImage({ prompt: 'x' }, { signal: signal() })
    const outcome = expect(running).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_FAILED' })
    await waiting.promise
    await child.dispose()
    await outcome
    expect(spawnFailure).toBeUndefined()
    expect(removed).toBe(true)
    expect(helper.calls).toContain('process.prepare')
    expect(helper.calls).toContain('process.terminate')
    expect(ctx.remoteHelper.listConnections()).toEqual([])
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })

  it('logs a cancellation that does not get through and still fails the job', async () => {
    await mountMedia(ctx)
    await mountEnvironment(ctx, { connection: { kind: 'host', subprocess: relayRuntime().runtime } })
    const transport: ComfyTransport = request => request.path === '/prompt'
      ? Promise.resolve({ status: 200, body: Buffer.from('{"prompt_id":"p1"}') })
      : Promise.reject(new Error('server gone'))
    await ctx.plugin(createComfyuiPlugin({ channels: () => Promise.resolve({ transport, close: () => Promise.resolve() }) }), Config({ environment: 'env' }))
    await expect(ctx.media.generateImage({ prompt: 'x' }, { signal: signal() })).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_FAILED' })
  })

  it('takes its clock, timers, ids, and seed from the options', async () => {
    await mountMedia(ctx)
    await mountEnvironment(ctx, { connection: { kind: 'host', subprocess: relayRuntime().runtime } })
    const waits: number[] = []
    const recording = replay(recorded('text-to-image.json'))
    const channels: ChannelOpener = () => Promise.resolve({ transport: recording.transport, close: () => Promise.resolve() })
    let ticks = 0
    await ctx.plugin(createComfyuiPlugin({
      channels, clock: { now: () => new Date(ticks++) }, wait: (ms) => { waits.push(ms); return Promise.resolve() },
      newId: () => 'fixed', seed: () => 7,
    }), Config({ environment: 'env', imageMicros: 10_000 }))
    const result = await ctx.media.generateImage({ prompt: 'a fox', size: '512x512', count: 2 }, { signal: signal() })
    expect(result.costMicros).toBe(20_000)
    expect(waits).toEqual([1000, 1000])
    expect(ticks).toBeGreaterThan(0)
    const submit = JSON.parse(Buffer.from(recording.requests[0]?.body as Uint8Array).toString('utf8')) as { client_id: string; prompt: Record<string, { inputs: Record<string, unknown> }> }
    expect(submit.client_id).toBe('fixed')
    expect(submit.prompt['3']?.inputs.seed).toBe(7)
  })
})
