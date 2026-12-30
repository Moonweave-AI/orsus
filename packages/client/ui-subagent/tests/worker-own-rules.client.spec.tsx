// @vitest-environment jsdom
/** What the settings page and the `@` list say about a CLI that cannot ask before it changes files. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { HarnessDescriptor, HarnessRunRecord } from '@moonweaveai/orsus-subagent/harness-types'
import { en, zh } from '../src/client/locales.ts'
import { AgentsSection } from '../src/client/workers/AgentsSection.tsx'
import { ModelChoice } from '../src/client/workers/ModelChoice.tsx'
import { WorkerDock } from '../src/client/workers/WorkerDock.tsx'
import { WorkerTab, WorkerTabTitle } from '../src/client/workers/WorkerTab.tsx'
import { cliMentionRows } from '../src/client/workers/mentions.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const tZh = makeTranslate(zh)

const agent = (id: string, patch: Partial<HarnessDescriptor>): HarnessDescriptor => ({
  id, displayName: id, installed: true, enabled: true, custom: false, health: 'ready', protocol: 'acp',
  capabilities: { approvalForwarding: true }, ...patch,
} as HarnessDescriptor)

const cannotAsk = { protocol: 'cli', capabilities: { approvalForwarding: false } } as Partial<HarnessDescriptor>

describe('a CLI that cannot ask', () => {
  it('says so in the settings, without the permission control, and offers reading where it can', () => {
    const agents = [
      agent('asks', {}),
      agent('writes', { ...cannotAsk, enabled: false }),
      agent('reads', { ...cannotAsk, canOnlyRead: true }),
    ]
    const state = { agents, checking: false, error: undefined }
    const props = {
      close: () => {}, t, useWorkers: <T,>(select: (value: typeof state) => T) => select(state),
      check: async () => {}, update: async () => true, add: async () => true, remove: async () => true,
      dismissError: () => {}, signIn: () => true,
    }
    const { container } = render(createElement(AgentsSection, props as never))
    const row = (id: string) => container.querySelector(`[data-agent="${id}"]`)!
    expect(row('asks').textContent).toContain(en['worker.permission.ask'])
    expect(row('asks').textContent).not.toContain(en['worker.ownRules'])
    expect(row('writes').textContent).toContain(en['worker.ownRules'])
    expect(row('reads').textContent).toContain(en['worker.onlyReads'])
    expect(row('reads').textContent).not.toContain(en['worker.permission.ask'])
    expect(screen.getByText(en['worker.access.write'])).toBeTruthy()
  })

  it('says so where one is named, and is not offered while off', () => {
    const workers = createSnapshotStore({ agents: [agent('crush', cannotAsk), agent('amp', { ...cannotAsk, enabled: false })] })
    const rows = cliMentionRows(workers, t)
    expect(rows.getSnapshot().map(row => [row.id, row.detail])).toEqual([['crush', en['worker.ownRules']]])
    expect(rows.getSnapshot()).toBe(rows.getSnapshot())
  })
})

describe('CLI worker dock, plain failure copy, and IME 229', () => {
  it('renders no floating pill above the composer while still inserting requested @CLI mentions', () => {
    const clearMention = vi.fn()
    const insertReference = vi.fn()
    const captureInsertion = vi.fn(() => ({ anchor: 0 }))
    const codex = agent('codex', { displayName: 'Codex' })
    const run = {
      runId: 'hrun-1',
      harnessId: 'codex',
      conversation: 'session:s1',
      status: 'completed',
      label: 'Check build',
      createdAt: 1_000,
      endedAt: 3_000,
      cwd: String.raw`C:\Users\dev\repo`,
    } as HarnessRunRecord
    const state = {
      agents: [codex],
      runs: [run],
      approvals: [],
      transcripts: {},
      mention: { sessionId: 's1', agent: codex },
      checking: false,
      error: 'worker.actionFailed',
      kept: [],
      cleared: [],
    }
    const { container } = render(
      createElement(WorkerDock, {
        sessionId: 's1',
        inputActions: { captureInsertion, insertReference },
        useWorkers: <T,>(select: (v: typeof state) => T) => select(state),
        clearMention,
        t: tZh,
      } as never),
    )
    expect(container.innerHTML).toBe('')
    expect(container.querySelector('[data-worker-pill]')).toBeNull()
    expect(insertReference).toHaveBeenCalledOnce()
    expect(clearMention).toHaveBeenCalledOnce()
  })

  it('says in words why a program failed, offers to sign in, and keeps raw CLI diagnostics behind details', () => {
    const signIn = vi.fn(() => true)
    const show = (text: string) => {
      const run = { runId: 'hrun-3', harnessId: 'antigravity', status: 'failed', label: 'x', createdAt: 1, endedAt: 2, cwd: '/w' } as HarnessRunRecord
      const state = {
        agents: [agent('antigravity', { displayName: 'Antigravity', signInCommand: 'agy' })], runs: [run], approvals: [],
        transcripts: { 'hrun-3': [{ kind: 'error', text }] }, checking: false, error: undefined, kept: [], cleared: [],
      }
      render(createElement(WorkerTab, {
        useResource: () => ({ value: { runId: 'hrun-3' } }), useTabInfo: () => ({ tab: { contentId: 'x' } }),
        useWorkers: <T,>(select: (v: typeof state) => T) => select(state), watchTranscript: () => () => {}, signIn, t,
      } as never))
      return screen.getByRole('alert')
    }
    expect(show('subagent-acp: Subagent failure (provider: ACP; stage: new-session; category: sign-in)').textContent)
      .toContain('Antigravity is not signed in.')
    fireEvent.click(screen.getByRole('button', { name: en['worker.signIn'] }))
    expect(signIn).toHaveBeenCalledWith('agy')
    cleanup()
    expect(show('Subagent failure (provider: ACP; stage: process; category: process-exit; exit code: 1)').textContent)
      .toContain('stopped before it finished')
    expect(screen.queryByRole('button', { name: en['worker.signIn'] })).toBeNull()
    cleanup()
    const unknownAlert = show('STDERR: unhandled EPIPE stack trace')
    const summaryText = unknownAlert.textContent?.replace(unknownAlert.querySelector('details')?.textContent ?? '', '') ?? ''
    expect(summaryText).toContain('Antigravity')
    expect(summaryText).not.toContain('STDERR')
    expect(unknownAlert.querySelector('details')?.textContent).toContain('STDERR: unhandled EPIPE stack trace')
  })

  it('ignores IME keyCode 229 on Enter in WorkerTab composer and ModelChoice text input', () => {
    const onChange = vi.fn()
    render(<ModelChoice value="" models={undefined} label="Model" defaultLabel="Default" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Model' }))
    const modelInput = screen.getByRole('textbox', { name: 'Model' })
    fireEvent.change(modelInput, { target: { value: 'gpt-5' } })
    fireEvent.keyDown(modelInput, { key: 'Enter', keyCode: 229 })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(modelInput, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('gpt-5')
    cleanup()

    const send = vi.fn(async () => true)
    const run = {
      runId: 'hrun-2',
      harnessId: 'codex',
      status: 'running',
      label: 'Check',
      createdAt: 1_000,
      cwd: String.raw`C:\Users\dev\repo`,
    } as HarnessRunRecord
    const state = {
      agents: [agent('codex', { displayName: 'Codex' })],
      runs: [run],
      approvals: [],
      transcripts: {},
      checking: false,
      error: undefined,
      kept: [],
      cleared: [],
    }
    render(
      createElement(WorkerTab, {
        useResource: () => ({ value: { runId: 'hrun-2' } }),
        useTabInfo: () => ({ tab: { contentId: 'orsus-resource://cliworker/run/hrun-2' } }),
        useWorkers: <T,>(select: (v: typeof state) => T) => select(state),
        watchTranscript: () => () => {},
        send,
        stop: async () => true,
        answer: async () => true,
        keep: vi.fn(),
        chooseModel: async () => true,
        allowConversation: async () => true,
        dismissError: vi.fn(),
        t: tZh,
      } as never),
    )
    const box = screen.getByRole('textbox', { name: '给 Codex 发消息' })
    fireEvent.change(box, { target: { value: '你好' } })
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
    expect(send).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(send).toHaveBeenCalledWith('hrun-2', '你好')
    expect(screen.getByText('repo')).toBeTruthy()
  })

  it('says that a program found only inside WSL has to be installed in Windows', () => {
    const state = {
      agents: [agent('codex', { installed: false, readiness: 'wsl-only' }), agent('claude-code', { installed: false, readiness: 'not-installed' })],
      checking: false, error: undefined,
    }
    const { container } = render(createElement(AgentsSection, {
      close: () => {}, t,
      useWorkers: <T,>(select: (value: typeof state) => T) => select(state),
      check: async () => {}, update: async () => true, add: async () => true, remove: async () => true,
      dismissError: () => {}, signIn: () => true,
    } as never))
    expect(container.querySelector('[data-agent="codex"]')!.textContent).toContain('Only installed inside WSL')
    expect(container.querySelector('[data-agent="claude-code"]')!.textContent).not.toContain('WSL')
  })

  it('surfaces needs-update readiness and updateCommand in settings and failed worker tabs', () => {
    const signIn = vi.fn(() => true)
    const outdated = agent('codex', {
      displayName: 'Codex',
      version: '0.1.0',
      readiness: 'needs-update',
      needsUpdate: true,
      updateCommand: 'npm install -g @openai/codex@latest',
    })
    const settingsState = { agents: [outdated], checking: false, error: undefined }
    const { container } = render(createElement(AgentsSection, {
      close: () => {},
      t,
      useWorkers: <T,>(select: (value: typeof settingsState) => T) => select(settingsState),
      check: async () => {},
      update: async () => true,
      add: async () => true,
      remove: async () => true,
      dismissError: () => {},
      signIn,
    } as never))
    const row = container.querySelector('[data-agent="codex"]')!
    expect(row.textContent).toContain('Needs update')
    expect(row.textContent).toContain('0.1.0')
    expect(row.textContent).toContain('npm install -g @openai/codex@latest')
    fireEvent.click(screen.getByRole('button', { name: 'Update in terminal' }))
    expect(signIn).toHaveBeenCalledWith('npm install -g @openai/codex@latest')
    cleanup()

    const run = {
      runId: 'hrun-4',
      harnessId: 'codex',
      status: 'failed',
      label: 'Check',
      createdAt: 1,
      endedAt: 2,
      cwd: '/w',
    } as HarnessRunRecord
    const tabState = {
      agents: [outdated],
      runs: [run],
      approvals: [],
      transcripts: { 'hrun-4': [{ kind: 'error', text: 'subagent-codex: Product subagent failure (product: Codex; stage: initialize; category: too-old; exit code: 2)' }] },
      checking: false,
      error: undefined,
      kept: [],
      cleared: [],
    }
    render(createElement(WorkerTab, {
      useResource: () => ({ value: { runId: 'hrun-4' } }),
      useTabInfo: () => ({ tab: { contentId: 'x' } }),
      useWorkers: <T,>(select: (v: typeof tabState) => T) => select(tabState),
      watchTranscript: () => () => {},
      signIn,
      t,
    } as never))
    fireEvent.click(screen.getByRole('button', { name: 'Update in terminal' }))
    expect(signIn).toHaveBeenCalledTimes(2)
  })

  it('renders product title in WorkerTabTitle, hides raw UUID paths, and toggles context pill without keep-open header', () => {
    const allowConversation = vi.fn(async () => true)
    const run = {
      runId: 'hrun-5',
      harnessId: 'codex',
      status: 'running',
      label: 'Refactor',
      createdAt: Date.now() - 5_000,
      cwd: '/tmp/9c858698-1234-4567-89ab-cdef01234567',
      conversation: 'session:s-1',
      readConversation: false,
    } as HarnessRunRecord
    const state = {
      agents: [agent('codex', { displayName: 'Codex' })],
      runs: [run],
      approvals: [],
      transcripts: { 'hrun-5': [{ kind: 'user', text: 'Fix bug' }, { kind: 'text', text: '**Done**' }] },
      checking: false,
      error: undefined,
      kept: [],
      cleared: [],
    }
    const { container: titleContainer } = render(createElement(WorkerTabTitle, {
      useResource: () => ({ value: { runId: 'hrun-5' } }),
      useTabInfo: () => ({ tab: { contentId: 'x', title: 'Worker' } }),
      useWorkers: <T,>(select: (v: typeof state) => T) => select(state),
      t: tZh,
    } as never))
    expect(titleContainer.textContent).toContain('Codex')
    cleanup()

    const { container } = render(createElement(WorkerTab, {
      useResource: () => ({ value: { runId: 'hrun-5' } }),
      useTabInfo: () => ({ tab: { contentId: 'x' } }),
      useWorkers: <T,>(select: (v: typeof state) => T) => select(state),
      watchTranscript: () => () => {},
      send: async () => true,
      stop: async () => true,
      answer: async () => true,
      keep: vi.fn(),
      chooseModel: async () => true,
      allowConversation,
      dismissError: vi.fn(),
      t: tZh,
    } as never))
    expect(screen.queryByRole('button', { name: zh['worker.keepOpen'] })).toBeNull()
    expect(container.textContent).toContain(zh['worker.workspace.temp'])
    expect(container.textContent).not.toContain('9c858698')
    const contextPill = screen.getByRole('button', { name: zh['worker.read.isolated'] })
    fireEvent.click(contextPill)
    expect(allowConversation).toHaveBeenCalledWith('hrun-5', true)
  })
})
