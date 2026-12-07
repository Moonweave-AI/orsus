// @vitest-environment jsdom
/**
 * Client unit tests for StartGuide URL/file routing, launcher items, live context sections,
 * and ReviewTab diff rendering, split mode, and Comment-to-Chat actions.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import type { SidebarRightOpenTab, SidebarRightTabInfo, TabId } from '@moonweaveai/cantilune-client-ui-sidebar-right/client'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { JobsSnapshot } from '@moonweaveai/cantilune-api-job-controller/client'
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
    sidebar: { expanded: true, fullscreen: false },
    panel: { id: 'pane-1' as never },
    tab: {
      id: 'tab-1' as TabId,
      kind: 'guide',
      contentId: 'sidebar://guide',
      title: 'Start',
      visible: true,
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
  it('renders all six launchers, live changed badge, and routes search inputs', async () => {
    const openTab = vi.fn()
    const openPlugins = vi.fn()
    const focusTab = vi.fn()
    const openSubagent = vi.fn()
    const openTabsStore = createSnapshotStore<readonly SidebarRightOpenTab[]>([
      { sessionId: 's1' as SessionId, tabId: 'side-1' as TabId, kind: 'side-chat', contentId: 'sidebar://side-chat/1' },
      { sessionId: 's1' as SessionId, tabId: 'term-1' as TabId, kind: 'terminal', contentId: 'sidebar://terminal/1' },
    ])
    const jobsStore = createSnapshotStore<JobsSnapshot>({ rows: {}, observed: {} })
    const fetcher: WorkbenchFetch = async () => new Response(JSON.stringify({
      ok: true,
      isRepo: true,
      branch: 'main',
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [{ path: 'src/auth/retry.ts', status: 'M', added: 5, deleted: 1 }],
      unstaged: [{ path: 'src/auth/login.ts', status: 'M', added: 12, deleted: 4 }],
      untracked: [{ path: 'src/auth/timeout.ts', status: '?', added: 10, deleted: 0 }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })

    const tabInfo = makeTabInfo(openTab)
    const props = {
      sessionId: 's1' as SessionId,
      useTabInfo: () => tabInfo,
      useOpenTabs: <T,>(selector: (tabs: readonly SidebarRightOpenTab[]) => T) => selector(openTabsStore.getSnapshot()),
      useJobs: <T,>(selector: (snapshot: JobsSnapshot) => T) => selector(jobsStore.getSnapshot()),
      useProjection: () => undefined,
      openPlugins,
      focusTab,
      openSubagent,
      fetcher,
      t: makeTranslator(),
    } as never as StartGuideProps

    const view = render(<StartGuide {...props} />)

    await waitFor(() => {
      expect(view.container.querySelector('[data-workbench-review-badge]')?.textContent).toBe('3 changed')
    })

    for (const key of ['review', 'files', 'terminal', 'browser', 'side-chat', 'plugins']) {
      expect(view.container.querySelector(`[data-workbench-launcher="${key}"]`)).not.toBeNull()
    }

    const input = view.container.querySelector('[data-workbench-start-input]') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'localhost:4173' } })
    fireEvent.submit(input.closest('form')!)
    expect(openTab).toHaveBeenCalledWith('browser', { replaceTab: true, params: { url: 'http://localhost:4173' } })

    fireEvent.change(input, { target: { value: 'login.ts' } })
    fireEvent.submit(input.closest('form')!)
    expect(openTab).toHaveBeenCalledWith('files', { replaceTab: true, params: { query: 'login.ts' } })

    fireEvent.click(view.container.querySelector('[data-workbench-launcher="plugins"]')!)
    expect(openPlugins).toHaveBeenCalledTimes(1)

    // Live Side Questions and Background Tasks sections focus existing tabs.
    const sideSection = view.container.querySelector('[data-workbench-section="side-questions"]')
    expect(sideSection).not.toBeNull()
    fireEvent.click(sideSection!.querySelector('button')!)
    expect(focusTab).toHaveBeenCalledWith('s1', 'side-1')
  })
})

describe('ReviewTab', () => {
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
