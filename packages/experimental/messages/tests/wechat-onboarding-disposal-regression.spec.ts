/** Unloading a pending candidate preflight leaves the durable profile untouched. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import z from '@moonweaveai/schemastery'
import { brandString } from '@moonweaveai/orsus-brand'
import type { WechatFeedOnboarding } from '@moonweaveai/orsus-feed-collector/types'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { Config as configSchema, type Config } from '../src/index.ts'
import type { NativeMessageEpoch, WeChatSourceConfig } from '../src/capture-types.ts'
import { createWechatFeedOnboarding, type WechatOnboardingOptions } from '../src/wechat-onboarding.ts'

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Missing synthetic configuration')
  return Object.fromEntries(Object.entries(value))
}

it('preserves the prior durable profile when the provider unloads during candidate authorization', async () => {
  const entered = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<undefined>()
  const holder: { provider?: WechatFeedOnboarding } = {}
  const runtime: WechatOnboardingOptions['runtime'] = {
    health: async () => ({ runtime: 'ready', sources: [], epoch: brandString<NativeMessageEpoch>('synthetic-epoch') }),
    refresh: vi.fn(async () => {}),
    authorizeWechatCandidate: vi.fn(async (_source: WeChatSourceConfig, _home: string, signal?: AbortSignal) => {
      if (!signal) throw new Error('Missing authorization signal')
      entered.resolve(signal)
      await release.promise
      signal.throwIfAborted()
    }),
    wechatArticleFeedAvailable: () => false, wechatArticleAccountKey: async () => null,
  }
  const schema = z.object({ ...configSchema.dict, home: z.string().default('') }).required().volatile()
  const fixture = await configurationFixture({ schema, hmr: false, apply(ctx) {
    if (ctx.fiber.entry?.options.id !== 'first') return
    ctx.inject(['settings'], (child) => {
      const lifetime = new AbortController()
      child.effect(() => () => { lifetime.abort() })
      const config = (): Config => {
        const value = child.settings.describe().find(row => row.ns === 'first')?.value
        const accepted = configSchema(fields(value)).get()
        return { ...accepted, accountIds: [...accepted.accountIds], conversationIds: [...accepted.conversationIds] }
      }
      holder.provider = createWechatFeedOnboarding({ platform: 'darwin', namespace: 'first',
        osHome: join(ctx.profileContext.home, 'synthetic-os-home'), storageHome: join(ctx.profileContext.home, 'synthetic-messages'),
        config, settings: child.settings, runtime, lifetime: lifetime.signal,
        assets: { service: { executable: '/synthetic/service', sha256: 'a'.repeat(64) },
          reader: { executable: '/synthetic/reader', sha256: 'b'.repeat(64) } },
        sourceDefaults: () => ({ intervalMs: 5000, timeoutMs: 5000, checkIntervalMs: 1,
          maxTextBytes: 1024, batchRows: 10, batchBytes: 2048, watchIntervalMs: 500, media: { max_bytes: 1024, max_pixels: 1000 } }),
      })
      child.provide('wechatFeedOnboarding', holder.provider)
    })
  } })
  await fixture.ctx.settings.update('first', { native: { executable: '', sha256: '', timeoutMs: 1000,
    maxInflight: 1, stopTimeoutMs: 1000 } })
  const before = configSchema(fields(fixture.ctx.settings.describe().find(row => row.ns === 'first')?.value)).get()
  const root = join(fixture.home, 'synthetic-os-home/Documents/xwechat_files/wxid_fixture/db_storage')
  await mkdir(join(root, 'message'), { recursive: true })
  await writeFile(join(root, 'message/message_0.db'), 'metadata-only fixture', { mode: 0 })
  const provider = holder.provider
  if (!provider) throw new Error('Missing synthetic provider')
  const discovered = await provider.discover(new AbortController().signal)
  if (discovered.status !== 'ready' || !discovered.candidates[0]) throw new Error('Missing synthetic account')
  const pending = provider.connect(discovered.candidates[0].id, new AbortController().signal)
  const outcome = expect(pending).rejects.toThrow()
  try {
    const admitted = await entered.promise
    await fixture.ctx.fiber.dispose()
    expect(admitted.aborted).toBe(true)
    release.resolve(undefined)
    await outcome
    const restarted = await fixture.start()
    const durable = configSchema(fields(restarted.settings.describe().find(row => row.ns === 'first')?.value)).get()
    expect(durable).toEqual(before)
  } finally { release.resolve(undefined); await outcome }
})
