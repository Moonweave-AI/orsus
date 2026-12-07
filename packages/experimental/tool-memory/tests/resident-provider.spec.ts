import { expect, it } from 'vitest'
import { FactId } from '@moonweaveai/cantilune-experimental-memory'
import { TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { approval, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import * as ToolMemory from '../src/index.ts'
import { call, textOf, toolCallSeqs } from './harness.ts'

it('records withdrawal requests for the resident’s current facts and returns one error for other facts', async () => {
  const disk = await makeDisk()
  const { ctx, clock } = await bootHost(disk)
  const owner = (await ctx.residents.provision(provisionRequest('Ada'), approval)).id
  const other = (await ctx.residents.provision(provisionRequest('Bob'), approval)).id
  const { id: session } = await ctx.residents.openThread(owner, TopicKey('main'))
  const agent = ctx.agents.get(session)
  if (agent === undefined) throw new Error('the resident thread has no live Agent')
  const memory = new InMemoryMemory(ctx, () => clock.now())
  await ctx.plugin(ToolMemory)

  const remember = (resident: typeof owner, validFrom = clock.now()) => memory.remember({
    resident, statement: 'A fact', entities: [], validFrom, source: { session, seq: 1 }, trust: 'internal',
  })
  const current = await remember(owner)
  const foreign = await remember(other)
  const future = await remember(owner, new Date(clock.now().getTime() + 1))
  const invalid = await remember(owner)
  await memory.invalidate(invalid, clock.now(), 'withdrawn', { kind: 'human', principal: approval.principal })

  const request = (factId: FactId) => call(ctx, agent, 'memory_request_forget', { factId, reason: 'Withdraw this.' })
  const first = await request(current)
  expect(first.isError, textOf(first)).toBe(false)
  const [seq] = toolCallSeqs(agent)
  expect(JSON.parse(textOf(first))).toMatchObject({ factId: current, status: 'pending' })
  const duplicate = await request(current)
  expect(JSON.parse(textOf(duplicate))).toMatchObject({ factId: current, status: 'already-pending' })
  const saved = Object.values(disk.media.records('resident', 'pending_forget_requests'))
  expect(saved).toEqual([expect.objectContaining({ fact: current, resident: owner, source: { session, seq } })])
  await expect(memory.hasCurrentFact(owner, current)).resolves.toBe(true)

  for (const factId of [FactId('missing'), foreign, future, invalid]) {
    const result = await request(factId)
    expect(result.isError).toBe(true)
    expect(textOf(result)).toBe('Error: No current fact matches this request.')
  }
  expect(Object.values(disk.media.records('resident', 'pending_forget_requests'))).toEqual(saved)
})
