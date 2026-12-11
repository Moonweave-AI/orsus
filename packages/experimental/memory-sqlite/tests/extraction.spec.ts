/** Extraction commits episode, facts and receipt atomically across retries. */

import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ExtractionId, FactId } from '@moonweaveai/orsus-experimental-memory'
import type { MemoryExtraction } from '@moonweaveai/orsus-experimental-memory'
import { expect, it } from 'vitest'
import { sanitizeReadableText } from '../src/extraction.ts'
import { alice, bob, day, inspect, mount, source, tempHome, write } from './support.ts'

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

it('verifies the original extraction after reopen without reading current facts', async () => {
  const dshHome = await tempHome()
  const { ctx, fiber, memory } = await mount({ dshHome, path: 'evidence.sqlite' })
  const input: MemoryExtraction = {
    ...batch,
    episode: { ...batch.episode, commitments: [
      ...batch.episode.commitments, { to: 'Bea', what: 'Review result' },
    ] },
  }
  const { facts } = await memory.commitExtraction(input)
  await memory.correctFact(alice, facts[0]!, day(9), 'Retracted', { kind: 'human', principal: 'editor' })
  await expect(ctx.memoryExtractionEvidence.verifyCommittedExtraction(input)).resolves.toBe(true)
  await fiber.dispose()
  expect(ctx.get('memoryExtractionEvidence')).toBeUndefined()

  const reopened = await mount({ dshHome, path: 'evidence.sqlite' })
  await expect(reopened.ctx.memoryExtractionEvidence.verifyCommittedExtraction(structuredClone(input))).resolves.toBe(true)
  await expect(reopened.ctx.memoryExtractionEvidence.verifyCommittedExtraction({
    ...input, episode: { ...input.episode, commitments: input.episode.commitments.toReversed() },
  })).rejects.toMatchObject({ code: 'MEMORY_EXTRACTION_INCONSISTENT' })
})

it('returns the same absence for missing, foreign, and unreceipted episodes', async () => {
  const dshHome = await tempHome()
  const { ctx, memory } = await mount({ dshHome, path: 'evidence.sqlite' })
  const evidence = ctx.memoryExtractionEvidence
  await expect(evidence.verifyCommittedExtraction(batch)).resolves.toBe(false)
  await memory.commitExtraction(batch)
  await expect(evidence.verifyCommittedExtraction({
    ...batch, episode: { ...batch.episode, resident: bob },
  })).resolves.toBe(false)

  await memory.recordEpisode({ ...batch.episode, summary: 'Standalone episode' })
  const db = inspect(join(dshHome, 'evidence.sqlite'))
  const standalone = db.prepare('SELECT id FROM episodes WHERE summary = ?').get('Standalone episode')
  expect(typeof standalone?.['id']).toBe('string')
  await expect(evidence.verifyCommittedExtraction({
    ...batch, id: ExtractionId(String(standalone?.['id'])), episode: { ...batch.episode, summary: 'Standalone episode' },
  })).resolves.toBe(false)
})

