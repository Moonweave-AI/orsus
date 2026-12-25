import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import { FILES_PANEL_ID as SHARED_FILES_PANEL_ID } from '@moonweaveai/orsus-client-ui-slots'
import { apply as applyHost } from '../src/index.ts'
import { apply, FILES_PANEL_ID, inject } from '../src/client/index.ts'
import { runtime } from '../src/client/runtime.tsx'

async function mounted(get: (request: unknown) => unknown, provide?: (ctx: Context) => void) {
  const ctx = new Context()
  const selectPanel = vi.fn()
  const registered: string[] = []
  const wsAct = vi.fn(async () => ({ ok: true }))
  const wsLoad = vi.fn(async () => undefined)
  ctx.provide('layout', { selectPanel } as never)
  ctx.provide('breadcrumbs', { register: (id: string) => { registered.push(id); return () => {} } } as never)
  ctx.provide('workspaceStore', { view: () => ({ items: [] }), act: wsAct, load: wsLoad } as never)
  ctx.provide('remote', { workspace: { get: (request: unknown) => Promise.resolve(get(request)) } } as never)
  ctx.provide('remote.workspace', {} as never)
  ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ revision: 0, signal: undefined }), subscribe: () => () => {} } as never)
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
  return { ctx, fork, locale, selectPanel, registered, seats, registeredProps, wsAct, wsLoad }
}

