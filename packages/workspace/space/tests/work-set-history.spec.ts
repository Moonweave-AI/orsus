import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })

async function boot(pool = new MemoryMediaPool()) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  return { ctx, registry: ctx.spaceRegistry, pool }
}

const conversation = {
  authorizedBy: 'owner', runId: null, purpose: 'conversation', aiMemberId: null, readablePageIds: [],
  writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
  toolPreset: 'read-only', maxTokens: null, instruction: null,
} as const

it('preserves every Session work-set revision when concurrently switching logical spaces', async () => {
  const { registry } = await boot()
  const first = await registry.createSpace('Research', null)
  const second = await registry.createSpace('Experiments', null)
  const bind = (spaceId: string) => registry.bindWorkSet({ ...conversation, spaceId, sessionId: 'ordinary-conversation' })
  const before = await bind(first.id)
  const switched = await Promise.all([bind(second.id), bind(first.id)])
  expect([before, ...switched].map(item => item.revision)).toEqual([1, 2, 3])
  expect(new Set([before, ...switched].map(item => item.id)).size).toBe(3)
  for (const saved of [before, ...switched]) {
    expect(registry.snapshot(saved.spaceId, 'owner').workSets.find(item => item.id === saved.id)).toEqual(saved)
  }
  expect(registry.getSessionWorkSet('ordinary-conversation')).toEqual(switched[1])
})

it('keeps a former conversation delegation in history without reopening its access', async () => {
  const { ctx, registry, pool } = await boot()
  const space = await registry.createSpace('Research')
  const input = { spaceId: space.id, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' } as const
  const original = await registry.createPage({ ...input, title: 'Original notes' })
  const replacement = await registry.createPage({ ...input, title: 'Current notes' })
  const sessionId = 'research-conversation'
  const bind = (pageId: string) => registry.bindWorkSet({ ...conversation, spaceId: space.id, sessionId, readablePageIds: [pageId] })
  const former = await bind(original.page.id)
  expect(registry.resolveWorkSetRevision(former.id, original.page.id)?.id).toBe(original.revision.id)
  const current = await bind(replacement.page.id)

  await ctx.fiber.dispose()
  const { registry: restored } = await boot(pool)
  expect(restored.getSessionWorkSet(sessionId)).toEqual(current)
  expect(restored.snapshot(space.id, 'owner').workSets).toEqual(expect.arrayContaining([former, current]))
  expect(() => restored.resolveWorkSetRevision(former.id, original.page.id)).toThrow('the conversation scope changed')
  expect(() => restored.resolveWorkSetRevision(`${sessionId}\0${current.revision + 1}`, replacement.page.id))
    .toThrow('the work set is unavailable')
  expect(restored.resolveWorkSetRevision(current.id, original.page.id)).toBeUndefined()
  expect(restored.resolveWorkSetRevision(current.id, replacement.page.id)?.id).toBe(replacement.revision.id)
})

it('checks the live ancestor and Space before using a delegated subtree', async () => {
  const { registry } = await boot()
  const space = await registry.createSpace('Research'), foreign = await registry.createSpace('Other Space')
  const input = { spaceId: space.id, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' } as const
  const root = await registry.createPage({ ...input, title: 'Execution root' })
  const folder = await registry.createPage({ ...input, title: 'Restricted folder', parentId: root.page.id })
  const inside = await registry.createPage({ ...input, title: 'Evidence inside', parentId: folder.page.id })
  const outside = await registry.createPage({ ...input, title: 'Evidence outside' })
  const agentInput = { name: 'Researcher', duty: '', instructions: '', modelId: 'fixture/model',
    toolPreset: 'read-only', mayOwnTasks: false, avatar: { kind: 'monogram' } } as const
  const agent = await registry.upsertAgent({ ...agentInput, spaceId: space.id })
  const foreignAgent = await registry.upsertAgent({ ...agentInput, spaceId: foreign.id })
  const reviewer = await registry.inviteMember(space.id, 'owner', 'Reviewer', 'admin', 'fixture-password')
  const actorId = reviewer.principalId
  await registry.updatePage(folder.page.id, { aclMode: 'restrict' })
  for (const pageId of [folder.page.id, inside.page.id]) {
    const share = { pageId, actorId: 'owner', granteePrincipalId: actorId, actions: ['read'], expiresAt: null, previewId: null } as const
    const previewId = await registry.share(share)
    if (previewId !== null) await registry.share({ ...share, previewId })
  }
  const base = { ...conversation, spaceId: space.id, aiMemberId: agent.id, authorizedBy: actorId,
    executionRootPageId: root.page.id }
  const work = await registry.bindWorkSet(base)
  expect(registry.resolveWorkSetRevision(work.id, inside.page.id)?.id).toBe(inside.revision.id)
  await expect(registry.bindWorkSet({ ...base, aiMemberId: foreignAgent.id })).rejects.toThrow('the agent belongs to another space')
  await registry.trashPage(outside.page.id)
  await expect(registry.bindWorkSet({ ...base, executionRootPageId: outside.page.id }))
    .rejects.toThrow('the execution root must be an active page in this space')
  expect(registry.latestWorkSet(agent.id, actorId)).toEqual(work)

  expect(await registry.revoke(folder.page.id, actorId)).toBe(true)
  expect(registry.resolveReadableRevision(inside.page.id, actorId)?.id).toBe(inside.revision.id)
  expect(registry.resolveWorkSetRevision(work.id, inside.page.id)).toBeUndefined()
  expect(() => { registry.assertWorkSetPage(work.id, inside.page.id, 'read') }).toThrow('outside the current authorized execution scope')

  await registry.untrashPage(outside.page.id)
  for (const pageId of [inside.page.id, outside.page.id]) await registry.grant(pageId, agent.id, 'view')
  await registry.bindWorkSet({ ...conversation, spaceId: space.id, aiMemberId: agent.id,
    readablePageIds: [inside.page.id, outside.page.id], searchRootIds: [root.page.id] })
  expect(registry.workSetAllows(agent.id, outside.page.id)).toBe(true)
  expect(registry.search(space.id, 'Evidence', agent.id).map(hit => hit.pageId))
    .toEqual(expect.arrayContaining([inside.page.id, outside.page.id]))
  expect(registry.searchForAgent(agent.id, 'Evidence').map(hit => hit.pageId)).toEqual([inside.page.id])
})
