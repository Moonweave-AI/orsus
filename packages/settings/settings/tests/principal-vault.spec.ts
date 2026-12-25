/** Per-principal settings vault isolation for llm-pi-ai, agent-default-model, and llm-orsus. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@moonweaveai/orsus-app-boot'
import ConfigEditor from '@moonweaveai/orsus-config-editor'
import DefaultModel from '@moonweaveai/orsus-agent-default-model'
import Settings from '../src/index.ts'

async function principalSettingsFixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'settings-principal-')))
  const dir = join(home, 'profiles', 'test')
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  initProfile(dir, ['test-bundle'])
  const bundle = join(dir, 'node_modules', 'test-bundle')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(home, 'package.json'), '{"name":"test-installation"}\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({
    name: 'test-bundle',
    version: '1.0.0',
    orsus: { bundle: { patch: 'cordis.patch.yml' } },
  }))
  writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([{
    insert: [
      { id: 'config-editor', name: 'cordis:editor' },
      { id: 'settings', name: 'cordis:settings' },
      { id: 'agent-default-model', name: 'cordis:model', config: { provider: 'base-provider', model: 'base-model' } },
      { id: 'llm-pi-ai', name: 'cordis:pi-ai', config: { providers: {} } },
      { id: 'first', name: 'cordis:general', config: { count: 1 } },
      { id: 'llm-orsus', name: 'cordis:general', disabled: true },
    ],
  }]))
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const profile: ProfileContext = {
    name: 'test',
    startedBundles: ['test-bundle'],
    dir,
    patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'),
    cwd: home,
    home,
    overlays: [],
    telemetryDisabledEnv: undefined,
  }
  const PiAiStub = {
    Config: z.object({
      providers: z.dict(z.object({
        baseUrl: z.string(),
        apiKeyRef: z.string(),
      })).default({}).volatile(),
    }),
    apply: () => {},
  }
  const GeneralStub = {
    Config: z.object({ count: z.number().default(1).volatile() }),
    apply: () => {},
  }
  let scope: string | null = null
  const account = {
    principalScope: () => scope,
  }
  const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (root) => {
    root.provide('profileContext', profile)
    root.provide('appReady', { onReady: (listener: () => void) => { listener(); return () => {} } })
    root.provide('orsusAccount' as never, account as never)
    Object.assign(root.loader.builtins, {
      editor: ConfigEditor,
      settings: Settings,
      model: DefaultModel,
      'pi-ai': PiAiStub,
      general: GeneralStub,
    })
  })
  onTestFinished(async () => { await ctx.fiber.dispose() })

  async function waitForSwitch(): Promise<void> {
    await (Reflect.get(ctx.settings, 'principalSwitchQueue') as Promise<void>)
  }

  async function switchTo(next: string | null): Promise<void> {
    scope = next
    if (next === 'signed-out') {
      ;(ctx as Context & { emit(event: string): void }).emit('orsus-account/signed-out')
    }
    ;(ctx as Context & { emit(event: string, identity: unknown): void }).emit(
      'orsus-account/identity-changed',
      next?.startsWith('account-') ? { userId: next.slice('account-'.length) } : null,
    )
    await waitForSwitch()
  }

  return { ctx, home, switchTo }
}

describe('SettingsForms principal vault isolation', () => {
  it('switches accounts while a user-scoped plugin is disabled, leaving that plugin out', async () => {
    const { ctx, home, switchTo } = await principalSettingsFixture()
    await switchTo('account-user-a')
    await ctx.settings.update('agent-default-model', { provider: 'volcengine', model: 'doubao-pro' })
    await switchTo('account-user-b')
    expect(ctx.settings.describe().map(d => d.ns)).not.toContain('llm-orsus')
    const saved = JSON.parse(readFileSync(join(home, 'principals', 'account-user-a.settings.json'), 'utf8')) as object
    expect(JSON.stringify(saved)).toContain('doubao-pro')
    expect(JSON.stringify(saved)).not.toContain('llm-orsus')
  })

  it('isolates llm-pi-ai and agent-default-model across User A, signed-out, and User B', async () => {
    const { ctx, home, switchTo } = await principalSettingsFixture()
    const updatedNamespaces: string[] = []
    ctx.on('settings/document-updated', (ns) => { updatedNamespaces.push(String(ns)) })

    // User A signs in and configures volcengine + default model.
    await switchTo('account-user-a')
    await ctx.settings.update('llm-pi-ai', {
      providers: { volcengine: { baseUrl: 'https://ark.cn-beijing.volces.com', apiKeyRef: 'VOLCENGINE_API_KEY' } },
    })
    await ctx.settings.update('agent-default-model', { provider: 'volcengine', model: 'doubao-pro' })

    const aliceVault = join(home, 'principals', 'account-user-a.settings.json')
    expect(existsSync(aliceVault)).toBe(true)
    if (process.platform !== 'win32') {
      expect(statSync(aliceVault).mode & 0o077).toBe(0)
    }

    // Sign out: User A's providers and default model clear back to base and writes are blocked.
    updatedNamespaces.length = 0
    await switchTo('signed-out')
    expect(updatedNamespaces).toContain('llm-pi-ai')
    expect(updatedNamespaces).toContain('agent-default-model')
    const signedOutPiAi = ctx.settings.describe().find(d => d.ns === 'llm-pi-ai')
    const signedOutDefault = ctx.settings.describe().find(d => d.ns === 'agent-default-model')
    expect(signedOutPiAi?.value).toEqual({ providers: {} })
    expect(signedOutDefault?.value).toMatchObject({ provider: 'base-provider', model: 'base-model' })

    await expect(
      ctx.settings.update('llm-pi-ai', { providers: { blocked: { baseUrl: 'https://blocked.test' } } }),
    ).rejects.toThrow('Sign in required to update model settings')
    await expect(
      ctx.settings.update('agent-default-model', { provider: 'blocked', model: 'm' }),
    ).rejects.toThrow('Sign in required to update model settings')
    // Non-user-scoped settings remain writable.
    await ctx.settings.update('first', { count: 5 })
    expect(ctx.settings.describe().find(d => d.ns === 'first')?.value).toEqual({ count: 5 })

    // User B signs in: starts with base config, sets own provider and default model.
    await switchTo('account-user-b')
    expect(ctx.settings.describe().find(d => d.ns === 'llm-pi-ai')?.value).toEqual({ providers: {} })
    expect(ctx.settings.describe().find(d => d.ns === 'agent-default-model')?.value).toMatchObject({
      provider: 'base-provider',
      model: 'base-model',
    })
    await ctx.settings.update('llm-pi-ai', {
      providers: { openrouter: { baseUrl: 'https://openrouter.ai/api/v1', apiKeyRef: 'OPENROUTER_API_KEY' } },
    })
    await ctx.settings.update('agent-default-model', { provider: 'openrouter', model: 'claude-3.7' })

    // Direct switch User B -> User A restores User A's volcengine and removes User B's openrouter.
    await switchTo('account-user-a')
    expect(ctx.settings.describe().find(d => d.ns === 'llm-pi-ai')?.value).toEqual({
      providers: { volcengine: { baseUrl: 'https://ark.cn-beijing.volces.com', apiKeyRef: 'VOLCENGINE_API_KEY' } },
    })
    expect(ctx.settings.describe().find(d => d.ns === 'agent-default-model')?.value).toMatchObject({
      provider: 'volcengine',
      model: 'doubao-pro',
    })

    // Switch back to User B restores User B's openrouter and removes User A's volcengine.
    await switchTo('account-user-b')
    expect(ctx.settings.describe().find(d => d.ns === 'llm-pi-ai')?.value).toEqual({
      providers: { openrouter: { baseUrl: 'https://openrouter.ai/api/v1', apiKeyRef: 'OPENROUTER_API_KEY' } },
    })
    expect(ctx.settings.describe().find(d => d.ns === 'agent-default-model')?.value).toMatchObject({
      provider: 'openrouter',
      model: 'claude-3.7',
    })
  })
})
