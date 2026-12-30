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
  ctx.provide('remote', { $on: () => () => {}, workspace: { get: (request: unknown) => Promise.resolve(get(request)) } } as never)
  ctx.provide('remote.workspace', {} as never)
  const access = new AbortController()
  ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ revision: 0, signal: access.signal }), subscribe: () => () => {} } as never)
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
  return { ctx, access, fork, locale, selectPanel, registered, seats, registeredProps, wsAct, wsLoad }
}

function directoryFixture(ctx: Context, options: { role?: string; spaceId?: string; active?: boolean; ws1Path?: string } = {}) {
  const snapshot = async () => ({ ok: true, value: {
    space: { id: 'sp', mountWorkspaceId: 'ws1' },
    mounts: [
      { id: 'one', directoryWorkspaceId: 'ws1', status: 'active' },
      { id: 'two', directoryWorkspaceId: 'ws2', status: options.active === false ? 'detached' : 'active' },
    ],
  } })
  const browseProject = vi.fn(async () => ({ ok: true }))
  const openProjectPath = vi.fn(async () => ({ ok: true }))
  const create = vi.fn(async () => 'new-session')
  const openSession = vi.fn()
  ctx.provide('uiSpaceMembers', { getSnapshot: () => ({
    spaceId: options.spaceId ?? 'sp', members: [{ self: true, principalId: 'me', role: options.role ?? 'owner' }],
  }) } as never)
  ctx.provide('remote.space', {
    snapshot, browseProject, openProjectPath, readProject: async () => ({ ok: true, value: { desktopAvailable: true, digest: 'current' } }),
  } as never)
  ctx.provide('workspaces', { list: { getSnapshot: () => ({ items: [
    { workspaceId: 'ws1', path: options.ws1Path ?? '/work/docs', title: 'Docs', sessionIds: [] },
    { workspaceId: 'ws2', path: '/work/repo', title: 'Repo', sessionIds: [] },
  ] }) } } as never)
  ctx.provide('sessions', { create } as never)
  ctx.provide('uiWorkspace', {
    openSession,
    currentFolder: { getSnapshot: () => undefined, subscribe: () => () => {} },
    selectLocation: async () => undefined,
    listDirectory: async () => ({ path: '/', home: '/', crumbs: [], entries: [], truncated: false }),
  } as never)
  return { create, openSession, browseProject, openProjectPath }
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

  it('reports a save the Host refuses because the folder is read-only', async () => {
    const saveProject = vi.fn(async () => ({ ok: false, error: { code: 'space-project/forbidden' } }))
    const { fork } = await mounted(() => ({ ok: false }), (ctx) => {
      directoryFixture(ctx)
      Object.assign(ctx.get('remote.space') as object, { saveProject })
    })
    expect(await runtime().saveLinked?.('two', 'a.md', 'old', 'next')).toEqual({ ok: false, reason: 'editor.permission' })
    expect(saveProject).toHaveBeenCalledOnce()
    await fork.dispose()
  })

  it('keeps the link when Find again picks the same folder, and shows why a folder cannot be linked', async () => {
    const detachMount = vi.fn(async () => ({ ok: true }))
    const picked = vi.fn(async () => ({ id: 'ws2', title: 'Repo', path: '/work/repo' }))
    const { fork } = await mounted(() => ({ ok: false }), (ctx) => {
      directoryFixture(ctx)
      Object.assign(ctx.get('remote.space') as object, { detachMount })
      ctx.provide('uiSpaceMountDirectory', picked as never)
    })
    await runtime().relocateFolder?.('two')
    expect(detachMount).not.toHaveBeenCalled()
    picked.mockRejectedValueOnce(Object.assign(new Error('workspace is already mounted'), { name: 'SpaceMountError' }))
    await expect(runtime().mountLocalFolder?.()).rejects.toThrow('already mounted')
    await fork.dispose()
  })

  it('addresses secondary folders by mount and verifies the original digest before opening', async () => {
    const openProjectPath = vi.fn(async () => ({ ok: true }))
    const saveProject = vi.fn().mockResolvedValueOnce({ ok: true, value: { digest: 'v2' } })
      .mockResolvedValueOnce({ ok: false, error: { code: 'space-project/conflict' } })
    const uploadProjectFile = vi.fn(async () => ({ ok: true }))
    const { fork } = await mounted(() => ({ ok: false }), (ctx) => {
      ctx.provide('uiSpaceMembers', { getSnapshot: () => ({ spaceId: 'sp', members: [{ self: true, principalId: 'me', role: 'admin' }] }) } as never)
      ctx.provide('remote.space', {
        snapshot: async () => ({ ok: true, value: { space: { id: 'sp', mountWorkspaceId: 'ws1' }, mounts: [
          { id: 'one', status: 'active', directoryWorkspaceId: 'ws1' },
          { id: 'two', status: 'active', directoryWorkspaceId: 'ws2', label: 'Docs' },
        ] } }),
        readProject: async () => ({ ok: true, value: { digest: 'digest', desktopAvailable: true } }),
        openProjectPath, uploadProjectFile, saveProject,
      } as never)
    })
    expect(await runtime().linkedDirectories?.()).toEqual([{ id: 'two', name: 'Docs', access: 'write', workspaceId: 'ws2', managedRoot: false }])
    expect(await runtime().readLinked?.('two', 'report.pdf')).toMatchObject({ digest: 'digest' })
    expect(openProjectPath).not.toHaveBeenCalled()
    expect(await runtime().saveLinked?.('two', 'drafts/test.md', 'old', 'next')).toEqual({ ok: true, digest: 'v2' })
    expect(saveProject).toHaveBeenCalledWith({ spaceId: 'sp', actorId: 'me', mountId: 'two', relativePath: 'drafts/test.md', expectedDigest: 'old', text: 'next' })
    expect(await runtime().saveLinked?.('two', 'drafts/test.md', 'v2', 'later')).toEqual({ ok: false, reason: 'editor.conflict' })
    await runtime().openLinked?.('two', 'report.pdf', 'digest')
    expect(openProjectPath).toHaveBeenCalledWith({ spaceId: 'sp', actorId: 'me', mountId: 'two', relativePath: 'report.pdf', expectedDigest: 'digest', action: 'open' })
    await runtime().importBytes?.('photo.png', new File([new Uint8Array([0, 255])], 'photo.png'))
    expect(uploadProjectFile).toHaveBeenCalledWith({ spaceId: 'sp', actorId: 'me', mountId: null, relativePath: 'photo.png', data: 'AP8=' })
    await fork.dispose()
  })

  it('mounts a local folder through uiSpaceMountDirectory and syncs files', async () => {
    const mountDirectory = vi.fn(async () => ({ id: 'ws1', title: 'Docs', path: '/work/docs' }))
    const { fork, wsAct, wsLoad } = await mounted(() => ({ ok: false }), (ctx) => {
      directoryFixture(ctx)
      ctx.provide('uiSpaceMountDirectory', mountDirectory as never)
    })
    const mountedFolder = await runtime().mountLocalFolder?.()
    expect(mountedFolder).toMatchObject({ id: 'ws1', title: 'Docs', path: '/work/docs', secondary: false, access: 'write' })
    expect(mountDirectory).toHaveBeenCalledOnce()
    expect(wsAct).toHaveBeenCalledWith('syncFiles', {})
    expect(wsLoad).toHaveBeenCalledWith('file')
    await fork.dispose()
  })

  it('matches Windows drive-letter case, extended-length \\\\?\\ prefixes, and slash variants when mounting or opening a folder Session', async () => {
    const mountDirectory = vi.fn(async () => ({ id: 'ws1', title: 'Docs', path: '\\\\?\\c:\\Users\\Owner\\Docs\\' }))
    const { fork, wsAct, wsLoad } = await mounted(() => ({ ok: false }), (ctx) => {
      directoryFixture(ctx, { ws1Path: 'C:/Users/Owner/Docs' })
      ctx.provide('uiSpaceMountDirectory', mountDirectory as never)
    })
    const mountedFolder = await runtime().mountLocalFolder?.()
    expect(mountedFolder).toMatchObject({ id: 'ws1', secondary: false })
    expect(mountedFolder?.refreshFailed).toBeUndefined()
    expect(wsAct).toHaveBeenCalledWith('syncFiles', {})
    expect(wsLoad).toHaveBeenCalledWith('file')
    await expect(runtime().startFolderSession?.('ws1')).resolves.toBeUndefined()
    await fork.dispose()
  })

  it('retains a successful folder association if the subsequent file refresh fails', async () => {
    const folder = { id: 'ws1', title: 'Docs', path: '/work/docs' }
    const { fork, wsAct } = await mounted(() => ({ ok: false }), (ctx) => {
      directoryFixture(ctx)
      ctx.provide('uiSpaceMountDirectory', (async () => folder) as never)
    })
    wsAct.mockRejectedValueOnce(new Error('offline'))
    expect(await runtime().mountLocalFolder?.()).toMatchObject({ ...folder, refreshFailed: true })
    await fork.dispose()
  })

  it('starts a fresh Session on the selected secondary workspace only after the Host authorizes it', async () => {
    let f!: ReturnType<typeof directoryFixture>
    const { fork } = await mounted(() => ({}), (ctx) => { f = directoryFixture(ctx) })
    await runtime().startFolderSession?.('ws2')
    expect(f.browseProject).toHaveBeenCalledWith({ spaceId: 'sp', actorId: 'me', mountId: 'two', relativePath: '' })
    expect(f.create).toHaveBeenCalledWith({ workspaceId: 'ws2', mountedProject: { spaceId: 'sp', mountId: 'two' } })
    expect(f.openSession).toHaveBeenCalledWith('new-session')
    await fork.dispose()
  })

  it.each([{ role: 'viewer' }, { spaceId: 'other' }, { active: false }])('blocks unapproved folder Sessions: %o', async (options) => {
    let f!: ReturnType<typeof directoryFixture>
    const { fork } = await mounted(() => ({}), (ctx) => { f = directoryFixture(ctx, options) })
    await expect(runtime().startFolderSession?.('ws2')).rejects.toThrow()
    expect(f.create).not.toHaveBeenCalled()
    await fork.dispose()
  })

  it('does not create or open a Session when the Host refuses project access', async () => {
    let f!: ReturnType<typeof directoryFixture>
    const { fork } = await mounted(() => ({}), (ctx) => { f = directoryFixture(ctx) })
    f.browseProject.mockResolvedValueOnce({ ok: false, error: { code: 'space-project/forbidden' } } as never)
    await expect(runtime().startFolderSession?.('ws1')).rejects.toMatchObject({ key: 'folderSessionForbidden' })
    expect(f.create).not.toHaveBeenCalled()
    expect(f.openSession).not.toHaveBeenCalled()
    await fork.dispose()
  })

  it('returns a secondary link without syncing or redirecting to the primary folder', async () => {
    const { fork, wsAct } = await mounted(() => ({}), (ctx) => {
      directoryFixture(ctx)
      ctx.provide('uiSpaceMountDirectory', (async () => ({ id: 'ws2', path: '/work/repo', title: 'Repo' })) as never)
    })
    expect(await runtime().mountLocalFolder?.()).toMatchObject({ id: 'ws2', mountId: 'two', secondary: true, access: 'write' })
    expect(wsAct).not.toHaveBeenCalled()
    await fork.dispose()
  })

  it('does not open a Session after the member lease ends during creation', async () => {
    let f!: ReturnType<typeof directoryFixture>
    const { fork, access } = await mounted(() => ({}), (ctx) => { f = directoryFixture(ctx) })
    f.create.mockImplementationOnce(async () => { access.abort(); return 'new-session' })
    await expect(runtime().startFolderSession?.('ws1')).rejects.toMatchObject({ key: 'folderSessionNotOpened' })
    expect(f.openSession).not.toHaveBeenCalled()
    await fork.dispose()
  })

  it('verifies the project digest before revealing or opening a file', async () => {
    let f!: ReturnType<typeof directoryFixture>
    const { fork } = await mounted(() => ({}), (ctx) => { f = directoryFixture(ctx) })
    expect(await runtime().revealInSystem?.('src/index.ts')).toBe(true)
    expect(f.openProjectPath).toHaveBeenLastCalledWith(expect.objectContaining({ relativePath: 'src/index.ts', action: 'reveal', expectedDigest: 'current' }))
    expect(await runtime().openWithSystemApp?.('README.md')).toBe(true)
    expect(f.openProjectPath).toHaveBeenLastCalledWith(expect.objectContaining({ relativePath: 'README.md', action: 'open' }))
    await fork.dispose()

    const noRemote = await mounted(() => ({ ok: false }))
    expect(await runtime().revealInSystem?.('README.md')).toBe(false)
    expect(await runtime().openWithSystemApp?.('README.md')).toBe(false)
    await noRemote.fork.dispose()
  })

  it('reports whether the space has mounts, and nothing while it cannot tell', async () => {
    const snapshot = vi.fn(async () => ({ ok: true as const, value: { mounts: [{}] } }))
    const members = { getSnapshot: () => ({ spaceId: 'sp1', members: [] }) }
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
    const directory = { spaceId: 'sp1', members: [{ self: true, principalId: 'me', role: 'admin' }] }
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
