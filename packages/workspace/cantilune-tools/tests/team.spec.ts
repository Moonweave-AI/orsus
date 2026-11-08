/** Personnel identities, confined profile creation, and current team authority. */

import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import { DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/dsh-space'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { createNativeTeamExecution } from '../src/team.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })
const signal = new AbortController().signal
function object(value: JsonValue): { [key: string]: JsonValue } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected an object result')
  return value
}
function text(value: JsonValue | undefined): string {
  if (typeof value !== 'string') throw new Error('expected text')
  return value
}
function rows(value: JsonValue): JsonValue[] {
  const items = object(value)['items']
  if (!Array.isArray(items)) throw new Error('expected member items')
  return items
}
async function setup() {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain); ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Diffusion research')
  const owner = await registry.inviteMember(space.id, null, 'Research lead', 'owner', 'secret')
  await registry.setMemberResponsibility(space.id, owner.principalId, 'Review experiments', owner.principalId)
  const hidden = new Set<string>()
  let manage = true
  let model = true
  let preset = true
  const execution = createNativeTeamExecution({ registry, spaceId: space.id, actorId: owner.principalId,
    assertSpace(id) {
      if (id !== space.id) throw new SpaceStateError('page/forbidden', 'wrong space')
      registry.snapshot(id, owner.principalId)
    },
    assertRead(id) {
      if (hidden.has(id)) throw new SpaceStateError('page/forbidden', 'outside the delegated input')
      registry.assertPageAction(id, owner.principalId, 'read')
    },
    assertManageTeam() { if (!manage) throw new SpaceStateError('page/forbidden', 'team management is not delegated') },
    assertProfile(profile) {
      if (!model || profile.modelId !== 'provider/current') throw new SpaceStateError('page/forbidden', 'select an available model')
      if (!preset || profile.toolPreset !== 'workspace') throw new SpaceStateError('page/forbidden', 'the profile exceeds current permissions')
    },
  })
  const create = { spaceId: space.id, action: 'create' as const, profile: { name: 'Experiment researcher', duty: 'Reproduce diffusion baselines',
    instructions: 'Run the assigned experiment and report reproducible evidence.', modelId: 'provider/current', toolPreset: 'workspace', mayOwnTasks: true },
  requestId: 'new-experiment-researcher' }
  return { registry, spaceId: space.id, ownerId: owner.principalId, execution, create, hidden,
    denyManagement: () => { manage = false }, denyModel: () => { model = false }, denyPreset: () => { preset = false } }
}

it('discovers real human and AI identities with responsibilities, eligibility, and bounded pagination', async () => {
  const test = await setup()
  const created = object(await test.execution.teamApply(test.create, signal))
  const memberId = text(created['id'])
  expect(created).toMatchObject({ kind: 'ai', modelId: 'provider/current', status: 'active', mayOwnTasks: true,
    responsibility: 'Reproduce diffusion baselines', permissions: { readableScope: 'selected', writableScope: 'selected', toolPreset: 'workspace' } })
  const all = object(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', limit: 1 }, signal))
  const nextCursor = text(all['nextCursor'])
  const next = await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', cursor: nextCursor, limit: 1 }, signal)
  expect([...rows(all), ...rows(next)].map(item => object(item)['id']).sort()).toEqual([test.ownerId, memberId].sort())
  expect(rows(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', kind: 'human' }, signal))).toMatchObject([
    { id: test.ownerId, kind: 'human', responsibility: 'Review experiments', mayOwnTasks: true, modelId: null },
  ])
  expect(rows(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', query: 'diffusion' }, signal))).toHaveLength(1)
  await test.registry.setAgentStatus(memberId, 'paused')
  expect(rows(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', status: 'paused' }, signal))).toMatchObject([{ id: memberId }])
  test.hidden.add(text(created['pageId']))
  expect(rows(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', kind: 'ai' }, signal))).toEqual([])
  await expect(test.execution.teamQuery({ spaceId: test.spaceId, view: 'get', memberId }, signal)).rejects.toMatchObject({ code: 'page/not-found' })
  await expect(test.execution.teamQuery({ spaceId: 'other-space', view: 'list' }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(test.execution.teamQuery({ spaceId: test.spaceId, view: 'get' }, signal)).rejects.toThrow('memberId is required')
  for (const limit of [0, 101, 1.5]) await expect(test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', limit }, signal)).rejects.toThrow('limit must')
})

it('creates one confined native profile and replays without overwriting an existing member', async () => {
  const test = await setup()
  const created = await test.execution.teamApply(test.create, signal)
  expect(await test.execution.teamApply(test.create, signal)).toEqual(created)
  const member = test.registry.getAgent(text(object(created)['id']))
  expect(member).toMatchObject({ readableScope: 'selected', writableScope: 'selected', collaboratorIds: [], access: 'user',
    instructions: test.create.profile.instructions })
  expect(test.registry.listAgents(test.spaceId)).toHaveLength(1)
  await expect(test.execution.teamApply({ ...test.create, profile: { ...test.create.profile, duty: 'Different' } }, signal))
    .rejects.toMatchObject({ code: 'command/request-conflict' })
  await expect(test.execution.teamApply({ ...test.create, requestId: 'duplicate-name' }, signal))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  test.denyManagement()
  await expect(test.execution.teamApply(test.create, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(test.registry.listAgents(test.spaceId)).toHaveLength(1)
})

it('rejects unavailable models, permission escalation, empty profiles, and cancellation before creation', async () => {
  for (const mode of ['model', 'preset', 'empty', 'implicit-model', 'management', 'cancel'] as const) {
    const test = await setup()
    if (mode === 'model') test.denyModel()
    if (mode === 'preset') test.denyPreset()
    if (mode === 'management') test.denyManagement()
    const controller = new AbortController()
    if (mode === 'cancel') controller.abort()
    const profile = mode === 'empty' ? { ...test.create.profile, name: ' ' }
      : mode === 'implicit-model' ? { ...test.create.profile, modelId: 'current' } : test.create.profile
    await expect(test.execution.teamApply({ ...test.create, profile }, controller.signal)).rejects.toThrow()
    expect(test.registry.listAgents(test.spaceId)).toEqual([])
  }
})

it('rechecks profile authority after asynchronous page creation and retains an uncertain receipt after revocation', async () => {
  const test = await setup()
  const original = test.registry.createPage.bind(test.registry)
  vi.spyOn(test.registry, 'createPage').mockImplementationOnce(async (...args) => {
    const result = await original(...args)
    test.denyManagement()
    return result
  })
  await expect(test.execution.teamApply(test.create, signal)).rejects.toMatchObject({ code: 'command/outcome-unknown',
    cause: { code: 'page/forbidden' } })
  expect(test.registry.listAgents(test.spaceId)).toEqual([])
})

it('marks truncated descriptions and keeps the complete roster result bounded', async () => {
  const test = await setup()
  const result = object(await test.execution.teamApply({ ...test.create, profile: { ...test.create.profile, instructions: '文'.repeat(5000) } }, signal))
  expect(text(result['roleDescription'])).toHaveLength(4000)
  expect(result['truncatedFields']).toEqual(['roleDescription'])
  expect(JSON.stringify(result).length).toBeLessThan(6000)
})
