// @vitest-environment jsdom
/** Client tests for the environment-aware Files tab, the Terminal context line, and their fetch helpers. */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { SidebarRightTabInfo, TabId } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { WorkspaceDirectoryListing } from '@moonweaveai/orsus-api-workspace-files/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  en,
  EnvironmentContext,
  fetchEnvironment,
  fetchEnvironmentList,
  fetchEnvironmentRead,
  WorkspaceFilesTab,
  type EnvironmentContextProps,
  type WorkbenchFetch,
  type WorkspaceFileContent,
  type WorkspaceFilesTabProps,
} from '../src/client/index.ts'
import type { WorkbenchEnvironment } from '../src/types.ts'

afterEach(() => { cleanup() })

const SESSION = 's1' as SessionId

const ENGLISH = new Map<string, string>(Object.entries(en))

function translate(key: string, vars?: Readonly<Record<string, unknown>>): string {
  let text = ENGLISH.get(key) ?? key
  for (const [name, value] of Object.entries(vars ?? {})) text = text.replace(`{${name}}`, String(value))
  return text
}

function tabInfo(visible = true): SidebarRightTabInfo {
  return {
    sidebar: { expanded: true },
    panel: { id: 'pane-1' as never },
    tab: {
      id: 'tab-1' as TabId,
      kind: 'files',
      contentId: 'sidebar://files',
      title: 'Files',
      visible,
      detached: false,
      navigation: { address: 'sidebar://files', params: undefined, revision: 0 },
      signal: new AbortController().signal,
      actions: { bindCommands: () => () => undefined, openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() },
    },
  }
}

const environment: WorkbenchEnvironment = {
  environmentId: 'env-1',
  provider: 'docker',
  os: 'linux',
  workspacePath: '/workspace',
  terminal: 'environment',
  capabilities: { write: true, mkdir: false, delete: false },
}

type Reply = { readonly status?: number; readonly body: unknown } | Error

function json(reply: Reply): Response {
  if (reply instanceof Error) throw reply
  return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 })
}

function bodyOf(init: unknown): string {
  return typeof init === 'object' && init !== null && 'body' in init && typeof init.body === 'string' ? init.body : ''
}

/** Concatenated request bodies the fake carrier has received. */
function sentBody(fetcher: ReturnType<typeof vi.fn>): string {
  return fetcher.mock.calls.map((call: readonly unknown[]) => (bodyOf(call[1]))).join('\n')
}

function router(routes: Record<string, () => Reply>): WorkbenchFetch & ReturnType<typeof vi.fn> {
  return vi.fn(async (input: string) => {
    const route = Object.keys(routes).find(prefix => input.startsWith(prefix))
    if (route === undefined) throw new Error(`unexpected request ${input}`)
    return json(routes[route]!())
  })
}

const hostListing: WorkspaceDirectoryListing = { path: '', entries: [{ name: 'host.txt', type: 'file' }], truncated: false }

function filesProps(fetcher: WorkbenchFetch, extra: Partial<WorkspaceFilesTabProps> = {}): WorkspaceFilesTabProps {
  const props: Partial<WorkspaceFilesTabProps> = {
    sessionId: SESSION,
    useTabInfo: () => tabInfo(),
    listDirectory: vi.fn(async () => hostListing),
    readFileText: vi.fn(async (): Promise<WorkspaceFileContent> => ({ complete: true, text: 'host text' })),
    openPreview: vi.fn(),
    drafts: createDraftStore(),
    views: new WeakMap(),
    fetcher,
    t: translate,
    ...extra,
  }
  return props as WorkspaceFilesTabProps
}

import { createDraftStore } from '../src/client/drafts.ts'

/** Open the tree's context menu from one of its rows, or from the tree itself, and return an action in it. */
function treeAction(view: ReturnType<typeof render>, label: string, row?: string): HTMLElement {
  const target = row === undefined
    ? view.container.querySelector('input[type="search"]')!.parentElement!
    : view.container.querySelector(`[data-tree-path="${row}"]`)!
  fireEvent.contextMenu(target)
  return view.getByRole('menuitem', { name: label })
}

