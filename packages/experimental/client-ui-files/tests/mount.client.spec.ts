import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import { SlotRegistry } from '@moonweaveai/cantilune-client-ui-renderer/client'
import { apply as applyHost } from '../src/index.ts'
import { apply, FILES_PANEL_ID, inject } from '../src/client/index.ts'
import { runtime } from '../src/client/runtime.tsx'

async function mounted(get: (request: unknown) => unknown, provide?: (ctx: Context) => void) {
  const ctx = new Context()
  const selectPanel = vi.fn()
  const registered: string[] = []
  ctx.provide('layout', { selectPanel } as never)
  ctx.provide('breadcrumbs', { register: (id: string) => { registered.push(id); return () => {} } } as never)
  ctx.provide('workspaceStore', { view: () => ({ items: [] }) } as never)
  ctx.provide('remote', { workspace: { get: (request: unknown) => Promise.resolve(get(request)) } } as never)
  ctx.provide('remote.workspace', {} as never)
  provide?.(ctx)
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  await ctx.plugin(SlotRegistry).await()
  const seats: string[] = []
  const registeredProps: Array<Record<string, unknown>> = []
  vi.spyOn(ctx.slots, 'register').mockImplementation(((spec: { inject?: () => Record<string, unknown> }) => {
    registeredProps.push(spec.inject ? spec.inject() : {})
    return () => {}
  }) as never)
  vi.spyOn(ctx.slots, 'inject').mockImplementation(((name: string, factory: () => () => void) => {
    seats.push(name)
    return factory()
  }) as never)
  const fork = ctx.plugin({ inject: [...inject], apply })
  await fork.await()
  return { ctx, fork, locale, selectPanel, registered, seats, registeredProps }
}

describe('Files registration', () => {
  it('registers the panel, its breadcrumb, the sidebar section and the toast stack', async () => {
    applyHost()
    const { fork, locale, seats, registered, registeredProps } = await mounted(() => ({ ok: true, value: { body: 'x' } }))
    expect(registered).toEqual([FILES_PANEL_ID])
    expect(seats).toEqual(['main', 'sidebar.navigation', 'shell.overlay'])
    expect(registeredProps).toEqual([{}, {}, {}])
    locale.setLocale('zh')
    expect(runtime().locale()).toBe('zh')
    await fork.dispose()
  })

  it('binds a runtime that reads file text from the workspace Remote and opens the page', async () => {
    const requests: unknown[] = []
    const { fork, selectPanel } = await mounted((request) => {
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
    await fork.dispose()
  })

  it('opens folder settings through the space navigator, the setup navigator, or nothing', async () => {
    const navigate = vi.fn()
    const first = await mounted(() => ({ ok: false }), (ctx) => { ctx.provide('uiSpace', { navigate } as never) })
    runtime().openFolderSettings?.()
    expect(navigate).toHaveBeenCalledWith('mounts')
    await first.fork.dispose()

    const navigateSetup = vi.fn()
    const second = await mounted(() => ({ ok: false }), (ctx) => { ctx.provide('uiSpaceNavigateSetup', navigateSetup as never) })
    runtime().openFolderSettings?.()
    expect(navigateSetup).toHaveBeenCalledWith('settings')
    await second.fork.dispose()

    const third = await mounted(() => ({ ok: false }))
    expect(() => { runtime().openFolderSettings?.() }).not.toThrow()
    await third.fork.dispose()
  })

  it('reports whether the space has mounts, and nothing while it cannot tell', async () => {
    const snapshot = vi.fn(async () => ({ ok: true as const, value: { mounts: [{}] } }))
    const members = { getSnapshot: () => ({ spaceId: 'sp1' }) }
    const known = await mounted(() => ({ ok: false }), (ctx) => {
      ctx.provide('uiSpaceMembers', members as never)
      ctx.provide('remote.space', { snapshot } as never)
    })
    expect(await runtime().hasMounts?.()).toBe(true)
    expect(snapshot).toHaveBeenCalledWith({ spaceId: 'sp1' })
    expect(runtime().spaceId?.()).toBe('sp1')
    await known.fork.dispose()

    const none = await mounted(() => ({ ok: false }))
    expect(await runtime().hasMounts?.()).toBeUndefined()
    await none.fork.dispose()

    const noRemote = await mounted(() => ({ ok: false }), (ctx) => { ctx.provide('uiSpaceMembers', members as never) })
    expect(await runtime().hasMounts?.()).toBeUndefined()
    await noRemote.fork.dispose()

    for (const reply of [{ ok: false as const }, { ok: true as const, value: {} }]) {
      const refused = await mounted(() => ({ ok: false }), (ctx) => {
        ctx.provide('uiSpaceMembers', members as never)
        ctx.provide('remote.space', { snapshot: async () => reply } as never)
      })
      expect(await runtime().hasMounts?.()).toBeUndefined()
      await refused.fork.dispose()
    }
  })

  it('falls back to the raw class name when a CSS module has no entry', async () => {
    vi.resetModules()
    vi.doMock('../src/client/files.module.css', () => ({ default: { known: 'mapped' } }))
    const { k } = await import('../src/client/cx.ts')
    expect(k('known raw')).toBe('mapped raw')
    vi.doUnmock('../src/client/files.module.css')
    vi.resetModules()
  })
})
