import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { apply as applyMedia, Config as MediaConfig } from '@moonweaveai/dsh-experimental-media'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import { Config, apply, createComfyuiPlugin, inject, name, type ComfyuiPluginOptions } from '../src/index.ts'
import type { ChannelOpener } from '../src/channel.ts'
import type { ComfyTransport } from '../src/transport.ts'
import { MemoryAttachments } from './support/attachments.ts'
import { mountEnvironment, newContext } from './support/environment.ts'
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

  it('reports a job that the server never finishes as a timed-out, cancelled provider failure', async () => {
    await mountMedia(ctx)
    const id = await mountEnvironment(ctx, { connection: { kind: 'host', subprocess: relayRuntime().runtime } })
    const slow = new FakeComfyui({ pendingChecks: Number.MAX_SAFE_INTEGER, images: 1 })
    const slowPort = await slow.listen()
    await apply(ctx, Config({ environment: id, port: slowPort, pollIntervalMs: 50, jobTimeoutMs: 200 }))
    await expect(ctx.media.generateImage({ prompt: 'x' }, { signal: signal() })).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_FAILED' })
    expect(slow.requests.some(request => request.url === '/interrupt')).toBe(true)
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
