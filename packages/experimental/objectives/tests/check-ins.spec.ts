import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CheckInId, CheckInNotFound, ObjectiveNotFound, ObjectivesAuthorityDenied, ObjectivesInvalid, ObjectivesLimitExceeded,
} from '../src/index.ts'
import { MemoryStorageMedia } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ada, alice, boot, contexts, ids, keyResult, MINUTE, objective, PERIOD, rawEngine } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

describe('goal-level check-ins', () => {
  it('posts a published check-in that records author, text, confidence, and time and applies its confidence', async () => {
    const h = await boot()
    const o = await objective(h)
    const posted = await h.objectives.postCheckIn({ objectiveId: o.id, text: '  Slipping  ', confidence: 'at-risk' }, ada)
    expect(posted).toMatchObject({ objectiveId: o.id, author: ada, text: 'Slipping', confidence: 'at-risk', at: h.clock.now().getTime() })
    expect(posted).not.toHaveProperty('draft')
    expect(h.objectives.objective(o.id)?.confidence).toBe('at-risk')
    await h.clock.advance(MINUTE)
    const later = await h.objectives.postCheckIn({ objectiveId: o.id, text: 'Back', confidence: 'on-track' }, alice)
    expect(h.objectives.checkIns(o.id).map(row => row.id)).toEqual([later.id, posted.id])
    expect(h.objectives.checkIn(posted.id)).toEqual(posted)
    expect(h.objectives.checkIn(CheckInId('missing'))).toBeUndefined()
    expect(h.objectives.objective(o.id)?.confidence).toBe('on-track')
  })

  it('keeps a draft out of confidence until it is published', async () => {
    const h = await boot()
    const o = await objective(h)
    const draft = await h.objectives.postCheckIn({ objectiveId: o.id, text: 'Agent view', confidence: 'off-track', draft: true }, alice)
    expect(draft.draft).toBe(true)
    expect(h.objectives.objective(o.id)?.confidence).toBeUndefined()
    const published = await h.objectives.publishCheckIn(draft.id)
    expect(published).not.toHaveProperty('draft')
    expect(published.author).toEqual(alice)
    expect(h.objectives.objective(o.id)?.confidence).toBe('off-track')
    await expect(h.objectives.publishCheckIn(draft.id)).rejects.toBeInstanceOf(ObjectivesInvalid)
  })

  it('discards a draft and deletes a check-in without changing confidence, and guards a human check-in from an agent', async () => {
    const h = await boot()
    const o = await objective(h)
    const draft = await h.objectives.postCheckIn({ objectiveId: o.id, text: 'draft', confidence: 'at-risk', draft: true }, alice)
    await h.objectives.removeCheckIn(draft.id, ada)
    const human = await h.objectives.postCheckIn({ objectiveId: o.id, text: 'mine', confidence: 'on-track' }, ada)
    await expect(h.objectives.removeCheckIn(human.id, alice)).rejects.toBeInstanceOf(ObjectivesAuthorityDenied)
    await h.objectives.removeCheckIn(human.id, ada)
    expect(h.objectives.checkIns(o.id)).toEqual([])
    expect(h.objectives.objective(o.id)?.confidence).toBe('on-track')
    await expect(h.objectives.removeCheckIn(human.id, ada)).rejects.toBeInstanceOf(CheckInNotFound)
    await expect(h.objectives.publishCheckIn(CheckInId('missing'))).rejects.toBeInstanceOf(CheckInNotFound)
  })

  it('rejects blank or long text, an unknown confidence, a missing objective, and a full objective', async () => {
    const h = await boot({ config: { maxCheckInsPerObjective: 1 } })
    const o = await objective(h)
    for (const text of ['  ', 'x'.repeat(1001)]) {
      await expect(h.objectives.postCheckIn({ objectiveId: o.id, text, confidence: 'on-track' }, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    }
    await expect(h.objectives.postCheckIn({ objectiveId: o.id, text: 't', confidence: 'fine' as never }, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.postCheckIn({ objectiveId: ids().objective, text: 't', confidence: 'on-track' }, ada)).rejects.toBeInstanceOf(ObjectiveNotFound)
    await h.objectives.postCheckIn({ objectiveId: o.id, text: 'one', confidence: 'on-track' }, ada)
    await expect(h.objectives.postCheckIn({ objectiveId: o.id, text: 'two', confidence: 'on-track' }, ada)).rejects.toBeInstanceOf(ObjectivesLimitExceeded)
    expect(() => h.objectives.checkIns(ids().objective)).toThrow(ObjectiveNotFound)
  })

  it('runs the authorization check on post, publish, and remove, and fails a write whose check throws', async () => {
    const h = await boot()
    const o = await objective(h)
    const deny = (): never => { throw new Error('denied') }
    await expect(h.objectives.postCheckIn({ objectiveId: o.id, text: 't', confidence: 'on-track' }, ada, deny)).rejects.toThrow('denied')
    const draft = await h.objectives.postCheckIn({ objectiveId: o.id, text: 't', confidence: 'on-track', draft: true }, alice)
    await expect(h.objectives.publishCheckIn(draft.id, deny)).rejects.toThrow('denied')
    await expect(h.objectives.removeCheckIn(draft.id, ada, deny)).rejects.toThrow('denied')
    expect(h.objectives.checkIns(o.id)).toHaveLength(1)
  })

  it('removes the check-ins of a deleted objective and keeps those of others', async () => {
    const h = await boot()
    const a = await objective(h, 'a')
    const b = await objective(h, 'b')
    await h.objectives.postCheckIn({ objectiveId: a.id, text: 'a', confidence: 'on-track' }, ada)
    const kept = await h.objectives.postCheckIn({ objectiveId: b.id, text: 'b', confidence: 'on-track' }, ada)
    await h.objectives.removeObjective(a.id)
    expect(h.objectives.checkIns(b.id)).toEqual([kept])
  })
})

describe('stored check-ins', () => {
  it('survive a restart and keep their draft flag and tie-break order', async () => {
    const media = new MemoryStorageMedia()
    const first = await boot({ media })
    const o = await objective(first)
    const one = await first.objectives.postCheckIn({ objectiveId: o.id, text: 'one', confidence: 'on-track' }, ada)
    const two = await first.objectives.postCheckIn({ objectiveId: o.id, text: 'two', confidence: 'at-risk', draft: true }, alice)
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)
    const second = await boot({ media, prefix: 'again' })
    expect(second.objectives.checkIns(o.id).map(row => row.id)).toEqual([two.id, one.id])
    expect(second.objectives.checkIns(o.id)[0]?.draft).toBe(true)
  })

  it('refuse to be published or removed when their objective is gone, and reject a minted id that is taken', async () => {
    const { engine, domain } = await rawEngine({ ids: () => 'same' })
    const orphan = CheckInId('orphan')
    await domain.transaction((tx) => {
      tx.table('check_ins').put(orphan, {
        id: orphan, objectiveId: ids().objective, author: ada, text: 't', confidence: 'on-track', at: 1, draft: true,
      })
    })
    await expect(engine.publishCheckIn(orphan)).rejects.toBeInstanceOf(ObjectiveNotFound)
    await expect(engine.removeCheckIn(orphan, ada)).rejects.toBeInstanceOf(ObjectiveNotFound)
    const o = await engine.createObjective({ title: 'o', owner: ada, period: PERIOD })
    await domain.transaction((tx) => {
      tx.table('check_ins').put(CheckInId('same'), {
        id: CheckInId('same'), objectiveId: o.id, author: ada, text: 't', confidence: 'on-track', at: 1,
      })
    })
    await expect(engine.postCheckIn({ objectiveId: o.id, text: 't', confidence: 'on-track' }, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
  })

  it('order check-ins posted in the same millisecond by id, newest id first', async () => {
    const h = await boot()
    const o = await objective(h)
    const a = await h.objectives.postCheckIn({ objectiveId: o.id, text: 'a', confidence: 'on-track' }, ada)
    const b = await h.objectives.postCheckIn({ objectiveId: o.id, text: 'b', confidence: 'on-track' }, ada)
    expect(h.objectives.checkIns(o.id).map(row => row.id)).toEqual([b.id, a.id])
  })
})

describe('objective description', () => {
  it('stores trimmed text, changes it, and clears it with null or blank text', async () => {
    const h = await boot()
    const created = await h.objectives.createObjective({ title: 'o', owner: ada, period: PERIOD, description: '  Why  ' })
    expect(created.description).toBe('Why')
    await expect(h.objectives.updateObjective(created.id, { title: 'renamed' })).resolves.toMatchObject({ description: 'Why' })
    await expect(h.objectives.updateObjective(created.id, { description: 'New' })).resolves.toMatchObject({ description: 'New' })
    await expect(h.objectives.updateObjective(created.id, { description: null })).resolves.not.toHaveProperty('description')
    await h.objectives.updateObjective(created.id, { description: 'Again' })
    await expect(h.objectives.updateObjective(created.id, { description: '   ' })).resolves.not.toHaveProperty('description')
    await expect(objective(h)).resolves.not.toHaveProperty('description')
  })

  it('rejects text over the limit', async () => {
    const h = await boot()
    const o = await objective(h)
    await expect(h.objectives.updateObjective(o.id, { description: 'x'.repeat(2001) })).rejects.toBeInstanceOf(ObjectivesInvalid)
  })
})

describe('key result last change and weighted progress', () => {
  it('names the member and time of the newest value, then of a later definition edit', async () => {
    const h = await boot()
    const o = await objective(h)
    const k = await keyResult(h, o.id)
    expect(k.lastChange).toEqual({ at: k.createdAt, by: ada })
    await h.clock.advance(MINUTE)
    const recorded = await h.objectives.recordValue(k.id, 40, alice)
    expect(recorded.lastChange).toEqual({ at: h.clock.now().getTime(), by: alice })
    await h.clock.advance(MINUTE)
    const edited = await h.objectives.updateKeyResult(k.id, { title: 'Sales' }, ada)
    expect(edited.lastChange).toEqual({ at: h.clock.now().getTime(), by: ada })
  })

  it('weighs each key result by its weight in the objective progress', async () => {
    const h = await boot()
    const o = await objective(h)
    const heavy = await keyResult(h, o.id, { weight: 3 })
    await keyResult(h, o.id, { weight: 1 })
    await h.objectives.recordValue(heavy.id, 100, ada)
    expect(h.objectives.progress(o.id)).toBeCloseTo(0.75)
  })
})
