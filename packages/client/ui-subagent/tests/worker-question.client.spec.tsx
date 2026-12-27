// @vitest-environment jsdom
/** A CLI worker's permission question: what will happen, and the answers it takes. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { HarnessPendingApproval, HarnessRunRecord } from '@moonweaveai/orsus-subagent/harness-types'
import { zh } from '../src/client/locales.ts'
import { WorkerTab } from '../src/client/workers/WorkerTab.tsx'

afterEach(cleanup)

const run = { runId: 'hrun-1', harnessId: 'codex', status: 'running', label: 'x', createdAt: 1, cwd: '/w' } as HarnessRunRecord
const base = {
  approvalId: 'a', runId: 'hrun-1', harnessId: 'codex', toolName: 'commandExecution', riskLevel: 'medium',
  reason: 'codex wants to run the command: docker ps', createdAt: 1,
} as const

function show(question: HarnessPendingApproval) {
  const answer = vi.fn(async () => true)
  const state = {
    agents: [], runs: [run], approvals: [question], transcripts: {}, checking: false, error: undefined, kept: [], cleared: [],
  }
  const { container } = render(createElement(WorkerTab, {
    useResource: () => ({ value: { runId: 'hrun-1' } }), useTabInfo: () => ({ tab: { contentId: 'x' } }),
    useWorkers: <T,>(select: (value: typeof state) => T) => select(state), watchTranscript: () => () => {}, answer,
    resolveText: (text: { readonly zh?: string; readonly en: string }) => text.zh ?? text.en, t: makeTranslate(zh),
  } as never))
  const card = screen.getByRole('group', { name: zh['worker.state.asking'] })
  const buttons = () => [...card.querySelectorAll('button')].map(button => button.textContent)
  return { answer, container, card, buttons, click: (name: string) => { fireEvent.click(screen.getByRole('button', { name })) } }
}

describe('a worker’s permission question', () => {
  it('shows the command in the reader’s language and offers the standing answers it names', () => {
    const view = show({
      ...base,
      displayReason: { en: base.reason, zh: 'codex 请求运行命令：docker ps' },
      similar: { en: 'commands that start with `docker`', zh: '以 `docker` 开头的命令' },
    })
    expect(view.card.textContent).toContain('codex 请求运行命令：docker ps')
    expect(view.card.textContent).toContain('同类指：以 `docker` 开头的命令')
    expect(view.buttons()).toEqual(['仅允许本次', '本次会话内同类都允许', '以后同类都允许', '拒绝'])
    for (const [name, decision] of [
      ['仅允许本次', 'allow'], ['本次会话内同类都允许', 'allow-session'], ['以后同类都允许', 'allow-always'], ['拒绝', 'deny'],
    ] as const) {
      view.click(name)
      expect(view.answer).toHaveBeenLastCalledWith('a', decision)
    }
  })

  it('offers the worker’s own allowance only where no rules asked', () => {
    const plain = show(base)
    expect(plain.card.textContent).toContain(base.reason)
    expect(plain.buttons()).toEqual(['仅允许本次', '本次工作内都允许', '拒绝'])
    plain.click('本次工作内都允许')
    expect(plain.answer).toHaveBeenLastCalledWith('a', 'allow-worker')
    cleanup()
    expect(show({ ...base, workerAllowance: false }).buttons()).toEqual(['仅允许本次', '拒绝'])
  })
})
