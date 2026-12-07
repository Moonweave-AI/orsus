/** Legacy Space agent records convert once to residents through the directory that creates agents. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { type SpaceAgentDirectory } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

async function boot() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  return ctx.spaceRegistry
}

const directory = (create: NonNullable<SpaceAgentDirectory['create']>): SpaceAgentDirectory => ({
  list: () => [], runs: { openSession: async () => 's', canWork: () => true, grantTools: () => ({ withdraw: () => {}, refusal: () => undefined }) }, create,
})

it('converts each active record once, keeps the record archived, and skips converted or archived ones', async () => {
  const registry = await boot()
  const space = await registry.createSpace('Legacy')
  const make = (name: string, toolPreset: string) => registry.upsertAgent({ spaceId: space.id, name, duty: '', instructions: `${name} works.`,
    modelId: 'provider/model', toolPreset, mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const reader = await make('Reader', 'read-only')
  const builder = await make('Builder', 'full')
  const create = vi.fn(async (_spaceId: string, request: { requestId: string }) => ({ id: `resident-${request.requestId}`, pageId: 'page', revision: 1 }))
  await expect(registry.migrateLegacyAgents()).rejects.toMatchObject({ code: 'forbidden' })

  const dispose = registry.registerAgentDirectory(directory(create))
  await vi.waitFor(() => { expect(create).toHaveBeenCalledTimes(2) })
  expect(create).toHaveBeenCalledWith(space.id, { requestId: `legacy-agent:${reader.id}`, name: 'Reader', model: 'provider/model',
    systemPrompt: 'Reader works.', permissionPreset: 'careful' })
  expect(create).toHaveBeenCalledWith(space.id, expect.objectContaining({ requestId: `legacy-agent:${builder.id}`, permissionPreset: 'balanced' }))
  await vi.waitFor(() => { expect(registry.getAgent(builder.id)?.status).toBe('archived') })
  expect(registry.getAgent(reader.id)).toMatchObject({ name: 'Reader', status: 'archived' })

  expect(await registry.migrateLegacyAgents()).toEqual([])
  expect(create).toHaveBeenCalledTimes(2)
  dispose()
})

it('leaves a record in place when its resident cannot be created and retries it later', async () => {
  const registry = await boot()
  const space = await registry.createSpace('Legacy')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reader', duty: '', instructions: 'Read.',
    modelId: 'provider/model', toolPreset: 'full', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const create = vi.fn<NonNullable<SpaceAgentDirectory['create']>>().mockRejectedValueOnce(new Error('model unavailable'))
    .mockResolvedValue({ id: 'resident', pageId: 'page', revision: 1 })
  registry.registerAgentDirectory(directory(create))
  await vi.waitFor(() => { expect(create).toHaveBeenCalledTimes(1) })
  expect(registry.getAgent(agent.id)?.status).toBe('active')
  expect(await registry.migrateLegacyAgents(space.id)).toEqual([agent.id])
  expect(registry.getAgent(agent.id)?.status).toBe('archived')
})

it('logs a conversion that fails outright and skips registration of a directory that cannot create agents', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const log = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  const migrate = vi.spyOn(registry, 'migrateLegacyAgents')
  registry.registerAgentDirectory({ list: () => [] })
  expect(migrate).not.toHaveBeenCalled()
  migrate.mockRejectedValueOnce(new Error('storage down'))
  registry.registerAgentDirectory(directory(vi.fn()))
  await vi.waitFor(() => { expect(log).toHaveBeenCalledWith(expect.stringContaining('Legacy Space agents'), expect.any(Error)) })
})

it('skips a record that already has a conversion receipt', async () => {
  const registry = await boot()
  const space = await registry.createSpace('Legacy')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reader', duty: '', instructions: 'Read.',
    modelId: 'provider/model', toolPreset: 'full', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const create = vi.fn(async () => ({ id: 'resident', pageId: 'page', revision: 1 }))
  registry.registerAgentDirectory(directory(create))
  await vi.waitFor(() => { expect(registry.getAgent(agent.id)?.status).toBe('archived') })
  await registry.setAgentStatus(agent.id, 'active')
  expect(await registry.migrateLegacyAgents()).toEqual([])
  expect(create).toHaveBeenCalledTimes(1)
})

it('refuses before reserving a command when no registered directory creates agents', async () => {
  const registry = await boot()
  expect(() => { registry.assertDirectoryAgentCreator() }).toThrow('no agent owner is available')
  registry.registerAgentDirectory({ list: () => [] })
  expect(() => { registry.assertDirectoryAgentCreator() }).toThrow('no agent owner is available')
  registry.registerAgentDirectory(directory(vi.fn()))
  expect(() => { registry.assertDirectoryAgentCreator() }).not.toThrow()
})
