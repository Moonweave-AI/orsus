/** Personnel identities, confined profile creation, and current team authority. */

import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/cantilune-space'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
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
  const broken = new Set<string>()
  let manage = true
  let model = true
  let preset = true
  let failCreate = false
  const projected: { id: string; name: string; pageId: string; status: 'active' | 'paused' | 'archived' }[] = []
  const created: { requestId: string; name: string; model: string; systemPrompt: string; permissionPreset: string }[] = []
  registry.registerAgentDirectory({
    list: () => projected,
    async create(spaceId, request) {
      created.push(request)
      if (failCreate) throw new SpaceStateError('page/forbidden', 'the owner refused the creation')
      const page = await registry.createPage({ spaceId, actorId: owner.principalId, title: request.name, kind: 'organization',
        bodyKind: 'prose', mediaType: 'text/plain', text: request.systemPrompt })
      projected.push({ id: `resident-${projected.length + 1}`, name: request.name, pageId: page.page.id, status: 'active' })
      return { id: projected.at(-1)?.id ?? '', pageId: page.page.id, revision: 1 }
    },
  })
  const undone: { activityId: string; requestId: string; origin: object }[] = []
  const execution = createNativeTeamExecution({ registry, spaceId: space.id, actorId: owner.principalId,
    assertSpace(id) {
      if (id !== space.id) throw new SpaceStateError('page/forbidden', 'wrong space')
      registry.snapshot(id, owner.principalId)
    },
    assertRead(id) {
      if (broken.has(id)) throw new Error('read check failed')
      if (hidden.has(id)) throw new SpaceStateError('page/forbidden', 'outside the delegated input')
      registry.assertPageAction(id, owner.principalId, 'read')
    },
    assertManageTeam() { if (!manage) throw new SpaceStateError('page/forbidden', 'team management is not delegated') },
    assertProfile(profile) {
      if (!model || profile.modelId !== 'provider/current') throw new SpaceStateError('page/forbidden', 'select an available model')
      if (!preset || !['workspace', 'read-only'].includes(profile.toolPreset)) throw new SpaceStateError('page/forbidden', 'the profile exceeds current permissions')
    },
    createAgent: request => registry.createDirectoryAgent(space.id, request),
    undoActivity(request) {
      undone.push(request)
      return Promise.resolve({ activityId: request.activityId, undoActivityId: 'undo-row', operation: 'page.trash' })
    },
  })
  const create = { spaceId: space.id, action: 'create' as const, profile: { name: 'Experiment researcher', duty: 'Reproduce diffusion baselines',
    instructions: 'Run the assigned experiment and report reproducible evidence.', modelId: 'provider/current', toolPreset: 'workspace', mayOwnTasks: true },
  requestId: 'new-experiment-researcher' }
  return { registry, spaceId: space.id, ownerId: owner.principalId, execution, create, hidden, broken, projected, created, undone,
    failCreate: () => { failCreate = true },
    denyManagement: () => { manage = false }, denyModel: () => { model = false }, denyPreset: () => { preset = false } }
}