describe('environment fetch helpers', () => {
  it('request the three routes with the session and path', async () => {
    const fetcher = router({
      'api/workbench.environment.list': () => ({ body: { ok: true, entries: [] } }),
      'api/workbench.environment.read': () => ({ body: { ok: true, text: 'x' } }),
      'api/workbench.environment': () => ({ body: { ok: true, environment: null } }),
    })
    expect(await fetchEnvironment('s1', undefined, fetcher)).toEqual({ ok: true, environment: null })
    expect(await fetchEnvironmentList('s1', 'src', new AbortController().signal, fetcher)).toEqual({ ok: true, entries: [] })
    expect(await fetchEnvironmentRead('s1', 'a.txt', undefined, fetcher)).toEqual({ ok: true, text: 'x' })
    const calls = fetcher.mock.calls.map(call => String(call[0]))
    expect(calls).toEqual([
      'api/workbench.environment?sessionId=s1',
      'api/workbench.environment.list?sessionId=s1&path=src',
      'api/workbench.environment.read?sessionId=s1&path=a.txt',
    ])
  })

  it('default to the browser fetch', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ body: { ok: true, environment: null } }))
    await fetchEnvironment('s1')
    await fetchEnvironmentList('s1', '.')
    await fetchEnvironmentRead('s1', 'a.txt')
    expect(spy).toHaveBeenCalledTimes(3)
    spy.mockRestore()
  })
})

