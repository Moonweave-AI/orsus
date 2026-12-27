// @vitest-environment jsdom
/** Answers and messages of the Agent cluster reach a place that takes them, or say that they did not. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { createClusterMutationHandlers, refusedActionText } from '../src/client/cluster-actions.ts'
import { resolveInlinePrompt, sameClusterSessionProjections } from '../src/client/cluster-format.ts'
import { deriveClusterView } from '../src/client/cluster-model.ts'
import type { ClusterInlinePrompt, ClusterSessionProjectionSlice } from '../src/client/cluster-types.ts'
import { EMPTY_ORG_SNAPSHOT } from '../src/client/org-swarm-store.ts'
import type { SwarmAgentNode } from '../src/client/swarm-data.ts'

const S1 = 's-1' as SessionId
const question = (id: string, multiSelect = false) => ({ id, question: `${id}?`, options: [{ label: 'A' }], multiSelect })
const waiting = (state: 'open' | 'continued', ...questions: ReturnType<typeof question>[]): ClusterSessionProjectionSlice =>
  ({ sessionId: S1, title: 'Work', running: true, updatedAt: 1, todos: [], activeQuestions: [{ callId: 'c1', state, questions }] })
const node = { id: 'n1', displayName: 'Atlas', waitingItems: [] } as never as SwarmAgentNode
const fleet = { runs: [], fanOuts: [], harnesses: [], pendingApprovals: [] } as never

function handlers(remotes: object) {
  const prompt = vi.fn(async () => undefined)
  const openSession = vi.fn()
  const env = {
    ctx: { sessions: {
      using: async (_id: SessionId, _options: object, op: (ref: object) => Promise<unknown>) =>
        await op({ binding: { session: { prompt, cancel: prompt } } }),
    } },
    getWs: () => undefined, getRemotes: () => remotes, getSignal: () => undefined, openSession,
    refusedText: (result: Parameters<typeof refusedActionText>[0]) => refusedActionText(result, key => key),
    createSwarmSession: vi.fn(), onRefreshVisible: vi.fn(),
  } as never
  return { ...createClusterMutationHandlers(env), prompt, openSession }
}

afterEach(() => { window.location.hash = '' })

describe('a question of an agent', () => {
  it('is answered on the card only when one answer settles it', () => {
    const promptOf = (slice: ClusterSessionProjectionSlice) => resolveInlinePrompt(node, undefined, slice, undefined, fleet)
    expect(promptOf(waiting('continued', question('q1')))).not.toHaveProperty('answerElsewhere')
    expect(promptOf(waiting('open', question('q1')))).toMatchObject({ answerElsewhere: true })
    expect(promptOf(waiting('continued', question('q1'), question('q2')))).toMatchObject({ answerElsewhere: true })
    expect(promptOf(waiting('continued', question('q1', true)))).toMatchObject({ answerElsewhere: true })
    const inbox = { id: 'i1', kind: 'question', title: 'Two things', status: 'open', agent: 'atlas', questions: [question('q1'), question('q2')] }
    expect(resolveInlinePrompt(node, inbox as never, undefined, undefined, fleet)).toMatchObject({ source: 'inbox-question', answerElsewhere: true })
  })

  it('shows a change from open to continued', () => {
    expect(sameClusterSessionProjections({ s: waiting('open', question('q1')) }, { s: waiting('continued', question('q1')) })).toBe(false)
  })

  it('opens the Session or the Inbox when the card cannot answer it', async () => {
    const { decidePrompt, openSession } = handlers({})
    await decidePrompt({ id: 's-1:c1', source: 'session-question', title: 'q', sessionId: S1, answerElsewhere: true }, 'allow')
    expect(openSession).toHaveBeenCalledWith(S1)
    await decidePrompt({ id: 'i1', source: 'inbox-question', title: 'q', answerElsewhere: true }, 'allow')
    expect(window.location.hash).toBe('#/inbox/i1')
  })

  it('says so when the Session no longer takes the answer', async () => {
    const answer = vi.fn(async () => false)
    const prompt = { id: 's-1:c1', source: 'session-question', title: 'q', sessionId: S1, callId: 'c1', questions: [question('q1')] } as ClusterInlinePrompt
    await expect(handlers({ userQuestions: { answer } }).decidePrompt(prompt, 'allow', undefined, 'A')).rejects.toThrow('cluster.questionClosed')
    answer.mockResolvedValue(true)
    await handlers({ userQuestions: { answer } }).decidePrompt(prompt, 'allow', undefined, 'A')
    expect(answer).toHaveBeenLastCalledWith(S1, 'c1', { answers: [{ id: 'q1', selected: ['A'] }] })
  })
})

describe('a message to an agent', () => {
  it('goes to its Session when the background run ended meanwhile', async () => {
    const steerRun = vi.fn(async () => ({ accepted: false }))
    const { sendAgentMessage, prompt } = handlers({ harnessFleet: { steerRun } })
    expect(await sendAgentMessage({ fleetRunId: 'f1', sessionId: S1, state: 'idle' } as never, 'Go on')).toBe(true)
    expect(prompt).toHaveBeenCalledOnce()
    steerRun.mockResolvedValue({ accepted: true })
    expect(await sendAgentMessage({ fleetRunId: 'f1', sessionId: S1, state: 'idle' } as never, 'Go on')).toBe(true)
    expect(prompt).toHaveBeenCalledOnce()
  })
})

describe('the lead of a team', () => {
  const agentNode = (id: string, sessionId?: string) => ({
    id: `node-${id}`, residentId: id, name: id, displayName: id, inActiveSwarm: true, waitingItems: [], assignedTasks: [], tools: [], status: 'inactive',
    tokenIn: 0, tokenOut: 0, ...(sessionId === undefined ? {} : { sessionId }),
  })
  const view = (runs: object[] = []) => deriveClusterView({
    work: [],
    model: { waves: [], tasks: [], agents: [agentNode('atlas', 's-1'), agentNode('sage')], handoffs: [], owners: [], spans: [] },
    org: { ...EMPTY_ORG_SNAPSHOT, workSessions: [{ sessionId: 's-9', agent: 'sage', status: 'idle' }] },
    fleet: { runs, fanOuts: [], harnesses: [], pendingApprovals: [] }, zoomWindow: '1h', statusFilter: 'all', selectedAgentId: null, queueOrder: [],
    sessionScoped: false, activeLeadSessionId: 's-lead', readOnly: false, nowMs: 1_000_000, t: ((key: string) => key) as never,
    sessionProjections: {}, statusRunningById: {}, roster: null, activities: [],
  } as never).allAgents

  it('belongs to its members and to no other agent', () => {
    expect(view().map(agent => agent.leadSessionId)).toEqual(['s-lead', undefined])
  })

  it('names the background run that goes on, not one that ended', () => {
    const run = (runId: string, status: string) => ({
      runId, harnessId: 'worker', sessionId: 's-1', label: 'Build', status, telemetry: { totalTokens: 0 },
    })
    expect(view([run('old', 'completed'), run('now', 'running')])[0]?.fleetRunId).toBe('now')
    expect(view([run('old', 'completed')])[0]?.fleetRunId).toBeUndefined()
    expect(view([{ ...run('other', 'running'), sessionId: 's-9', label: 'atlas' }])[0]?.fleetRunId).toBeUndefined()
  })
})