it.each([
  { label: 'source Session', sql: 'UPDATE episodes SET session = ? WHERE id = ?', value: 'another-session' },
  { label: 'first source seq', sql: 'UPDATE episodes SET from_seq = ? WHERE id = ?', value: 3 },
  { label: 'last source seq', sql: 'UPDATE episodes SET to_seq = ? WHERE id = ?', value: 9 },
  { label: 'summary', sql: 'UPDATE episodes SET summary = ? WHERE id = ?', value: 'Different summary' },
  { label: 'candidate list', sql: 'UPDATE episodes SET commitments = ? WHERE id = ?', value: '[]' },
  { label: 'input digest', sql: 'UPDATE extraction_receipts SET input_hash = ? WHERE id = ?', value: 'bad-digest' },
  { label: 'receipt JSON', sql: 'UPDATE extraction_receipts SET fact_ids = ? WHERE id = ?', value: '{' },
  { label: 'receipt count', sql: 'UPDATE extraction_receipts SET fact_ids = ? WHERE id = ?', value: '[]' },
  { label: 'receipt id', sql: 'UPDATE extraction_receipts SET fact_ids = ? WHERE id = ?', value: '[0]' },
])('rejects a same-resident extraction with contradictory $label', async ({ sql, value }) => {
  const dshHome = await tempHome()
  const { ctx, memory } = await mount({ dshHome, path: 'evidence.sqlite' })
  await memory.commitExtraction(batch)
  const db = new DatabaseSync(join(dshHome, 'evidence.sqlite'))
  try {
    db.prepare(sql).run(value, batch.id)
    await expect(ctx.memoryExtractionEvidence.verifyCommittedExtraction(batch))
      .rejects.toMatchObject({ code: 'MEMORY_EXTRACTION_INCONSISTENT' })
    expect(db.prepare('SELECT COUNT(*) AS n FROM episodes').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM extraction_receipts').get()).toEqual({ n: 1 })
  } finally {
    db.close()
  }
})

it('rejects a standalone episode substituted under the original extraction id', async () => {
  const dshHome = await tempHome()
  const { ctx, memory } = await mount({ dshHome, path: 'evidence.sqlite' })
  await memory.commitExtraction(batch)
  await memory.recordEpisode({ ...batch.episode, commitments: [{ to: 'Other member', what: 'Different obligation' }] })
  const db = new DatabaseSync(join(dshHome, 'evidence.sqlite'))
  try {
    db.prepare('DELETE FROM episodes WHERE id = ?').run(batch.id)
    db.prepare('UPDATE episodes SET id = ?').run(batch.id)
    await expect(ctx.memoryExtractionEvidence.verifyCommittedExtraction(batch))
      .rejects.toMatchObject({ code: 'MEMORY_EXTRACTION_INCONSISTENT' })
  } finally {
    db.close()
  }
})

it('rejects two copies of one receipt fact id when the extraction committed two facts', async () => {
  const dshHome = await tempHome()
  const { ctx, memory } = await mount({ dshHome, path: 'evidence.sqlite' })
  const input: MemoryExtraction = {
    ...batch,
    facts: [...batch.facts, { statement: 'Ada shared the result.', entities: ['Ada'], validFrom: day(2), trust: 'untrusted' }],
  }
  const { facts } = await memory.commitExtraction(input)
  expect(new Set(facts).size).toBe(2)
  await expect(ctx.memoryExtractionEvidence.verifyCommittedExtraction(input)).resolves.toBe(true)

  const db = new DatabaseSync(join(dshHome, 'evidence.sqlite'))
  try {
    db.prepare('UPDATE extraction_receipts SET fact_ids = ? WHERE id = ?').run(JSON.stringify([facts[0], facts[0]]), input.id)
    await expect(ctx.memoryExtractionEvidence.verifyCommittedExtraction(input))
      .rejects.toMatchObject({ code: 'MEMORY_EXTRACTION_INCONSISTENT' })
    expect(db.prepare('SELECT COUNT(*) AS n FROM facts').get()).toEqual({ n: 2 })
  } finally {
    db.close()
  }
})

it('roundtrips explicit predicates and rejects changes to metadata under an existing extraction key', async () => {
  const { memory } = await mount()
  const input = { ...batch, facts: [{ ...batch.facts[0]!, entity: 'Ada', predicate: 'work-status' }] }
  const receipt = await memory.commitExtraction(input)
  expect(await memory.commitExtraction(input)).toEqual(receipt)
  expect((await memory.listCurrent(alice, { limit: 10 })).items[0]).toMatchObject({ entity: 'Ada', predicate: 'work-status' })
  await expect(memory.commitExtraction({ ...input, facts: [{ ...input.facts[0]!, predicate: 'other' }] }))
    .rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
})

it('strips raw Task UUID prefixes and dangling assigned-to UUID tails in sanitizeReadableText', () => {
  const raw = 'Task 794612b8-7edb-4cd6-9e80-bbe64ef5eaea "T-5 独立评审层报告" is currently backlog, assigned to a1b2c3d4-e5f6-4789-abcd-ef0123456789.'
  const cleaned = sanitizeReadableText(raw)
  expect(cleaned).toBe('"T-5 独立评审层报告" is currently backlog.')
  expect(cleaned).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/iu)
  expect(cleaned).not.toContain('assigned to')

  const cjk = sanitizeReadableText('任务 794612b8-7edb-4cd6-9e80-bbe64ef5eaea 「T-5 独立评审层报告」 处于 backlog，指派给 a1b2c3d4-e5f6-4789-abcd-ef0123456789。')
  expect(cjk).toBe('「T-5 独立评审层报告」 处于 backlog。')
})