describe('Files registration', () => {
  it('registers the panel, its breadcrumb, the sidebar section and the toast stack', async () => {
    applyHost()
    const { fork, locale, seats, registered, registeredProps } = await mounted(() => ({ ok: true, value: { body: 'x' } }))
    expect(FILES_PANEL_ID).toBe(SHARED_FILES_PANEL_ID)
    expect(registered).toEqual([SHARED_FILES_PANEL_ID])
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
      return id === 'a'
        ? { ok: true, value: { body: 'text' } }
        : id === 'b'
          ? { ok: true, value: { size: 1 } }
          : { ok: false, error: { message: 'Disk read failed' } }
    })
    const rt = runtime()
    expect(await rt.readBody('a')).toBe('text')
    expect(await rt.readBody('b')).toBeUndefined()
    await expect(rt.readBody('c')).rejects.toThrow('Disk read failed')
    expect(requests[0]).toEqual({ kind: 'file', id: 'a' })
    rt.openFilesPage()
    expect(selectPanel).toHaveBeenCalledWith(FILES_PANEL_ID)
    expect(rt.locale()).toBe('en')
    await fork.dispose()
  })

  it('opens folder settings through the space navigator, the setup navigator, or nothing without looping back to Files', async () => {
    const navigate = vi.fn()
    const first = await mounted(() => ({ ok: false }), (ctx) => { ctx.provide('uiSpace', { navigate } as never) })
    runtime().openFolderSettings?.()
    expect(navigate).toHaveBeenCalledWith('settings-folders')
    await first.fork.dispose()

    const navigateSetup = vi.fn()
    const second = await mounted(() => ({ ok: false }), (ctx) => { ctx.provide('uiSpaceNavigateSetup', navigateSetup as never) })
    runtime().openFolderSettings?.()
    expect(navigateSetup).toHaveBeenCalledWith('settings-folders')
    await second.fork.dispose()

    const third = await mounted(() => ({ ok: false }))
    expect(() => { runtime().openFolderSettings?.() }).not.toThrow()
    await third.fork.dispose()
  })

  it('mounts a local folder through uiSpaceMountDirectory and syncs files', async () => {
    const mountDirectory = vi.fn(async () => ({ id: 'ws1', title: 'Docs', path: '/work/docs' }))
    const { fork, wsAct, wsLoad } = await mounted(() => ({ ok: false }), (ctx) => {
      ctx.provide('uiSpaceMountDirectory', mountDirectory as never)
    })
    const mountedFolder = await runtime().mountLocalFolder?.()
    expect(mountedFolder).toEqual({ id: 'ws1', title: 'Docs', path: '/work/docs' })
    expect(mountDirectory).toHaveBeenCalledOnce()
    expect(wsAct).toHaveBeenCalledWith('syncFiles', {})
    expect(wsLoad).toHaveBeenCalledWith('file')
    await fork.dispose()
  })

  it('reveals and opens files in the system app through remote.session.openWorkspacePath', async () => {
    const openWorkspacePath = vi.fn(async () => ({ ok: true as const, value: {} }))
    const { fork } = await mounted(() => ({ ok: false }), (ctx) => {
      ctx.provide('uiSpaceMembers', { getSnapshot: () => ({ spaceId: 'sp1' }) } as never)
      ctx.provide('remote.space', {
        snapshot: async () => ({ ok: true as const, value: { mounts: [{ status: 'active', directoryWorkspaceId: 'ws1' }] } }),
      } as never)
      ctx.provide('workspaces', { list: { getSnapshot: () => ({ items: [{ workspaceId: 'ws1', path: '/work/repo' }] }) } } as never)
      ctx.provide('remote.session', { openWorkspacePath } as never)
    })
    expect(await runtime().revealInSystem?.('src/index.ts')).toBe(true)
    expect(openWorkspacePath).toHaveBeenLastCalledWith({ path: '/work/repo/src/index.ts', action: 'reveal' })
    expect(await runtime().openWithSystemApp?.('README.md')).toBe(true)
    expect(openWorkspacePath).toHaveBeenLastCalledWith({ path: '/work/repo/README.md' })
    await fork.dispose()

    const noRemote = await mounted(() => ({ ok: false }))
    expect(await runtime().revealInSystem?.('README.md')).toBe(false)
    expect(await runtime().openWithSystemApp?.('README.md')).toBe(false)
    await noRemote.fork.dispose()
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

  it('previews an office document through the workspace action, and nothing when it cannot', async () => {
    const { fork, wsAct } = await mounted(() => ({ ok: false }))
    wsAct.mockResolvedValueOnce({ ok: true, value: { format: 'docx', text: 'Minutes' } } as never)
    expect(await runtime().previewOffice?.('a.docx', 'application/msword', 'UEs=')).toEqual({ format: 'docx', text: 'Minutes' })
    expect(wsAct).toHaveBeenLastCalledWith('previewDocAsset', { name: 'a.docx', mediaType: 'application/msword', dataBase64: 'UEs=' })
    for (const reply of [{ ok: true, value: { format: 'rtf' } }, { ok: false }]) {
      wsAct.mockResolvedValueOnce(reply)
      expect(await runtime().previewOffice?.('a.docx', 'application/msword', 'UEs=')).toBeNull()
    }
    wsAct.mockRejectedValueOnce(new Error('offline'))
    expect(await runtime().previewOffice?.('a.docx', 'application/msword', 'UEs=')).toBeNull()
    await fork.dispose()
  })

  it('asks for write access to a file as the signed-in member of the Space', async () => {
    const requestPageAccess = vi.fn(async () => ({ ok: true }))
    const directory = { spaceId: 'sp1', members: [{ self: true, principalId: 'me' }] }
    const known = await mounted(() => ({ ok: false }), (ctx) => {
      ctx.provide('uiSpaceMembers', { getSnapshot: () => directory } as never)
      ctx.provide('remote.space', { requestPageAccess } as never)
    })
    expect(await runtime().requestEditAccess?.('f1')).toBe(true)
    expect(requestPageAccess).toHaveBeenCalledWith({ spaceId: 'sp1', kind: 'file', pageId: 'f1', actorId: 'me', level: 'write' })
    await known.fork.dispose()

    for (const members of [undefined, { spaceId: null, members: [] }, { spaceId: 'sp1', members: [] }, directory]) {
      const unable = await mounted(() => ({ ok: false }), (ctx) => {
        if (members !== undefined) ctx.provide('uiSpaceMembers', { getSnapshot: () => members } as never)
      })
      expect(await runtime().requestEditAccess?.('f1')).toBe(false)
      await unable.fork.dispose()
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
