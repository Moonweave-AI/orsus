import { describe, expect, it } from 'vitest'
import type { Agent } from '@moonweaveai/dsh-agent'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { SessionId } from '@moonweaveai/dsh-session'
import type { ToolRunContext } from '@moonweaveai/dsh-tools'
import { createMarketTools, AWARD_PARAMETERS, CALL_PARAMETERS, CALL_OUTPUT } from '../src/tools.ts'
import { TaskMarketInvalid, TaskMarketNoAgent, TaskMarketNotResident } from '../src/errors.ts'
import { BID_FORMAT } from '../src/schema.ts'
import { TaskCallId, type AwardResult, type TaskCall, type TaskMarketService } from '../src/types.ts'

const resident = ResidentId('coord-1')

function agent(id: string): Agent {
  return { session: { id: SessionId(id) } } as Agent
}

/** Build a TaskCall test double from the fields a case reads. */
function callOf(fields: Partial<TaskCall>): TaskCall {
  return fields as TaskCall
}

function exec(next?: Agent, signal = new AbortController().signal): ToolRunContext {
  return { agent: next, signal, callId: 'call-1', name: 'call_for_proposals', arguments: {} } as ToolRunContext
}

describe('call_for_proposals tool', () => {
  it('posts through the market for a bound coordinator session', async () => {
    const posted: unknown[] = []
    const awarded: unknown[] = []
    const market = {
      callForProposals: async (actor, request): Promise<TaskCall> => {
        posted.push({ actor, request })
        return callOf({
          id: TaskCallId('call-1'),
          taskRef: request.taskRef,
          threadId: request.threadId ?? 'thread-1',
          state: 'open',
          deadline: request.deadline.getTime(),
        })
      },
      award: async (actor, id): Promise<AwardResult> => {
        awarded.push({ actor, id })
        if (id === TaskCallId('call-warning')) {
          return { call: callOf({ id: TaskCallId(id), taskRef: 'task-1', state: 'awarded', awardee: resident }), notificationFailure: 'Inspect thread; do not award again.' }
        }
        if (id === TaskCallId('call-noscore')) {
          return { call: callOf({ id: TaskCallId(id), taskRef: 'task-1', state: 'awarded', awardee: resident }) }
        }
        if (id === TaskCallId('call-empty')) {
          return { call: callOf({ id: TaskCallId(id), taskRef: 'task-1', state: 'awarded' }) }
        }
        return {
          call: callOf({ id: TaskCallId(id), taskRef: 'task-1', state: 'awarded', awardee: resident }),
          score: 1,
        }
      },
    } as Pick<TaskMarketService, 'callForProposals' | 'award'>
    const [tool, award] = createMarketTools({
      market: market as TaskMarketService,
      bindings: { boundResidentId: session => session === SessionId('sess-coord') ? resident : undefined },
    })
    expect(tool?.name).toBe('call_for_proposals')
    expect(award?.name).toBe('award')
    expect(AWARD_PARAMETERS.callId.required).toBe(true)
    expect(CALL_PARAMETERS.taskRef.required).toBe(true)
    expect(CALL_OUTPUT.properties.id.required).toBe(true)
    expect(tool?.description).toContain(BID_FORMAT)
    expect(CALL_PARAMETERS.deadline.description).toContain('ISO 8601 UTC')
    expect(CALL_PARAMETERS.skills.description).toContain('unique nonempty skill strings')
    expect(award?.description).toMatchInlineSnapshot('"Assign the task owner to the highest-scoring bid, then send award and handoff. You must be the stored and current circle coordinator. Next, monitor delivery and request work against the call criteria. no-bids: wait for bids; not-coordinator: ask the current coordinator; call-not-found: check callId; call-not-open: inspect the completed call; call-failed: ownership is unconfirmed, inspect the task owner and failure reason before opening another call; closed: ask the host to restart the market; no-agent or not-resident: use a resident-bound Session. notificationFailure means ownership succeeded but delivery is unconfirmed: inspect the thread and contact the awardee without awarding again."')
    const result = await tool?.execute({
      taskRef: 'task-1',
      circleId: 'circle-1',
      skills: ['typescript'],
      deadline: '2026-12-01T00:00:00.000Z',
      criteria: 'review',
      spaceId: 'space',
      projectId: 'project',
      budgetRef: 'budget',
      threadId: 'thread-1',
    }, exec(agent('sess-coord')))
    expect(result).toMatchObject({ id: 'call-1', state: 'open', taskRef: 'task-1' })
    expect(tool?.output.render({}, result as never)).toEqual([{ type: 'text', text: JSON.stringify(result) }])
    expect(tool?.output.presentationMeta?.({}, result as never)).toEqual({ callId: 'call-1', taskRef: 'task-1' })
    await tool?.execute({
      taskRef: 'task-2',
      circleId: 'circle-1',
      skills: ['go'],
      deadline: '2026-12-01T00:00:00.000Z',
      criteria: 'review',
      spaceId: 'space',
      projectId: 'project',
      budgetRef: 'budget',
    }, exec(agent('sess-coord')))
    expect(posted).toHaveLength(2)
    const viewArgs = {
      taskRef: 'task-1',
      circleId: 'circle-1',
      skills: ['typescript'],
      deadline: '2026-12-01T00:00:00.000Z',
      criteria: 'review',
      spaceId: 'space',
      projectId: 'project',
      budgetRef: 'budget',
    }
    expect(tool?.presentCall?.(viewArgs)).toMatchObject({ title: 'Call for proposals' })
    expect(tool?.presentResult?.(viewArgs, { content: [], isError: false })).toMatchObject({ title: 'Posted call for proposals' })
    expect(tool?.presentResult?.(viewArgs, { content: [], isError: true })).toBeUndefined()
    await expect(tool?.execute({
      taskRef: 'task-1',
      circleId: String(CircleId('circle-1')),
      skills: [],
      deadline: 'nope',
      criteria: 'x',
      spaceId: 's',
      projectId: 'p',
      budgetRef: 'b',
    }, exec(agent('sess-coord')))).rejects.toBeInstanceOf(TaskMarketInvalid)
    await expect(tool?.execute({
      taskRef: 'task-1',
      circleId: 'c',
      skills: [],
      deadline: '2026-12-01T00:00:00.000Z',
      criteria: 'x',
      spaceId: 's',
      projectId: 'p',
      budgetRef: 'b',
    }, exec(agent('other')))).rejects.toBeInstanceOf(TaskMarketNotResident)
    await expect(tool?.execute({
      taskRef: 'task-1',
      circleId: 'c',
      skills: [],
      deadline: '2026-12-01T00:00:00.000Z',
      criteria: 'x',
      spaceId: 's',
      projectId: 'p',
      budgetRef: 'b',
    }, exec())).rejects.toBeInstanceOf(TaskMarketNoAgent)
    const aborted = new AbortController()
    aborted.abort()
    await expect(tool?.execute({
      taskRef: 'task-1',
      circleId: 'c',
      skills: [],
      deadline: '2026-12-01T00:00:00.000Z',
      criteria: 'x',
      spaceId: 's',
      projectId: 'p',
      budgetRef: 'b',
    }, exec(agent('sess-coord'), aborted.signal))).rejects.toThrow()
    const awardedResult = await award?.execute({ callId: 'call-1' }, exec(agent('sess-coord')))
    expect(awardedResult).toMatchObject({ id: 'call-1', state: 'awarded', awardee: resident, score: 1 })
    expect(award?.output.render({}, awardedResult as never)).toEqual([{ type: 'text', text: JSON.stringify(awardedResult) }])
    expect(award?.output.presentationMeta?.({}, awardedResult as never)).toEqual({ callId: 'call-1', awardee: resident })
    expect(award?.presentCall?.({ callId: 'call-1' })).toMatchObject({ title: 'Award call' })
    expect(award?.presentResult?.({ callId: 'call-1' }, { content: [], isError: false })).toMatchObject({ title: 'Awarded task call' })
    expect(award?.presentResult?.({ callId: 'call-1' }, { content: [], isError: true })).toBeUndefined()
    await expect(award?.execute({ callId: 'call-1' }, exec(agent('sess-coord'), aborted.signal))).rejects.toThrow()
    await expect(award?.execute({ callId: 'call-1' }, exec())).rejects.toBeInstanceOf(TaskMarketNoAgent)
    expect(awarded).toHaveLength(1)
    const warning = await award?.execute({ callId: 'call-warning' }, exec(agent('sess-coord')))
    expect(warning).toEqual({ id: 'call-warning', taskRef: 'task-1', state: 'awarded', awardee: resident,
      notificationFailure: 'Inspect thread; do not award again.' })
    const noScore = await award?.execute({ callId: 'call-noscore' }, exec(agent('sess-coord')))
    expect(noScore).toMatchObject({ id: 'call-noscore', state: 'awarded' })
    expect(noScore).not.toHaveProperty('score')
    const emptyAwardee = await award?.execute({ callId: 'call-empty' }, exec(agent('sess-coord')))
    expect(emptyAwardee).toMatchObject({ awardee: '' })
    await expect(award?.execute({ callId: 'call-1' }, exec(agent('sess-coord'), aborted.signal))).rejects.toThrow()
  })
})