describe('WorkspaceFilesTab in the Host world', () => {
  it('lists through the injected service and keeps folder and delete controls', async () => {
    const fetcher = router({ 'api/workbench.environment': () => ({ body: { ok: true, environment: null } }) })
    const props = filesProps(fetcher)
    const view = render(<WorkspaceFilesTab {...props} />)
    await waitFor(() => { expect(view.getByText('host.txt')).toBeTruthy() })
    expect(props.listDirectory).toHaveBeenCalled()
    expect(view.container.querySelector('[data-workbench-files-root]')?.getAttribute('data-workbench-files-root')).toBe('host')
    expect(treeAction(view, en['files.newFolder'])).toBeTruthy()
    fireEvent.click(view.getByText('host.txt'))
    await waitFor(() => { expect((view.container.querySelector('[data-workbench-file-editor]') as HTMLTextAreaElement).value).toBe('host text') })
    expect(view.getByLabelText(en['files.delete'])).toBeTruthy()
  })

  it('previews a file that is not text in its own tab and keeps the open editor', async () => {
    const fetcher = router({ 'api/workbench.environment': () => ({ body: { ok: true, environment: null } }) })
    const props = filesProps(fetcher, {
      listDirectory: vi.fn(async (): Promise<WorkspaceDirectoryListing> => ({
        path: '', entries: [{ name: 'host.txt', type: 'file' }, { name: 'book.xlsx', type: 'file' }], truncated: false,
      })),
      readFileText: vi.fn(async (_session, path): Promise<WorkspaceFileContent | undefined> =>
        path === 'book.xlsx' ? undefined : { complete: true, text: 'host text' }),
    })
    const view = render(<WorkspaceFilesTab {...props} />)
    const editor = () => view.container.querySelector<HTMLTextAreaElement>('[data-workbench-file-editor]')
    await waitFor(() => { expect(view.getByText('book.xlsx')).toBeTruthy() })
    fireEvent.click(view.getByText('book.xlsx'))
    await waitFor(() => { expect(props.openPreview).toHaveBeenCalledWith(SESSION, 'book.xlsx') })
    expect(editor()).toBeNull()
    fireEvent.click(view.getByText('host.txt'))
    await waitFor(() => { expect(editor()?.value).toBe('host text') })
    fireEvent.click(view.getByText('book.xlsx'))
    await waitFor(() => { expect(props.openPreview).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(editor()?.value).toBe('host text') })
    expect(view.queryByRole('alert')).toBeNull()
  })

  it('creates folders and deletes files through the Host route', async () => {
    const fetcher = router({
      'api/workbench.environment': () => ({ body: { ok: true, environment: null } }),
      'api/workbench.file': () => ({ body: { ok: true, path: 'host.txt' } }),
    })
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => { expect(view.getByText('host.txt')).toBeTruthy() })
    fireEvent.click(treeAction(view, en['files.newFolder']))
    fireEvent.change(view.getByPlaceholderText(en['files.createPlaceholderFolder']), { target: { value: 'docs' } })
    fireEvent.click(view.getByText(en['files.createConfirm']))
    await waitFor(() => { expect(sentBody(fetcher).includes('"mkdir"')).toBe(true) })
    fireEvent.click(view.getByText('host.txt'))
    await waitFor(() => { expect(view.getByLabelText(en['files.delete'])).toBeTruthy() })
    fireEvent.click(view.getByLabelText(en['files.delete']))
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('host.txt is removed from the workspace')
    expect(sentBody(fetcher).includes('"delete"')).toBe(false)
    const confirm = [...document.querySelectorAll('[role="dialog"] button')].find(button => button.textContent === en['files.delete'])
    fireEvent.click(confirm!)
    await waitFor(() => { expect(sentBody(fetcher).includes('"delete"')).toBe(true) })
  })

  it('keeps unsaved edits across closing the file and the tab until they are discarded', async () => {
    window.localStorage.clear()
    const fetcher = router({ 'api/workbench.environment': () => ({ body: { ok: true, environment: null } }) })
    const drafts = createDraftStore()
    const open = async (): Promise<ReturnType<typeof render>> => {
      const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} drafts={drafts} />)
      await waitFor(() => { expect(view.getByText('host.txt')).toBeTruthy() })
      fireEvent.click(view.getByText('host.txt'))
      await waitFor(() => { expect(view.container.querySelector('[data-workbench-file-editor]')).not.toBeNull() })
      return view
    }
    const editor = (view: ReturnType<typeof render>): HTMLTextAreaElement =>
      view.container.querySelector('[data-workbench-file-editor]') as HTMLTextAreaElement

    let view = await open()
    fireEvent.change(editor(view), { target: { value: 'draft' } })
    fireEvent.click(treeAction(view, en['files.refresh']))
    await waitFor(() => { expect(editor(view).value).toBe('draft') })
    fireEvent.click(view.getByLabelText(en['files.close']))
    fireEvent.click(view.getByText('host.txt'))
    await waitFor(() => { expect(editor(view).value).toBe('draft') })

    // Closing the tab, the pane or the Session unmounts the component.
    view.unmount()
    view = await open()
    expect(editor(view).value).toBe('draft')

    fireEvent.click(view.getByLabelText(en['files.revert']))
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('host.txt have not been saved')
    fireEvent.click(view.getByText(en['files.leaveConfirm']))
    expect(editor(view).value).toBe('host text')
    view.unmount()
    view = await open()
    expect(editor(view).value).toBe('host text')
  })

  it('lists nothing while the environment lookup is pending', () => {
    const fetcher: WorkbenchFetch = () => new Promise<Response>(() => undefined)
    const props = filesProps(fetcher)
    const view = render(<WorkspaceFilesTab {...props} />)
    expect(props.listDirectory).not.toHaveBeenCalled()
    expect(view.getByRole('status', { name: en['files.loading'] })).toBeTruthy()
  })
})

