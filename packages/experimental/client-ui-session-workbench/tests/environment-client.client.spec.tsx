// @vitest-environment jsdom
/** Client tests for the environment-aware Files tab, the Terminal context line, and their fetch helpers. */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { SidebarRightTabInfo, TabId } from '@moonweaveai/cantilune-client-ui-sidebar-right/client'
import type { WorkspaceDirectoryListing, WorkspaceFileText } from '@moonweaveai/cantilune-api-workspace-files/types'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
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
    sidebar: { expanded: true, fullscreen: false },
    panel: { id: 'pane-1' as never },
    tab: {
      id: 'tab-1' as TabId,
      kind: 'files',
      contentId: 'sidebar://files',
      title: 'Files',
      visible,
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
    readFileText: vi.fn(async (): Promise<WorkspaceFileText> => ({ text: 'host text' }) as WorkspaceFileText),
    fetcher,
    t: translate,
    ...extra,
  }
  return props as WorkspaceFilesTabProps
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
    expect(view.getByLabelText(en['files.newFolder'])).toBeTruthy()
    fireEvent.click(view.getByText('host.txt'))
    await waitFor(() => { expect((view.container.querySelector('[data-workbench-file-editor]') as HTMLTextAreaElement).value).toBe('host text') })
    expect(view.getByLabelText(en['files.delete'])).toBeTruthy()
  })

  it('creates folders and deletes files through the Host route', async () => {
    const fetcher = router({
      'api/workbench.environment': () => ({ body: { ok: true, environment: null } }),
      'api/workbench.file': () => ({ body: { ok: true, path: 'host.txt' } }),
    })
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => { expect(view.getByText('host.txt')).toBeTruthy() })
    fireEvent.click(view.getByLabelText(en['files.newFolder']))
    fireEvent.change(view.getByPlaceholderText(en['files.createPlaceholderFolder']), { target: { value: 'docs' } })
    fireEvent.click(view.getByText(en['files.createConfirm']))
    await waitFor(() => { expect(sentBody(fetcher).includes('"mkdir"')).toBe(true) })
    fireEvent.click(view.getByText('host.txt'))
    await waitFor(() => { expect(view.getByLabelText(en['files.delete'])).toBeTruthy() })
    fireEvent.click(view.getByLabelText(en['files.delete']))
    await waitFor(() => { expect(sentBody(fetcher).includes('"delete"')).toBe(true) })
  })

  it('lists nothing while the environment lookup is pending', () => {
    const fetcher: WorkbenchFetch = () => new Promise<Response>(() => undefined)
    const props = filesProps(fetcher)
    const view = render(<WorkspaceFilesTab {...props} />)
    expect(props.listDirectory).not.toHaveBeenCalled()
    expect(view.getByText(en['files.loading'])).toBeTruthy()
  })
})

describe('WorkspaceFilesTab in a bound environment', () => {
  function bound(overrides: Record<string, () => Reply> = {}): WorkbenchFetch & ReturnType<typeof vi.fn> {
    return router({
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
    expect(view.queryByLabelText(en['files.newFolder'])).toBeNull()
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

  it('opens a folder of the environment workspace', async () => {
    const fetcher = bound()
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => { expect(view.getByText('src')).toBeTruthy() })
    fireEvent.click(view.getByText('src'))
    await waitFor(() => { expect(fetcher.mock.calls.some(call => String(call[0]).includes('path=src'))).toBe(true) })
  })

  it('fails closed with the lookup refusal instead of listing Host files', async () => {
    const fetcher = router({ 'api/workbench.environment': () => ({ status: 503, body: { ok: false, error: 'the Session environment is not running', code: 'environment-not-running' } }) })
    const props = filesProps(fetcher)
    const view = render(<WorkspaceFilesTab {...props} />)
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe(en['files.error.environmentNotRunning']) })
    expect(props.listDirectory).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-workbench-files-root]')).toBeNull()
  })

  it('uses the localized message when the lookup fails without text', async () => {
    const fetcher: WorkbenchFetch = () => Promise.reject(new Error(''))
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe(en['files.error.environment']) })
    const nonError: WorkbenchFetch = () => Promise.reject(new Error('offline'))
    const second = render(<WorkspaceFilesTab {...filesProps(nonError)} />)
    await waitFor(() => { expect(second.getAllByRole('alert').length).toBeGreaterThan(0) })
  })

  it('shows a listing refusal from the environment', async () => {
    const fetcher = bound({ 'api/workbench.environment.list': () => ({ status: 502, body: { ok: false, error: 'the environment did not answer' } }) })
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe('the environment did not answer') })
  })

  it('shows a read refusal from the environment', async () => {
    const fetcher = bound({ 'api/workbench.environment.read': () => ({ status: 404, body: { ok: false, error: 'path not found' } }) })
    const view = render(<WorkspaceFilesTab {...filesProps(fetcher)} />)
    await waitFor(() => { expect(view.getByText('notes.md')).toBeTruthy() })
    fireEvent.click(view.getByText('notes.md'))
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe('path not found') })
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
    fireEvent.click(view.getByLabelText(en['files.refresh']))
    await waitFor(() => { expect(view.getByText('host.txt')).toBeTruthy() })
    expect(view.queryByText('notes.md')).toBeNull()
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
