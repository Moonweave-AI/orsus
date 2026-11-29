import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import * as memberPreferences from '@moonweaveai/dsh-member-preferences'
import type { ThemeSpec } from '@moonweaveai/dsh-member-preferences/types'
import { remoteMethods } from '@moonweaveai/dsh-typert-protocol'
import { describe, expect, it, onTestFinished } from 'vitest'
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
})