describe('WorkspaceFilesTab tree', () => {
  const root: WorkspaceDirectoryListing = {
    path: '',
    entries: [{ name: '.git', type: 'directory' }, { name: 'api', type: 'directory' }, { name: 'auth', type: 'directory' }],
    truncated: false,
  }
  const auth: WorkspaceDirectoryListing = {
    path: 'auth',
    entries: [{ name: 'client.ts', type: 'file' }, { name: 'client.test.ts', type: 'file' }],
    truncated: false,
  }
  const status = {
    ok: true, isRepo: true, branch: 'main', upstream: null, ahead: 0, behind: 0,
    staged: [{ path: 'auth/client.test.ts', status: 'A', added: 3, deleted: 0 }],
    unstaged: [{ path: 'auth/client.ts', status: 'M', added: 2, deleted: 1 }],
    untracked: [],
  }

  function mount() {
    const fetcher = router({
      'api/workbench.environment': () => ({ body: { ok: true, environment: null } }),
      'api/workbench.git.status': () => ({ body: status }),
      'api/workbench.file': () => ({ body: { ok: true, path: 'auth/new.ts' } }),
    })
    const listDirectory = vi.fn(async (_session: SessionId, path: string) => path === 'auth' ? auth : path === 'api' ? { ...auth, path: 'api', entries: [] } : root)
    return { fetcher, view: render(<WorkspaceFilesTab {...filesProps(fetcher, { listDirectory })} />) }
  }

  it('hides .git, opens the first folder with changes and marks changed files', async () => {
    const { view } = mount()
    await waitFor(() => { expect(view.getByRole('button', { name: /client\.ts/ })).toBeTruthy() })
    expect(view.queryByText('.git')).toBeNull()
    expect(view.getByRole('button', { name: 'auth' }).getAttribute('aria-expanded')).toBe('true')
    expect(view.getByRole('button', { name: 'api' }).getAttribute('aria-expanded')).toBe('false')
    const mark = (path: string): string | null | undefined =>
      view.container.querySelector(`[data-tree-path="${path}"] [data-mark]`)?.textContent
    await waitFor(() => { expect(mark('auth/client.ts')).toBe('M') })
    expect(mark('auth/client.test.ts')).toBe('A')
  })

  it('opens the actions with the menu keys and creates inside the row\'s folder', async () => {
    const { view, fetcher } = mount()
    await waitFor(() => { expect(view.getByRole('button', { name: 'auth' })).toBeTruthy() })
    fireEvent.keyDown(view.getByRole('button', { name: 'auth' }), { key: 'F10', shiftKey: true })
    fireEvent.click(view.getByRole('menuitem', { name: en['files.newFile'] }))
    const field = view.getByPlaceholderText(en['files.createPlaceholderFile']) as HTMLInputElement
    expect(field.value).toBe('auth/')
    fireEvent.change(field, { target: { value: 'auth/new.ts' } })
    fireEvent.click(view.getByText(en['files.createConfirm']))
    await waitFor(() => { expect(sentBody(fetcher).includes('"auth/new.ts"')).toBe(true) })
  })
})

