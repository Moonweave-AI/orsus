/**
 * Integration tests for the workspace-domain v2 declarative engine:
 * - schemaKit field/value aliases, date/UTC-day coercion, patchEnvelope, strict unknown-field remediation
 * - workspace_schema live introspection
 * - KeyedEntityMutex concurrent write serialization (no lost updates)
 * - Idempotency receipt replay via requestId
 * - workspace_batch atomic DAG ($ops.<stepId>.<path>), reverse-order rollback on mid-batch failure, and composite undo
 * - Cross-entity bi-directional backlink graph (`indexEntityRefs` / `backlinksOf`)
 * - KindDescriptor `summarizeEntity` & `resolveEntityRef`
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/orsus-space'
import * as domainPlugin from '../src/index.ts'
import { EntityId, type WorkspaceActor } from '../src/index.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

async function setupEngine() {
  const ctx = new Context()
  disposers.push(() => ctx.fiber.dispose())
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(SpaceRegistry)
  const space = await ctx.spaceRegistry.createSpace('Integration Space')
  const owner = (await ctx.spaceRegistry.inviteMember(space.id, null, 'Ada', 'owner', 'pass-123456')).principalId
  ctx.provide('humanInbox' as never, { post: async () => ({ id: 'item-1' }), onChange: () => () => {}, registerApproverPolicy: () => () => {} } as never)
  ctx.provide('residents' as never, {
    get: () => ({ id: 'agent-1', state: 'active', charter: { personaPage: { spaceId: space.id }, autonomy: { 'write-domain': 3 } } }),
    list: () => [],
    threads: () => [],
  } as never)
  await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))
  const domain = ctx.workspaceDomain
  const actor: WorkspaceActor = { kind: 'human', id: owner, spaceId: space.id }
  return { ctx, space, owner, domain, actor }
}

describe('workspace-domain v2 declarative engine', () => {
  it('supports schemaKit aliases, patchEnvelope, strict remediation, idempotency receipts, and workspace_schema', async () => {
    const { domain, actor } = await setupEngine()
    const sk = domain.schemaKit
    const store = new Map<string, { id: string; rev: number; title: string; status: string; prio: number; due?: number; text: string }>()
    let creates = 0

    domain.registerKind('item', {
      descriptor: {
        summary: 'Test work item',
        searchableFields: ['title', 'status'],
        summarize: entity => ({
          title: typeof entity['title'] === 'string' ? entity['title'] : '',
          badge: String(entity.id),
          icon: 'task',
          href: `orsus://item/${String(entity.id)}`,
        }),
      },
      list: () => ({
        items: [...store.values()].map(row => ({ ...row, id: EntityId(row.id) })),
        nextCursor: null,
      }),
      get: (id) => {
        const row = store.get(String(id))
        return row === undefined ? undefined : { ...row, id: EntityId(row.id) }
      },
    })

    domain.registerAction('createItem', {
      authority: 'routine',
      kind: 'item',
      area: 'test',
      summary: 'Create a work item with semantic fields',
      aliases: ['newItem'],
      input: sk.object({
        title: sk.string({ min: 1, trim: true, aliases: ['name'] }),
        status: sk.enum(['todo', 'progress', 'done'] as const, {
          default: 'todo',
          valueAliases: { in_progress: 'progress', completed: 'done' },
        }),
        prio: sk.enum([0, 1, 2, 3, 4] as const, {
          default: 2,
          aliases: ['priority'],
          valueAliases: { urgent: 4, high: 3, low: 1 },
        }),
        due: sk.optional(sk.utcDay()),
        text: sk.optional(sk.prose()),
      }),
      plan(input) {
        return {
          target: { kind: 'item', id: EntityId('new'), label: input.title },
          text: { key: 'item.created' },
          apply: async () => {
            creates += 1
            const id = `ITEM-${creates}`
            const row = {
              id,
              rev: 1,
              title: input.title,
              status: input.status,
              prio: input.prio,
              ...(input.due === undefined ? {} : { due: input.due }),
              text: input.text ?? '',
            }
            store.set(id, row)
            if (row.text !== '') {
              await domain.indexEntityRefs(actor.spaceId, { kind: 'item', id, title: row.title }, [row.text])
            }
            return { value: row, patches: [{ kind: 'item', id: EntityId(id), rev: 1, op: 'put' }] }
          },
          inverse: (outcome: { readonly value: { readonly id: string } }) => ({
            action: 'deleteItem',
            input: { id: outcome.value.id },
          }),
        }
      },
    })

    domain.registerAction('deleteItem', {
      authority: 'routine',
      kind: 'item',
      input: sk.object({ id: sk.entityRef('item') }),
      plan(input) {
        const row = store.get(input.id)
        if (row === undefined) throw new domainPlugin.WorkspaceActionInvalid({ key: 'item.not-found' })
        return {
          target: { kind: 'item', id: EntityId(row.id), label: row.title },
          text: { key: 'item.deleted' },
          apply: async () => {
            store.delete(row.id)
            return { value: { id: row.id }, patches: [{ kind: 'item', id: EntityId(row.id), rev: row.rev + 1, op: 'drop' }] }
          },
        }
      },
    })

    domain.registerAction('appendItemText', {
      authority: 'routine',
      kind: 'item',
      lockKeys: (input, a) => [`item:${a.spaceId}:${input.id}`],
      input: sk.object({
        id: sk.entityRef('item', { aliases: ['itemId'] }),
        text: sk.prose(),
      }),
      plan(input) {
        return {
          target: { kind: 'item', id: EntityId(input.id) },
          text: { key: 'item.appended' },
          apply: async () => {
            const current = store.get(input.id)
            if (current === undefined) throw new domainPlugin.WorkspaceActionInvalid({ key: 'item.not-found' })
            // Artificial async yield to verify KeyedEntityMutex prevents lost concurrent writes.
            await new Promise(resolve => setTimeout(resolve, 15))
            const next = { ...current, rev: current.rev + 1, text: `${current.text}\n${input.text}`.trim() }
            store.set(input.id, next)
            await domain.indexEntityRefs(actor.spaceId, { kind: 'item', id: next.id, title: next.title }, [next.text])
            return { value: next, patches: [{ kind: 'item', id: EntityId(next.id), rev: next.rev, op: 'put' }] }
          },
        }
      },
    })

    // 1. Live schema introspection via alias
    const schema = domain.describeAction('newItem')
    expect(schema?.name).toBe('createItem')
    expect(schema?.aliases).toEqual(['newItem'])
    expect(schema?.input?.fields.map(f => f.name)).toContain('title')

    // 2. Action alias + value alias + ISO date + idempotency receipt replay
    const first = await domain.act(
      'newItem',
      { name: 'Launch v2', status: 'in_progress', priority: 'urgent', due: '2026-12-06', content: 'Links [Doc A](orsus://doc/doc-99)' },
      actor,
      { requestId: 'req-create-1' },
    )
    expect(first.ok).toBe(true)
    const replay = await domain.act(
      'newItem',
      { name: 'Launch v2', status: 'in_progress', priority: 'urgent', due: '2026-12-06', content: 'Links [Doc A](orsus://doc/doc-99)' },
      actor,
      { requestId: 'req-create-1' },
    )
    expect(replay.ok).toBe(true)
    expect(creates).toBe(1)

    // 3. Unknown field returns self-healing remediation
    const bad = await domain.act('createItem', { title: 'Bad', titl: 'typo' }, actor)
    expect(bad.ok).toBe(false)
    if (!bad.ok && bad.status === 'invalid') {
      expect(bad.remediation?.unknownFields).toEqual(['titl'])
      expect(bad.remediation?.hint).toContain('title')
    }

    // 4. Summarize & resolveEntityRef
    expect(domain.summarizeEntity('item', EntityId('ITEM-1'), actor)).toEqual({
      title: 'Launch v2',
      badge: 'ITEM-1',
      icon: 'task',
      href: 'orsus://item/ITEM-1',
    })
    expect(domain.resolveEntityRef('item', 'Launch v2', actor)).toMatchObject({
      status: 'exact',
      id: 'ITEM-1',
    })

    // 5. 3-agent concurrent appends serialized via KeyedEntityMutex (zero lost updates!)
    await Promise.all([
      domain.act('appendItemText', { itemId: 'orsus://item/ITEM-1', markdown: 'Agent A section (CAN-7)' }, actor),
      domain.act('appendItemText', { itemId: 'ITEM-1', content: 'Agent B section' }, actor),
      domain.act('appendItemText', { itemId: 'ITEM-1', body: 'Agent C section' }, actor),
    ])
    const finalItem = store.get('ITEM-1')!
    expect(finalItem.text).toContain('Agent A section (CAN-7)')
    expect(finalItem.text).toContain('Agent B section')
    expect(finalItem.text).toContain('Agent C section')
    expect(finalItem.rev).toBe(4)

    // 6. Bi-directional backlinks automatically indexed from prose & shorthands
    expect(domain.backlinksOf({ kind: 'doc', id: EntityId('doc-99') }, actor)).toMatchObject([
      { fromKind: 'item', fromId: 'ITEM-1', fromTitle: 'Launch v2' },
    ])
    expect(domain.backlinksOf({ kind: 'task', id: EntityId('CAN-7') }, actor)).toMatchObject([
      { fromKind: 'item', fromId: 'ITEM-1', fromTitle: 'Launch v2' },
    ])

    // 7. workspace_batch DAG ($ops.<stepId>.<field>) + mid-batch failure rollback + composite undo
    const failedBatch = await domain.actBatch([
      { id: 'first', action: 'createItem', input: { title: 'Rolled Back Item' } },
      { id: 'second', action: 'createItem', input: { title: 'Broken', bogus: true } },
    ], actor)
    expect(failedBatch.ok).toBe(false)
    if (!failedBatch.ok) {
      expect(failedBatch.failedId).toBe('second')
      expect(failedBatch.rolledBackCount).toBe(1)
    }
    expect([...store.values()].some(r => r.title === 'Rolled Back Item')).toBe(false)

    const committedBatch = await domain.actBatch([
      { id: 'parent', action: 'createItem', input: { title: 'Batch Parent' } },
      { id: 'child', action: 'createItem', input: { title: 'Child of $ops.parent.id', text: 'See orsus://item/$ops.parent.id' } },
    ], actor)
    expect(committedBatch.ok).toBe(true)
    if (committedBatch.ok) {
      const parentVal = committedBatch.results[0]!.value as { id: string }
      const childVal = committedBatch.results[1]!.value as { id: string; title: string }
      expect(childVal.title).toBe(`Child of ${parentVal.id}`)
      expect(domain.backlinksOf({ kind: 'item', id: EntityId(parentVal.id) }, actor)).toMatchObject([
        { fromKind: 'item', fromId: childVal.id },
      ])
      expect(committedBatch.undoId).toBeDefined()
      const undone = await domain.undo(String(committedBatch.undoId), actor)
      expect(undone.ok).toBe(true)
      expect(store.has(parentVal.id)).toBe(false)
      expect(store.has(childVal.id)).toBe(false)
    }
  })
})

describe('schema fields with a default', () => {
  it('take the default when the argument is left out, and still check a given value', () => {
    const field = domainPlugin.schemaKit.number({ default: 3 })
    expect(field.parse(undefined, 'count')).toEqual({ ok: true, value: 3 })
    expect(field.parse('many', 'count')).toMatchObject({ ok: false })
    expect(domainPlugin.schemaKit.number().parse(undefined, 'count')).toMatchObject({ ok: false })
  })
})
