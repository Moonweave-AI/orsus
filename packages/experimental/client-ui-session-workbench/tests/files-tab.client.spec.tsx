// @vitest-environment jsdom
/** Files tab: exact file text through a save, read-only partial files, and the view kept while unmounted. */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { WorkspaceDirectoryListing } from '@moonweaveai/orsus-api-workspace-files/types'
import type { SidebarRightTabInfo, TabId } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchFetch } from '../src/client/api.ts'
import { createDraftStore } from '../src/client/drafts.ts'
import { en, type WorkbenchLocaleKey } from '../src/client/locales.ts'
import { FileExistsError,
  EditDocumentAction,
  StaleFileError,
  WorkspaceFilesTab,
  WorkspaceFilesTitle,
  type EditDocumentActionProps,
  type FilesView,
  type WorkspaceFileContent,
  type WorkspaceFilesInjected,
  type WorkspaceFilesTabProps,
} from '../src/client/WorkspaceFilesTab.tsx'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

const SESSION = 's1' as SessionId

const translate = (key: WorkbenchLocaleKey, params?: Readonly<Record<string, string | number>>): string =>
  en[key].replace(/\{(\w+)\}/g, (_match, name: string) => String(params?.[name] ?? ''))

function tabInfo(signal: AbortSignal, params?: unknown, revision = 0): SidebarRightTabInfo {
  return {
    sidebar: { expanded: true },
    panel: { id: 'pane-1' as never },
    tab: {
      id: 'tab-1' as TabId,
      kind: 'files',
      contentId: 'sidebar://files',
      title: 'Files',
      visible: true,
      detached: false,
      navigation: { address: 'sidebar://files', params: params as never, revision },
      signal,
      actions: { bindCommands: () => () => undefined, openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() },
    },
  }
}

const listings: Record<string, WorkspaceDirectoryListing> = {
  '.': { path: '', entries: [{ name: 'src', type: 'directory' }, { name: 'a.txt', type: 'file' }], truncated: false },
  src: { path: 'src', entries: [{ name: 'b.ts', type: 'file' }], truncated: false },
}

const hostWorld: WorkbenchFetch = async url => new Response(JSON.stringify(
  url.startsWith('api/workbench.environment?')
    ? { ok: true, environment: null }
    : { ok: true, isRepo: false },
))

type WriteFile = NonNullable<WorkspaceFilesInjected['writeFile']>

type Overrides = { [Key in keyof WorkspaceFilesTabProps]?: WorkspaceFilesTabProps[Key] | undefined }

function mount(content: WorkspaceFileContent, extra: Overrides = {}) {
  const signal = new AbortController().signal
  const writeFile = vi.fn<WriteFile>(async () => ({ absolutePath: '/w/a.txt', version: 'v2', operation: 'update' }))
  const props = {
    sessionId: SESSION,
    useTabInfo: () => tabInfo(signal),
    listDirectory: vi.fn(async (_session: SessionId, path: string) => listings[path] ?? { path, entries: [], truncated: false }),
    readFileText: vi.fn(async (): Promise<WorkspaceFileContent> => content),
    openPreview: vi.fn(),
    writeFile,
    drafts: createDraftStore(),
    views: new WeakMap<AbortSignal, FilesView>(),
    fetcher: hostWorld,
    t: translate,
    ...extra,
  } as Partial<WorkspaceFilesTabProps> as WorkspaceFilesTabProps
  const view = render(<WorkspaceFilesTab {...props} />)
  return { view, props, writeFile, signal }
}

type View = ReturnType<typeof render>

const editor = (view: View): HTMLTextAreaElement | null => view.container.querySelector('[data-workbench-file-editor]')
const save = (view: View): HTMLButtonElement => view.container.querySelector('[data-workbench-file-save]')!

async function openFile(view: View, path = 'a.txt'): Promise<HTMLTextAreaElement> {
  await waitFor(() => { expect(view.container.querySelector(`[data-tree-path="${path}"]`)).not.toBeNull() })
  fireEvent.click(view.container.querySelector(`[data-tree-path="${path}"]`)!)
  await waitFor(() => { expect(editor(view)).not.toBeNull() })
  return editor(view)!
}

const long = 'line\n'.repeat(6000)

