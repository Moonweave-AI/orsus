/** Browser plugin registration follows the owning fiber through unload and reload. */
import { Context } from '@moonweaveai/cordis'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import { SlotRegistry } from '@moonweaveai/cantilune-client-ui-renderer/client'
import { expect,it } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { registerPage } from '../src/client/mount.ts'
const inject = ['slots', 'locale']
const apply = (ctx: Context) => {
  registerPage(ctx, createSnapshotStore({ snapshot: null, connected: false }), async () => {},
    { run: async () => {}, authorize: async () => {} },
    { import: async () => {}, export: async () => {}, delete: async () => {} }, { storage: async () => {}, source: async () => {} })
}

it('registers the row page and withdraws it on unload',async()=>{
  const ctx=new Context()
  try {
    await ctx.plugin(SlotRegistry).await()
    ctx.provide('locale',new LocaleRuntime(ctx))
    const slots=ctx.get('slots') as SlotRegistry
    slots.register({ name:'root',children:{ 'plugins.row.config':{ kind:'keyed',scope:'root' } } } as never,()=>null)
    const fiber=ctx.plugin({ inject,apply })
    await fiber.await()
    expect(slots.entries('plugins.row.config')).toHaveLength(1)
    expect(slots.entries('plugins.row.config')[0]?.options.key).toBe('@moonweaveai/cantilune-experimental-messages-profile#messages')
    await fiber.dispose()
    expect(slots.entries('plugins.row.config')).toHaveLength(0)
    const restored=ctx.plugin({ inject,apply })
    await restored.await()
    expect(slots.entries('plugins.row.config')).toHaveLength(1)
  } finally {await ctx.fiber.dispose()}
})
