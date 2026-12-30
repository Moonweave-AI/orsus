// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import {
  ConversationNodeAssembler, type ConversationNodeDefinition, type ConversationViewDefinition,
} from '@moonweaveai/orsus-client-ui-conversation/client'
import type { SessionEventLikeEntry } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionEvent } from '@moonweaveai/orsus-session/types'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import type { ChatSnapshot } from '../src/client/contract/snapshot.ts'
import type { ChatNode } from '../src/client/contract/chat-nodes.ts'
import { TurnErrorNodeView, TurnStoppedNodeView } from '../src/client/chat/TurnNotice.tsx'
import { assistantDefinition } from '../src/client/conversation-nodes/assistant.ts'
import { chatViewDefinition } from '../src/client/conversation-nodes/chat-snapshot-builder.ts'
import { toolDefinition } from '../src/client/conversation-nodes/tool.ts'
import { turnErrorDefinition } from '../src/client/conversation-nodes/turn-error.ts'
import { turnProcessDefinition } from '../src/client/conversation-nodes/turn-process.ts'
import { turnStoppedDefinition } from '../src/client/conversation-nodes/turn-stopped.ts'
import { unknownFallbackDefinition } from '../src/client/conversation-nodes/fallback.ts'
import { zh } from '../src/client/locale.ts'

afterEach(cleanup)

const t = makeTranslate(zh, commonZh)

const DEFINITIONS: readonly ConversationNodeDefinition[] = [
  assistantDefinition, turnProcessDefinition, toolDefinition, turnErrorDefinition, turnStoppedDefinition,
]

function at(seq: number, type: string, data: unknown, extra: Record<string, unknown> = {}): SessionEventLikeEntry {
  return {
    type: 'event',
    event: { seq, time: 1_000 + seq * 1_000, type, data, ...extra } as never as SessionEvent,
  }
}

function chat(entries: readonly SessionEventLikeEntry[]): ChatSnapshot {
  const assembler = new ConversationNodeAssembler(
    { entries: () => DEFINITIONS, fallbackEntry: () => unknownFallbackDefinition },
    { entries: (): readonly ConversationViewDefinition[] => [chatViewDefinition] },
  )
  assembler.replaceWindow(entries, false)
  assembler.activateTarget('chat')
  return assembler.snapshot('chat') as ChatSnapshot
}

const userStop = { kind: 'aborted', reason: { kind: 'user' } }

const toolCall = at(2, 'tool/call', { turn: 1, step: 1, callId: 'c', name: 'bash', arguments: '{}' })

function toolResult(code: string): SessionEventLikeEntry {
  return at(3, 'tool/result', {
    turn: 1, step: 1,
    message: {
      id: 'result-c', role: 'tool', toolCallId: 'c', source: { kind: 'tool', callId: 'c' },
      content: [{ type: 'text', text: 'stopped' }], isError: true,
    },
    error: { name: 'AbortError', code },
  }, { surfaceOp: 'append' })
}

function ended(reason: unknown, before: readonly SessionEventLikeEntry[] = []): ChatSnapshot {
  return chat([
    at(1, 'turn/start', { turn: 1 }),
    ...before,
    at(9, 'turn/end', { turn: 1, reason }),
  ])
}

interface Options {
  readonly running?: boolean
  readonly allowed?: boolean
  readonly agent?: string
  readonly archived?: boolean
  readonly openModelSettings?: () => void
}

function show(kind: 'turn-stopped' | 'turn-error', snapshot: ChatSnapshot, options: Options = {}, turn = 1) {
  const node = snapshot.nodes.values().find(candidate => candidate.kind === kind
    && (candidate as ChatNode<'turn-stopped'>).data.turn === turn)
  if (node === undefined) throw new Error(`no ${kind} node`)
  const resume = vi.fn()
  const useAccess = vi.fn(() => options.allowed ?? true)
  const View = (kind === 'turn-stopped' ? TurnStoppedNodeView : TurnErrorNodeView) as never as
    React.ComponentType<Record<string, unknown>>
  const view = render(<View node={node} resume={resume} openModelSettings={options.openModelSettings} t={t} useAccess={useAccess}
    useChat={bindSnapshotSelector(createSnapshotStore(snapshot))}
    useSession={bindSnapshotSelector(createSnapshotStore({ running: options.running ?? false, removed: false, subagent: null }))}
    useArchived={bindSnapshotSelector(createSnapshotStore(options.archived ?? false))}
    useAgentName={bindSnapshotSelector(createSnapshotStore<string | undefined>(options.agent))} />)
  return { ...view, resume, useAccess }
}