describe('WorkspaceFilesTab exact text', () => {
  it.each([
    ['one\ntwo\n', 'one\ntwo!\n', 'one\ntwo!\n'],
    ['one\ntwo', 'one\ntwo!', 'one\ntwo!'],
    ['one\r\ntwo\r\n', 'one\ntwo!\n', 'one\r\ntwo!\r\n'],
    [long, `${long}end\n`, `${long}end\n`],
  ])('saves the edit of a file with its line ends and final newline (case %#)', async (text, typed, written) => {
    const { view, writeFile } = mount({ complete: true, text, version: 'v1' })
    const field = await openFile(view)
    expect(field.value).toBe(text.replaceAll('\r\n', '\n'))
    fireEvent.change(field, { target: { value: typed } })
    fireEvent.click(save(view))
    await waitFor(() => { expect(view.getByText(en['files.saved'])).toBeTruthy() })
    expect(writeFile).toHaveBeenCalledWith(SESSION, 'a.txt', written, { expectedVersion: 'v1' }, expect.any(AbortSignal))

    fireEvent.change(field, { target: { value: 'again' } })
    fireEvent.click(save(view))
    await waitFor(() => { expect(writeFile).toHaveBeenCalledTimes(2) })
    expect(writeFile.mock.calls[1]![3]).toEqual({ expectedVersion: 'v2' })
  })

  it('says that a changed file was not saved and keeps the edit', async () => {
    const writeFile = vi.fn<WriteFile>(async () => { throw new StaleFileError('stale') })
    const { view } = mount({ complete: true, text: 'a\n', version: 'v1' }, { writeFile })
    const field = await openFile(view)
    fireEvent.change(field, { target: { value: 'b\n' } })
    fireEvent.click(save(view))
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe(en['files.error.stale']) })
    expect(field.value).toBe('b\n')
  })

  it('shows a partial file read-only and never writes it, even with a stored draft', async () => {
    const drafts = createDraftStore()
    drafts.set(`${SESSION}\nhost\na.txt`, { text: 'old draft', base: 'old' })
    const { view, writeFile } = mount({ complete: false, text: 'first', lines: 1 }, { drafts })
    const field = await openFile(view)
    expect(field.value).toBe('first')
    expect(field.readOnly).toBe(true)
    expect(view.getByRole('status').textContent).toBe(translate('files.tooLargeReadOnly', { lines: 1 }))
    expect(save(view).disabled).toBe(true)
    fireEvent.keyDown(field, { key: 's', metaKey: true })
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('shows only the message for a file with no readable page', async () => {
    const { view } = mount({ complete: false, text: '', lines: 0 })
    await waitFor(() => { expect(view.getByText('a.txt')).toBeTruthy() })
    fireEvent.click(view.getByText('a.txt'))
    await waitFor(() => { expect(view.getByRole('status').textContent).toBe(en['files.tooLarge']) })
    expect(editor(view)).toBeNull()
    expect(save(view).disabled).toBe(true)
  })
})

describe('WorkspaceFilesTab while its body is not mounted', () => {
  it('keeps the open file and its unsaved edit', async () => {
    const first = mount({ complete: true, text: 'kept\n' })
    fireEvent.change(await openFile(first.view), { target: { value: 'unsaved\n' } })
    first.view.unmount()
    const again = render(<WorkspaceFilesTab {...first.props} />)
    await waitFor(() => { expect(editor(again)?.value).toBe('unsaved\n') })
  })

  it('keeps a closed file closed', async () => {
    const first = mount({ complete: true, text: 'x' })
    await openFile(first.view)
    fireEvent.click(first.view.getByLabelText(en['files.close']))
    first.view.unmount()
    const again = render(<WorkspaceFilesTab {...first.props} />)
    await waitFor(() => { expect(again.getByText('a.txt')).toBeTruthy() })
    expect(editor(again)).toBeNull()
  })

  it('opens the file of a navigation that arrived meanwhile, and not an already applied one', async () => {
    const first = mount({ complete: true, text: 'x' })
    await openFile(first.view)
    first.view.unmount()
    const navigated = (): SidebarRightTabInfo => tabInfo(first.signal, { path: 'src/b.ts' }, 1)
    const second = render(<WorkspaceFilesTab {...first.props} useTabInfo={navigated} />)
    await waitFor(() => { expect(second.container.querySelector('[aria-current]')?.textContent).toBe('b.ts') })
    await openFile(second)
    second.unmount()
    const third = render(<WorkspaceFilesTab {...first.props} useTabInfo={navigated} />)
    await waitFor(() => { expect(third.container.querySelector('[aria-current]')?.textContent).toBe('a.txt') })
  })

  it('does not reopen the preview of a file that is not text', async () => {
    const readFileText = vi.fn(async (_session: SessionId, path: string): Promise<WorkspaceFileContent | undefined> =>
      path === 'a.txt' ? undefined : { complete: true, text: 'b' })
    const first = mount({ complete: true, text: '' }, { readFileText })
    await waitFor(() => { expect(first.view.getByText('a.txt')).toBeTruthy() })
    fireEvent.click(first.view.getByText('a.txt'))
    await waitFor(() => { expect(first.props.openPreview).toHaveBeenCalledTimes(1) })
    first.view.unmount()
    const again = render(<WorkspaceFilesTab {...first.props} />)
    await waitFor(() => { expect(again.getByText('a.txt')).toBeTruthy() })
    expect(first.props.openPreview).toHaveBeenCalledTimes(1)
  })
})

const answers = (body: unknown): Response => new Response(JSON.stringify(body))

/** A Host world whose Git status and file mutations answer with `git` and `mutation`. */
function world(git: unknown = { ok: true, isRepo: false }, mutation: (request: { op: string; path: string }) => unknown = request => (
  { ok: true, path: request.path })) {
  const requests: { op: string; path: string; content?: string }[] = []
  const fetcher: WorkbenchFetch = async (url, init) => {
    if (url.startsWith('api/workbench.environment?')) return answers({ ok: true, environment: null })
    if (url.startsWith('api/workbench.git.status')) return answers(git)
    const request = JSON.parse(init?.body as string) as { op: string; path: string }
    requests.push(request)
    return answers(mutation(request))
  }
  return { fetcher, requests }
}

