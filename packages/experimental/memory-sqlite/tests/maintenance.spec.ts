/** Notes snapshots, procedures, and the maintenance pass that a heartbeat schedules in place of the nightly job. */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProcedureId } from '@moonweaveai/cantilune-experimental-memory'
import { alice, bob, day, inspect, mount, source, tempHome, write } from './support.ts'

describe('notes snapshots', () => {
  const notes = (content: string, takenAt = day(3), trust: 'internal' | 'untrusted' = 'internal') => ({ resident: alice, content, takenAt, trust })

  it('stores the file text and reads the snapshot that was current at each instant', async () => {
    const { memory } = await mount()
    const first = await memory.snapshotNotes(notes('# Notes\n- check the deploy', day(2)))
    const second = await memory.snapshotNotes(notes('# Notes\n- deploy checked', day(5)))
    expect(first.changed).toBe(true)
    expect(second.id).not.toBe(first.id)
    expect(await memory.latestNotes(alice, day(1))).toBeUndefined()
    expect((await memory.latestNotes(alice, day(3)))?.content).toBe('# Notes\n- check the deploy')
    expect(await memory.latestNotes(alice, day(9))).toMatchObject({ id: second.id, resident: alice, content: '# Notes\n- deploy checked', takenAt: day(5), trust: 'internal' })
    expect(await memory.latestNotes(bob, day(9))).toBeUndefined()
  })

  it('adds no row when the latest snapshot has the same content and trust, and adds one when the trust drops', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const one = await memory.snapshotNotes(notes('same'))
    expect(await memory.snapshotNotes(notes('same', day(4)))).toEqual({ id: one.id, changed: false })
    const downgraded = await memory.snapshotNotes(notes('same', day(5), 'untrusted'))
    expect(downgraded.changed).toBe(true)
    expect((await memory.latestNotes(alice, day(9)))?.trust).toBe('untrusted')
    const db = inspect(join(home, 'm.sqlite'))
    expect(db.prepare('SELECT COUNT(*) AS n FROM notes_snapshots').get()).toEqual({ n: 2 })
    db.close()
  })

  it('refuses text over the configured limit and an invalid instant', async () => {
    const { memory } = await mount({ maxNotesChars: 5 })
    await expect(memory.snapshotNotes(notes('123456'))).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    expect((await memory.snapshotNotes(notes('12345'))).changed).toBe(true)
    await expect(memory.snapshotNotes(notes('x', new Date(Number.NaN)))).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    await expect(memory.latestNotes(alice, new Date(Number.NaN))).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  })
})