describe('stopped-Turn notice', () => {
  it('says that the user stopped the named agent, after how long, and offers to continue', () => {
    const view = show('turn-stopped', ended(userStop), { agent: 'Reviewer' })
    expect(view.getByRole('status').textContent).toBe('你在 8.0s 停止了 Reviewer继续')
    fireEvent.click(view.getByRole('button', { name: '继续' }))
    expect(view.resume).toHaveBeenCalledTimes(1)
    expect(view.useAccess).toHaveBeenCalledWith('session/prompt')
  })

  it.each(['turn-stopped', 'turn-error'] as const)('offers no Resume on an archived Session (%s)', (kind) => {
    const reason = kind === 'turn-stopped' ? userStop : { kind: 'error' as const, error: { message: 'x', code: 'AUTH' } }
    const view = show(kind, ended(reason), { archived: true })
    expect(view.queryByRole('button', { name: '继续' })).toBeNull()
  })

  it('names no person for a cancellation the user did not request, and falls back to a generic agent', () => {
    const view = show('turn-stopped', ended({ kind: 'aborted', reason: { kind: 'parent' } }))
    expect(view.getByRole('status').textContent).toBe('智能体在 8.0s 停止继续')
  })

  it('writes a minute or more in the compact minute and second units', () => {
    const snapshot = chat([at(1, 'turn/start', { turn: 1 }), at(152, 'turn/end', { turn: 1, reason: userStop })])
    expect(show('turn-stopped', snapshot, { agent: 'Reviewer' }).getByRole('status').textContent)
      .toBe('你在 2m 31s 停止了 Reviewer继续')
  })

  it('omits the time when the Turn start is outside the loaded history', () => {
    const snapshot = chat([at(9, 'turn/end', { turn: 1, reason: userStop })])
    expect(show('turn-stopped', snapshot, { agent: 'Reviewer' }).getByRole('status').textContent)
      .toBe('你停止了 Reviewer继续')
    cleanup()
    const other = chat([at(9, 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'parent' } } })])
    expect(show('turn-stopped', other, { agent: 'Reviewer' }).getByRole('status').textContent)
      .toBe('Reviewer 已停止继续')
  })

  it.each(['ABORTED', 'interrupted'])('says that the running command was aborted for a %s call', (code) => {
    const view = show('turn-stopped', ended(userStop, [toolCall, toolResult(code)]))
    expect(view.getByRole('status').textContent).toContain('进行中的命令已被中止。')
  })

  it('says it too for a call that the Turn ending left unsettled', () => {
    const view = show('turn-stopped', ended(userStop, [toolCall]))
    expect(view.getByRole('status').textContent).toContain('进行中的命令已被中止。')
  })

  it('does not report an ordinary tool failure as an aborted command', () => {
    const view = show('turn-stopped', ended(userStop, [toolCall, toolResult('EXIT_NONZERO')]))
    expect(view.getByRole('status').textContent).not.toContain('进行中的命令已被中止。')
  })

  it.each([
    ['a Turn is running', { running: true }],
    ['the Session does not allow a prompt', { allowed: false }],
  ])('offers no way to continue while %s', (_label, options) => {
    expect(show('turn-stopped', ended(userStop), options).queryByRole('button')).toBeNull()
  })

  it('offers to continue only on the latest Turn', () => {
    const snapshot = chat([
      at(1, 'turn/start', { turn: 1 }),
      at(2, 'turn/end', { turn: 1, reason: userStop }),
      at(3, 'turn/start', { turn: 2 }),
      at(4, 'turn/end', { turn: 2, reason: userStop }),
    ])
    expect(show('turn-stopped', snapshot, {}, 1).queryByRole('button')).toBeNull()
    cleanup()
    expect(show('turn-stopped', snapshot, {}, 2).getByRole('button', { name: '继续' })).toBeTruthy()
  })
})

describe('failed-Turn notice', () => {
  const failed = () => ended({ kind: 'error', error: { code: 'TRANSPORT', message: 'connection lost' } })

  it('offers model settings for a key failure and keeps the provider answer behind details', () => {
    const openModelSettings = vi.fn()
    const raw = '402 {"error":{"message":"no credit"}}'
    const view = show('turn-error', ended({ kind: 'error', error: { code: 'QUOTA', message: raw } }), { openModelSettings })
    expect(view.getByRole('alert').querySelector('details code')?.textContent).toBe(`QUOTA · ${raw}`)
    fireEvent.click(view.getByRole('button', { name: '模型设置' }))
    expect(openModelSettings).toHaveBeenCalledTimes(1)
  })

  it('says in plain words that the conversation is too long for the model', () => {
    const view = show('turn-error', ended({ kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: "400 This model's maximum context length is 1" } }))
    expect(view.getByRole('alert').textContent).toContain('对话太长')
    expect(view.queryByRole('button', { name: '模型设置' })).toBeNull()
  })

  it('shows the leading sentence and keeps its technical lines behind details', () => {
    const message = '连接不上 SSH gpu-1，请在设备恢复后继续。\n/srv/webapp\nConnection timed out'
    const view = show('turn-error', ended({ kind: 'error', error: { code: 'UNKNOWN', message } }))
    const details = view.getByRole('alert').querySelector('details')
    expect(details?.querySelector('code')?.textContent).toBe(`UNKNOWN · ${message}`)
    details?.remove()
    expect(view.getByRole('alert').textContent).toContain('请在设备恢复后继续。')
    expect(view.getByRole('alert').textContent).not.toContain('Connection timed out')
  })

  it('announces the failure and lets the latest idle Turn continue', () => {
    const view = show('turn-error', failed())
    expect(view.getByRole('alert').textContent)
      .toBe('本轮运行失败连不上模型服务，请检查网络或代理后继续。详情TRANSPORT · connection lost继续')
    expect(view.getByRole('alert').querySelector('details')?.open).toBe(false)
    fireEvent.click(view.getByRole('button', { name: '继续' }))
    expect(view.resume).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a Turn is running', { running: true }],
    ['the Session does not allow a prompt', { allowed: false }],
  ])('keeps the failure but offers no way to continue while %s', (_label, options) => {
    const view = show('turn-error', failed(), options)
    expect(view.getByRole('alert').textContent).toContain('连不上模型服务')
    expect(view.queryByRole('button')).toBeNull()
  })
})