it('discovers real human and AI identities with responsibilities, eligibility, and bounded pagination', async () => {
  const test = await setup()
  const created = object(await test.execution.teamApply(test.create, signal))
  const memberId = text(created['id'])
  expect(created).toMatchObject({ kind: 'ai', modelId: 'provider/current', status: 'active', mayOwnTasks: true, revision: 1 })
  const all = object(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', limit: 1 }, signal))
  const nextCursor = text(all['nextCursor'])
  const next = await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', cursor: nextCursor, limit: 1 }, signal)
  expect([...rows(all), ...rows(next)].map(item => object(item)['id']).sort()).toEqual([test.ownerId, memberId].sort())
  expect(rows(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', kind: 'human' }, signal))).toMatchObject([
    { id: test.ownerId, kind: 'human', responsibility: 'Review experiments', mayOwnTasks: true, modelId: null },
  ])
  expect(rows(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', query: 'researcher' }, signal))).toHaveLength(1)
  test.projected[0]!.status = 'paused'
  expect(rows(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', status: 'paused' }, signal))).toMatchObject([{ id: memberId }])
  test.hidden.add(text(created['pageId']))
  expect(rows(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', kind: 'ai' }, signal))).toEqual([])
  await expect(test.execution.teamQuery({ spaceId: test.spaceId, view: 'get', memberId }, signal)).rejects.toMatchObject({ code: 'page/not-found' })
  await expect(test.execution.teamQuery({ spaceId: 'other-space', view: 'list' }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(test.execution.teamQuery({ spaceId: test.spaceId, view: 'get' }, signal)).rejects.toThrow('memberId is required')
  for (const limit of [0, 101, 1.5]) await expect(test.execution.teamQuery({ spaceId: test.spaceId, view: 'list', limit }, signal)).rejects.toThrow('limit must')
})

it('creates one agent through the agent runtime and replays without creating another', async () => {
  const test = await setup()
  const created = await test.execution.teamApply(test.create, signal)
  expect(await test.execution.teamApply(test.create, signal)).toEqual(created)
  expect(test.created).toEqual([{ requestId: 'new-experiment-researcher', name: 'Experiment researcher', model: 'provider/current',
    systemPrompt: `Reproduce diffusion baselines\n\n${test.create.profile.instructions}`, permissionPreset: 'balanced' }])
  expect(test.registry.listAgents(test.spaceId)).toHaveLength(0)
  expect(test.projected).toHaveLength(1)
  await expect(test.execution.teamApply({ ...test.create, profile: { ...test.create.profile, duty: 'Different' } }, signal))
    .rejects.toMatchObject({ code: 'command/request-conflict' })
  await expect(test.execution.teamApply({ ...test.create, requestId: 'duplicate-name' }, signal))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })
  test.denyManagement()
  await expect(test.execution.teamApply(test.create, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(test.projected).toHaveLength(1)
})

it('starts read-only profiles with the careful permission preset', async () => {
  const test = await setup()
  await test.execution.teamApply({ ...test.create, profile: { ...test.create.profile, toolPreset: 'read-only' } }, signal)
  expect(test.created.map(request => request.permissionPreset)).toEqual(['careful'])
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
    expect(test.projected).toEqual([])
  }
})

it('propagates an unexpected failure of the read check instead of hiding the member', async () => {
  const test = await setup()
  const created = object(await test.execution.teamApply(test.create, signal))
  test.broken.add(text(created['pageId']))
  await expect(test.execution.teamQuery({ spaceId: test.spaceId, view: 'list' }, signal)).rejects.toThrow('read check failed')
})

it('retains an uncertain receipt when the agent owner refuses the creation', async () => {
  const test = await setup()
  test.failCreate()
  await expect(test.execution.teamApply(test.create, signal)).rejects.toMatchObject({ code: 'command/outcome-unknown',
    cause: { code: 'page/forbidden' } })
  expect(test.projected).toEqual([])
})

it('undoes an activity row through the calling Session tool call', async () => {
  const test = await setup()
  const call = { callId: 'call-1', name: 'canti_activity_undo', agent: { session: { id: 'session-1' } } }
  const result = await test.execution.activityUndo({ spaceId: test.spaceId, activityId: 'row-1', requestId: 'undo-1' }, signal,
    call as never)
  expect(object(result)).toMatchObject({ activityId: 'row-1', undoActivityId: 'undo-row' })
  expect(test.undone).toEqual([{ activityId: 'row-1', requestId: 'undo-1',
    origin: { kind: 'session-tool-call', sessionId: 'session-1', toolCallId: 'call-1' } }])
  await expect(test.execution.activityUndo({ spaceId: test.spaceId, activityId: 'row-1', requestId: 'undo-2' }, signal))
    .rejects.toMatchObject({ code: 'forbidden' })
  await expect(test.execution.activityUndo({ spaceId: 'other', activityId: 'row-1', requestId: 'undo-3' }, signal, call as never))
    .rejects.toMatchObject({ code: 'page/forbidden' })
})

it('marks truncated descriptions and keeps the complete roster result bounded', async () => {
  const test = await setup()
  const legacy = await test.registry.upsertAgent({ spaceId: test.spaceId, actorId: test.ownerId, name: 'Legacy', duty: 'Old duty',
    instructions: '文'.repeat(5000), modelId: 'provider/current', toolPreset: 'workspace', mayOwnTasks: true,
    readableScope: 'selected', writableScope: 'selected', collaboratorIds: [], access: 'user', avatar: { kind: 'monogram' } })
  const result = object(await test.execution.teamQuery({ spaceId: test.spaceId, view: 'get', memberId: legacy.id }, signal))
  expect(text(result['roleDescription'])).toHaveLength(4000)
  expect(result['truncatedFields']).toEqual(['roleDescription'])
  expect(JSON.stringify(result).length).toBeLessThan(6000)
})
