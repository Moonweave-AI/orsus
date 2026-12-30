// @vitest-environment jsdom
/** File-tree presentation over controlled directory watches and deferred listings. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent } from '@testing-library/react'
import { makeTranslate, RemoteError } from '@moonweaveai/orsus-client-test-runtime'
import type { RemoteFailure } from '@moonweaveai/orsus-api-remotes/client'
import { fileAddressFor } from '@moonweaveai/orsus-util-workspace-path'
import { failureLine, orderEntries } from '../src/client/FilesBody.tsx'
import { displaySize } from '../src/client/FileTile.tsx'
import type { DirLevel } from '../src/client/store.ts'
import { en, zh } from '../src/client/locales.ts'
import { mountBody, ROOT, SESSION, TAB } from './mount.client.tsx'

const ROOT_LEVEL: DirLevel = {
  entries: [
    { name: 'README.md', type: 'file', size: 12 },
    { name: 'src', type: 'directory' },
    { name: '.env', type: 'file', size: 2 },
    { name: 'pipe', type: 'other' },
  ],
  truncated: false,
}

afterEach(() => { cleanup() })

/** Row labels in document order. */
function names(root: HTMLElement): string[] {
  return [...root.querySelectorAll('[data-files-entry]')].map(li => li.getAttribute('data-files-path')!)
}