const row = (view: View, path: string): HTMLButtonElement | null => view.container.querySelector(`[data-tree-path="${path}"]`)
const rows = (view: View): (string | undefined)[] =>
  [...view.container.querySelectorAll<HTMLElement>('[data-tree-path]')].map(node => node.dataset['treePath'])
const button = (label: string): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === label || node.textContent === label)!
const menuItem = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === label)
const alertText = (view: View): string | null | undefined => view.queryByRole('alert')?.textContent
const submitName = (view: View, label: string, value: string): void => {
  const field = view.container.querySelector<HTMLInputElement>(`form input[aria-label="${label}"]`)!
  fireEvent.change(field, { target: { value } })
  fireEvent.submit(field.closest('form')!)
}
/** Choose one command of the tree menu opened on `target`. */
const choose = (target: Element, label: string): void => {
  fireEvent.contextMenu(target)
  fireEvent.click(menuItem(label)!)
}
const actions = (view: View, label: string): void => {
  fireEvent.click(view.getByRole('button', { name: en['files.actions'] }))
  fireEvent.click(menuItem(label)!)
}
const uploadField = (view: View): HTMLInputElement => view.container.querySelector('input[type="file"]')!

const tree: Record<string, WorkspaceDirectoryListing> = {
  '.': {
    path: '', truncated: false,
    entries: [
      { name: 'z.txt', type: 'file' }, { name: 'web', type: 'directory' }, { name: '.git', type: 'directory' },
      { name: 'docs', type: 'directory' }, { name: 'a.txt', type: 'file' },
    ],
  },
  web: { path: 'web', truncated: false, entries: [{ name: 'app.ts', type: 'file' }, { name: 'new.ts', type: 'file' }] },
  docs: { path: 'docs', truncated: false, entries: [] },
}
const listTree = async (_session: SessionId, path: string): Promise<WorkspaceDirectoryListing> =>
  tree[path] ?? { path, entries: [], truncated: false }
const text: WorkspaceFileContent = { complete: true, text: 'body\n', version: 'v1' }

