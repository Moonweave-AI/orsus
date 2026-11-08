/** Four native cards use the existing Official slot and leave with their owning fiber. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { SlotRegistry } from '@moonweaveai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { TestRemote } from '@moonweaveai/dsh-client-test-runtime'
import { resolveSlotLabel } from '@moonweaveai/dsh-client-ui-slots'
import { apply, inject } from '../src/client/index.ts'
import { en, zh } from '../src/client/locales.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })

it('registers all four official pages, follows Host changes, localizes titles, and withdraws on disposal', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  const list = vi.fn(async () => ({ ok: true as const, value: { entries: [] } }))
  const remote = new TestRemote(ctx, { pluginInventory: { list } })
  ctx.slots.register({ name: 'root', children: { 'plugins.item': { kind: 'list', scope: 'root' } } } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  expect(ctx.slots.entries('plugins.item').map(entry => entry.options.id))
    .toEqual(['cantilune-space', 'cantilune-content', 'cantilune-work', 'cantilune-agency'])
  await vi.waitFor(() => { expect(list).toHaveBeenCalledOnce() })
  locale.setLocale('en')
  expect(resolveSlotLabel(ctx.slots.entries('plugins.item')[0]?.options.label)).toBe(en['space.title'])
  locale.setLocale('zh')
  expect(resolveSlotLabel(ctx.slots.entries('plugins.item')[0]?.options.label)).toBe(zh['space.title'])
  remote.emit('plugin-manager/changed', [])
  await vi.waitFor(() => { expect(list).toHaveBeenCalledTimes(2) })
  await fiber.dispose()
  expect(ctx.slots.entries('plugins.item')).toHaveLength(0)
  remote.emit('plugin-manager/changed', [])
  expect(list).toHaveBeenCalledTimes(2)
})
