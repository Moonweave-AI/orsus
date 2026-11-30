import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotRegistry } from '@moonweaveai/dsh-client-ui-renderer/client'
import { apply, FILES_PANEL_ID, inject } from '../src/client/index.ts'
import { runtime } from '../src/client/runtime.tsx'

async function mounted(get: (request: unknown) => unknown) {
  const ctx = new Context()
  const selectPanel = vi.fn()
  const registered: string[] = []
  ctx.provide('layout', { selectPanel } as never)
  ctx.provide('breadcrumbs', { register: (id: string) => { registered.push(id); return () => {} } } as never)
  ctx.provide('workspaceStore', { view: () => ({ items: [] }) } as never)
  ctx.provide('remote', { workspace: { get: (request: unknown) => Promise.resolve(get(request)) } } as never)
  ctx.provide('remote.workspace', {} as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry).await()
  const seats: string[] = []
  vi.spyOn(ctx.slots, 'inject').mockImplementation(((name: string) => { seats.push(name); return () => {} }) as never)
  await ctx.plugin({ inject: [...inject], apply }).await()
  return { ctx, selectPanel, registered, seats }
}

describe('Files registration', () => {
  it('registers the panel, its breadcrumb, the sidebar section and the toast stack', async () => {
    const { seats, registered } = await mounted(() => ({ ok: true, value: { body: 'x' } }))
    expect(registered).toEqual([FILES_PANEL_ID])
    expect(seats).toEqual(['main', 'sidebar.navigation', 'shell.overlay'])
  })

  it('binds a runtime that reads file text from the workspace Remote and opens the page', async () => {
    const requests: unknown[] = []
    const { selectPanel } = await mounted((request) => {
      requests.push(request)
      const id = (request as { id: string }).id
      return id === 'a' ? { ok: true, value: { body: 'text' } } : id === 'b' ? { ok: true, value: { size: 1 } } : { ok: false }
    })
    const rt = runtime()
    expect(await rt.readBody('a')).toBe('text')
    expect(await rt.readBody('b')).toBeUndefined()
    expect(await rt.readBody('c')).toBeUndefined()
    expect(requests[0]).toEqual({ kind: 'file', id: 'a' })
    rt.openFilesPage()
    expect(selectPanel).toHaveBeenCalledWith(FILES_PANEL_ID)
    expect(rt.locale()).toBe('en')
  })
})