describe('FilesBody', () => {
  it('displays the effective file-tree refresh accelerator', async () => {
    const { view, script } = mountBody(ROOT, { id: 'page.refresh' as never, label: 'Refresh', aliases: [],
      binding: null, keys: ['Ctrl', 'R'], aria: 'Control+R', modified: true, conflicts: [], issue: null })
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(view.getByRole('button', { name: zh.reload }).getAttribute('aria-keyshortcuts')).toBe('Control+R')
  })
  it('says so when the session has no workspace directory, and asks for nothing', () => {
    const { view, script } = mountBody(null)
    expect(view.container.querySelector('[data-files-state="no-workspace"]')?.textContent).toBe(`${zh.noWorkspace}${zh.noWorkspaceBody}`)
    expect(script.list).not.toHaveBeenCalled()
  })

  it('lists the root on mount, heads it with one "<folder> · <device>" line and full hover text, and draws directories first with dotfiles kept', async () => {
    const { view, script } = mountBody()
    expect(script.list).not.toHaveBeenCalled()
    await act(() => script.watches.ready(ROOT))
    expect(script.list).toHaveBeenCalledWith(SESSION, ROOT, expect.any(AbortSignal))
    expect(view.container.querySelector('[data-files-row="loading"]')).not.toBeNull()
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(view.container.querySelector('[data-files-state="tree"]')?.getAttribute('data-files-root')).toBe(ROOT)
    const path = view.container.querySelector('[data-files-path]')
    expect(path?.textContent).toBe(`app · ${zh['location.host']}`)
    expect(path?.getAttribute('title')).toBe(`app · ${zh['location.host']} — ${ROOT}`)
    expect(path?.childElementCount).toBe(0)
    expect(names(view.container)).toEqual([`${ROOT}/src`, `${ROOT}/.env`, `${ROOT}/pipe`, `${ROOT}/README.md`])
    const envIcon = view.container.querySelector(`[data-files-path="${ROOT}/.env"] svg`)?.innerHTML
    const readmeIcon = view.container.querySelector(`[data-files-path="${ROOT}/README.md"] svg`)?.innerHTML
    expect(envIcon).not.toBe(readmeIcon)
  })

  it('heads a separator-only root by the root itself and device in one line', async () => {
    const { view, script } = mountBody('/')
    await act(() => script.watches.ready('/'))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const path = view.container.querySelector('[data-files-path]')
    expect(path?.textContent).toBe(`/ · ${zh['location.host']}`)
    expect(path?.getAttribute('title')).toBe(`/ · ${zh['location.host']}`)
    expect(names(view.container)).toEqual(['/src', '/.env', '/pipe', '/README.md'])
  })

  it('enforces a layout-free single-line ellipsized "<folder> · <device>" header with min-width 0 and no second label in zh and en', async () => {
    const cssText = readFileSync(
      resolve(import.meta.dirname, '../src/client/FilesBody.module.css'),
      'utf8',
    )
    const headerTitlePattern = new RegExp(
      '\\.headerTitle\\s*\\{[^}]*min-width:\\s*0;[^}]*overflow:\\s*hidden;'
      + '[^}]*text-overflow:\\s*ellipsis;[^}]*white-space:\\s*nowrap;',
      'su',
    )
    expect(cssText).toMatch(headerTitlePattern)
    expect(cssText).not.toContain('.locationBadge')
    expect(cssText).not.toMatch(/\.header[^{]*\{[^}]*position:\s*absolute/su)

    for (const [dict, expectedDevice] of [[zh, 'gpu-dev'], [en, 'gpu-dev']] as const) {
      const sshLocation = { kind: 'ssh' as const, profileId: 'p1', hostLabel: 'gpu-dev' }
      const { view } = mountBody('/mnt/data2/team/very-long-repository-folder-name', undefined, {
        dict,
        initialFolder: {
          location: sshLocation,
          path: '/mnt/data2/team/very-long-repository-folder-name',
          phase: 'pending',
          started: false,
        },
      })
      const header = view.container.querySelector('[data-files-path]')!
      expect(header.textContent).toBe(`very-long-repository-folder-name · ${expectedDevice}`)
      expect(header.getAttribute('title')).toBe(
        `very-long-repository-folder-name · ${expectedDevice} — /mnt/data2/team/very-long-repository-folder-name`,
      )
      // Only one text element in the header before the hidden/action buttons, and no second badge/label.
      const headerBar = header.parentElement!
      const directSpans = [...headerBar.children].filter(el => el.tagName === 'SPAN' && !el.hasAttribute('hidden'))
      expect(directSpans).toEqual([header])
      expect(header.children).toHaveLength(0)
      view.unmount()
    }
  })

  it('re-roots in the same frame when the conversation folder or device changes, shows a calm skeleton while pending, and never opens a Host watch for another device', async () => {
    const sshLoc = { kind: 'ssh' as const, profileId: 'dev', hostLabel: 'dev-server' }
    const { view, script, folderStore } = mountBody(ROOT)
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(names(view.container)).toContain(`${ROOT}/README.md`)
    expect(script.watches.opened).toHaveLength(1)

    // Switch to a remote SSH folder whose connection/listing never settles yet:
    // in the same act(), the header shows the new folder + device, old rows disappear,
    // a calm skeleton renders, and ZERO Host watch is opened for the SSH path.
    act(() => {
      folderStore.set({
        location: sshLoc,
        path: '/mnt/data2/webapp',
        phase: 'pending',
        started: false,
      })
    })
    expect(view.container.querySelector('[data-files-state="tree"]')?.getAttribute('data-files-root')).toBe('/mnt/data2/webapp')
    expect(view.container.querySelector('[data-files-path]')?.textContent).toBe('webapp · dev-server')
    expect(names(view.container)).toEqual([])
    expect(view.container.querySelector('[data-files-row="loading"]')).not.toBeNull()
    expect(script.watches.opened.filter(w => w.path === '/mnt/data2/webapp')).toHaveLength(0)
  })

  it('shows kept rows at once with Refreshing, refreshes behind with fresh: true, and shows Offline last read time on refresh failure', async () => {
    const sshLoc = { kind: 'ssh' as const, profileId: 'dev', hostLabel: 'dev-server' }
    const fetchedAt = new Date(2026, 11, 30, 9, 15).getTime()
    const { view, script } = mountBody('/mnt/data2/webapp', undefined, {
      initialFolder: {
        location: sshLoc,
        path: '/mnt/data2/webapp',
        phase: 'ready',
        started: false,
      },
    })
    await act(() => script.waitForList(0))
    await act(() => script.settle({
      ok: true,
      value: {
        entries: [{ name: 'index.ts', type: 'file', size: 42 }],
        truncated: false,
        stale: true,
        fetchedAt,
      },
    }))
    // Kept rows appear immediately alongside a quiet "Refreshing" note while fresh: true runs behind.
    expect(names(view.container)).toEqual(['/mnt/data2/webapp/index.ts'])
    expect(view.container.querySelector('[data-files-row="refreshing"]')?.textContent).toBe(zh['status.refreshing'])
    expect(script.list).toHaveBeenLastCalledWith(
      SESSION,
      '/mnt/data2/webapp',
      expect.any(AbortSignal),
      { fresh: true },
    )

    // Background refresh fails (device offline): kept rows remain on screen and show "Offline, last read <time>".
    await act(() => script.settle({
      ok: false,
      error: new RemoteError('gateway/internal', 'raw ECONNREFUSED 10.0.0.8:22', {}),
    }))
    expect(names(view.container)).toEqual(['/mnt/data2/webapp/index.ts'])
    expect(view.container.querySelector('[data-files-row="refreshing"]')).toBeNull()
    const offlineText = view.container.querySelector('[data-files-row="offline"]')?.textContent ?? ''
    expect(offlineText).toContain('离线，上次读取于')
    expect(offlineText).not.toContain('ECONNREFUSED')
  })

  it('opens a folder destination from a folder click, navigates inside it, and returns to the tree', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const dir = view.container.querySelector(`[data-files-path="${ROOT}/src"] > button`)!
    act(() => { fireEvent.click(dir) })
    expect(view.container.querySelector(`[data-files-folder="${ROOT}/src"]`)).not.toBeNull()
    await act(() => script.watches.ready(`${ROOT}/src`))
    await act(() => script.settle({ ok: true, value: { entries: [
      { name: 'lib', type: 'directory' }, { name: 'a.ts', type: 'file', size: 3 }, { name: 'pipe', type: 'other' },
    ], truncated: false } }))
    const list = view.container.querySelector('[data-files-folder-list]')!
    expect([...list.querySelectorAll('[data-files-entry]')].map(li => li.getAttribute('data-files-path')))
      .toEqual([`${ROOT}/src/lib`, `${ROOT}/src/a.ts`])
    expect(view.container.textContent).toContain(zh['folder.items'].replace('{count}', '3'))
    fireEvent.click(list.querySelector(`[data-files-path="${ROOT}/src/a.ts"] button`)!)
    expect(view.container.querySelector('[data-files-folder]')).not.toBeNull()
    fireEvent.click(list.querySelector(`[data-files-path="${ROOT}/src/lib"] button`)!)
    expect(view.container.querySelector(`[data-files-folder="${ROOT}/src/lib"]`)).not.toBeNull()
    await act(() => script.watches.ready(`${ROOT}/src/lib`))
    expect(view.container.querySelector('[data-files-row="loading"]')).not.toBeNull()
    await act(() => script.settle({ ok: false, error: new RemoteError('workspace-file/not-found', 'gone', { path: ROOT }) }))
    expect(view.container.querySelector('[data-files-row="failed"]')).not.toBeNull()
    const crumbs = view.container.querySelector('nav')!
    fireEvent.click([...crumbs.querySelectorAll('button')].find(button => button.textContent === 'src')!)
    expect(view.container.querySelector(`[data-files-folder="${ROOT}/src"]`)).not.toBeNull()
    fireEvent.click([...crumbs.querySelectorAll('button')].find(button => button.textContent === zh['folder.back'])!)
    expect(view.container.querySelector('[data-files-folder]')).toBeNull()
    expect(names(view.container)).toContain(`${ROOT}/src`)
  })

  it('reads a failed folder again from its own page although the tree has it collapsed', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const row = view.container.querySelector(`[data-files-path="${ROOT}/src"]`)!
    act(() => { fireEvent.click(row.querySelector('[data-tree-toggle]')!) })
    await act(() => script.watches.ready(`${ROOT}/src`))
    await act(() => script.settle({ ok: false, error: new RemoteError('workspace-file/not-found', 'gone', { path: ROOT }) }))
    act(() => { fireEvent.click(row.querySelector('[data-tree-toggle]')!) })
    act(() => { fireEvent.click(view.container.querySelector(`[data-files-path="${ROOT}/src"] > button`)!) })
    expect(view.container.querySelector('[data-files-folder] [data-files-row="failed"]')).not.toBeNull()
    await act(async () => { fireEvent.click(view.getByRole('button', { name: zh.retry })) })
    expect(script.outstanding()).toContain(`${ROOT}/src`)
    while (script.outstanding().length > 0) {
      const [next] = script.outstanding()
      await act(() => script.settle({ ok: true, value: next === ROOT ? ROOT_LEVEL : { entries: [{ name: 'a.ts', type: 'file', size: 3 }], truncated: false } }))
    }
    expect(view.container.querySelector(`[data-files-folder] [data-files-path="${ROOT}/src/a.ts"]`)).not.toBeNull()
  })

  it('moves focus with arrows, expands with Right, collapses with Left, and jumps by typeahead', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const buttons = (): HTMLElement[] => [...view.container.querySelectorAll<HTMLElement>('[data-tree-row]')]
    buttons()[0]!.focus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(buttons()[1])
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement).toBe(buttons().at(-1))
    fireEvent.keyDown(document.activeElement!, { key: 'r' })
    expect(buttons()[buttons().indexOf(document.activeElement as HTMLElement)]!.textContent).toContain('README.md')
    buttons()[0]!.focus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(buttons()[0]!.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(buttons()[0]!.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown', ctrlKey: true })
    expect(document.activeElement).toBe(buttons()[0])
    fireEvent.keyDown(document.body, { key: 'ArrowDown' })
  })

  it('reopening a directory shows its cache and replaces it after the new subscription is ready', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const dir = view.container.querySelector(`[data-files-path="${ROOT}/src"] > button`)!
    act(() => { fireEvent.click(dir.querySelector('[data-tree-toggle]')!) })
    expect(script.list).toHaveBeenCalledTimes(1)
    const childStream = await act(() => script.watches.ready(`${ROOT}/src`))
    expect(script.list).toHaveBeenLastCalledWith(SESSION, `${ROOT}/src`, expect.any(AbortSignal))
    expect(dir.getAttribute('aria-expanded')).toBe('true')
    await act(() => script.settle({ ok: true, value: { entries: [{ name: 'a.ts', type: 'file' }], truncated: false } }))
    expect(names(view.container)).toContain(`${ROOT}/src/a.ts`)
    act(() => { fireEvent.click(dir.querySelector('[data-tree-toggle]')!) })
    expect(childStream.signal.aborted).toBe(true)
    await childStream.released.promise
    expect(dir.getAttribute('aria-expanded')).toBe('false')
    expect(names(view.container)).not.toContain(`${ROOT}/src/a.ts`)
    act(() => { fireEvent.click(dir.querySelector('[data-tree-toggle]')!) })
    expect(names(view.container)).toContain(`${ROOT}/src/a.ts`)
    expect(script.list).toHaveBeenCalledTimes(2)
    await act(() => script.watches.ready(`${ROOT}/src`, 1))
    expect(script.list).toHaveBeenCalledTimes(3)
    expect(names(view.container)).toContain(`${ROOT}/src/a.ts`)
    await act(() => script.settle({ ok: true, value: { entries: [{ name: 'b.ts', type: 'file' }], truncated: false } }))
    expect(names(view.container)).toContain(`${ROOT}/src/b.ts`)
    expect(names(view.container)).not.toContain(`${ROOT}/src/a.ts`)
  })

  it('a file click opens its session-scoped file: address through the owner; an other entry offers no button', async () => {
    const { view, script, tabActions } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    fireEvent.click(view.container.querySelector(`[data-files-path="${ROOT}/README.md"] > button`)!)
    // Every row sits under the tree's root, so the address is the path relative to it.
    expect(tabActions.openResource).toHaveBeenCalledWith(fileAddressFor(SESSION, ROOT, `${ROOT}/README.md`))
    expect(tabActions.openResource).toHaveBeenCalledWith('orsus-resource://file/session/s-test/README.md')
    const other = view.container.querySelector(`[data-files-path="${ROOT}/pipe"]`)!
    expect(other.querySelector('button')).toBeNull()
    expect(other.querySelector('[aria-disabled="true"]')?.getAttribute('title')).toBe(zh['entry.other'])
  })

  it('marks a cut listing and an empty one', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: { entries: [{ name: 'd', type: 'directory' }], truncated: true } }))
    expect(view.container.querySelector('[data-files-row="truncated"]')?.textContent).toBe(zh.truncated)
    act(() => { fireEvent.click(view.container.querySelector(`[data-files-path="${ROOT}/d"] > button`)!) })
    await act(() => script.watches.ready(`${ROOT}/d`))
    await act(() => script.settle({ ok: true, value: { entries: [], truncated: false } }))
    expect(view.container.querySelector('[data-files-row="empty"]')?.textContent).toContain(zh.empty)
  })

  it('shows a failed level under its directory with the failure code', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({
      ok: false,
      error: new RemoteError('workspace-file/not-found', 'gone', { path: ROOT }),
    }))
    const failed = view.container.querySelector('[data-files-row="failed"]')
    expect(failed?.getAttribute('data-files-code')).toBe('workspace-file/not-found')
    expect(failed?.textContent).toBe(`${zh.failedTitle}${zh['error.notFound']}${zh.retry}`)
  })

  it('reads the root again from the failed state', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: false, error: new RemoteError('workspace-file/not-found', 'gone', { path: ROOT }) }))
    await act(async () => { fireEvent.click(view.getByRole('button', { name: zh.retry })) })
    expect(script.list).toHaveBeenCalledTimes(2)
  })

  it('shows a refresh failure beside the existing directory rows and clears it on retry', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const rows = names(view.container)
    const reload = view.getByRole('button', { name: zh.reload })
    act(() => { fireEvent.click(reload) })
    await act(() => script.settle({
      ok: false, error: new RemoteError('workspace-file/not-found', 'gone', { path: ROOT }),
    }))
    expect(view.container.querySelector('[data-files-row="failed"]')?.textContent).toContain(zh['error.notFound'])
    expect(view.container.querySelector('[data-files-row="failed"]')?.textContent).toContain(zh.retry)
    expect(names(view.container)).toEqual(rows)
    act(() => { fireEvent.click(reload) })
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(view.container.querySelector('[data-files-row="failed"]')).toBeNull()
    expect(names(view.container)).toEqual(rows)
  })

  it.each(['button', 'shortcut'])('%s refreshes expanded nodes without clearing cached rows or the scroll position', async (source) => {
    const { view, script, instance, tabActions } = mountBody()
    const child = `${ROOT}/src`
    const collapsed = `${ROOT}/docs`
    const rootStream = await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    act(() => { fireEvent.click(view.container.querySelector(`[data-files-path="${child}"] > button`)!) })
    await act(() => script.watches.ready(child))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    act(() => { instance.actions.loaded(TAB, collapsed, ROOT_LEVEL) })
    const cached = instance.getSnapshot().byTab[TAB]!
    const childRow = view.container.querySelector(`[data-files-path="${child}"]`)
    const body = view.container.querySelector('[data-files-body]')!
    fireEvent.scroll(body, { target: { scrollTop: 120 } })

    act(() => {
      if (source === 'button') fireEvent.click(view.container.querySelector('[data-files-reload]')!)
      else tabActions.bindCommands.mock.calls.at(-1)![0].refresh!()
    })
    expect(script.list.mock.calls.slice(2).map(call => call[1])).toEqual([ROOT])
    expect(script.list).toHaveBeenLastCalledWith(SESSION, ROOT, rootStream.signal)
    expect(instance.getSnapshot().byTab[TAB]!.levels).toEqual(cached.levels)
    expect(view.container.querySelector('[data-files-row="loading"]')).toBeNull()
    await act(async () => {
      await script.settle({ ok: true, value: ROOT_LEVEL })
      await script.waitForList(3)
    })
    expect(script.list.mock.calls.slice(2).map(call => call[1])).toEqual([ROOT, child])
    expect(instance.getSnapshot().byTab[TAB]!.levels).toEqual(cached.levels)
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(view.container.querySelector(`[data-files-path="${child}"]`)).toBe(childRow)
    expect(body.scrollTop).toBe(120)
    expect(instance.getSnapshot().byTab[TAB]!.expanded).toEqual([ROOT, child])
    expect(script.watches.opened.map(stream => stream.path)).toEqual([ROOT, child])
    expect(view.container.querySelector('[data-files-reload]')?.getAttribute('aria-label')).toBe(zh.reload)
  })

  it('keeps the automatic control hidden and enabled by default, with manual reload independent of its setting', async () => {
    const { view, script, instance } = mountBody()
    const stream = await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const automatic = view.container.querySelector('[data-files-auto-refresh]')!
    expect(automatic.closest('span[hidden]')).not.toBeNull()
    expect(automatic.getAttribute('aria-pressed')).toBe('true')
    expect(view.queryByRole('button', { name: zh.autoRefresh })).toBeNull()
    expect(view.getByRole('button', { name: zh.reload })).toBeDefined()
    act(() => { fireEvent.click(automatic) })
    expect(automatic.getAttribute('aria-pressed')).toBe('false')
    await act(() => stream.deliver('change'))
    expect(script.list).toHaveBeenCalledTimes(1)
    act(() => { fireEvent.click(view.getByRole('button', { name: zh.reload })) })
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    expect(script.list).toHaveBeenCalledTimes(2)
    expect(instance.getSnapshot().byTab[TAB]!.autoRefresh).toBe(false)
    expect(automatic.getAttribute('aria-pressed')).toBe('false')
  })

  it('captures the body scroll offset on unmount and restores it when a tab switch remounts the tree', async () => {
    const { view, script, instance, remount } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const body = view.container.querySelector('[data-files-body]')!
    fireEvent.scroll(body, { target: { scrollTop: 120 } })
    // Scrolling writes nothing yet: the store hears the offset once, on unmount.
    expect(instance.getSnapshot().byTab[TAB]!.scrollTop).toBe(0)
    view.unmount()
    expect(instance.getSnapshot().byTab[TAB]!.scrollTop).toBe(120)
    const back = remount()
    expect(back.container.querySelector('[data-files-body]')!.scrollTop).toBe(120)
  })

  it('a scroll before the owner aborts is not written to a forgotten bucket', async () => {
    const { view, script, controller, instance } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    fireEvent.scroll(view.container.querySelector('[data-files-body]')!, { target: { scrollTop: 80 } })
    act(() => { controller.abort() })
    view.unmount()
    expect(instance.getSnapshot().byTab[TAB]).toBeUndefined()
  })

  it('an aborted record is forgotten and not seeded again while the body is still mounted', async () => {
    const { view, script, controller, instance } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    act(() => { controller.abort() })
    expect(instance.getSnapshot().byTab[TAB]).toBeUndefined()
    expect(view.container.querySelector('[data-files-state="tree"]')).toBeNull()
    expect(script.list).toHaveBeenCalledTimes(1)
  })
})

