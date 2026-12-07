/** The preference follows namespace availability and plugin disposal. */
import { Context } from '@moonweaveai/cordis'
import { expect, it, vi } from 'vitest'
import { SlotRegistry } from '@moonweaveai/cantilune-client-ui-renderer/client'
import { TestRemote } from '@moonweaveai/cantilune-client-test-runtime'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import { apply as settingsApply, inject as settingsInject } from '@moonweaveai/cantilune-client-ui-settings/client'
import { apply, inject } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'
import type { UploadInjected } from '../src/client/UploadRow.tsx'

it('adds the last General row only while served and removes all contributions on disposal', async () => {
  expect(hostApply).not.toThrow()
  const ctx = new Context()
  try {
    await ctx.plugin(SlotRegistry).await()
    ctx.provide('locale', new LocaleRuntime(ctx))
    const describe = vi.fn(async () => ({ ok: true as const, value: {
      writable: true, hasDocument: true,
      namespaces: [] as { ns: string; schema: object; value: object; applies: 'live'; secrets: never[]; revision: number }[],
    } }))
    const remote = new TestRemote(ctx, { settings: { describe }, session: { storageUsage: vi.fn(), prune: vi.fn() } })
    await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
    const slots = ctx.get('slots') as SlotRegistry
    slots.register({ name: 'root', children: {
      'settings.general.item': { kind: 'list', scope: 'root' },
      'shell.overlay': { kind: 'list', scope: 'root' },
    } } as never, () => null)
    const fiber = ctx.plugin({ inject, apply })
    await fiber.await()
    await ctx.configForms.describe().ensure()
    const upload = () => slots.entries('settings.general.item').filter(entry => (entry.options as { id?: string }).id === 'session-log-cantilune')
    expect(upload()).toHaveLength(0)
    const storage = slots.entries('settings.general.item').filter(entry => (entry.options as { id?: string }).id === 'session-storage')
    expect(storage).toHaveLength(1)
    expect(storage[0]!.options).toMatchObject({ order: 91 })
    expect(Object.keys(storage[0]!.inject!())).toEqual(['port'])
    describe.mockResolvedValue({ ok: true, value: { writable: true, hasDocument: true, namespaces: [{
      ns: 'session-log-cantilune', schema: {}, value: { enabled: true }, applies: 'live', secrets: [], revision: 1,
    }] } })
    remote.emit('settings/document-updated', ['session-log-cantilune', 1])
    await vi.waitFor(() => { expect(upload()).toHaveLength(1) })
    expect(upload()[0]!.options).toMatchObject({ id: 'session-log-cantilune', order: 90 })
    expect(slots.entries('shell.overlay')).toHaveLength(1)
    const row = upload()[0]!
    const face = row.inject!() as UploadInjected & Record<string, unknown>
    const form = ctx.configForms.get('session-log-cantilune')
    const set = vi.spyOn(form, 'set').mockResolvedValue(false)
    await face.setEnabled(false)
    expect(set).toHaveBeenCalledWith('enabled', false)
    expect(face.hooks.mutation.getSnapshot().notice).toBe('failed')
    const toast = slots.entries('shell.overlay')[0]!.inject!() as UploadInjected & Record<string, unknown>
    expect(toast.hooks.mutation).toBe(face.hooks.mutation)
    toast.dismiss()
    expect(face.hooks.mutation.getSnapshot().notice).toBeNull()
    describe.mockResolvedValue({ ok: true, value: { writable: true, hasDocument: true, namespaces: [] } })
    remote.emit('settings/document-updated', ['session-log-cantilune', 2])
    await vi.waitFor(() => { expect(upload()).toHaveLength(0) })
    await fiber.dispose()
    expect(slots.entries('settings.general.item')).toHaveLength(0)
    expect(slots.entries('shell.overlay')).toHaveLength(0)
  } finally {
    await ctx.fiber.dispose()
  }
})
