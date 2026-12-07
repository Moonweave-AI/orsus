/** An agent that creates agents hands out no more than it holds: autonomy, cost limit, and how many it may create. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId, type ResidentView } from '@moonweaveai/cantilune-experimental-resident'
import { makeDisk } from '../../resident/tests/threads-fixtures.ts'
import type { CreateAgentResult } from '../src/types.ts'
import { boot, MEMORY, TODO } from './lifecycle-harness.ts'

vi.setConfig({ testTimeout: 30_000 })
afterEach(() => { vi.restoreAllMocks() })

const child = (requestId: string) => ({
  requestId, name: `Child ${requestId}`, model: 'mock/mock', systemPrompt: 'Help the parent.',
  pluginPermissions: { [TODO]: 'ask' as const, [MEMORY]: 'read' as const },
})

async function creator(maxAgentsPerCreator?: number) {
  const host = await boot(await makeDisk(), {
    controller: { agentDefaults: { autonomy: 'full', ...maxAgentsPerCreator === undefined ? {} : { maxAgentsPerCreator } } },
  })
  const parent = ResidentId((await host.must<CreateAgentResult>('createAgent', host.creation({ requestId: 'parent' }))).residentId)
  /** Show the creator with a different charter than the one it was created with. */
  const hold = (change: (view: ResidentView) => ResidentView, who: ResidentId = parent) => {
    const read = host.ctx.residents.get.bind(host.ctx.residents)
    vi.spyOn(host.ctx.residents, 'get').mockImplementation((id) => {
      const view = read(id)
      return id === who && view !== undefined ? change(view) : view
    })
  }
  return { host, parent, lifecycle: host.ctx.agentLifecycle, hold }
}

describe('what a creating agent hands out', () => {
  it('gives the new agent no more autonomy than the creator holds in any action class', async () => {
    const { host, parent, lifecycle, hold } = await creator()
    hold(view => ({ ...view, charter: { ...view.charter, autonomy: { ...view.charter.autonomy, task: 1, 'external-send': 0 } } }))
    const created = await lifecycle.create(parent, child('low'))
    const { autonomy } = host.ctx.residents.get(ResidentId(created.residentId))?.charter ?? {}
    expect(autonomy).toMatchObject({ task: 1, 'external-send': 0, read: 4, workforce: 4 })
  })

  it('leaves the deployment autonomy as it is where the creator holds more', async () => {
    const { host, parent, lifecycle } = await creator()
    const created = await lifecycle.create(parent, child('same'))
    expect(host.ctx.residents.get(ResidentId(created.residentId))?.charter.autonomy)
      .toEqual(host.ctx.residents.get(parent)?.charter.autonomy)
  })

  it('caps the daily cost limit at what remains of the creator limit after the agents it created', async () => {
    const { host, parent, lifecycle, hold } = await creator()
    hold(view => ({ ...view, charter: { ...view.charter, budget: { ...view.charter.budget, dailyCostLimitUsd: 7 } } }))
    const limits: (number | undefined)[] = []
    for (const id of ['one', 'two', 'three']) {
      const created = await lifecycle.create(parent, child(id))
      limits.push(host.ctx.residents.get(ResidentId(created.residentId))?.charter.budget.dailyCostLimitUsd)
    }
    expect(limits).toEqual([5, 2, 0])
    const second = host.ctx.residents.list().find(resident => resident.name === 'Child two')
    expect(host.ctx.budget.accountFor({ kind: 'resident', ref: second?.id as ResidentId })?.daily).toBe(2_000_000)
  })

  it('takes the deployment limit as the creator limit when the creator has none, and frees it when a child is retired', async () => {
    const { host, parent, lifecycle, hold } = await creator()
    hold(view => ({ ...view, charter: { ...view.charter, budget: {} } }))
    const first = await lifecycle.create(parent, child('one'))
    const limit = (id: string) => host.ctx.residents.get(ResidentId(id))?.charter.budget.dailyCostLimitUsd
    expect(limit(first.residentId)).toBe(5)
    expect(limit((await lifecycle.create(parent, child('two'))).residentId)).toBe(0)
    await lifecycle.retire(parent, first.residentId)
    expect(limit((await lifecycle.create(parent, child('three'))).residentId)).toBe(5)
  })

  it('counts the deployment limit for a child stored without one and skips a child that is gone', async () => {
    const { host, parent, lifecycle } = await creator()
    const first = await lifecycle.create(parent, child('one'))
    const second = await lifecycle.create(parent, child('two'))
    const read = host.ctx.residents.get.bind(host.ctx.residents)
    vi.spyOn(host.ctx.residents, 'get').mockImplementation((id) => {
      const view = read(id)
      if (id === second.residentId) return undefined
      return id === first.residentId && view !== undefined ? { ...view, charter: { ...view.charter, budget: {} } } : view
    })
    const third = await lifecycle.create(parent, child('three'))
    expect(host.ctx.residents.list().find(item => item.id === third.residentId)?.charter.budget.dailyCostLimitUsd).toBe(0)
  })

  it('refuses a creation beyond the configured count, repeats an earlier one, and counts only unarchived agents', async () => {
    const { host, parent, lifecycle } = await creator(1)
    const first = await lifecycle.create(parent, child('one'))
    await expect(lifecycle.create(parent, child('two')))
      .rejects.toMatchObject({ code: 'resident-profile/creator-limit', details: { creator: parent, limit: 1 } })
    expect(await lifecycle.create(parent, child('one'))).toEqual(first)
    expect(host.ctx.residents.list()).toHaveLength(2)
    await lifecycle.retire(parent, first.residentId)
    await expect(lifecycle.create(parent, child('two'))).resolves.toMatchObject({ revision: 1 })
  })

  it('does not let concurrent creations by one agent pass the count together', async () => {
    const { host, parent, lifecycle } = await creator(1)
    const results = await Promise.allSettled([lifecycle.create(parent, child('a')), lifecycle.create(parent, child('b'))])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(host.ctx.residents.list()).toHaveLength(2)
  })

  it('does not count a creation by a human against any agent, and does not limit humans', async () => {
    const { host, parent, lifecycle } = await creator(1)
    await host.must('createAgent', host.creation({ requestId: 'human-a' }))
    await host.must('createAgent', host.creation({ requestId: 'human-b' }))
    await expect(lifecycle.create(parent, child('one'))).resolves.toMatchObject({ revision: 1 })
  })
})