describe('WorkspaceFilesTab in a bound environment', () => {
  function bound(overrides: Record<string, () => Reply> = {}): WorkbenchFetch & ReturnType<typeof vi.fn> {
    return router({
      'api/workbench.environment.list?sessionId=s1&path=src': () => ({ body: { ok: true, entries: [] } }),
      'api/workbench.environment.list': () => ({ body: { ok: true, entries: [{ name: 'notes.md', type: 'file' }, { name: 'src', type: 'directory' }] } }),
      'api/workbench.environment.read': () => ({ body: { ok: true, text: 'env text' } }),
      'api/workbench.file': () => ({ body: { ok: true, path: 'notes.md' } }),
      'api/workbench.environment': () => ({ body: { ok: true, environment } }),
      ...overrides,
    })
  }

  it('lists and reads the environment workspace, names it, and hides unsupported controls', async () => {
    const fetcher = bound()
    const props = filesProps(fetcher)
    const view = render(<WorkspaceFilesTab {...props} />)
    await waitFor(() => { expect(view.getByText('notes.md')).toBeTruthy() })
    expect(props.listDirectory).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-workbench-files-root]')?.textContent?.trim()).toBe('docker environment · /workspace')
    fireEvent.contextMenu(view.getByText('notes.md'))
    expect(view.getByRole('menuitem', { name: en['files.newFile'] })).toBeTruthy()
    expect(view.queryByRole('menuitem', { name: en['files.newFolder'] })).toBeNull()
    fireEvent.click(view.getByText('notes.md'))
    await waitFor(() => { expect((view.container.querySelector('[data-workbench-file-editor]') as HTMLTextAreaElement).value).toBe('env text') })
    expect(props.readFileText).not.toHaveBeenCalled()
    expect(view.queryByLabelText(en['files.delete'])).toBeNull()
    const editor = view.container.querySelector('[data-workbench-file-editor]') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'changed' } })
    await act(async () => { fireEvent.click(view.container.querySelector('[data-workbench-file-save]')!) })
    await waitFor(() => { expect(view.getByText(en['files.saved'])).toBeTruthy() })
    expect(fetcher.mock.calls.some(call => call[0] === 'api/workbench.file')).toBe(true)
  })

  it('opens the first folder of the environment workspace', async () => {
    const fetcher = bound()
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => { expect(view.getByText('src')).toBeTruthy() })
    await waitFor(() => { expect(fetcher.mock.calls.some(call => String(call[0]).includes('path=src'))).toBe(true) })
  })

  it('fails closed with the lookup refusal instead of listing Host files', async () => {
    const fetcher = router({ 'api/workbench.environment': () => ({ status: 503, body: { ok: false, error: 'the Session environment is not running', code: 'environment-not-running' } }) })
    const props = filesProps(fetcher)
    const view = render(<WorkspaceFilesTab {...props} />)
    await waitFor(() => { expect(view.getByRole('alert').textContent).toContain(en['files.error.environmentNotRunning']) })
    expect(props.listDirectory).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-workbench-files-root]')).toBeNull()
  })

  it('uses the localized message when the lookup fails without text', async () => {
    const fetcher: WorkbenchFetch = () => Promise.reject(new Error(''))
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => { expect(view.getByRole('alert').textContent).toContain(en['files.error.environment']) })
    const nonError: WorkbenchFetch = () => Promise.reject(new Error('offline'))
    const second = render(<WorkspaceFilesTab {...filesProps(nonError)} />)
    await waitFor(() => { expect(second.getAllByRole('alert').length).toBeGreaterThan(0) })
  })

  it('shows a listing refusal from the environment without raw transport text', async () => {
    const fetcher = bound({ 'api/workbench.environment.list': () => ({ status: 502, body: { ok: false, error: 'the environment did not answer' } }) })
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).toContain(en['files.error.list'])
      expect(view.getByRole('alert').textContent).not.toContain('the environment did not answer')
    })
  })

  it('shows a read refusal from the environment without raw transport text', async () => {
    const fetcher = bound({ 'api/workbench.environment.read': () => ({ status: 404, body: { ok: false, error: 'path not found' } }) })
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => { expect(view.getByText('notes.md')).toBeTruthy() })
    fireEvent.click(view.getByText('notes.md'))
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).toBe(en['files.error.read'])
      expect(view.getByRole('alert').textContent).not.toContain('path not found')
    })
  })

  it('drops entries of the old world when a refresh finds the Session rebound', async () => {
    let world: 'env' | 'host' = 'env'
    const fetcher = router({
      'api/workbench.environment.list': () => ({ body: { ok: true, entries: [{ name: 'notes.md', type: 'file' }] } }),
      'api/workbench.environment': () => ({ body: { ok: true, environment: world === 'env' ? environment : null } }),
    })
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => { expect(view.getByText('notes.md')).toBeTruthy() })
    world = 'host'
    fireEvent.click(treeAction(view, en['files.refresh']))
    await waitFor(() => { expect(view.getByText('host.txt')).toBeTruthy() })
    expect(view.queryByText('notes.md')).toBeNull()
  })

  it('reloads the tree from the page refresh command', async () => {
    let refresh: (() => void) | undefined
    const info = tabInfo()
    const actions = { ...info.tab.actions, bindCommands: (commands: { refresh?: () => void }) => {
      refresh = commands.refresh
      return () => undefined
    } }
    const listDirectory = vi.fn(async () => hostListing)
    const fetcher = router({ 'api/workbench.environment': () => ({ body: { ok: true, environment: null } }) })
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher, { listDirectory,
      useTabInfo: () => ({ ...info, tab: { ...info.tab, actions } }) })} />)
    await waitFor(() => { expect(view.getByText('host.txt')).toBeTruthy() })
    const before = listDirectory.mock.calls.length
    act(() => { refresh!() })
    await waitFor(() => { expect(listDirectory.mock.calls.length).toBeGreaterThan(before) })
  })
})