describe('WorkspaceFilesTab tree', () => {
  it('lists folders first with Git letters, opens the folder that changed, and filters by name', async () => {
    const changed = (path: string, status: string) => ({ path, status, added: 1, deleted: 0 })
    const { fetcher } = world({
      ok: true, isRepo: true, branch: 'main', upstream: null, ahead: 0, behind: 0,
      staged: [changed('web/new.ts', 'A'), changed('a.txt', 'M')],
      unstaged: [changed('web/new.ts', 'M'), changed('z.txt', 'U')],
      untracked: [changed('web/app.ts', '?')],
    })
    const { view } = mount(text, { listDirectory: listTree, fetcher })
    await waitFor(() => { expect(row(view, 'web/app.ts')).not.toBeNull() })
    expect(rows(view)).toEqual(['docs', 'web', 'web/app.ts', 'web/new.ts', 'a.txt', 'z.txt'])
    const mark = (path: string): string | null | undefined => row(view, path)!.querySelector('[data-mark]')?.textContent
    expect([mark('web/new.ts'), mark('web/app.ts'), mark('a.txt'), mark('z.txt')]).toEqual(['A', 'A', 'M', 'U'])
    expect(row(view, 'web')!.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(row(view, 'web')!)
    await waitFor(() => { expect(row(view, 'web/app.ts')).toBeNull() })
    fireEvent.click(row(view, 'web')!)
    await waitFor(() => { expect(row(view, 'web/app.ts')).not.toBeNull() })
    const filter = view.getByLabelText(en['files.filterAria'])
    fireEvent.change(filter, { target: { value: 'APP' } })
    expect(rows(view)).toEqual(['web/app.ts'])
    fireEvent.change(filter, { target: { value: 'nothing' } })
    expect(view.getByText(en['files.noMatches'])).toBeTruthy()
  })

  it('uploads into an empty workspace and lists again after a failed listing', async () => {
    const uploadBytes = vi.fn<NonNullable<WorkspaceFilesInjected['uploadBytes']>>()
    const empty = mount(text, { listDirectory: async () => ({ path: '', entries: [], truncated: false }), uploadBytes })
    const upload = await empty.view.findByRole('button', { name: en['files.upload'] })
    const picked = vi.spyOn(HTMLInputElement.prototype, 'click')
    fireEvent.click(upload)
    expect(picked).toHaveBeenCalledOnce()
    picked.mockRestore()
    empty.view.unmount()
    const listDirectory = vi.fn<WorkspaceFilesInjected['listDirectory']>(async () => { throw new Error('offline') })
    const refused = mount(text, { listDirectory })
    fireEvent.click(await refused.view.findByRole('button', { name: en['files.retry'] }))
    await waitFor(() => { expect(listDirectory).toHaveBeenCalledTimes(2) })
  })

  it('says that a workspace is empty, and why it could not be listed', async () => {
    const empty = mount(text, { listDirectory: listTree, useTabInfo: () => tabInfo(new AbortController().signal, { query: ' ' }),
      fetcher: world().fetcher })
    await waitFor(() => { expect(row(empty.view, 'docs')).not.toBeNull() })
    empty.view.unmount()
    const none = mount(text, { listDirectory: async () => ({ path: '', entries: [], truncated: false }) })
    await waitFor(() => { expect(none.view.getByText(en['files.emptyDir'])).toBeTruthy() })
    expect(none.view.container.querySelector('[data-folder-empty]')).not.toBeNull()
    fireEvent.click(none.view.getByRole('button', { name: en['files.newFile'] }))
    expect(none.view.getByRole('textbox', { name: en['files.newFile'] })).toBeTruthy()
    none.view.unmount()
    const refused = mount(text, { listDirectory: async () => { throw new Error('permission denied') } })
    await waitFor(() => {
      expect(alertText(refused.view)).toContain(en['files.error.list'])
      expect(alertText(refused.view)).not.toContain('permission denied')
    })
    refused.view.unmount()
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A rejection may carry any value.
    const silent = mount(text, { listDirectory: () => Promise.reject(null) })
    await waitFor(() => { expect(alertText(silent.view)).toContain(en['files.error.list']) })
  })

  it('lists files unmarked when Git cannot answer, and reports an unreadable file', async () => {
    const fetcher: WorkbenchFetch = async (url) => {
      if (url.startsWith('api/workbench.git.status')) throw new Error('offline')
      return answers({ ok: true, environment: null })
    }
    const readFileText = vi.fn<WorkspaceFilesInjected['readFileText']>()
      .mockRejectedValueOnce(new Error('gone'))
      .mockRejectedValue(null)
    const { view } = mount(text, { listDirectory: listTree, fetcher, readFileText })
    await waitFor(() => { expect(row(view, 'a.txt')).not.toBeNull() })
    expect(view.container.querySelector('[data-mark]')).toBeNull()
    fireEvent.click(row(view, 'a.txt')!)
    await waitFor(() => {
      expect(alertText(view)).toBe(en['files.error.read'])
    })
    fireEvent.click(view.getByRole('button', { name: 'Dismiss error' }))
    expect(view.queryByRole('alert')).toBeNull()
    fireEvent.click(row(view, 'z.txt')!)
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.read']) })
  })

  it('reads the open file and the tree again on the tab refresh command', async () => {
    let refresh = (): void => undefined
    const info = tabInfo(new AbortController().signal, 'not an object')
    const bound = { ...info, tab: { ...info.tab, actions: { ...info.tab.actions,
      bindCommands: (commands: { refresh?: () => void }) => { refresh = commands.refresh!; return () => undefined } } } }
    const { view, props } = mount(text, { useTabInfo: () => bound })
    await openFile(view)
    act(() => { refresh() })
    await waitFor(() => { expect(props.readFileText).toHaveBeenCalledTimes(2) })
  })
})

describe('WorkspaceFilesTab tree menu', () => {
  it('creates in the folder of the row, beside the open file, or at the root', async () => {
    const writeFile = vi.fn<WriteFile>(async () => ({ absolutePath: '/w/x', version: 'v', operation: 'create' }))
    const createDirectory = vi.fn<NonNullable<WorkspaceFilesInjected['createDirectory']>>()
      .mockResolvedValueOnce({ absolutePath: '/w/docs/api', path: 'docs/api' })
      .mockResolvedValueOnce({ absolutePath: '/w/x', path: '' })
      .mockRejectedValueOnce(new Error('exists'))
      .mockRejectedValue(null)
    const { view } = mount(text, { listDirectory: listTree, writeFile, createDirectory, fetcher: world().fetcher })
    await waitFor(() => { expect(row(view, 'docs')).not.toBeNull() })
    const prefilled = (label: string): string => view.container.querySelector<HTMLInputElement>(`form input[aria-label="${label}"]`)!.value

    choose(row(view, 'docs')!, en['files.newFolder'])
    expect(prefilled(en['files.newFolder'])).toBe('docs/')
    submitName(view, en['files.newFolder'], 'docs/api')
    await waitFor(() => { expect(view.container.querySelector('form')).toBeNull() })
    expect(createDirectory).toHaveBeenLastCalledWith(SESSION, 'docs/api', expect.any(AbortSignal))

    choose(row(view, 'a.txt')!, en['files.newFolder'])
    expect(prefilled(en['files.newFolder'])).toBe('')
    submitName(view, en['files.newFolder'], '   ')
    expect(createDirectory).toHaveBeenCalledTimes(1)
    submitName(view, en['files.newFolder'], 'api')
    await waitFor(() => { expect(view.container.querySelector('form')).toBeNull() })

    actions(view, en['files.newFolder'])
    submitName(view, en['files.newFolder'], 'api')
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.create']) })
    fireEvent.click(view.getByRole('button', { name: 'Dismiss error' }))
    submitName(view, en['files.newFolder'], 'api')
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.create']) })
    fireEvent.click(button(en['files.createCancel']))
    expect(view.container.querySelector('form')).toBeNull()

    fireEvent.click(row(view, 'web/app.ts') ?? row(view, 'docs')!)
    await openFile(view, 'a.txt')
    choose(view.getByLabelText(en['files.filterAria']).closest('div')!, en['files.newFile'])
    expect(prefilled(en['files.newFile'])).toBe('')
    submitName(view, en['files.newFile'], 'note.md')
    await waitFor(() => { expect(view.container.querySelector('[aria-current]')).toBeNull() })
    expect(writeFile).toHaveBeenCalledWith(SESSION, 'note.md', '', { createIfAbsent: true }, expect.any(AbortSignal))
    await waitFor(() => { expect(view.container.querySelector('[title="Revert"]')).toBeNull() })
    fireEvent.contextMenu(view.getByLabelText(en['files.filterAria']))
    expect(menuItem(en['files.newFile'])).toBeUndefined()
  })

  it('creates through the workbench route without tree commands and repeats its refusal', async () => {
    const { fetcher, requests } = world(undefined, request => request.path === 'taken' ? { ok: false, error: 'already exists' }
      : request.path === 'mute' ? { ok: false, error: '' } : { ok: true, path: request.path })
    const { view } = mount(text, { writeFile: undefined, fetcher })
    await waitFor(() => { expect(row(view, 'a.txt')).not.toBeNull() })
    actions(view, en['files.newFolder'])
    submitName(view, en['files.newFolder'], 'taken')
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.create']) })
    submitName(view, en['files.newFolder'], 'mute')
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.create']) })
    submitName(view, en['files.newFolder'], 'lib')
    await waitFor(() => { expect(view.container.querySelector('form')).toBeNull() })
    actions(view, en['files.newFile'])
    submitName(view, en['files.newFile'], 'n.md')
    await waitFor(() => { expect(view.getByText('n.md')).toBeTruthy() })
    expect(requests.slice(-2)).toEqual([
      { sessionId: SESSION, op: 'mkdir', path: 'lib' }, { sessionId: SESSION, op: 'create', path: 'n.md', content: '' },
    ])
  })

  it('uploads into the folder of the row and says why an upload failed', async () => {
    const uploadBytes = vi.fn<NonNullable<WorkspaceFilesInjected['uploadBytes']>>()
      .mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(new Error('too large'))
      .mockRejectedValue(null)
    const { view } = mount(text, { listDirectory: listTree, uploadBytes, fetcher: world().fetcher })
    await waitFor(() => { expect(row(view, 'docs')).not.toBeNull() })
    const pick = vi.spyOn(uploadField(view), 'click')
    const send = (): void => { fireEvent.change(uploadField(view), { target: { files: [new File(['hi'], 'h.txt')] } }) }
    choose(row(view, 'docs')!, en['files.upload'])
    expect(pick).toHaveBeenCalledOnce()
    send()
    await waitFor(() => { expect(uploadBytes).toHaveBeenLastCalledWith(SESSION, 'docs/h.txt', 'aGk=', expect.any(AbortSignal)) })
    actions(view, en['files.upload'])
    send()
    await waitFor(() => { expect(uploadBytes).toHaveBeenLastCalledWith(SESSION, 'h.txt', 'aGk=', expect.any(AbortSignal)) })
    send()
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.upload']) })
    send()
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.upload']) })
    fireEvent.change(uploadField(view), { target: { files: [] } })
    expect(uploadBytes).toHaveBeenCalledTimes(4)
    actions(view, en['files.refresh'])
    await waitFor(() => { expect(alertText(view)).toBeUndefined() })
  })

  it('asks before replacing files and can keep both under free names', async () => {
    const existing = new Set(['report.csv', 'report (2).csv', '.env'])
    const uploadBytes = vi.fn<NonNullable<WorkspaceFilesInjected['uploadBytes']>>(async (_session, path, _base64, _signal, replace) => {
      if (existing.has(path) && replace !== true) throw new FileExistsError('taken')
      return {} as never
    })
    const { view } = mount(text, { listDirectory: listTree, uploadBytes, fetcher: world().fetcher })
    await waitFor(() => { expect(row(view, 'docs')).not.toBeNull() })
    const send = (): void => {
      actions(view, en['files.upload'])
      const files = ['report.csv', 'new.txt', '.env'].map(name => new File(['hi'], name))
      fireEvent.change(uploadField(view), { target: { files } })
    }
    const paths = (): string[] => uploadBytes.mock.calls.map(call => call[1])
    const settleDialog = async (choice: string): Promise<void> => {
      await waitFor(() => { expect(view.getByRole('dialog').textContent).toContain('report.csv, .env') })
      uploadBytes.mockClear()
      fireEvent.click(button(choice))
      await waitFor(() => { expect(view.queryByRole('dialog')).toBeNull() })
    }
    send()
    await settleDialog(en['files.createCancel'])
    expect(paths()).toEqual([])
    send()
    await settleDialog(en['files.upload.keepBoth'])
    await waitFor(() => { expect(paths()).toEqual(['report (2).csv', 'report (3).csv', '.env (2)']) })
    send()
    await settleDialog(en['files.upload.replace'])
    await waitFor(() => { expect(paths()).toEqual(['report.csv', '.env']) })
    expect(uploadBytes.mock.calls.every(call => call[4] === true)).toBe(true)
    expect(alertText(view)).toBeUndefined()
  })

  it('asks about the taken names of two selections that upload at the same time', async () => {
    let finish = (): void => undefined
    const uploadBytes = vi.fn<NonNullable<WorkspaceFilesInjected['uploadBytes']>>(async (_session, path) => {
      if (path === 'slow.txt') {
        await new Promise<void>((resolve) => { finish = resolve })
        return {} as never
      }
      throw new FileExistsError('taken')
    })
    const { view } = mount(text, { listDirectory: listTree, uploadBytes, fetcher: world().fetcher })
    await waitFor(() => { expect(row(view, 'docs')).not.toBeNull() })
    const send = (...names: string[]): void => {
      actions(view, en['files.upload'])
      fireEvent.change(uploadField(view), { target: { files: names.map(name => new File(['hi'], name)) } })
    }
    send('first.txt', 'slow.txt')
    await waitFor(() => { expect(uploadBytes).toHaveBeenCalledTimes(2) })
    send('second.txt')
    await waitFor(() => { expect(view.getByRole('dialog').textContent).toContain('second.txt') })
    finish()
    await waitFor(() => { expect(view.getByRole('dialog').textContent).toContain('second.txt, first.txt') })
  })
})

describe('WorkspaceFilesTab open file commands', () => {
  it('renames the open file with its unsaved edit, and keeps the name on the same or an empty one', async () => {
    const renameEntry = vi.fn<NonNullable<WorkspaceFilesInjected['renameEntry']>>()
      .mockRejectedValueOnce(new Error('denied'))
      .mockRejectedValueOnce(new FileExistsError('"b.txt" already exists'))
      .mockRejectedValueOnce(null)
      .mockResolvedValueOnce({ path: 'b.txt' } as never)
      .mockResolvedValue({ path: '' } as never)
    const { view } = mount(text, { renameEntry, drafts: createDraftStore() })
    const field = await openFile(view)
    const rename = (name: string): void => {
      if (view.container.querySelector('form') === null) fireEvent.click(view.getByRole('button', { name: en['files.rename'] }))
      submitName(view, en['files.rename'], name)
    }
    rename('a.txt')
    expect(view.container.querySelector('form')).toBeNull()
    rename('  ')
    expect(renameEntry).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole('button', { name: en['files.rename'] }))
    fireEvent.click(button(en['files.createCancel']))
    expect(view.container.querySelector('form')).toBeNull()

    fireEvent.change(field, { target: { value: 'edited\n' } })
    rename('b.txt')
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.rename']) })
    rename('b.txt')
    await waitFor(() => { expect(alertText(view)).toBe(translate('files.error.exists', { path: 'b.txt' })) })
    rename('b.txt')
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.rename']) })
    rename('b.txt')
    await waitFor(() => { expect(view.getByText('b.txt')).toBeTruthy() })
    await waitFor(() => { expect(editor(view)?.value).toBe('edited\n') })
    fireEvent.change(editor(view)!, { target: { value: 'body\n' } })
    rename('c.txt')
    await waitFor(() => { expect(view.getByText('c.txt')).toBeTruthy() })
  })

  it('downloads the open file under its own name and says why a download failed', async () => {
    const downloadBytes = vi.fn<NonNullable<WorkspaceFilesInjected['downloadBytes']>>()
      .mockResolvedValueOnce({ data: new Uint8Array([104]) } as never)
      .mockRejectedValueOnce(new Error('unreadable'))
      .mockRejectedValue(null)
    const create = vi.fn(() => 'blob:1')
    const revoke = vi.fn()
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke })
    const names: string[] = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })
    const { view } = mount(text, { downloadBytes })
    await openFile(view)
    const download = (): void => { fireEvent.click(view.getByRole('button', { name: en['files.download'] })) }
    download()
    await waitFor(() => { expect(revoke).toHaveBeenCalledWith('blob:1') })
    expect(names).toEqual(['a.txt'])
    download()
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.download']) })
    download()
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.download']) })
    click.mockRestore()
  })

  it.each([
    ['the Host tree command', true],
    ['the workbench route', false],
  ])('deletes the open file only after a confirmation, through %s', async (_case, command) => {
    const deleteEntry = vi.fn<NonNullable<WorkspaceFilesInjected['deleteEntry']>>()
      .mockRejectedValueOnce(new Error('busy'))
      .mockRejectedValueOnce(null)
      .mockResolvedValue({} as never)
    let attempt = 0
    const { fetcher, requests } = world(undefined, () => {
      attempt += 1
      if (attempt === 1) return { ok: false, error: 'busy' }
      return attempt === 2 ? { ok: false, error: '' } : { ok: true, path: 'a.txt' }
    })
    const { view } = mount(text, { fetcher, ...(command ? { deleteEntry } : {}) })
    await openFile(view)
    const dialog = (): HTMLElement | null => document.querySelector('[role="dialog"]')
    const ask = (): void => { fireEvent.click(view.getByRole('button', { name: en['files.delete'] })) }
    const confirm = (): void => {
      ask()
      fireEvent.click([...dialog()!.querySelectorAll('button')].find(node => node.textContent === en['files.delete'])!)
    }
    ask()
    expect(dialog()!.textContent).toContain('a.txt')
    fireEvent.keyDown(dialog()!, { key: 'Escape' })
    expect(dialog()).toBeNull()
    confirm()
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.delete']) })
    confirm()
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.delete']) })
    confirm()
    await waitFor(() => { expect(view.getByText(en['files.emptyTitle'])).toBeTruthy() })
    if (command) expect(deleteEntry).toHaveBeenLastCalledWith(SESSION, 'a.txt', false, expect.any(AbortSignal))
    else expect(requests.at(-1)).toEqual({ sessionId: SESSION, op: 'delete', path: 'a.txt' })
  })

  it('reverts an edit only after a confirmation and saves with Ctrl+S', async () => {
    const { view, writeFile } = mount({ complete: true, text: 'a\n' })
    const field = await openFile(view)
    const revert = (): void => { fireEvent.click(view.getByRole('button', { name: en['files.revert'] })) }
    fireEvent.change(field, { target: { value: 'b\n' } })
    revert()
    fireEvent.keyDown(document.querySelector('[role="dialog"]')!, { key: 'Escape' })
    expect(field.value).toBe('b\n')
    revert()
    fireEvent.click(button(en['files.leaveConfirm']))
    expect(field.value).toBe('a\n')
    fireEvent.change(field, { target: { value: 'c\n' } })
    fireEvent.keyDown(field, { key: 'x', ctrlKey: true })
    fireEvent.keyDown(field, { key: 's' })
    expect(writeFile).not.toHaveBeenCalled()
    fireEvent.keyDown(field, { key: 'S', ctrlKey: true })
    await waitFor(() => { expect(view.getByText(en['files.saved'])).toBeTruthy() })
    expect(writeFile).toHaveBeenCalledWith(SESSION, 'a.txt', 'c\n', {}, expect.any(AbortSignal))
    fireEvent.change(field, { target: { value: 'd\n' } })
    expect(view.queryByText(en['files.saved'])).toBeNull()
  })

  it('saves through the workbench route and says why a save failed', async () => {
    let attempt = 0
    const { fetcher, requests } = world(undefined, () => {
      attempt += 1
      if (attempt === 1) return { ok: false, error: 'disk full' }
      return attempt === 2 ? { ok: false, error: '' } : { ok: true, path: 'a.txt' }
    })
    const { view } = mount(text, { writeFile: undefined, fetcher })
    const field = await openFile(view)
    fireEvent.change(field, { target: { value: 'new\n' } })
    fireEvent.click(save(view))
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.save']) })
    fireEvent.click(save(view))
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.save']) })
    fireEvent.click(save(view))
    await waitFor(() => { expect(view.getByText(en['files.saved'])).toBeTruthy() })
    expect(requests.at(-1)).toEqual({ sessionId: SESSION, op: 'write', path: 'a.txt', content: 'new\n' })
  })

  it('reports a plain save failure without raw system text', async () => {
    const { view } = mount(text, { writeFile: () => Promise.reject(new Error('read-only file system')) })
    fireEvent.change(await openFile(view), { target: { value: 'new\n' } })
    fireEvent.click(save(view))
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.save']) })
  })

  it('names a save failure that carries no error', async () => {
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A rejection may carry any value.
    const { view } = mount(text, { writeFile: () => Promise.reject(null) })
    fireEvent.change(await openFile(view), { target: { value: 'new\n' } })
    fireEvent.click(save(view))
    await waitFor(() => { expect(alertText(view)).toBe(en['files.error.save']) })
    fireEvent.click(view.getByRole('button', { name: en['files.close'] }))
    expect(view.getByText(en['files.emptyTitle'])).toBeTruthy()
  })

  it('keeps what is typed while a save is running, over the saved text', async () => {
    const written = Promise.withResolvers<Awaited<ReturnType<WriteFile>>>()
    const { view } = mount(text, { writeFile: () => written.promise, listDirectory: listTree, fetcher: world().fetcher })
    const field = await openFile(view)
    fireEvent.change(field, { target: { value: 'sent\n' } })
    fireEvent.click(save(view))
    expect(save(view).textContent).toBe(en['files.saving'])
    fireEvent.keyDown(field, { key: 's', ctrlKey: true })
    fireEvent.change(field, { target: { value: 'sent and more\n' } })
    await act(async () => { written.resolve({ absolutePath: '/w/a.txt', version: 'v2', operation: 'update' }) })
    expect(field.value).toBe('sent and more\n')
    expect(save(view).disabled).toBe(false)
  })

  it('leaves another file as it is when an earlier save answers after it was opened', async () => {
    const written = Promise.withResolvers<Awaited<ReturnType<WriteFile>>>()
    const { view } = mount(text, { writeFile: () => written.promise, listDirectory: listTree, fetcher: world().fetcher })
    fireEvent.change(await openFile(view), { target: { value: 'sent\n' } })
    fireEvent.click(save(view))
    fireEvent.click(row(view, 'z.txt')!)
    await waitFor(() => { expect(editor(view)?.value).toBe('body\n') })
    await act(async () => { written.resolve({ absolutePath: '/w/a.txt', version: 'v2', operation: 'update' }) })
    expect(editor(view)!.value).toBe('body\n')
  })

  it('warns that an edit began before the file changed', async () => {
    const drafts = createDraftStore()
    drafts.set(`${SESSION}\nhost\na.txt`, { text: 'mine\n', base: 'older\n' })
    const { view } = mount(text, { drafts })
    const field = await openFile(view)
    expect(field.value).toBe('mine\n')
    expect(view.getByRole('status').textContent).toBe(en['files.draftStale'])
    fireEvent.change(field, { target: { value: 'mine too\n' } })
    expect(view.getByRole('status').textContent).toBe(en['files.draftStale'])
    fireEvent.change(field, { target: { value: 'body\n' } })
    expect(view.queryByRole('status')).toBeNull()
  })

  it('says that edits cannot be stored, and makes room when other edits fill the storage', async () => {
    const blocked = mount(text, { drafts: createDraftStore(() => { throw new Error('blocked') }) })
    fireEvent.change(await openFile(blocked.view), { target: { value: 'x\n' } })
    expect(blocked.view.getByRole('status').textContent).toBe(en['files.draftHeld'])
    blocked.view.unmount()

    const drafts = createDraftStore()
    drafts.setLimits({ maxFiles: 1, maxBytes: 10_000 })
    drafts.set(`${SESSION}\nhost\nold.ts`, { text: 'kept', base: '' })
    const { view } = mount(text, { drafts })
    fireEvent.change(await openFile(view), { target: { value: 'x\n' } })
    expect(view.getByRole('status').textContent).toContain('old.ts')
    fireEvent.click(button(en['files.draftDrop']))
    expect(view.queryByRole('status')).toBeNull()
    expect(drafts.get(`${SESSION}\nhost\nold.ts`)).toBeUndefined()
  })
})

