/** Assembly of the swarm work set: every kind of work is in it, under real names, and traces form one tree. */
import { describe, expect, it } from 'vitest'
import {
  buildWorkSet, sessionFacts, sessionTrace, workTitle, workerTrace, type SessionWorkFacts, type WorkSessionSource,
} from '../src/swarm-work-model.ts'

const facts: SessionWorkFacts = { runs: [{ id: 'turn:1', startMs: 1, endMs: 2, status: 'done' }], toolCalls: 0, prompt: '', usedComputer: false, asking: false }

const session = (sessionId: string, change: Partial<WorkSessionSource> = {}, agentId: string | null = 'res-1'): WorkSessionSource => ({
  sessionId, updatedAt: 1, running: false, title: sessionId, subagent: false, waiting: false,
  ...agentId === null ? {} : { agentId }, facts, ...change,
})

const events = [
  { type: 'turn/start', seq: 1, time: 10, data: { turn: 1 } },
  { type: 'user/message', seq: 2, time: 11, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Fix the build' }] } },
  { type: 'assistant/message', seq: 3, time: 12, data: { message: { content: [{ type: 'reasoning', text: 'Look first' }] } } },
  { type: 'tool/call', seq: 4, time: 13, data: { callId: 'c1', name: 'edit', arguments: '{"file_path":"C:\\\\work\\\\a.ts"}' } },
  { type: 'tool/result', seq: 5, time: 14, data: { message: { toolCallId: 'c1' } } },
  { type: 'assistant/message', seq: 6, time: 15, data: { message: { content: [{ type: 'text', text: 'Fixed' }] } } },
  { type: 'turn/end', seq: 7, time: 16, data: { reason: { kind: 'completed' } } },
]

describe('swarm work set', () => {
  it('holds each kind of work once, under the name of the work and of its agent', () => {
    const items = buildWorkSet({
      sessions: [
        session('chat'), session('message', { workKind: 'message' }), session('task', { workKind: 'task', workRef: 't1' }),
        session('goal', { workKind: 'goal' }), session('auto', { workKind: 'automation' }),
        session('computer', { facts: { ...facts, usedComputer: true } }),
        session('sub', { subagent: true, parentSessionId: 'chat' }, null),
        session('blank', { facts: { ...facts, runs: [] } }),
      ],
      tasks: [
        { id: 't1', title: 'Ship it', status: 'progress', agentId: 'res-1' },
        { id: 't2', title: 'Later', status: 'todo', agentId: 'res-1' },
      ],
      runs: [],
      workers: [{
        runId: 'w1', label: '', prompt: 'Review', harnessId: 'codex', harnessName: 'Codex', status: 'running', createdAt: 1,
        startedAt: 2, fromSessionId: 'chat', toolCalls: 3,
      }],
      agentName: id => id === 'res-1' ? 'Nova' : undefined,
    })
    expect(items.map(item => item.kind).toSorted()).toEqual(
      ['automation', 'chat', 'computer', 'goal', 'message', 'subagent', 'task', 'task', 'worker'])
    expect(items.find(item => item.id === 'session:task')?.title).toBe('Ship it')
    expect(items.find(item => item.id === 'task:t2')?.state).toBe('queued')
    expect(items.find(item => item.id === 'session:sub')).toMatchObject({ agentName: 'Nova', parentId: 'session:chat' })
    expect(items.find(item => item.kind === 'worker')).toMatchObject({ title: 'Review', agentName: 'Codex', parentId: 'session:chat' })
  })

  it('never names work after its agent or an identifier', () => {
    expect(workTitle('test role B', 'test role B', 'ses-12345678', '9c858698-2feb-4702-9e65-f0c6fc9def3c')).toBe('')
    expect(workTitle('Nova', 'Nova', 'Weekly report')).toBe('Weekly report')
  })

  it('reads turns from a log and builds thinking, tools, files, and results below them', () => {
    expect(sessionFacts(events, false)).toMatchObject({ prompt: 'Fix the build', toolCalls: 1, runs: [{ status: 'done' }] })
    expect(sessionTrace(events, false).map(node => [node.kind, node.parentId, node.label])).toEqual([
      ['turn', undefined, 'Fix the build'], ['thinking', 'turn:1', 'Look first'], ['tool', 'turn:1', 'edit'],
      ['file', 'call:c1', 'a.ts'], ['result', 'turn:1', 'Fixed'],
    ])
    expect(sessionFacts(events.slice(0, 2), false).runs[0]?.status).toBe('stopped')
  })

  it('gives a CLI worker the same tree', () => {
    expect(workerTrace([
      { kind: 'user', at: 1, text: 'Go' },
      { kind: 'tool', at: 2, name: 'shell', status: 'started', callId: 'x' },
      { kind: 'tool', at: 3, name: 'shell', status: 'completed', callId: 'x' },
    ]).map(node => [node.kind, node.state])).toEqual([['turn', undefined], ['tool', 'done']])
  })

  it('shows a running Session with an unanswered question or approval as waiting for the person', () => {
    const asked = [
      { type: 'turn/start', seq: 1, time: 1, data: {} },
      { type: 'tool/call', seq: 2, time: 2, data: { callId: 'q', name: 'ask_user_question', arguments: '{}' } },
    ]
    const approval = [asked[0]!, { type: 'approval/asked', seq: 2, time: 2, data: { id: 'a1' } }]
    expect(sessionFacts(asked, true).asking).toBe(true)
    expect(sessionFacts(approval, true).asking).toBe(true)
    expect(sessionFacts([...asked, { type: 'tool/result', seq: 3, time: 3, data: { message: { toolCallId: 'q' } } }], true).asking).toBe(false)
    expect(sessionFacts([...approval, { type: 'approval/decided', seq: 3, time: 3, data: { id: 'a1' } }], true).asking).toBe(false)
    expect(sessionFacts(asked, false).asking).toBe(false)
    const [item] = buildWorkSet({
      sessions: [session('s', { running: true, facts: { ...facts, asking: true } })],
      tasks: [], runs: [], workers: [], agentName: () => 'Nova',
    })
    expect(item?.state).toBe('waiting')
  })

  it('keeps a saved side chat as an item below the Session it belongs to', () => {
    const items = buildWorkSet({
      sessions: [session('main'), session('side', { workKind: 'side-chat', workRef: 'main#1' }, null)],
      tasks: [], runs: [], workers: [], agentName: () => 'Nova',
    })
    expect(items.find(item => item.id === 'session:side')).toMatchObject({ kind: 'side-chat', parentId: 'session:main', agentId: 'res-1' })
  })

  it('keeps a goal that has a Session, and one not read yet, from appearing twice', () => {
    const plan = (id: string) => ({ kind: 'goal' as const, id, title: id, state: 'planned' as const, updatedAt: 0 })
    const items = buildWorkSet({
      sessions: [session('s', { workKind: 'goal', workRef: 'g1' })], tasks: [], runs: [], workers: [],
      plans: [plan('g1'), plan('g2'), plan('g3')], unreadWork: new Set(['goal:g2']), agentName: () => 'Nova',
    })
    expect(items.map(item => item.id).filter(id => id.startsWith('goal:'))).toEqual(['goal:g3'])
  })
})
