/** Native proposal authority and committed calendar writes. */
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { plannerBlockDomain } from '../src/planner/block-storage.ts'
import { registerPlannerProposalTool } from '../src/planner/proposal-tool.ts'

it('offers native proposals only in the authorized Agent scope and ties writes to the current human and task', async () => {
  const ctx = new Context()
  const calling = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await calling.fiber.dispose() })
  const agent = { id: 'native-session' as Agent['id'], ctx: calling } as Agent
  const member = { id: 'member-1', kind: 'local-user' }
  const work = { id: 'workset-1', spaceId: 'space-1', authorizedBy: member.id, aiMemberId: 'space-agent', purpose: 'conversation' }
  const getSessionWorkSet = vi.fn<() => typeof work | undefined>(() => work)
  const installed: ToolDefinition[] = []
  const stop = vi.fn()
  const register = vi.fn((value: ToolDefinition) => { installed.push(value); return stop })
  const assertWorkSetPage = vi.fn((id: string, taskId: string, action: string) => {
    if (id !== work.id || taskId !== 'delegated-task' || action !== 'write') throw new Error('Not delegated')
  })
  ctx.provide('agents', { list: () => [agent], get: () => agent } as never)
  ctx.provide('spaceRegistry', {
    getSessionRun: () => undefined,
    getSessionWorkSet,
    getSpace: () => ({ lifecycle: 'active', archived: false }),
    getAgent: () => ({ spaceId: work.spaceId, status: 'active', id: work.aiMemberId }),
    getPrincipal: () => member,
    listMembers: () => [{ principalId: member.id }],
    assertWorkSetPage,
    snapshot: () => ({ pages: [{ id: 'delegated-task', kind: 'task', lifecycle: 'active', status: 'queued' }], taskMeta: [] }),
  } as never)
  calling.provide('tools', { register } as never)
  await mountMemoryStorageDomain(ctx)
  const domain = await ctx.storageDomain.open(plannerBlockDomain)
  await registerPlannerProposalTool(ctx, domain)
  expect(register).toHaveBeenCalledOnce()
  const tool = installed[0]
  if (tool === undefined) throw new Error('proposal tool did not register')
  const signal = new AbortController().signal
  const exec = { agent, signal } as never
  const inputs = { task_id: 'delegated-task', title: 'Review draft', start: '2026-04-20T08:00:00Z', end: '2026-04-20T08:30:00Z' }

  await expect(tool.execute(inputs, { signal } as never)).rejects.toThrow('verified Space work set')
  await expect(tool.execute({ ...inputs, task_id: 'unrelated-task' }, exec)).rejects.toThrow('Not delegated')
  getSessionWorkSet.mockReturnValueOnce(work).mockReturnValueOnce({ ...work, id: 'workset-replaced' })
  await expect(tool.execute(inputs, exec)).rejects.toThrow('work set changed')
  expect(domain.table('blocks').size).toBe(0)

  const blockId = await tool.execute(inputs, exec)
  expect(assertWorkSetPage).toHaveBeenLastCalledWith(work.id, 'delegated-task', 'write')
  expect([...domain.table('blocks').entries()]).toEqual([[blockId, {
    id: blockId, title: inputs.title, kind: 'proposal', spaceId: work.spaceId, principalId: member.id, proposedBy: work.aiMemberId,
    start: '2026-04-20T08:00:00.000Z', end: '2026-04-20T08:30:00.000Z', taskId: 'delegated-task', revision: 1,
  }]])

  getSessionWorkSet.mockReturnValue(undefined)
  ctx.emit('space/changed', { spaceId: work.spaceId, reason: 'work-set' })
  expect(stop).toHaveBeenCalledOnce()
})
