/** What an archive hands over, pauses, or silences in the packages that own the agent's objectives, follow-ups, rules, and chats. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId, TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import { makeDisk } from '../../resident/tests/threads-fixtures.ts'
import type { ArchiveAgentResult, CreateAgentResult, RestoreAgentResult } from '../src/types.ts'
import { boot } from './lifecycle-harness.ts'

vi.setConfig({ testTimeout: 30_000 })
afterEach(() => { vi.restoreAllMocks() })

async function agentWithFakes() {
  const host = await boot(await makeDisk())
  const { residentId } = await host.must<CreateAgentResult>('createAgent', host.creation())
  const agent = await host.ctx.residents.openThread(ResidentId(residentId), TopicKey('work'))
  const sessionId = String(agent.session.id)
  const owner = host.identity.owner.principalId
  const mine = { kind: 'agent', resident: residentId } as const
  const updateObjective = vi.fn(() => Promise.resolve({}))
  host.ctx.provide('objectives', {
    objectives: () => [
      { id: 'o-mine', owner: mine }, { id: 'o-archived', owner: mine, archived: true },
      { id: 'o-human', owner: { kind: 'human', principal: owner } }, { id: 'o-circle', owner: { kind: 'circle', circle: 'c' } },
    ],
    updateObjective,
  } as never)
  const setPaused = vi.fn(({ id }: { id: string }) => Promise.resolve(id === 'gone'
    ? { changed: false, code: 'schedule_not_found' } : { changed: true, paused: true }))
  const catalog = [
    { id: 's-run', sessionId, status: 'active' }, { id: 'gone', sessionId, status: 'active' },
    { id: 's-paused', sessionId, status: 'active', paused: true }, { id: 's-ended', sessionId, status: 'inactive' },
    { id: 's-other', sessionId: 'another-session', status: 'active' },
  ]
  host.ctx.provide('schedule', { catalog: () => Promise.resolve(catalog), setPaused } as never)
  const update = vi.fn(() => Promise.resolve({}))
  const rules = [
    { id: 'r-mine', authorizer: residentId, enabled: true, revision: 4, origin: { kind: 'native' } },
    { id: 'r-off', authorizer: residentId, enabled: false, revision: 1, origin: { kind: 'native' } },
    { id: 'r-other', authorizer: owner, enabled: true, revision: 1, origin: { kind: 'native' } },
    { id: 'r-adapted', authorizer: residentId, enabled: true, revision: 1, origin: { kind: 'space-button' } },
  ]
  host.ctx.provide('automations', { list: () => rules, update } as never)
  const stopAgents = vi.fn(() => Promise.resolve([]))
  host.ctx.provide('spaceChat', {
    channels: () => [{ id: 'with-agent', members: [{ kind: 'human', principal: owner }, mine] }, { id: 'humans-only', members: [{ kind: 'human', principal: owner }] }],
    stopAgents,
  } as never)
  const revokeResident = vi.fn(() => Promise.resolve([{ id: 'al-1' }, { id: 'al-2' }]))
  host.ctx.provide('autonomyAllowances', { revokeResident } as never)
  return { host, residentId, owner, updateObjective, setPaused, update, stopAgents, rules, revokeResident }
}

describe('archive cascade', () => {
  it('hands objectives to the deciding human and pauses follow-ups and rules, reporting each count', async () => {
    const { host, residentId, owner, updateObjective, setPaused, update, stopAgents, revokeResident } = await agentWithFakes()
    const result = await host.must<ArchiveAgentResult>('archiveAgent', { residentId })
    expect(updateObjective).toHaveBeenCalledExactlyOnceWith('o-mine', { owner: { kind: 'human', principal: owner } })
    expect(setPaused.mock.calls.map(([request]) => request.id)).toEqual(['s-run', 'gone'])
    expect(update).toHaveBeenCalledExactlyOnceWith('r-mine', { enabled: false }, { principal: residentId }, 4)
    expect(stopAgents).toHaveBeenCalledExactlyOnceWith('with-agent', { kind: 'human', principal: owner }, residentId)
    expect(revokeResident).toHaveBeenCalledExactlyOnceWith(residentId)
    expect(result.revoked).toEqual(expect.arrayContaining([
      { kind: 'objectives', outcome: 'reassigned', count: 1, detail: owner },
      { kind: 'schedules', outcome: 'paused', count: 1 },
      { kind: 'automations', outcome: 'paused', count: 1 },
      { kind: 'chat', outcome: 'read-only', count: 1 },
      { kind: 'allowances', outcome: 'revoked', count: 2 },
    ]))
  })

  it('lists paused follow-ups and disabled rules to resume after a restore', async () => {
    const { host, residentId, rules } = await agentWithFakes()
    await host.must('archiveAgent', { residentId })
    rules[0] = { ...rules[0]!, enabled: false }
    const restored = await host.must<RestoreAgentResult>('restoreAgent', { residentId })
    expect(restored.regrant).toEqual(expect.arrayContaining([
      { kind: 'schedules', action: 'resume', count: 1 },
      { kind: 'automations', action: 'resume', count: 2 },
    ]))
  })
})
