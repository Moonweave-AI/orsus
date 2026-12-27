/** The agent directory answers one agent by id exactly as its list of a Space answers it, for every agent state. */
import { afterEach, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident'
import type { SpaceAgentDirectory } from '@moonweaveai/orsus-space'
import { makeDisk } from '../../resident/tests/threads-fixtures.ts'
import type { CreateAgentResult } from '../src/types.ts'
import { boot } from './lifecycle-harness.ts'

// The case boots the whole organization composition.
vi.setConfig({ testTimeout: 30_000 })
afterEach(() => { vi.restoreAllMocks() })

it('reads one agent by id with the answer its list holds, and never lists every agent for it', async () => {
  const host = await boot(await makeDisk())
  const { spaceId, owner, member } = host.identity
  const create = async (requestId: string) =>
    (await host.must<CreateAgentResult>('createAgent', host.creation({ requestId, name: requestId }))).residentId
  const active = await create('active')
  const paused = await create('paused')
  const frozen = await create('frozen')
  const archived = await create('archived')
  await host.tick()
  await host.must('archiveAgent', { residentId: archived })
  vi.spyOn(host.ctx.duties, 'isPaused').mockImplementation(id => id === ResidentId(paused))
  const evaluated = vi.spyOn(host.ctx.residentControls, 'isResidentFrozen').mockImplementation(id => id === ResidentId(frozen))
  const other = await host.ctx.spaceRegistry.createSpace('Elsewhere')

  const directories: Set<SpaceAgentDirectory> = Reflect.get(host.ctx.spaceRegistry, 'agentDirectories') as Set<SpaceAgentDirectory>
  const [directory] = [...directories]
  if (directory?.get === undefined) throw new Error('the agent directory offers no lookup by id')
  const ids = [active, paused, frozen, archived, owner.principalId, member.principalId, 'owner', 'unknown', '']
  const spaces = [spaceId, other.id, 'no-such-space']
  for (const space of spaces) {
    for (const id of ids) {
      expect(directory.get(space, id), `${space} ${id}`).toEqual(directory.list(space).find(agent => agent.id === id))
    }
  }
  expect(Object.fromEntries(directory.list(spaceId).map(agent => [agent.id, agent.status]))).toEqual(
    { [active]: 'active', [paused]: 'paused', [frozen]: 'paused', [archived]: 'archived' })

  const list = vi.spyOn(host.ctx.residents, 'list')
  const pageId = directory.get(spaceId, active)?.pageId ?? ''
  evaluated.mockClear()
  host.ctx.spaceRegistry.assertPageAction(pageId, active, 'read')
  // Only the asking agent is evaluated, however many agents the Space has.
  expect(new Set(evaluated.mock.calls.map(([id]) => id))).toEqual(new Set([ResidentId(active)]))
  expect(list).not.toHaveBeenCalled()
})
