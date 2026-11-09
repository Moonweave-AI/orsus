/** Extraction commits episode, facts and receipt atomically across retries. */

import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ExtractionId, FactId } from '@moonweaveai/dsh-experimental-memory'
import type { MemoryExtraction } from '@moonweaveai/dsh-experimental-memory'
import { expect, it } from 'vitest'
import { alice, day, inspect, mount, source, tempHome, write } from './support.ts'

const batch: MemoryExtraction = {
  id: ExtractionId('source-range'),
  episode: {
    resident: alice, session: source.session, fromSeq: 2, toSeq: 8,
    summary: 'The Ada result was recorded.',
    commitments: [{ to: 'Alex', what: 'Share result', due: day(8) }],
  },
  facts: [{ statement: 'Ada finished.', entities: ['Ada'], validFrom: day(1), trust: 'untrusted' }],
}

it('reuses the receipt after reopen and refuses a different payload under the same key', async () => {
  const dshHome = await tempHome()
  const { fiber, memory } = await mount({ dshHome, path: 'm.sqlite' })
  const first = await memory.commitExtraction(batch)
  expect(first.facts).toHaveLength(1)
  await fiber.dispose()
  const reopened = await mount({ dshHome, path: 'm.sqlite' })
  expect(await reopened.memory.commitExtraction(batch)).toEqual(first)
  await expect(reopened.memory.commitExtraction({
    ...batch, episode: { ...batch.episode, summary: 'Different result' },
  })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  const db = inspect(join(dshHome, 'm.sqlite'))
  expect(db.prepare('SELECT summary FROM episodes').all()).toEqual([{ summary: batch.episode.summary }])
  expect(db.prepare('SELECT source_seq, trust FROM facts').all()).toEqual([{ source_seq: 8, trust: 'untrusted' }])
  expect(db.prepare('SELECT id FROM extraction_receipts').all()).toEqual([{ id: batch.id }])
})

it('rolls back all changes if a later fact cannot supersede its target', async () => {
  const dshHome = await tempHome()
  const { memory } = await mount({ dshHome, path: 'm.sqlite' })
  const existing = await memory.remember(write('Existing', { entities: ['Ada'], trust: 'untrusted' }))
  const bad: MemoryExtraction = { ...batch, facts: [
    { ...batch.facts[0]!, supersedes: existing },
    { ...batch.facts[0]!, supersedes: FactId('absent') },
  ] }
  await expect(memory.commitExtraction(bad)).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
  const db = inspect(join(dshHome, 'm.sqlite'))
  expect(db.prepare('SELECT id, invalid_at FROM facts').all()).toEqual([{ id: existing, invalid_at: null }])
  expect(db.prepare('SELECT id FROM episodes').all()).toEqual([])
  expect(db.prepare('SELECT id FROM extraction_receipts').all()).toEqual([])
  expect(await memory.commitExtraction(batch)).toHaveProperty('facts')
})

it('refuses a corrupted receipt without applying its writes again', async () => {
  const dshHome = await tempHome()
  const { memory } = await mount({ dshHome, path: 'm.sqlite' })
  await memory.commitExtraction(batch)
  const db = new DatabaseSync(join(dshHome, 'm.sqlite'))
  try {
    db.prepare('UPDATE extraction_receipts SET fact_ids = ? WHERE id = ?').run('[0]', batch.id)
    await expect(memory.commitExtraction(batch)).rejects.toThrow('receipt is invalid')
    expect(db.prepare('SELECT COUNT(*) AS n FROM facts').get()).toEqual({ n: 1 })
  } finally {
    db.close()
  }
})

it.each(['untrusted', 'internal'] as const)('preserves a verified fact when a %s extraction tries to supersede it', async (trust) => {
  const dshHome = await tempHome()
  const { memory } = await mount({ dshHome, path: 'm.sqlite' })
  const target = await memory.remember(write('Verified work.', { entities: ['Ada'], trust: 'verified' }))
  await expect(memory.commitExtraction({
    ...batch, facts: [{ ...batch.facts[0]!, trust, supersedes: target }],
  })).rejects.toMatchObject({ code: 'MEMORY_FORBIDDEN' })
  const db = inspect(join(dshHome, 'm.sqlite'))
  expect(db.prepare('SELECT id, invalid_at FROM facts').all()).toEqual([{ id: target, invalid_at: null }])
  expect(db.prepare('SELECT id FROM episodes').all()).toEqual([])
  expect(db.prepare('SELECT id FROM extraction_receipts').all()).toEqual([])
})

it('allows an extraction fact to supersede a same-resident fact with equal trust', async () => {
  const dshHome = await tempHome()
  const { memory } = await mount({ dshHome, path: 'm.sqlite' })
  const target = await memory.remember(write('Earlier work.', { entities: ['Ada'], trust: 'untrusted' }))
  const input = { ...batch, facts: [{ ...batch.facts[0]!, supersedes: target }] }
  const receipt = await memory.commitExtraction(input)
  expect(receipt.facts).toHaveLength(1)
  const db = inspect(join(dshHome, 'm.sqlite'))
  expect(db.prepare('SELECT invalid_at FROM facts WHERE id = ?').get(target))
    .toEqual({ invalid_at: input.facts[0]!.validFrom.getTime() })
})

it('commits one receipt when concurrent callers present the same extraction', async () => {
  const dshHome = await tempHome()
  const { memory } = await mount({ dshHome, path: 'm.sqlite' })
  const [first, second] = await Promise.all([memory.commitExtraction(batch), memory.commitExtraction(batch)])
  expect(first.facts).toHaveLength(1)
  expect(second).toEqual(first)
  const db = inspect(join(dshHome, 'm.sqlite'))
  expect(db.prepare('SELECT id FROM episodes').all()).toEqual([{ id: batch.id }])
  expect(db.prepare('SELECT id FROM extraction_receipts').all()).toEqual([{ id: batch.id }])
  expect(db.prepare('SELECT id FROM facts').all()).toEqual([{ id: first.facts[0] }])
})
