import { describe, expect, it } from 'vitest'
import type { Agent } from '@moonweaveai/dsh-agent'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { SessionId } from '@moonweaveai/dsh-session'
import type { ToolRunContext } from '@moonweaveai/dsh-tools'
import { createMarketTools, AWARD_PARAMETERS, CALL_PARAMETERS, CALL_OUTPUT } from '../src/tools.ts'
import type { TaskMarketService } from '../src/types.ts'

const resident = ResidentId('coord-1')

function agent(id: string): Agent {
  return { session: { id: SessionId(id) } } as Agent
}

function exec(next?: Agent, signal = new AbortController().signal): ToolRunContext {
  return { agent: next, signal, callId: 'call-1', name: 'call_for_proposals', arguments: {} } as ToolRunContext
}

describe('call_for_proposals tool', () => {
  it('posts through the market for a bound coordinator session', async () => {
    const posted: unknown[] = []
    const awarded: unknown[] = []
    const market = {
      callForProposals: async (actor, request) => {
        posted.push({ actor, request })
        return {
          id: 'call-1',
          taskRef: request.taskRef,
          threadId: request.threadId ?? 'thread-1',
          state: 'open',
          deadline: request.deadline.getTime(),
        }
      },
      award: async (actor, id) => {
        awarded.push({ actor, id })
        if (id === 'call-noscore') {
          return { call: { id, taskRef: 'task-1', state: 'awarded', awardee: resident } }
        }
        if (id === 'call-empty') {
          return { call: { id, taskRef: 'task-1', state: 'awarded' } }
        }
        return {
          call: { id, taskRef: 'task-1', state: 'awarded', awardee: resident },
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
    }, exec(agent('sess-coord')))).rejects.toThrow(/ISO/)
    await expect(tool?.execute({
      taskRef: 'task-1',
      circleId: 'c',
      skills: [],
      deadline: '2026-12-01T00:00:00.000Z',
      criteria: 'x',
      spaceId: 's',
      projectId: 'p',
      budgetRef: 'b',
    }, exec(agent('other')))).rejects.toThrow(/resident/)
    await expect(tool?.execute({
      taskRef: 'task-1',
      circleId: 'c',
      skills: [],
      deadline: '2026-12-01T00:00:00.000Z',
      criteria: 'x',
      spaceId: 's',
      projectId: 'p',
      budgetRef: 'b',
    }, exec())).rejects.toThrow(/Agent/)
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
    await expect(award?.execute({ callId: 'call-1' }, exec())).rejects.toThrow(/Agent/)
    expect(awarded).toHaveLength(1)
    const noScore = await award?.execute({ callId: 'call-noscore' }, exec(agent('sess-coord')))
    expect(noScore).toMatchObject({ id: 'call-noscore', state: 'awarded' })
    expect(noScore).not.toHaveProperty('score')
    const emptyAwardee = await award?.execute({ callId: 'call-empty' }, exec(agent('sess-coord')))
    expect(emptyAwardee).toMatchObject({ awardee: '' })
    await expect(award?.execute({ callId: 'call-1' }, exec(agent('sess-coord'), aborted.signal))).rejects.toThrow()
  })
})
