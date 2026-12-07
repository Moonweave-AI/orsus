/** Agent availability changes notify background consumers after the new status is durable. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

it('publishes current durable availability on agent pause, resume, and archival', async () => {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry, space = await registry.createSpace('Availability')
  const member = await registry.upsertAgent({ spaceId: space.id, name: 'Independent reviewer', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'read-only', mayOwnTasks: false, avatar: { kind: 'monogram' } })
  const observed: { spaceId: string; status: string | undefined }[] = []
  ctx.on('space/changed', (event) => {
    if (event.reason === 'agent-status-changed') observed.push({ spaceId: event.spaceId, status: registry.getAgent(member.id)?.status })
  })
  for (const status of ['paused', 'active', 'archived'] as const) await registry.setAgentStatus(member.id, status)
  expect(observed).toEqual(['paused', 'active', 'archived'].map(status => ({ spaceId: space.id, status })))
})
