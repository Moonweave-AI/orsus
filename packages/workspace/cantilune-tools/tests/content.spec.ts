/** Shared native content operations against the real durable space ledger. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import SpaceRegistry, { pageMutationRevision, SpaceStateError } from '@moonweaveai/cantilune-space'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { createContentCapabilities } from '../src/content.ts'
import type { ContentCapabilityContext } from '../src/content.ts'
import type { CantiluneCallContext } from '../src/types.ts'
import type { NativeReadObserver } from '../src/read-evidence.ts'

const contexts: Context[] = []
const signal = new AbortController().signal
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function boot(pool = new MemoryMediaPool()) {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility); ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  return { ctx, registry: ctx.spaceRegistry, pool }
}

function fields(value: JsonValue): Record<string, JsonValue> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected object result')
  return value
}

function id(value: JsonValue, key = 'nodeId'): string {
  const result = fields(value)[key]
  if (typeof result !== 'string') throw new Error(`expected ${key}`)
  return result
}

async function setup() {
  const test = await boot()
  const space = await test.registry.createSpace('Research')
  const create = async (title: string, parentId: string | null = null) => (await test.registry.createPage({
    spaceId: space.id, title, parentId, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
    actorId: 'owner', blocks: [{ id: `block-${title}`, type: 'paragraph', text: `${title} body` }],
  })).page
  const root = await create('root')
  const first = await create('first', root.id)
  const second = await create('second', root.id)
  const hidden = await create('hidden')
  let writable = true
  let manage = false
  const pins = new Map<string, string>()
  const inScope = (pageId: string): boolean => {
    let current: string | null = pageId
    const seen = new Set<string>()
    while (current !== null && !seen.has(current)) {
      if (current === root.id) return true
      seen.add(current); current = test.registry.getPage(current)?.parentId ?? null
    }
    return false
  }
  const assertRead = (pageId: string): void => {
    if (!inScope(pageId)) throw new SpaceStateError('page/forbidden', 'outside the delegated root')
  }
  const assertWrite = (pageId: string): void => {
    assertRead(pageId)
    if (!writable) throw new SpaceStateError('page/forbidden', 'write delegation was revoked')
  }
  const context: ContentCapabilityContext = {
    spaceId: space.id, actorId: 'owner', assertRead, assertWrite, assertRestore: assertWrite,
    assertSpace: (spaceId, action) => {
      if (action === 'create' ? !manage : spaceId !== space.id || (action === 'manage' && !manage)) {
        throw new SpaceStateError('page/forbidden', 'space management was not delegated')
      }
    },
    assertDestination: (spaceId, parentId) => {
      if (spaceId !== space.id || parentId === null) throw new SpaceStateError('page/forbidden', 'destination is outside the delegated root')
      assertWrite(parentId)
    },
    readRevision: (pageId, revisionId) => {
      assertRead(pageId)
      const revision = test.registry.resolveReadableRevision(pageId, 'owner', revisionId ?? pins.get(pageId))
      if (revision === undefined) throw new SpaceStateError('page/forbidden', 'revision is unavailable')
      return revision
    },
  }
  const execution = createContentCapabilities(test.registry, context)
  const token = (pageId: string) => pageMutationRevision(test.registry.getPage(pageId)!)
  return { ...test, space, root, first, second, hidden, create, execution, context, pins, token,
    revokeWrite: () => { writable = false }, allowManage: () => { manage = true } }
}

describe('shared native space and content capabilities', () => {
  it('records exact returned source ranges only after a complete successful content read', async () => {
    const test = await setup(), onRead = vi.fn<NativeReadObserver>().mockResolvedValue(undefined)
    const execution = createContentCapabilities(test.registry, { ...test.context, onRead })
    const revision = test.registry.resolveReadableRevision(test.first.id, 'owner')
    if (revision === undefined) throw new Error('The exact source revision is required')
    const call = { callId: brandString<CantiluneCallContext['callId']>('actual-content-call'), name: 'canti_content_read' }
    await execution.contentRead({ refs: [{ spaceId: test.space.id, nodeId: test.first.id, revision: revision.id,
      range: { start: 1, end: 5 } }], view: 'content', limit: 2 }, signal, call)
    expect(onRead).toHaveBeenCalledWith(expect.objectContaining({ reference: {
      target: { sourceKind: 'space', scopeId: test.space.id, objectId: test.first.id },
      selection: { mode: 'pinned', versionId: revision.id } }, range: { unit: 'characters', start: 1, end: 3 },
    truncated: true, availability: 'readable', retention: 'source' }), call, 0)
    onRead.mockClear()
    await expect(execution.contentRead({ refs: [{ spaceId: test.space.id, nodeId: test.first.id },
      { spaceId: test.space.id, nodeId: test.hidden.id }], view: 'content' }, signal, call)).rejects.toThrow('outside the delegated root')
    expect(onRead).not.toHaveBeenCalled()
  })

  it('filters discovery by current scope, paginates stable ids, and reads pinned input revisions', async () => {
    const test = await setup()
    const before = test.registry.resolveReadableRevision(test.first.id, 'owner')!
    test.pins.set(test.first.id, before.id)
    await test.registry.editBlocks(test.first.id, before.id, [{ id: 'new', type: 'paragraph', text: 'new current contents' }], 'owner')
    const found = fields(await test.execution.contentFind({ spaceId: test.space.id, limit: 1 }, signal))
    expect(found['truncated']).toBe(true)
    expect(found['nextCursor']).toBe('1')
    expect(JSON.stringify(await test.execution.contentFind({ spaceId: test.space.id }, signal))).not.toContain(test.hidden.id)
    const read = await test.execution.contentRead({ refs: [{ spaceId: test.space.id, nodeId: test.first.id }], view: 'content' }, signal)
    expect(JSON.stringify(read)).toContain('first body')
    expect(JSON.stringify(read)).not.toContain('new current contents')
    expect(JSON.stringify(read)).toContain(before.id)
    const partial = await test.execution.contentRead({ refs: [{ spaceId: test.space.id, nodeId: test.first.id }], view: 'content', limit: 2 }, signal)
    expect(fields(partial)['truncated']).toBe(true)
    const ranged = await test.execution.contentRead({ refs: [{ spaceId: test.space.id, nodeId: test.first.id,
      blockId: 'block-first', range: { start: 0, end: 5 } }], view: 'content' }, signal)
    expect(JSON.stringify(ranged)).toContain('"text":"first"')
    await expect(test.execution.contentRead({ refs: [{ spaceId: test.space.id, nodeId: test.hidden.id }], view: 'content' }, signal))
      .rejects.toThrow('outside the delegated root')
  })

  it('creates one complete page, replays the durable identity, and rechecks current delegation on replay', async () => {
    const test = await setup()
    const args = { action: 'create' as const, spaceId: test.space.id, parentNodeId: test.root.id,
      title: 'Created', blocks: [{ id: 'created-block', type: 'paragraph' as const, text: 'Complete body' }], requestId: 'create-content' }
    const created = await test.execution.contentEdit(args, signal)
    expect(await test.execution.contentEdit(args, signal)).toEqual(created)
    expect(test.registry.listPages(test.space.id).filter(page => page.title === 'Created')).toHaveLength(1)
    expect(test.registry.resolveReadableRevision(id(created), 'owner')?.text).toBe('Complete body')
    await expect(test.execution.contentEdit({ ...args, title: 'Different' }, signal)).rejects.toThrow('different')
    await test.registry.movePage(id(created), null, null, 'owner')
    await expect(test.execution.contentEdit(args, signal)).rejects.toThrow('outside the delegated root')
  })

  it('validates an entire ordered block patch before committing one revision and preserves unaffected ids', async () => {
    const test = await setup()
    const expectedRevision = test.token(test.first.id)
    const before = test.registry.getPage(test.first.id)!.headRevisionId
    await expect(test.execution.contentEdit({ action: 'patch', spaceId: test.space.id, nodeId: test.first.id,
      expectedRevision, requestId: 'invalid-patches', patches: [
        { operation: 'insert', blockId: 'inserted', block: { id: 'inserted', type: 'paragraph', text: 'inserted' } },
        { operation: 'delete', blockId: 'missing' },
      ] }, signal)).rejects.toThrow('missing')
    expect(test.registry.getPage(test.first.id)?.headRevisionId).toBe(before)
    const saved = await test.execution.contentEdit({ action: 'patch', spaceId: test.space.id, nodeId: test.first.id,
      expectedRevision, requestId: 'valid-patches', patches: [
        { operation: 'insert', blockId: 'inserted', block: { id: 'inserted', type: 'paragraph', text: 'inserted' } },
        { operation: 'move', blockId: 'inserted', beforeBlockId: 'block-first' },
      ] }, signal)
    expect(test.registry.listRevisions(test.first.id)).toHaveLength(2)
    expect(test.registry.resolveReadableRevision(test.first.id, 'owner')?.blocks.map(block => block.id)).toEqual(['inserted', 'block-first'])
    expect(await test.execution.contentEdit({ action: 'restore_revision', spaceId: test.space.id, nodeId: test.first.id,
      expectedRevision: id(saved, 'expectedRevision'), revisionId: before, requestId: 'restore-body' }, signal)).toHaveProperty('revisionId')
    expect(test.registry.resolveReadableRevision(test.first.id, 'owner')?.blocks.map(block => block.id)).toEqual(['block-first'])
  })

  it('rejects metadata lost updates even when the body revision has not changed', async () => {
    const test = await setup()
    const expectedRevision = test.token(test.first.id)
    const before = test.registry.getPage(test.first.id)!.headRevisionId
    await test.registry.updatePage(test.first.id, { title: 'Human renamed' })
    expect(test.registry.getPage(test.first.id)?.headRevisionId).toBe(before)
    await expect(test.execution.contentEdit({ action: 'set_properties', spaceId: test.space.id, nodeId: test.first.id,
      expectedRevision, properties: { title: 'Stale model title' }, requestId: 'stale-properties' }, signal)).rejects.toThrow('changed')
    expect(test.registry.getPage(test.first.id)?.title).toBe('Human renamed')
    const current = test.token(test.first.id)
    const concurrent = await Promise.allSettled(['a', 'b'].map(name => test.execution.contentEdit({
      action: 'set_properties', spaceId: test.space.id, nodeId: test.first.id,
      expectedRevision: current, properties: { title: name }, requestId: `rename-${name}`,
    }, signal)))
    expect(concurrent.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  })

  it('moves, copies, links, unlinks, trashes, and restores through the same scoped ledger', async () => {
    const test = await setup()
    const organize = (action: 'move' | 'copy' | 'link' | 'unlink' | 'trash' | 'restore', extra: object = {}) => test.execution.contentOrganize({
      action, targetId: test.first.id, expectedRevision: test.token(test.first.id), requestId: `organize-${action}`, ...extra,
    }, signal)
    const copied = await organize('copy', { destination: { parentNodeId: test.second.id } })
    expect(id(copied)).not.toBe(test.first.id)
    expect(test.registry.getPage(id(copied))).toMatchObject({ sourcePageId: test.first.id, parentId: test.second.id })
    await organize('move', { destination: { parentNodeId: test.second.id } })
    expect(test.registry.getPage(test.first.id)?.parentId).toBe(test.second.id)
    const beforeLink = test.token(test.first.id)
    const linked = await organize('link', { destination: { parentNodeId: test.second.id } })
    expect(id(linked, 'expectedRevision')).not.toBe(beforeLink)
    expect(JSON.stringify(await test.execution.contentRead({ refs: [{ spaceId: test.space.id, nodeId: test.first.id }], view: 'relations' }, signal)))
      .toContain(id(linked, 'referenceId'))
    await expect(test.execution.contentOrganize({ action: 'unlink', targetId: test.first.id,
      expectedRevision: beforeLink, referenceId: id(linked, 'referenceId'), requestId: 'stale-unlink' }, signal))
      .rejects.toThrow('content changed')
    await organize('unlink', { referenceId: id(linked, 'referenceId') })
    const trashArgs = { action: 'trash' as const, targetId: test.first.id,
      expectedRevision: test.token(test.first.id), requestId: 'organize-trash' }
    const trashed = await test.execution.contentOrganize(trashArgs, signal)
    expect(test.registry.getPage(test.first.id)?.lifecycle).toBe('trashed')
    expect(await test.execution.contentOrganize(trashArgs, signal)).toEqual(trashed)
    const restoreArgs = { action: 'restore' as const, targetId: test.first.id,
      expectedRevision: test.token(test.first.id), requestId: 'organize-restore' }
    const restored = await test.execution.contentOrganize(restoreArgs, signal)
    expect(test.registry.getPage(test.first.id)?.lifecycle).toBe('active')
    expect(await test.execution.contentOrganize(restoreArgs, signal)).toEqual(restored)
    await expect(organize('move', { destination: { parentNodeId: test.hidden.id } })).rejects.toThrow('outside the delegated root')
  })

  it('keeps space management separate, guards its revision, and rejects unavailable physical adapters', async () => {
    const test = await setup()
    const queried = fields(await test.execution.spaceQuery({ view: 'current' }, signal))
    expect(queried['homeNodeId']).toBeNull()
    await expect(test.execution.spaceApply({ action: 'update', spaceId: test.space.id, changes: { title: 'Changed' },
      expectedRevision: 1, requestId: 'rename-space-denied' }, signal)).rejects.toThrow('not delegated')
    test.allowManage()
    expect(await test.execution.spaceApply({ action: 'update', spaceId: test.space.id, changes: { title: 'Changed' },
      expectedRevision: Number(queried['revision']), requestId: 'rename-space' }, signal)).toMatchObject({ title: 'Changed', revision: 2 })
    await expect(test.execution.spaceApply({ action: 'archive', spaceId: test.space.id, expectedRevision: 1,
      requestId: 'stale-archive' }, signal)).rejects.toThrow('revision changed')
    await test.execution.spaceApply({ action: 'archive', spaceId: test.space.id, expectedRevision: 2, requestId: 'archive' }, signal)
    await test.execution.spaceApply({ action: 'restore', spaceId: test.space.id, expectedRevision: 3, requestId: 'restore' }, signal)
    expect(test.registry.listPages(test.space.id)).toHaveLength(4)
    await expect(test.execution.contentOrganize({ action: 'file_trash', targetId: test.first.id,
      expectedRevision: test.token(test.first.id), requestId: 'physical' }, signal)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    test.revokeWrite()
    await expect(test.execution.contentEdit({ action: 'set_properties', nodeId: test.first.id, spaceId: test.space.id,
      expectedRevision: test.token(test.first.id), properties: { title: 'Denied' }, requestId: 'revoked' }, signal)).rejects.toThrow('revoked')
  })

  it('creates an independent logical space with a stable default home and a durable creation receipt', async () => {
    const test = await setup()
    const execution = createContentCapabilities(test.registry, { ...test.context,
      assertSpace: (spaceId, action) => {
        if (action !== 'create' && spaceId !== test.space.id && test.registry.getSpace(spaceId ?? '')?.createdBy !== 'owner') {
          throw new SpaceStateError('page/forbidden', 'the created space is unavailable')
        }
      },
    })
    const args = { action: 'create' as const, changes: { title: 'Independent research' }, requestId: 'new-logical-space' }
    const created = await execution.spaceApply(args, signal)
    expect(await execution.spaceApply(args, signal)).toEqual(created)
    const spaceId = id(created, 'spaceId')
    const homeNodeId = id(created, 'homeNodeId')
    expect(test.registry.getSpace(spaceId)).toMatchObject({ title: 'Independent research', homeNodeId, mountWorkspaceId: null, revision: 2 })
    expect(test.registry.getPage(homeNodeId)).toMatchObject({ spaceId, parentId: null, kind: 'content' })
    const folder = await test.registry.createPage({ spaceId, title: 'Folder', kind: 'organization', organizationRole: 'folder',
      bodyKind: 'prose', mediaType: 'text/plain' })
    await test.registry.movePage(homeNodeId, folder.page.id, null, 'owner')
    expect(test.registry.getSpace(spaceId)?.homeNodeId).toBe(homeNodeId)
  })

  it('restores only a trashed node that remains in the real current work-set delegation', async () => {
    const test = await setup()
    const workSet = await test.registry.bindWorkSet({ spaceId: test.space.id, authorizedBy: 'owner', runId: null,
      aiMemberId: null, executionRootPageId: test.root.id, readablePageIds: [], writablePageIds: [],
      searchRootIds: [], includeChildren: false, followReferences: false, toolPreset: 'workspace-write', maxTokens: null, instruction: null })
    await test.registry.trashPage(test.first.id)
    expect(() => { test.registry.assertWorkSetPage(workSet.id, test.first.id, 'read') }).toThrow('outside')
    expect(() => { test.registry.assertWorkSetPage(workSet.id, test.first.id, 'write') }).toThrow('outside')
    expect(() => { test.registry.assertWorkSetRestorablePage(workSet.id, test.first.id) }).not.toThrow()
    const execution = createContentCapabilities(test.registry, { ...test.context,
      assertRestore: (pageId) => { test.registry.assertWorkSetRestorablePage(workSet.id, pageId) },
    })
    await execution.contentOrganize({ action: 'restore', targetId: test.first.id,
      expectedRevision: test.token(test.first.id), requestId: 'scoped-restore' }, signal)
    expect(test.registry.getPage(test.first.id)?.lifecycle).toBe('active')
    await test.registry.trashPage(test.hidden.id)
    expect(() => { test.registry.assertWorkSetRestorablePage(workSet.id, test.hidden.id) }).toThrow('outside')
    await test.registry.trashPage(test.first.id)
    await test.registry.movePage(test.first.id, null, null, 'owner')
    expect(() => { test.registry.assertWorkSetRestorablePage(workSet.id, test.first.id) }).toThrow('outside')
  })
})


it('links typed content references to exact nested blocks and preserves reference details on readback', async () => {
  const test = await setup()
  const pinned = await test.registry.editBlocks(test.second.id, test.second.headRevisionId, [{ id: 'outer', type: 'toggle',
    text: 'Nested', children: [{ id: 'evidence', type: 'paragraph', text: 'Pinned evidence' }] }], 'owner')
  await test.registry.editBlocks(test.second.id, pinned.id, [{ id: 'head', type: 'paragraph', text: 'Changed' }], 'owner')
  for (const kind of ['cite', 'embed', 'input', 'output', 'source'] as const) {
    const linked = await test.execution.contentOrganize({ action: 'link', targetId: test.first.id,
      destination: { spaceId: test.space.id, parentNodeId: test.second.id },
      reference: { kind, revision: pinned.id, blockId: 'evidence' }, expectedRevision: test.token(test.first.id),
      requestId: `typed-${kind}` }, signal)
    expect(fields(linked)['reference']).toMatchObject({ kind, toPageId: test.second.id, pin: pinned.id, anchor: 'evidence' })
  }
  const refs = test.registry.snapshot(test.space.id, 'owner').references.filter(item => item.fromPageId === test.first.id)
  expect(refs).toHaveLength(5)
  const relations = await test.execution.contentRead({ refs: [{ spaceId: test.space.id, nodeId: test.first.id }], view: 'relations' }, signal)
  expect(JSON.stringify(relations)).toContain('evidence')
  const token = test.token(test.first.id)
  await expect(test.execution.contentOrganize({ action: 'link', targetId: test.first.id,
    destination: { parentNodeId: test.second.id }, reference: { blockId: 'missing' }, expectedRevision: token,
    requestId: 'missing-link-block' }, signal)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(test.execution.contentOrganize({ action: 'link', targetId: test.first.id,
    destination: { parentNodeId: test.hidden.id }, reference: { kind: 'source' }, expectedRevision: token,
    requestId: 'hidden-link-target' }, signal)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(test.execution.contentOrganize({ action: 'link', targetId: test.first.id,
    destination: { spaceId: 'other-space', parentNodeId: test.second.id }, expectedRevision: token,
    requestId: 'cross-space-link' }, signal)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(test.token(test.first.id)).toBe(token)
})
