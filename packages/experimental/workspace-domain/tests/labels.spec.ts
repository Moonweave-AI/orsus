/** Lab label action names and mergeLabel behavior. */
import { z } from 'zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NEVER_REASON } from '../src/forbidden.ts'
import { EntityId } from '../src/types.ts'
import { setup } from './harness.ts'

afterEach(() => { vi.useRealTimers() })

describe('lab label actions', () => {
  it('supports createLabel, renameLabel, recolorLabel, mergeLabel, and deleteLabel', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const a = await h.domain.act('createLabel', { id: 'l-a', name: 'Alpha', color: '#111' }, actor)
      const b = await h.domain.act('createLabel', { id: 'l-b', name: 'Beta', color: '#222' }, actor)
      expect(a.ok && b.ok).toBe(true)

      const renamed = await h.domain.act('renameLabel', { id: 'l-a', name: 'Alpha 2' }, actor)
      expect(renamed.ok).toBe(true)
      const recolored = await h.domain.act('recolorLabel', { id: 'l-a', color: null }, actor)
      expect(recolored.ok).toBe(true)

      const selfMerge = await h.domain.act('mergeLabel', { from: 'l-a', into: 'l-a' }, actor)
      expect(selfMerge.ok).toBe(false)
      if (!selfMerge.ok) expect(selfMerge.reason.key).toBe('label.merge-self')

      const merged = await h.domain.act('mergeLabel', { from: 'l-a', into: 'l-b' }, actor)
      expect(merged.ok).toBe(true)
      expect(h.domain.get('label', EntityId('l-a'), actor)).toBeUndefined()
      expect(h.domain.get('label', EntityId('l-b'), actor)?.['name']).toBe('Beta')

      if (merged.ok) {
        const undone = await h.domain.undo(merged.id, actor)
        expect(undone.ok).toBe(true)
        expect(h.domain.get('label', EntityId('l-a'), actor)?.['name']).toBe('Alpha 2')
      }

      const deleted = await h.domain.act('deleteLabel', { id: 'l-a' }, actor)
      expect(deleted.ok).toBe(true)
      expect(h.domain.get('label', EntityId('l-a'), actor)).toBeUndefined()
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('covers colorless recolor, colored delete, and colored merge inverse paths', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const bare = await h.domain.act('label.create', { name: 'Bare' }, actor)
      expect(bare.ok).toBe(true)
      if (!bare.ok) throw new Error('expected ok')
      const bareId = (bare.value as { id: string }).id
      const recolored = await h.domain.act('label.recolor', { id: bareId, color: 'blue' }, actor)
      expect(recolored.ok).toBe(true)
      expect((await h.domain.undo((recolored as { undo: { id: string } }).undo.id, actor)).ok).toBe(true)

      const colored = await h.domain.act('label.create', { name: 'Colored', color: 'red' }, actor)
      if (!colored.ok) throw new Error('expected ok')
      const coloredId = (colored.value as { id: string }).id
      const deleted = await h.domain.act('label.delete', { id: coloredId }, actor)
      expect(deleted.ok).toBe(true)
      expect((await h.domain.undo((deleted as { undo: { id: string } }).undo.id, actor)).ok).toBe(true)

      const merged = await h.domain.act('mergeLabel', { from: coloredId, into: bareId }, actor)
      expect(merged.ok).toBe(true)
      expect((await h.domain.undo((merged as { undo: { id: string } }).undo.id, actor)).ok).toBe(true)
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('accepts hue or color, emits both, and rejects case-insensitive duplicate names', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const created = await h.domain.act('createLabel', { id: 'l-hue', name: 'Urgent', hue: 210 }, actor)
      expect(created.ok).toBe(true)
      expect(h.domain.get('label', EntityId('l-hue'), actor)).toMatchObject({ hue: 210, color: '210' })
      expect(await h.domain.act('createLabel', { name: 'urgent', hue: 'var(--cat-1)' }, actor))
        .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'label.name-taken' } })
      const recolored = await h.domain.act('recolorLabel', { id: 'l-hue', hue: 'var(--cat-2)' }, actor)
      expect(recolored.ok).toBe(true)
      expect(h.domain.get('label', EntityId('l-hue'), actor)).toMatchObject({ hue: 'var(--cat-2)', color: 'var(--cat-2)' })
      expect(await h.domain.act('recolorLabel', { id: 'l-hue' }, actor)).toMatchObject({ ok: false, status: 'invalid' })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('lists labels in creation order across pages, and a restored label returns to its place', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      for (const [id, name] of [['z', 'First'], ['m', 'Second'], ['a', 'Third']]) await h.domain.act('createLabel', { id, name }, actor)
      const names = (cursor?: string) => h.domain.query('label', { limit: 2, ...cursor === undefined ? {} : { cursor } }, actor)
      const page = names()
      expect(page.items.map(item => item['name'])).toEqual(['First', 'Second'])
      const removed = await h.domain.act('deleteLabel', { id: 'm' }, actor)
      expect(names(page.nextCursor ?? undefined).items.map(item => item['name'])).toEqual(['Third'])
      await h.domain.undo((removed as { undo: { id: string } }).undo.id, actor)
      expect(h.domain.query('label', {}, actor).items.map(item => item['name'])).toEqual(['First', 'Second', 'Third'])
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('registers attemptForbidden with localized NEVER_REASON for all 10 security invariants', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      for (const [op, [zh, en]] of Object.entries(NEVER_REASON)) {
        expect(await h.domain.act('attemptForbidden', { op }, actor)).toMatchObject({
          ok: false,
          status: 'forbidden',
          reason: { key: op, params: { zh, en } },
        })
      }
      expect(await h.domain.act('attemptForbidden', { op: 'custom.never' }, actor)).toMatchObject({
        ok: false,
        status: 'forbidden',
        reason: { key: 'custom.never' },
      })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('posts risk/toolCall on pended approvals and settles pending replays idempotently via settlePending', async () => {
    const h = await setup()
    try {
      let runs = 0
      h.domain.registerAction('test.sensitive', {
        authority: 'sensitive',
        input: z.object({ label: z.string() }),
        plan(input) {
          return {
            target: { kind: 'label', id: EntityId('x'), label: input.label },
            text: { key: 'test.done' },
            consequence: { key: 'test.consequence' },
            capability: 'run-code',
            apply() {
              runs += 1
              return Promise.resolve({ value: input.label, patches: [] })
            },
          }
        },
      })
      const pended = await h.domain.act('test.sensitive', { label: 'go' }, h.agent('ask'))
      expect(pended).toMatchObject({ ok: false, status: 'pending' })
      if (pended.ok || pended.status !== 'pending') throw new Error('expected pending')
      const item = h.inbox.get(pended.itemId)
      expect(item?.risk).toMatchObject({ level: 'medium', note: 'test.consequence' })
      expect(item?.toolCall).toMatchObject({ toolName: 'run-code' })
      h.inbox.settle(0, 'approved', { kind: 'human', principal: h.owner })
      const settled = await h.domain.settlePending(pended.itemId, h.human(h.owner))
      expect(settled).toMatchObject({ ok: true, value: 'go' })
      const again = await h.domain.settlePending(pended.itemId, h.human(h.owner))
      expect(again).toMatchObject({ ok: true, value: 'go' })
      expect(runs).toBe(1)
      expect(await h.domain.settlePending('nonexistent-item', h.human(h.owner))).toBeUndefined()
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('partitions caller-minted label ids per Space without cross-Space collisions', async () => {
    const h = await setup()
    try {
      const otherSpace = await h.registry.createSpace('Space B')
      const otherOwner = (await h.registry.inviteMember(otherSpace.id, null, 'Other Owner', 'owner', 'pw-other')).principalId
      const actorA = h.human(h.owner)
      const actorB = h.human(otherOwner, otherSpace.id)

      const a = await h.domain.act('label.create', { id: 'shared-id', name: 'Urgent', color: 'red' }, actorA)
      const b = await h.domain.act('label.create', { id: 'shared-id', name: 'Urgent', color: 'blue' }, actorB)
      expect(a).toMatchObject({ ok: true, value: { id: 'shared-id', name: 'Urgent', color: 'red' } })
      expect(b).toMatchObject({ ok: true, value: { id: 'shared-id', name: 'Urgent', color: 'blue' } })

      expect(h.domain.get('label', EntityId('shared-id'), actorA)).toMatchObject({ color: 'red' })
      expect(h.domain.get('label', EntityId('shared-id'), actorB)).toMatchObject({ color: 'blue' })
      expect(await h.domain.act('label.rename', { id: 'shared-id', name: 'P0' }, actorA)).toMatchObject({ ok: true })
      expect(h.domain.get('label', EntityId('shared-id'), actorB)).toMatchObject({ name: 'Urgent', color: 'blue' })
      expect(await h.domain.act('label.delete', { id: 'shared-id' }, actorA)).toMatchObject({ ok: true })
      expect(h.domain.get('label', EntityId('shared-id'), actorA)).toBeUndefined()
      expect(h.domain.get('label', EntityId('shared-id'), actorB)).toMatchObject({ name: 'Urgent', color: 'blue' })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})

describe('labels stored without a creation time', () => {
  it('lists them first by id, pages across them, and restores them to that place', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      for (const id of ['l-new', 'l-b', 'l-a']) {
        expect((await h.domain.act('label.create', { id, name: id }, actor)).ok).toBe(true)
      }
      const table = h.ctx.storageDomain.get('workspace_domain')!.table('label')
      const forgetCreation = async () => {
        for (const [key, row] of [...table.entries()]) {
          const { createdAt: _createdAt, ...older } = row as { id: string; createdAt?: number }
          if (older.id !== 'l-new') await table.put(key, older)
        }
      }
      await forgetCreation()
      const ids: string[] = []
      for (let cursor: string | null = null, page = 0; page < 3; page++) {
        const next = h.domain.query('label', { limit: 1, ...cursor === null ? {} : { cursor } }, actor)
        ids.push(...next.items.map(item => String(item.id)))
        cursor = next.nextCursor
      }
      expect(ids).toEqual(['l-a', 'l-b', 'l-new'])

      for (const [action, input] of [['label.delete', { id: 'l-a' }], ['mergeLabel', { from: 'l-a', into: 'l-b' }]] as const) {
        await forgetCreation()
        const done = await h.domain.act(action, input, actor)
        if (!done.ok) throw new Error(done.reason.key)
        expect((await h.domain.undo(done.id, actor)).ok).toBe(true)
        expect(h.domain.get('label', EntityId('l-a'), actor)).toMatchObject({ name: 'l-a' })
        expect(h.domain.query('label', {}, actor).items.map(item => String(item.id))).toEqual(['l-a', 'l-b', 'l-new'])
      }
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})
