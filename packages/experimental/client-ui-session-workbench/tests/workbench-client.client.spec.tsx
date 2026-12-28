// @vitest-environment jsdom
/**
 * Client unit tests for StartGuide tools, suggestions and URL/file routing,
 * and ReviewTab diff rendering, split mode, and Comment-to-Chat actions.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { SidebarRightTabInfo, TabId } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildSplitRows,
  classifyStartQuery,
  en,
  ReviewTab,
  StartGuide,
  type ReviewTabProps,
  type StartGuideProps,
  type WorkbenchFetch,
  type WorkbenchLocaleKey,
} from '../src/client/index.ts'

afterEach(() => {
  cleanup()
})

function makeTranslator() {
  return (key: WorkbenchLocaleKey, vars?: Readonly<Record<string, string | number>>): string => {
    let text: string = en[key]
    if (vars !== undefined) {
      for (const [name, value] of Object.entries(vars)) {
        text = text.replace(`{${name}}`, String(value))
      }
    }
    return text
  }
}

function makeTabInfo(openTab: (kind: string, options?: unknown) => void): SidebarRightTabInfo {
  return {
    sidebar: { expanded: true },
    panel: { id: 'pane-1' as never },
    tab: {
      id: 'tab-1' as TabId,
      kind: 'guide',
      contentId: 'sidebar://guide',
      title: 'Start',
      visible: true,
      detached: false,
      navigation: { address: 'sidebar://guide', params: undefined, revision: 0 },
      signal: new AbortController().signal,
      actions: {
        bindCommands: () => () => undefined,
        openResource: vi.fn(),
        openTab: (kind, options) => { openTab(kind, options) },
        close: vi.fn(),
      },
    },
  }
}

describe('classifyStartQuery', () => {
  it('routes URLs to browser and filenames/terms to files', () => {
    expect(classifyStartQuery('   ')).toBeUndefined()
    expect(classifyStartQuery('https://example.com/docs')).toEqual({ kind: 'url', url: 'https://example.com/docs' })
    expect(classifyStartQuery('localhost:4173/login')).toEqual({ kind: 'url', url: 'http://localhost:4173/login' })
    expect(classifyStartQuery('acme.dev/status')).toEqual({ kind: 'url', url: 'https://acme.dev/status' })
    expect(classifyStartQuery('src/auth/login.ts')).toEqual({ kind: 'file', query: 'src/auth/login.ts' })
    expect(classifyStartQuery('retry budget')).toEqual({ kind: 'file', query: 'retry budget' })
  })
})

describe('StartGuide', () => {
  const status = {
    ok: true, isRepo: true, branch: 'main', upstream: null, ahead: 0, behind: 0,
    staged: [{ path: 'src/auth/retry.ts', status: 'M', added: 5, deleted: 1 }],
    unstaged: [{ path: 'src/auth/login.ts', status: 'M', added: 12, deleted: 4 }, { path: 'gone.ts', status: 'D', added: 0, deleted: 3 }],
    untracked: [{ path: 'src/auth/timeout.ts', status: '?', added: 10, deleted: 0 }],
  }

  function mount(body: unknown, output?: string) {
    const jobs = output === undefined
      ? { rows: {}, observed: {} }
      : { rows: { s1: [{ id: 'job-1', status: 'running' }] }, observed: { 'job-1': { text: output } } }
    const observeJob = vi.fn(() => () => undefined)
    const openTab = vi.fn()
    const tabInfo = makeTabInfo(openTab)
    const props = {
      sessionId: 's1' as SessionId,
      useTabInfo: () => tabInfo,
      fetcher: async () => new Response(JSON.stringify(body), { status: 200 }),
      searchFiles: async (_session: SessionId, query: string) => query === 'readme' ? ['docs/readme.md'] : [],
      watchJobs: () => () => undefined,
      observeJob,
      useTabTypes: <T,>(select: (types: readonly never[]) => T): T => select([]),
      hasTool: () => true,
      useJobs: <T,>(select: (snapshot: typeof jobs) => T): T => select(jobs),
      t: makeTranslator(),
    } as never as StartGuideProps
    const view = render(<StartGuide {...props} />)
    const row = (kind: string) => view.container.querySelectorAll<HTMLElement>(`[data-workbench-suggestion="${kind}"]`)
    const input = view.container.querySelector('[data-workbench-start-input]') as HTMLInputElement
    return { view, openTab, row, input, observeJob }
  }

  it('offers the tools it has, with the change count, and the first changed files', async () => {
    const { view, openTab, row } = mount(status)
    await waitFor(() => { expect(row('file')).toHaveLength(2) })
    expect([...view.container.querySelectorAll('[data-workbench-launcher]')].map(tool => tool.textContent))
      .toEqual(['Browser', 'Files', 'Terminal', expect.stringContaining('3 changed'), 'Side chat', 'Computer'])
    fireEvent.click(row('file')[0]!)
    expect(openTab).toHaveBeenLastCalledWith('files', { replaceTab: true, params: { path: 'src/auth/login.ts' } })
    fireEvent.click(view.container.querySelector('[data-workbench-launcher="terminal"]')!)
    expect(openTab).toHaveBeenLastCalledWith('terminal', { replaceTab: true })
  })

  it('opens an address, a matching file, or a file search on Enter, and clears on Escape', async () => {
    const { openTab, row, input } = mount(status)
    await waitFor(() => { expect(row('file')).toHaveLength(2) })
    const submit = (value: string): void => {
      fireEvent.change(input, { target: { value } })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    submit('localhost:4173')
    expect(openTab).toHaveBeenLastCalledWith('browser', { replaceTab: true, params: { url: 'http://localhost:4173' } })
    submit('timeout')
    expect(openTab).toHaveBeenLastCalledWith('files', { replaceTab: true, params: { path: 'src/auth/timeout.ts' } })
    submit('missing')
    expect(openTab).toHaveBeenLastCalledWith('files', { replaceTab: true, params: { query: 'missing' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('')
  })

  it('lists workspace files the search finds for a term', async () => {
    const { openTab, row, input } = mount(status)
    fireEvent.change(input, { target: { value: 'readme' } })
    await waitFor(() => { expect(row('file')).toHaveLength(1) })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(openTab).toHaveBeenLastCalledWith('files', { replaceTab: true, params: { path: 'docs/readme.md' } })
  })

  it('matches changed files when the person types Windows backslash separators', async () => {
    const { openTab, row, input } = mount(status)
    await waitFor(() => { expect(row('file')).toHaveLength(2) })
    fireEvent.change(input, { target: { value: 'src\\auth\\timeout.ts' } })
    await waitFor(() => { expect(row('file')).toHaveLength(1) })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(openTab).toHaveBeenLastCalledWith('files', { replaceTab: true, params: { path: 'src/auth/timeout.ts' } })
  })

  it('suggests the site a running task serves before the files', async () => {
    const { view, openTab, row, observeJob } = mount(status, '\u001b[32mLocal\u001b[0m  http://0.0.0.0:5173/login.\n')
    await waitFor(() => { expect(row('file')).toHaveLength(2) })
    expect(observeJob).toHaveBeenCalledWith('s1', 'job-1')
    expect([...view.container.querySelectorAll('[data-workbench-suggestion]')].map(node => node.getAttribute('data-workbench-suggestion')))
      .toEqual(['site', 'file', 'file'])
    expect(row('site')[0]!.textContent).toBe('localhost:5173/loginWebsite')
    fireEvent.click(row('site')[0]!)
    expect(openTab).toHaveBeenLastCalledWith('browser', { replaceTab: true, params: { url: 'http://localhost:5173/login' } })
  })

  it('keeps the query through other keys, finds a running site by name and falls back to a file search', async () => {
    const { openTab, row, input, view } = mount(status, 'Local http://0.0.0.0:5173/')
    await waitFor(() => { expect(row('site')).toHaveLength(1) })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(openTab).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '5173' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(openTab).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(openTab).toHaveBeenLastCalledWith('browser', { replaceTab: true, params: { url: 'http://localhost:5173/' } })
    fireEvent.change(input, { target: { value: 'nothing-here' } })
    fireEvent.click(view.container.querySelector('[data-workbench-suggestion="find"]')!)
    expect(openTab).toHaveBeenLastCalledWith('files', { replaceTab: true, params: { query: 'nothing-here' } })
    fireEvent.change(input, { target: { value: 'https://example.com' } })
    fireEvent.click(view.container.querySelector('[data-workbench-suggestion="address"]')!)
    expect(openTab).toHaveBeenLastCalledWith('browser', { replaceTab: true, params: { url: 'https://example.com' } })
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(view.container.querySelector('[data-workbench-launcher="review"]')!)
    expect(openTab).toHaveBeenLastCalledWith('review', { replaceTab: true })
  })

  it('shows the tools when Git or the file search cannot answer, and drops answers after closing', async () => {
    const answers = { fetcher: (): Promise<Response> => Promise.reject(new Error('offline')),
      search: (): Promise<string[]> => Promise.reject(new Error('offline')) }
    const tabInfo = makeTabInfo(vi.fn())
    const props = () => ({
      sessionId: 's1' as SessionId, useTabInfo: () => tabInfo,
      fetcher: () => answers.fetcher(), searchFiles: () => answers.search(),
      watchJobs: () => () => undefined, observeJob: () => () => undefined,
      useJobs: <T,>(select: (snapshot: unknown) => T): T => select({ rows: {}, observed: {} }),
      useTabTypes: <T,>(select: (types: readonly never[]) => T): T => select([]),
      hasTool: () => true,
      t: makeTranslator(),
    } as never as StartGuideProps)
    const failed = render(<StartGuide {...props()} />)
    const field = (view: typeof failed): HTMLInputElement => view.container.querySelector('[data-workbench-start-input]')!
    fireEvent.change(field(failed), { target: { value: 'readme' } })
    await waitFor(() => { expect(failed.container.querySelector('[data-workbench-suggestion="find"]')).not.toBeNull() })
    failed.unmount()

    for (const settle of ['resolve', 'reject'] as const) {
      const pendingGit = Promise.withResolvers<Response>()
      const pendingSearch = Promise.withResolvers<string[]>()
      answers.fetcher = () => pendingGit.promise
      answers.search = () => pendingSearch.promise
      const closed = render(<StartGuide {...props()} />)
      fireEvent.change(field(closed), { target: { value: 'readme' } })
      closed.unmount()
      await act(async () => {
        if (settle === 'resolve') {
          pendingGit.resolve(Response.json(status))
          pendingSearch.resolve(['late.md'])
        } else {
          pendingGit.reject(new Error('late'))
          pendingSearch.reject(new Error('late'))
        }
      })
    }
    expect(document.body.textContent).toBe('')
  })

  it('shows the tools alone outside a repository', async () => {
    const { view, row } = mount({ ok: true, isRepo: false })
    expect(view.container.querySelectorAll('[data-workbench-launcher]')).toHaveLength(6)
    await waitFor(() => { expect(row('file')).toHaveLength(0) })
  })
})

describe('ReviewTab', () => {
  it('reads the repository again from a failed load without raw git output and eliminates :has() in Workbench.module.css', async () => {
    const workbenchCss = readFileSync(
      join(process.cwd(), 'packages/experimental/client-ui-session-workbench/src/client/Workbench.module.css'), 'utf8',
    )
    expect(workbenchCss).not.toContain(':has(')
    expect(workbenchCss).toContain('@container review (max-width: 570px)')

    const fetcher = vi.fn<WorkbenchFetch>(async () => new Response(JSON.stringify({ ok: false, error: 'index.lock exists' }), { status: 200 }))
    const props = { sessionId: 's1' as SessionId, fetcher, t: makeTranslator() } as never as ReviewTabProps
    const view = render(<ReviewTab {...props} />)
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).toContain(en['review.error.load'])
      expect(view.getByRole('alert').textContent).not.toContain('index.lock exists')
    })
    fireEvent.click(view.getByRole('button', { name: en['review.retry'] }))
    await waitFor(() => { expect(fetcher).toHaveBeenCalledTimes(2) })
  })

  it('renders branch, file groups, unified/split diff, and sends comments to chat', async () => {
    const sendToChat = vi.fn(async () => undefined)
    const insertIntoDraft = vi.fn()
    const fetcher: WorkbenchFetch = async (input) => {
      if (input.startsWith('api/workbench.git.status')) {
        return new Response(JSON.stringify({
          ok: true,
          isRepo: true,
          branch: 'main',
          upstream: 'origin/main',
          ahead: 1,
          behind: 0,
          staged: [{ path: 'src/auth/retry.ts', status: 'M', added: 4, deleted: 1 }],
          unstaged: [{ path: 'src/auth/login.ts', status: 'M', added: 12, deleted: 4 }],
          untracked: [],
        }), { status: 200 })
      }
      if (input.startsWith('api/workbench.git.diff')) {
        return new Response(JSON.stringify({
          ok: true,
          path: 'src/auth/login.ts',
          staged: false,
          raw: '@@ -12,2 +12,3 @@\n-const timeout = 8000\n+const budget = 14000\n+const timeout = budget\n',
          hunks: [{
            oldStart: 12,
            oldLines: 2,
            newStart: 12,
            newLines: 3,
            header: '@@ -12,2 +12,3 @@',
            lines: [
              { type: 'del', oldNo: 12, text: 'const timeout = 8000' },
              { type: 'add', newNo: 12, text: 'const budget = 14000' },
              { type: 'add', newNo: 13, text: 'const timeout = budget' },
            ],
          }],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const props = {
      sessionId: 's1' as SessionId,
      sendToChat,
      insertIntoDraft,
      fetcher,
      t: makeTranslator(),
    } as never as ReviewTabProps

    const view = render(<ReviewTab {...props} />)

    await waitFor(() => {
      expect(view.container.querySelector('[data-workbench-git-branch]')?.textContent).toContain('main')
      expect(view.container.textContent).toContain('const budget = 14000')
    })

    // Switch to Split diff mode.
    const splitBtn = Array.from(view.container.querySelectorAll('button')).find(btn => btn.textContent === 'Split')!
    fireEvent.click(splitBtn)
    expect(view.container.querySelector('[data-workbench-diff-view="split"]')).not.toBeNull()

    // Select a line and submit a Comment to Chat.
    const row = view.container.querySelector('tbody tr')!
    fireEvent.click(row)
    const commentInput = view.container.querySelector('[data-workbench-comment-input]') as HTMLInputElement
    fireEvent.change(commentInput, { target: { value: 'Should this cap at 20s?' } })
    fireEvent.submit(commentInput.closest('form')!)

    await waitFor(() => {
      expect(sendToChat).toHaveBeenCalledWith('s1', '`src/auth/login.ts:12`\nShould this cap at 20s?')
    })
  })

  it('discards a file only after a confirmation that names what is lost', async () => {
    const actions: unknown[] = []
    const fetcher: WorkbenchFetch = async (input, init) => {
      if (input.startsWith('api/workbench.git.status')) {
        return new Response(JSON.stringify({
          ok: true,
          isRepo: true,
          branch: 'main',
          upstream: null,
          ahead: 0,
          behind: 0,
          staged: [],
          unstaged: [
            { path: 'src/login.ts', status: 'M', added: 12, deleted: 4 },
            { path: 'logo.png', status: 'M', added: 0, deleted: 0, binary: true },
          ],
          untracked: [{ path: 'notes.txt', status: '?', added: 3, deleted: 0 }],
        }), { status: 200 })
      }
      if (input.startsWith('api/workbench.git.act')) actions.push(JSON.parse(init?.body as string))
      return new Response(JSON.stringify({ ok: true, hunks: [] }), { status: 200 })
    }
    const props = {
      sessionId: 's1' as SessionId,
      sendToChat: vi.fn(),
      insertIntoDraft: vi.fn(),
      fetcher,
      t: makeTranslator(),
    } as never as ReviewTabProps
    const view = render(<ReviewTab {...props} />)
    const discardButtons = await waitFor(() => {
      const found = view.getAllByRole('button', { name: en['review.action.discard'] })
      expect(found).toHaveLength(3)
      return found
    })
    const dialog = (): HTMLElement | null => document.querySelector('[role="dialog"]')

    fireEvent.click(discardButtons[0]!)
    expect(dialog()?.textContent).toContain('src/login.ts')
    expect(dialog()?.textContent).toContain('+12 −4')
    fireEvent.click(view.getAllByRole('button', { name: en['review.discard.cancel'] }).at(-1)!)
    expect(dialog()).toBeNull()

    fireEvent.click(discardButtons[1]!)
    expect(dialog()?.textContent).toContain('binary file logo.png')
    fireEvent.keyDown(dialog()!, { key: 'Escape' })
    expect(dialog()).toBeNull()
    expect(actions).toEqual([])

    fireEvent.click(discardButtons[2]!)
    expect(dialog()?.textContent).toContain('notes.txt is not tracked by Git')
    fireEvent.click(view.getByRole('button', { name: en['review.discard.delete'] }))
    expect(dialog()).toBeNull()
    await waitFor(() => {
      expect(actions).toEqual([{ sessionId: 's1', action: 'discard', path: 'notes.txt' }])
    })
  })

  it('keeps a comment that could not be sent and drops the difference of the previous file', async () => {
    const fetcher: WorkbenchFetch = async (input) => {
      if (input.startsWith('api/workbench.git.status')) {
        return Response.json({
          ok: true, isRepo: true, branch: 'main', upstream: null, ahead: 0, behind: 0, staged: [], untracked: [],
          unstaged: [{ path: 'a.ts', status: 'M', added: 1, deleted: 0 }, { path: 'b.ts', status: 'M', added: 1, deleted: 0 }],
        })
      }
      if (input.includes('path=b.ts')) throw new Error('offline')
      return Response.json({
        ok: true, path: 'a.ts', staged: false, raw: '',
        hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, header: '@@', lines: [{ type: 'add', newNo: 1, text: 'line of a' }] }],
      })
    }
    const props = {
      sessionId: 's1' as SessionId,
      sendToChat: vi.fn(async () => { throw new Error('not sent') }),
      insertIntoDraft: vi.fn(),
      fetcher,
      t: makeTranslator(),
    } as never as ReviewTabProps
    const view = render(<ReviewTab {...props} />)
    await view.findByText('line of a')
    const input = view.container.querySelector('[data-workbench-comment-input]') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Why this line?' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).not.toContain('not sent')
    })
    expect(input.value).toBe('Why this line?')
    fireEvent.click(view.getByRole('button', { name: 'b.ts' }))
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).toContain(en['review.error.diff'])
      expect(view.getByRole('alert').textContent).not.toContain('offline')
    })
    expect(view.queryByText('line of a')).toBeNull()
  })

  async function commentField(sendToChat: ReviewTabProps['sendToChat']) {
    const fetcher: WorkbenchFetch = async input => Response.json(input.startsWith('api/workbench.git.status')
      ? { ok: true, isRepo: true, branch: 'main', upstream: null, ahead: 0, behind: 0, staged: [], untracked: [],
        unstaged: [{ path: 'a.ts', status: 'M', added: 1, deleted: 0 }] }
      : { ok: true, path: 'a.ts', staged: false, raw: '', hunks: [] })
    const props = { sessionId: 's1' as SessionId, sendToChat, insertIntoDraft: vi.fn(), fetcher, t: makeTranslator() } as never as ReviewTabProps
    const view = render(<ReviewTab {...props} />)
    const input = await waitFor(() => {
      const found = view.container.querySelector<HTMLInputElement>('[data-workbench-comment-input]')
      expect(found).not.toBeNull()
      return found!
    })
    return { view, input }
  }

  it('names a comment that could not be sent for no stated reason', async () => {
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A rejection may carry any value.
    const { view, input } = await commentField(() => Promise.reject('closed'))
    fireEvent.change(input, { target: { value: 'Why?' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(view.getByRole('alert').textContent).toContain(en['review.error.action']) })
  })

  it('keeps the comment typed while an earlier one failed to send', async () => {
    const sent = Promise.withResolvers<undefined>()
    const { input } = await commentField(() => sent.promise)
    fireEvent.change(input, { target: { value: 'First' } })
    fireEvent.submit(input.closest('form')!)
    fireEvent.change(input, { target: { value: 'Second' } })
    await act(async () => { sent.reject(new Error('offline')) })
    expect(input.value).toBe('Second')
  })

  it('pairs del and add runs cleanly in buildSplitRows', () => {
    const rows = buildSplitRows([
      { type: 'ctx', oldNo: 1, newNo: 1, text: 'a' },
      { type: 'del', oldNo: 2, text: 'old' },
      { type: 'add', newNo: 2, text: 'new1' },
      { type: 'add', newNo: 3, text: 'new2' },
    ])
    expect(rows).toHaveLength(3)
    expect(rows[0]?.left?.text).toBe('a')
    expect(rows[1]?.left?.text).toBe('old')
    expect(rows[1]?.right?.text).toBe('new1')
    expect(rows[2]?.left).toBeUndefined()
    expect(rows[2]?.right?.text).toBe('new2')
  })
})
