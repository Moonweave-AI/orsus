/** The Messages plugin supplies only launcher-owned locations and validated source budgets to onboarding. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Include from '@moonweaveai/cordis-plugin-include'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import Tools from '@moonweaveai/orsus-tools'
import LocalSubprocess from '@moonweaveai/orsus-subprocess-local'
import { expect, it, vi } from 'vitest'
import type { WechatFeedOnboarding } from '@moonweaveai/orsus-feed-collector/types'
import type { WechatOnboardingOptions } from '../src/wechat-onboarding.ts'
import * as Messages from '../src/index.ts'

const captured = vi.hoisted(() => ({ options: [] as WechatOnboardingOptions[] }))
vi.mock('../src/wechat-onboarding.ts', () => ({
  createWechatFeedOnboarding: (options: WechatOnboardingOptions): WechatFeedOnboarding => {
    captured.options.push(options)
    return {
      discover: async () => ({ status: 'unavailable', reason: 'unsupported-host' }),
      connect: async () => ({ status: 'unavailable', reason: 'unsupported-host' }),
    }
  },
}))

it('registers discovery through the settings child and withdraws it with caller cancellation on unload', async () => {
  captured.options.length = 0
  const root = await mkdtemp(join(tmpdir(), 'wechat-onboarding-routing-'))
  const ctx = new Context()
  try {
    ctx.provide('profileContext', {
      name: 'test', home: join(root, 'profile-home'), dir: root, patchPath: join(root, 'cordis.patch.yml'),
      installAnchor: join(root, 'package.json'), cwd: root, startedBundles: [], overlays: [], telemetryDisabledEnv: undefined,
    })
    const settings = { writable: true, describe: vi.fn(), mutate: vi.fn() }
    await ctx.plugin(Loader).await()
    ctx.loader.builtins.include = Include
    ctx.loader.builtins['fixture-system-prompt'] = SystemPrompt
    ctx.loader.builtins['fixture-tools'] = Tools
    ctx.loader.builtins['fixture-subprocess'] = LocalSubprocess
    ctx.loader.builtins['fixture-messages'] = Messages
    ctx.loader.builtins['fixture-settings'] = { apply(child: Context) { child.provide('settings', settings) } }
    const fixture = await readFile(new URL('./fixtures/cordis.yml', import.meta.url), 'utf8')
    const path = join(root, 'cordis.yml')
    await writeFile(path, `${fixture}\n- id: settings\n  name: 'cordis:fixture-settings'\n`)
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(path).href } })
    await ctx.loader.await()
    const entry = [...ctx.loader.entries()].find(row => row.options.id === 'messages')
    if (!entry?.fiber) throw new Error('Messages fixture did not activate')
    await entry.fiber.await()
    expect(captured.options).toHaveLength(1)
    const options = captured.options[0]!
    expect(options.namespace).toBe('messages')
    expect(options.storageHome).toBe(join(root, 'profile-home/messages'))
    expect(options.osHome).toMatch(/^(?:\/|[A-Za-z]:\\)/)
    expect(options.settings).toBe(settings)
    expect(options.assets).toBeUndefined()
    expect(options.sourceDefaults()).toEqual({ intervalMs: 30000, watchIntervalMs: 500, timeoutMs: 180000, checkIntervalMs: 100,
      maxTextBytes: 65536, batchRows: 100, batchBytes: 131072, media: { max_bytes: 33554432, max_pixels: 40000000 } })
    expect(options.lifetime.aborted).toBe(false)
    expect(ctx.get('wechatFeedOnboarding')).toBeDefined()
    await entry.update({ config: { runtimeEnabled: true, home: ':memory:', accountIds: ['fixture-account'],
      conversationIds: ['fixture-conversation'], wechatOnboarding: { timeoutMs: 120000, batchRows: 25 } } })
    await entry.fiber?.await()
    expect(captured.options).toHaveLength(1)
    expect(options.sourceDefaults()).toMatchObject({ timeoutMs: 120000, batchRows: 25 })
    await entry.fiber?.dispose()
    expect(options.lifetime.aborted).toBe(true)
    expect(ctx.get('wechatFeedOnboarding')).toBeUndefined()
    expect(settings.mutate).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

it('validates onboarding budgets before opening a runtime and rejects invalid source limit combinations', async () => {
  expect(() => Messages.Config({ home: ':memory:', wechatOnboarding: { batchRows: 1001 } })).toThrow()
  for (const limits of [{ timeoutMs: 50, checkIntervalMs: 100 }, { maxTextBytes: 2000, batchBytes: 1000 }]) {
    const ctx = new Context()
    try {
      await expect(Messages.apply(ctx, Messages.Config({ home: ':memory:', wechatOnboarding: limits })))
        .rejects.toMatchObject({ code: 'invalid_argument' })
    } finally { await ctx.fiber.dispose() }
  }
})