describe('useSessionEnvironment', () => {
  it('ignores answers that arrive after the tab went away', async () => {
    const answers: Array<(response: Response) => void> = []
    const failures: Array<(error: Error) => void> = []
    const fetcher: WorkbenchFetch = () => new Promise<Response>((resolve, reject) => { answers.push(resolve); failures.push(reject) })
    const props: Partial<EnvironmentContextProps> = { sessionId: SESSION, useTabInfo: () => tabInfo(), fetcher, t: translate }
    const first = render(<EnvironmentContext {...(props as EnvironmentContextProps)} />)
    const second = render(<EnvironmentContext {...(props as EnvironmentContextProps)} />)
    first.unmount()
    second.unmount()
    await act(async () => {
      answers[0]!(json({ body: { ok: true, environment } }))
      failures[1]!(new Error('late'))
    })
    expect(first.container.textContent).toBe('')
  })
})

describe('EnvironmentContext', () => {
  function contextProps(fetcher: WorkbenchFetch, visible = true): EnvironmentContextProps {
    const props: Partial<EnvironmentContextProps> = { sessionId: SESSION, useTabInfo: () => tabInfo(visible), fetcher, t: translate }
    return props as EnvironmentContextProps
  }

  it('says where the terminal runs when the environment provides it', async () => {
    const fetcher = router({ 'api/workbench.environment': () => ({ body: { ok: true, environment } }) })
    const view = render(<EnvironmentContext {...contextProps(fetcher)} />)
    await waitFor(() => { expect(view.container.querySelector('[data-workbench-environment="inside"]')?.textContent).toBe('Runs in the docker environment · /workspace') })
  })

  it('warns when the terminal still runs on the Host', async () => {
    const fetcher = router({ 'api/workbench.environment': () => ({ body: { ok: true, environment: { ...environment, terminal: 'host' } } }) })
    const view = render(<EnvironmentContext {...contextProps(fetcher)} />)
    await waitFor(() => { expect(view.container.querySelector('[data-workbench-environment="outside"]')?.getAttribute('data-tone')).toBe('warning') })
  })

  it('draws nothing for the Host world and a warning when the environment cannot be reached', async () => {
    const hostWorld = render(<EnvironmentContext {...contextProps(router({ 'api/workbench.environment': () => ({ body: { ok: true, environment: null } }) }))} />)
    await waitFor(() => { expect(hostWorld.container.textContent).toBe('') })
    const down = render(<EnvironmentContext {...contextProps(router({ 'api/workbench.environment': () => ({ status: 503, body: { ok: false, error: 'down' } }) }))} />)
    await waitFor(() => { expect(down.container.querySelector('[data-workbench-environment="unreachable"]')).not.toBeNull() })
    const stopped = render(<EnvironmentContext {...contextProps(router({ 'api/workbench.environment': () => ({ status: 503, body: { ok: false, error: 'stopped', code: 'environment-not-running' } }) }))} />)
    await waitFor(() => { expect(stopped.container.querySelector('[data-workbench-environment="not-running"]')?.textContent).toBe(en['terminal.environment.notRunning']) })
  })
})