describe('WorkspaceFilesTab in an isolated environment', () => {
  const environment = {
    environmentId: 'env-1', provider: 'docker', os: 'linux', workspacePath: '/workspace', terminal: 'environment',
    capabilities: { write: true, mkdir: false, delete: false },
  }
  const isolated = (read: unknown, list: unknown = { ok: true, entries: [{ name: 'in.txt', type: 'file' }] }): WorkbenchFetch =>
    async (url) => {
      if (url.startsWith('api/workbench.environment?')) return answers({ ok: true, environment })
      return answers(url.startsWith('api/workbench.environment.list?') ? list : read)
    }

  it('lists and reads through the environment and offers only what it can do', async () => {
    const readFileText = vi.fn()
    const { view } = mount(text, { fetcher: isolated({ ok: true, text: 'inside\n' }), readFileText, writeFile: undefined })
    await waitFor(() => { expect(row(view, 'in.txt')).not.toBeNull() })
    expect(view.container.textContent).toContain('/workspace')
    expect((await openFile(view, 'in.txt')).value).toBe('inside\n')
    expect(readFileText).not.toHaveBeenCalled()
    fireEvent.contextMenu(row(view, 'in.txt')!)
    expect(menuItem(en['files.newFolder'])).toBeUndefined()
    expect(view.queryByRole('button', { name: en['files.delete'] })).toBeNull()
  })

  it('shows a file over the limit without text, and the refusal of any other', async () => {
    const large = mount(text, { fetcher: isolated({ ok: false, error: 'large', code: 'file-too-large' }) })
    await waitFor(() => { expect(row(large.view, 'in.txt')).not.toBeNull() })
    fireEvent.click(row(large.view, 'in.txt')!)
    await waitFor(() => { expect(large.view.getByRole('status').textContent).toBe(en['files.tooLarge']) })
    large.view.unmount()
    const denied = mount(text, { fetcher: isolated({ ok: false, error: 'denied' }) })
    await waitFor(() => { expect(row(denied.view, 'in.txt')).not.toBeNull() })
    fireEvent.click(row(denied.view, 'in.txt')!)
    await waitFor(() => { expect(alertText(denied.view)).toBe(en['files.error.read']) })
    denied.view.unmount()
    const unlisted = mount(text, { fetcher: isolated(undefined, { ok: false, error: 'container stopped' }) })
    await waitFor(() => { expect(alertText(unlisted.view)).toContain(en['files.error.list']) })
  })

  it('says why the environment cannot be shown, and drops Host entries when the Session is bound', async () => {
    const stopped = mount(text, { fetcher: async () => answers({ ok: false, error: 'x', code: 'environment-not-running' }) })
    await waitFor(() => { expect(alertText(stopped.view)).toContain(en['files.error.environmentNotRunning']) })
    stopped.view.unmount()
    const unknown = mount(text, { fetcher: async () => answers({ ok: false, error: '' }) })
    await waitFor(() => { expect(alertText(unknown.view)).toContain(en['files.error.environment']) })
    unknown.view.unmount()

    let bound = false
    const host = hostWorld
    const inside = isolated({ ok: true, text: 'inside' })
    const info = tabInfo(new AbortController().signal)
    const at = (visible: boolean) => () => ({ ...info, tab: { ...info.tab, visible } })
    const first = mount(text, { fetcher: (url, init) => (bound ? inside : host)(url, init), useTabInfo: at(true) })
    await openFile(first.view)
    bound = true
    first.view.rerender(<WorkspaceFilesTab {...first.props} useTabInfo={at(false)} />)
    await waitFor(() => { expect(row(first.view, 'in.txt')).not.toBeNull() })
    expect(row(first.view, 'a.txt')).toBeNull()
    expect(editor(first.view)).toBeNull()
  })
})

describe('Files tab chrome', () => {
  it('names the tab and opens a previewed file in the editor', () => {
    const openInFilesEditor = vi.fn()
    const action = { sessionId: SESSION, absolutePath: '/w/a.md', openInFilesEditor, t: translate } as never as EditDocumentActionProps
    const title = { t: translate } as never as ComponentProps<typeof WorkspaceFilesTitle>
    const view = render(<><WorkspaceFilesTitle {...title} /><EditDocumentAction {...action} /></>)
    expect(view.container.textContent).toContain(en['tab.files'])
    fireEvent.click(view.getByRole('button', { name: en['files.action.editTooltip'] }))
    expect(openInFilesEditor).toHaveBeenCalledWith(SESSION, '/w/a.md')
  })
})
