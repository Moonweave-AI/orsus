/** Lab label action names and mergeLabel behavior. */
import { afterEach, describe, expect, it, vi } from 'vitest'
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
})