describe('procedures', () => {
  const procedure = (name: string, skill = 'deploy-checklist') => ({ resident: alice, name, skill, description: `Handles ${name}`, source, trust: 'internal' as const })

  it('links a name to a skill and counts outcomes', async () => {
    const { memory } = await mount()
    const id = await memory.recordProcedure(procedure('stale staging'))
    expect(await memory.listProcedures(alice, { limit: 5 })).toEqual([expect.objectContaining({
      id, resident: alice, name: 'stale staging', skill: 'deploy-checklist', successes: 0, failures: 0, trust: 'internal',
      source, recordedAt: day(10),
    })])
    await memory.recordProcedureOutcome(alice, id, 'success', day(11))
    await memory.recordProcedureOutcome(alice, id, 'success', day(12))
    await memory.recordProcedureOutcome(alice, id, 'failure', day(11, 12))
    const [stored] = await memory.listProcedures(alice, { limit: 5 })
    expect(stored).toMatchObject({ successes: 2, failures: 1, lastOutcomeAt: day(12) })
  })

  it('orders by latest use then recording, filters by skill, and bounds the page', async () => {
    const { memory, clock } = await mount()
    const a = await memory.recordProcedure(procedure('a', 'one'))
    clock.set(day(11))
    const b = await memory.recordProcedure(procedure('b', 'two'))
    const c = await memory.recordProcedure(procedure('c', 'one'))
    await memory.recordProcedureOutcome(alice, a, 'success', day(12))
    expect((await memory.listProcedures(alice, { limit: 10 })).map(item => item.id)).toEqual([a, ...[b, c].sort()])
    expect((await memory.listProcedures(alice, { limit: 1 })).map(item => item.id)).toEqual([a])
    expect((await memory.listProcedures(alice, { limit: 10, skill: 'two' })).map(item => item.id)).toEqual([b])
    expect(await memory.listProcedures(bob, { limit: 10 })).toEqual([])
    await expect(memory.listProcedures(alice, { limit: 0 })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  })

  it('refuses a duplicate name, another resident\'s procedure, an unknown id, and an invalid instant', async () => {
    const { memory } = await mount()
    const id = await memory.recordProcedure(procedure('only'))
    await expect(memory.recordProcedure(procedure('only', 'other'))).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    expect(await memory.recordProcedure({ ...procedure('only'), resident: bob })).not.toBe(id)
    await expect(memory.recordProcedureOutcome(bob, id, 'success', day(11))).rejects.toMatchObject({ code: 'MEMORY_PROCEDURE_NOT_FOUND' })
    await expect(memory.recordProcedureOutcome(alice, ProcedureId('missing'), 'failure', day(11))).rejects.toMatchObject({ code: 'MEMORY_PROCEDURE_NOT_FOUND' })
    await expect(memory.recordProcedureOutcome(alice, id, 'success', new Date(Number.NaN))).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    expect((await memory.listProcedures(alice, { limit: 5 }))[0]).toMatchObject({ successes: 0, failures: 0 })
  })
})

describe('maintain', () => {
  it('snapshots the notes, then consolidates from the previous pass to the instant, and remembers where it ended', async () => {
    const { memory } = await mount()
    await memory.remember(write('dup'))
    await memory.remember(write('dup'))
    const first = await memory.maintain({ resident: alice, at: day(10, 1), notes: { content: 'n1', trust: 'internal' } })
    expect(first.consolidation).toMatchObject({ resident: alice, merged: 1, window: { from: new Date(0), to: day(10, 1) } })
    expect(first.notes?.changed).toBe(true)
    expect(await memory.latestNotes(alice, day(10, 1))).toMatchObject({ content: 'n1', takenAt: day(10, 1) })
    const second = await memory.maintain({ resident: alice, at: day(11) })
    expect(second.consolidation.window).toEqual({ from: day(10, 1), to: day(11) })
    expect(second.notes).toBeUndefined()
    expect((await memory.maintain({ resident: bob, at: day(11) })).consolidation.window.from).toEqual(new Date(0))
  })

  it('refuses an instant that does not follow the previous pass, keeping the cursor and the snapshot untouched', async () => {
    const { memory } = await mount()
    await memory.maintain({ resident: alice, at: day(10) })
    await expect(memory.maintain({ resident: alice, at: day(10), notes: { content: 'late', trust: 'internal' } })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    await expect(memory.maintain({ resident: alice, at: new Date(Number.NaN) })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    expect(await memory.latestNotes(alice, day(30))).toBeUndefined()
  })

  it('retries a failed pass over the same window', async () => {
    const { memory } = await mount({ maxNotesChars: 3 })
    await expect(memory.maintain({ resident: alice, at: day(10), notes: { content: 'too long', trust: 'internal' } })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    const retry = await memory.maintain({ resident: alice, at: day(10), notes: { content: 'ok', trust: 'internal' } })
    expect(retry.consolidation.window.from).toEqual(new Date(0))
  })

  it('keeps the cursor across a restart of the same file', async () => {
    const home = await tempHome()
    const mounted = await mount({ dshHome: home, path: 'm.sqlite' })
    await mounted.memory.maintain({ resident: alice, at: day(10) })
    await mounted.fiber.dispose()
    const again = await mount({ dshHome: home, path: 'm.sqlite' })
    expect((await again.memory.maintain({ resident: alice, at: day(11) })).consolidation.window.from).toEqual(day(10))
  })
})

describe('consolidation mode', () => {
  it('arms the nightly job by default and none when a scheduler owns maintenance', async () => {
    const nightly = await mount()
    expect(nightly.clock.pendingTimers()).toBe(1)
    const external = await mount({ consolidationMode: 'external' })
    expect(external.clock.pendingTimers()).toBe(0)
    await external.memory.remember(write('dup'))
    await external.memory.remember(write('dup'))
    expect((await external.memory.maintain({ resident: alice, at: day(10, 1) })).consolidation.merged).toBe(1)
  })

  it('moves the same cursor in the nightly job and in maintain', async () => {
    const { memory, clock } = await mount()
    await memory.remember(write('fact'))
    const rearmed = clock.nextTimer()
    clock.advance(3 * 3_600_000)
    await rearmed
    expect((await memory.maintain({ resident: alice, at: day(11) })).consolidation.window.from).toEqual(day(10, 3))
  })
})