describe('filtering the listed files', () => {
  it('matches files of every listed folder by their path under the root, and says when none match', async () => {
    const { view, script, tabActions } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    act(() => { fireEvent.click(view.container.querySelector(`[data-files-path="${ROOT}/src"] [data-tree-toggle]`)!) })
    await act(() => script.watches.ready(`${ROOT}/src`))
    await act(() => script.settle({ ok: true, value: { entries: [
      { name: 'Readme.ts', type: 'file', size: 0 }, { name: 'deps', type: 'directory' },
    ], truncated: false } }))
    act(() => { fireEvent.click(view.container.querySelector(`[data-files-path="${ROOT}/src/deps"] [data-tree-toggle]`)!) })
    // A folder whose listing has not arrived contributes no matches.
    await act(() => script.watches.ready(`${ROOT}/src/deps`))
    const filter = view.getByRole('searchbox', { name: zh.filterLabel })
    fireEvent.change(filter, { target: { value: ' README ' } })
    const rows = () => [...view.container.querySelectorAll('[data-files-body] li button')]
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining('README.md'), expect.stringContaining('src/Readme.ts'),
    ])
    expect(rows()[1]!.textContent).toContain(displaySize(0))
    fireEvent.click(rows()[1]!)
    expect(tabActions.openResource).toHaveBeenCalledWith(fileAddressFor(SESSION, ROOT, `${ROOT}/src/Readme.ts`))
    fireEvent.change(filter, { target: { value: 'zebra' } })
    expect(view.getByRole('heading', { name: zh.noMatches })).not.toBeNull()
    act(() => { fireEvent.click(view.getByRole('button', { name: zh.clearFilter })) })
    await act(() => script.settle({ ok: true, value: { entries: [], truncated: false } }))
    expect(view.container.querySelector('[data-files-row="empty"]')?.textContent).toContain(zh.empty)
  })
})

