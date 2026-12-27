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
import { WorkerTab } from '../src/client/workers/WorkerTab.tsx'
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

describe('CLI worker keyboard, IME 229, and localized error bar', () => {
  it('closes the WorkerDock list on Escape and renders localized ErrorBar dismissal', () => {
    const dismissError = vi.fn()
    const run = {
      runId: 'hrun-1',
      harnessId: 'codex',
      conversation: 'session:s1',
      status: 'running',
      label: 'Check build',
      createdAt: 1_000,
      cwd: String.raw`C:\Users\dev\repo`,
    } as HarnessRunRecord
    const state = {
      agents: [agent('codex', { displayName: 'Codex' })],
      runs: [run],
      approvals: [],
      transcripts: {},
      checking: false,
      error: 'worker.actionFailed',
      kept: [],
      cleared: [],
    }
    render(
      createElement(WorkerDock, {
        sessionId: 's1',
        inputActions: { captureInsertion: () => ({}), insertText: () => true },
        useWorkers: <T,>(select: (v: typeof state) => T) => select(state),
        openWorker: vi.fn(),
        stop: async () => true,
        clearMention: vi.fn(),
        clearFinished: vi.fn(),
        dismissError,
        t: tZh,
      } as never),
    )
    expect(screen.getByRole('alert').textContent).toBe(zh['worker.actionFailed'])
    fireEvent.click(screen.getByRole('button', { name: /1 个运行中/ }))
    expect(screen.getByRole('list', { name: zh['worker.title'] })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('list', { name: zh['worker.title'] })).toBeNull()
  })

  it('says in words why a program failed, offers to sign in, and keeps what a program wrote itself', () => {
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
      return screen.getByRole('alert').textContent
    }
    expect(show('subagent-acp: Subagent failure (provider: ACP; stage: new-session; category: sign-in)')).toContain('Antigravity is not signed in.')
    fireEvent.click(screen.getByRole('button', { name: en['worker.signIn'] }))
    expect(signIn).toHaveBeenCalledWith('agy')
    cleanup()
    expect(show('Subagent failure (provider: ACP; stage: process; category: process-exit; exit code: 1)')).toContain('stopped before it finished')
    expect(screen.queryByRole('button', { name: en['worker.signIn'] })).toBeNull()
    cleanup()
    expect(show('Quota used up until 18:00')).toBe('Quota used up until 18:00')
  })

  it('ignores IME keyCode 229 on Enter in WorkerTab composer and ModelChoice text input', () => {
    const onChange = vi.fn()
    render(<ModelChoice value="" models={undefined} label="Model" defaultLabel="Default" onChange={onChange} />)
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
})
