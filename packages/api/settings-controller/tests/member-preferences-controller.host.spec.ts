import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import * as memberPreferences from '@moonweaveai/orsus-member-preferences'
import type { ThemeSpec } from '@moonweaveai/orsus-member-preferences/types'
import { remoteMethods } from '@moonweaveai/orsus-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { MemberPreferencesController } from '../src/member-preferences.ts'

const SPEC: ThemeSpec = { v: 1, base: '#12162b', accent: '#7aa2ff', contrast: 60, saturation: 90 }

async function boot(mountService = true): Promise<MemberPreferencesController> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountMemoryStorageDomain(ctx)
  if (mountService) await memberPreferences.apply(ctx)
  await ctx.plugin(MemberPreferencesController)
  return ctx.memberPreferencesController
}

describe('memberPreferences Remote', () => {
  it('publishes the namespace methods', async () => {
    const controller = await boot()
    expect(controller.typertRemote.namespace).toBe('memberPreferences')
    expect(remoteMethods(controller).map(method => method.method)).toEqual(['get', 'update', 'reset', 'saveTheme', 'deleteTheme'])
  })

  it('reads, writes, and manages themes for the owner', async () => {
    const controller = await boot()
    expect(controller.get().revision).toBe(0)
    const updated = await controller.update({ appearance: { shape: 'round' } }, 0)
    expect(updated).toMatchObject({ revision: 1, appearance: { shape: 'round' } })
    const { theme, view } = await controller.saveTheme({ name: 'Night', spec: SPEC }, 1)
    expect(view.themes).toEqual([theme])
    expect((await controller.deleteTheme(theme.id, undefined)).themes).toEqual([])
    expect((await controller.reset(undefined)).appearance.shape).toBe('default')
  })

  it('reports stale revisions and refusals with distinct codes', async () => {
    const controller = await boot()
    await controller.update({ replyLanguage: 'en' }, undefined)
    await expect(controller.update({ replyLanguage: 'zh' }, 0)).rejects.toMatchObject({ code: 'member-preferences/conflict' })
    await expect(controller.deleteTheme('custom:none', undefined)).rejects.toMatchObject({ code: 'member-preferences/rejected' })
  })

  it('rethrows unexpected failures unchanged and reports an absent service', async () => {
    const absent = await boot(false)
    expect(() => absent.get()).toThrow('member-preferences service is absent')
    await expect(absent.update({}, undefined)).rejects.toMatchObject({ code: 'gateway/internal' })
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(MemberPreferencesController)
    ctx.provide('memberPreferences', { update: () => Promise.reject(new TypeError('disk')) } as never)
    await expect(ctx.memberPreferencesController.update({}, undefined)).rejects.toThrow('disk')
  })

  it('refuses a non-owner caller', async () => {
    const controller = await boot()
    Object.defineProperty(controller['ctx'], 'invocation', { value: { peer: { principal: { kind: 'guest' } } } })
    expect(() => controller.get()).toThrow('owner session')
  })

  it('scopes preferences to the verified Space member principal when bound', async () => {
    const controller = await boot()
    const peerA = { principal: { kind: 'owner' } }
    const peerB = { principal: { kind: 'owner' } }
    controller['ctx'].provide(
      'verifiedSpaceMember' as never,
      ((peer: unknown) => peer === peerA ? { kind: 'space-member', spaceId: 'space-1', principalId: 'alice' } : undefined) as never,
    )
    Object.defineProperty(controller['ctx'], 'invocation', { value: { peer: peerA }, configurable: true })
    await controller.update({ replyLanguage: 'zh' }, undefined)
    expect(controller.get().replyLanguage).toBe('zh')
    Object.defineProperty(controller['ctx'], 'invocation', { value: { peer: peerB }, configurable: true })
    expect(controller.get().replyLanguage).toBe('match-message')
  })

  it('moves custom themes to the first signed-in account and keeps them chosen', async () => {
    const controller = await boot()
    const { theme } = await controller.saveTheme({ name: 'Night', spec: SPEC }, undefined)
    await controller.update({ replyLanguage: 'zh', appearance: { darkThemeId: theme.id } }, undefined)
    ;(controller['ctx'] as { emit: (event: string, data: { userId: string } | null) => void }).emit('orsus-account/identity-changed', { userId: 'user-a' })
    await vi.waitFor(() => { expect(controller.get().replyLanguage).toBe('zh') })
    const moved = controller.get()
    expect(moved.themes).toMatchObject([{ name: 'Night', spec: SPEC }])
    expect(moved.appearance.darkThemeId).toBe(moved.themes[0]?.id)
  })

  it('isolates preferences per signed-in account and migrates legacy owner preferences to the first signed-in account', async () => {
    const controller = await boot()
    await controller.update({ replyLanguage: 'zh' }, undefined)
    expect(controller.get().replyLanguage).toBe('zh')
    const emitIdentity = (payload: { userId: string } | null): void => {
      ;(controller['ctx'] as { emit: (event: string, data: { userId: string } | null) => void }).emit('orsus-account/identity-changed', payload)
    }
    emitIdentity({ userId: 'user-a' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(controller.get().replyLanguage).toBe('zh')
    emitIdentity({ userId: 'user-b' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(controller.get().replyLanguage).toBe('match-message')
    await controller.update({ replyLanguage: 'en' }, undefined)
    expect(controller.get().replyLanguage).toBe('en')
    emitIdentity({ userId: 'user-a' })
    expect(controller.get().replyLanguage).toBe('zh')
  })
})