describe('the folder destination', () => {
  it.each([['/', '/'], ['/work/app/', 'app']])('names the root %s in its breadcrumbs', async (root, name) => {
    const { view, script } = mountBody(root)
    await act(() => script.watches.ready(root))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    act(() => { fireEvent.click(view.container.querySelector('[data-files-entry] button[data-tree-row]')!) })
    const crumbs = view.container.querySelector('nav')!
    expect(crumbs.querySelectorAll('button')[1]!.textContent).toBe(name)
    act(() => { fireEvent.click(crumbs.querySelectorAll('button')[1]!) })
    expect(view.container.querySelector(`[data-files-folder="${root}"]`)).not.toBeNull()
    expect(view.container.querySelector('[aria-current="page"]')?.textContent).toBe(name)
  })

  it('lists a folder that was expanded but not listed yet when it is opened', async () => {
    const { view, script } = mountBody()
    await act(() => script.watches.ready(ROOT))
    await act(() => script.settle({ ok: true, value: ROOT_LEVEL }))
    const row = view.container.querySelector(`[data-files-path="${ROOT}/src"] > button`)!
    act(() => { fireEvent.click(row.querySelector('[data-tree-toggle]')!) })
    expect(script.list).toHaveBeenCalledTimes(1)
    await act(async () => { fireEvent.click(row) })
    expect(script.list).toHaveBeenLastCalledWith(SESSION, `${ROOT}/src`, expect.any(AbortSignal))
  })
})

describe('orderEntries', () => {
  it('puts directories first and orders each group by name, numbers included', () => {
    const ordered = orderEntries([
      { name: 'file10.txt', type: 'file' },
      { name: 'zeta', type: 'directory' },
      { name: 'file2.txt', type: 'file' },
      { name: '.env', type: 'file' },
      { name: 'Alpha', type: 'directory' },
      { name: 'sock', type: 'other' },
    ])
    expect(ordered.map(entry => entry.name)).toEqual(['Alpha', 'zeta', '.env', 'file2.txt', 'file10.txt', 'sock'])
  })

  it('leaves the endpoint\'s array untouched', () => {
    const entries = [{ name: 'b', type: 'file' as const }, { name: 'a', type: 'file' as const }]
    orderEntries(entries)
    expect(entries.map(entry => entry.name)).toEqual(['b', 'a'])
  })
})

describe('failureLine', () => {
  const t = makeTranslate(zh)

  it('names each directory failure', () => {
    expect(failureLine(t, new RemoteError('workspace-file/not-found', 'x', { path: 'p' }))).toBe(zh['error.notFound'])
    expect(failureLine(t, new RemoteError('workspace-file/outside-workspace', 'x', { path: 'p' })))
      .toBe(zh['error.outsideWorkspace'])
    expect(failureLine(t, new RemoteError('workspace-file/not-directory', 'x', { path: 'p', kind: 'file' })))
      .toBe(zh['error.notDirectory'])
  })

  it('maps unclassified failures to one plain localized sentence without exposing raw messages', () => {
    const failure = { code: 'remote/transport', message: 'socket closed ECONNRESET /internal' } as object as RemoteFailure
    expect(failureLine(t, failure)).toBe(zh['error.unavailable'])
    expect(failureLine(t, failure)).not.toContain('socket closed')
  })
})
