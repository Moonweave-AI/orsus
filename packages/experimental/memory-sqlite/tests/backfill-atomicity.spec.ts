/** Backfill replacement preserves unprocessed sources and commits each source atomically. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import type { Config, MemorySqliteOptions } from '../src/index.ts'
import { day, mount, provideMockLlm, tempHome, write } from './support.ts'

const targetSpace = 'z-space'
const otherSpace = 'a-space'
const targetOwner = ResidentId(`space:${targetSpace}`)
const otherOwner = ResidentId(`space:${otherSpace}`)
const targetProject = 'target-project'
const otherProject = 'other-project'

async function fixture(extra: Config = {}, options: MemorySqliteOptions = {}) {
  const home = await tempHome()
  await mkdir(join(home, 'storages'), { recursive: true })
  const workspace = new DatabaseSync(join(home, 'storages', 'orsus.sqlite'))
  try {
    workspace.exec('CREATE TABLE u_workspace_work_project (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    for (const [spaceId, projectId, name] of [
      [targetSpace, targetProject, 'Target migration project'],
      [otherSpace, otherProject, 'Untouched migration project'],
    ] as const) {
      workspace.prepare('INSERT INTO u_workspace_work_project VALUES (?, ?)').run(`${spaceId}\0${projectId}`, JSON.stringify({
        id: projectId, spaceId, name, status: 'active', rev: 2, description: `${name} operates a release pipeline.`,
      }))
    }
  } finally { workspace.close() }
  const path = join(home, 'memory.sqlite')
  const config: Config = { dshHome: home, path, consolidationMode: 'external', autoBackfillOnStart: false,
    autoExtractOnTurnEnd: false, injectIntoSystemPrompt: false, realtimeWorkspaceSync: false,
    llmBackfillConcurrency: 1, llmBackfillMaxSources: 1, llmEntitySynthesisLimit: 0, ...extra }
  const mounted = await mount(config, options)
  const target = await mounted.memory.remember(write('Target legacy release rule remains useful.', {
    resident: targetOwner, scope: { layer: 'project', id: targetSpace },
    source: { session: SessionId(`project:${targetProject}`), seq: 1 }, clientId: 'backfill', entities: ['Target release'],
  }))
  const other = await mounted.memory.remember(write('Other Space legacy rule must survive unrelated backfill.', {
    resident: otherOwner, scope: { layer: 'project', id: otherSpace },
    source: { session: SessionId(`project:${otherProject}`), seq: 1 }, clientId: 'backfill', entities: ['Other release'],
  }))
  const db = new DatabaseSync(path)
  try {
    for (const [space, project] of [[targetSpace, targetProject], [otherSpace, otherProject]]) {
      db.prepare('INSERT INTO memory_ingestion_watermarks VALUES (?, ?, ?, ?)')
        .run('work_project', `${space}:${project}`, 'v2:1', day(1).toISOString())
    }
  } finally { db.close() }
  return { ...mounted, home, path, config, target, other }
}

function stored(path: string, id: string, watermarkId: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return {
      fact: db.prepare('SELECT * FROM facts WHERE id = ?').get(id),
      entities: db.prepare('SELECT * FROM fact_entities WHERE fact_id = ?').all(id),
      watermark: db.prepare('SELECT * FROM memory_ingestion_watermarks WHERE source_kind = ? AND source_id = ?')
        .get('work_project', watermarkId),
    }
  } finally { db.close() }
}

function databaseRecords(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return Object.fromEntries(['facts', 'facts_fts', 'fact_entities', 'fact_vectors', 'memory_edges',
      'episodes', 'episodes_fts', 'procedures', 'entity_summaries', 'memory_lifecycle_events', 'memory_ingestion_watermarks']
      .map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]))
  } finally { db.close() }
}

function distilled(statements: readonly string[], enriched = false): string {
  return JSON.stringify({
    facts: statements.map(statement => ({ action: 'ADD', statement, kind: 'fact',
      layer: 'project', entities: ['Target release'], relations: [] })),
    entityMentions: enriched ? [{ name: 'Target release', type: 'project', context: 'The release has a new atomic policy.' }] : [],
    procedures: enriched ? [{ name: 'Atomic release', skill: 'release-policy', description: 'Check the release before deployment.' }] : [],
    ...(enriched ? { episodeSummary: 'The release policy and its procedure were revised.' } : {}),
  })
}

describe('source-local atomic backfill replacement', () => {
  it.each(['source cap', 'later model failure'] as const)('preserves another Space source after %s and reopen', async (mode) => {
    const test = await fixture({ llmBackfillMaxSources: mode === 'source cap' ? 1 : 2 })
    const before = stored(test.path, test.other, `${otherSpace}:${otherProject}`)
    const calls = provideMockLlm(test.ctx, (call) => {
      if (call.user.includes('title: Untouched migration project')) throw new Error('Synthetic later-provider failure')
      return distilled(['Target pipeline has a successfully distilled release policy.'])
    })
    const result = await test.memory.backfillWorkspaceMemory({ spaceId: targetSpace, force: true })
    expect(result.processedSources).toBe(1)
    expect(calls).toHaveLength(mode === 'source cap' ? 1 : 2)
    expect(stored(test.path, test.other, `${otherSpace}:${otherProject}`)).toEqual(before)
    expect(await test.memory.hasCurrentFact(otherOwner, test.other)).toBe(true)
    await test.fiber.dispose()
    const reopened = await mount(test.config)
    expect(await reopened.memory.hasCurrentFact(otherOwner, test.other)).toBe(true)
    expect(stored(test.path, test.other, `${otherSpace}:${otherProject}`)).toEqual(before)
  })

  it('restores the original source when a later SQL write rejects after an earlier candidate was inserted', async () => {
    const test = await fixture()
    const before = stored(test.path, test.target, `${targetSpace}:${targetProject}`)
    const db = new DatabaseSync(test.path)
    try {
      db.exec(`CREATE TRIGGER reject_second BEFORE INSERT ON facts
        WHEN NEW.statement LIKE '%second candidate%' BEGIN SELECT RAISE(ABORT, 'Synthetic source write failure'); END;`)
    } finally { db.close() }
    provideMockLlm(test.ctx, () => distilled([
      'A first candidate records the new pipeline release policy.',
      'A second candidate records the rollback procedure.',
    ]))
    await expect(test.memory.backfillWorkspaceMemory({ spaceId: targetSpace, force: true })).rejects.toThrow('Synthetic source write failure')
    expect(stored(test.path, test.target, `${targetSpace}:${targetProject}`)).toEqual(before)
    const visible = await test.memory.listFacts({ resident: targetOwner, scopes: [{ layer: 'project', id: targetSpace }], limit: 20 })
    expect(visible.items.map(fact => fact.id)).toEqual([test.target])
  })

  it('preserves a legacy predecessor referenced by a protected fact from another source', async () => {
    const test = await fixture()
    const child = await test.memory.remember(write('A confirmed cross-source release policy.', {
      resident: targetOwner, scope: { layer: 'project', id: targetSpace }, entities: ['Target release'],
      source: { session: SessionId('manual-protected-source'), seq: 1 }, trust: 'verified', pinned: true,
      supersedes: test.target, validFrom: day(2),
    }))
    const before = await test.memory.getFactHistory(targetOwner, child)
    provideMockLlm(test.ctx, () => distilled(['The new pipeline has an additional release policy.']))
    await test.memory.backfillWorkspaceMemory({ spaceId: targetSpace, force: true })
    expect(await test.memory.getFactHistory(targetOwner, child)).toEqual(before)
    expect(stored(test.path, test.target, `${targetSpace}:${targetProject}`).fact).toBeDefined()
  })

  it('rolls back cleanup, facts, procedures, episodes, and entities when the final watermark write fails', async () => {
    const test = await fixture()
    await test.memory.recordEpisode({ resident: targetOwner, scope: { layer: 'project', id: targetSpace },
      session: SessionId(`project:${targetProject}`), fromSeq: 1, toSeq: 1,
      summary: 'The original release episode must remain intact.', commitments: [], trust: 'internal' })
    const before = databaseRecords(test.path)
    const db = new DatabaseSync(test.path)
    try {
      db.exec(`CREATE TRIGGER reject_watermark BEFORE INSERT ON memory_ingestion_watermarks
        WHEN NEW.revision LIKE 'v3:llm:%'
          AND EXISTS (SELECT 1 FROM facts WHERE statement = 'The pipeline now follows an atomic release policy.')
          AND EXISTS (SELECT 1 FROM procedures WHERE name = 'Atomic release')
          AND EXISTS (SELECT 1 FROM episodes WHERE summary LIKE '%release policy and its procedure were revised%')
          AND EXISTS (SELECT 1 FROM entity_summaries WHERE summary LIKE '%release has a new atomic policy%')
        BEGIN SELECT RAISE(ABORT, 'Synthetic final watermark failure'); END;`)
    } finally { db.close() }
    provideMockLlm(test.ctx, () => distilled(['The pipeline now follows an atomic release policy.'], true))
    await expect(test.memory.backfillWorkspaceMemory({ spaceId: targetSpace, force: true }))
      .rejects.toThrow('Synthetic final watermark failure')
    expect(databaseRecords(test.path)).toEqual(before)
    await test.fiber.dispose()
    await mount(test.config)
    expect(databaseRecords(test.path)).toEqual(before)
  })

  it('preserves pinned, verified, modern, and shared-entity records while replacing only eligible legacy facts', async () => {
    const test = await fixture({ localSemanticEmbedding: false })
    const retained = []
    for (const extra of [{ pinned: true }, { trust: 'verified' as const }, { metadata: { distiller: 'llm' } }]) {
      retained.push(await test.memory.remember(write(`Protected source record ${retained.length}`, {
        resident: targetOwner, scope: { layer: 'project', id: targetSpace },
        source: { session: SessionId(`project:${targetProject}`), seq: 1 }, entities: ['Shared entity'], ...extra,
      })))
    }
    const sharedBefore = await test.memory.listEntitySummaries({ scopeIds: [targetSpace], limit: 20 })
    provideMockLlm(test.ctx, () => distilled(['The new pipeline uses a durable release policy.']))
    const result = await test.memory.backfillWorkspaceMemory({ spaceId: targetSpace, force: true })
    expect(result.processedSources).toBe(1)
    expect(await test.memory.hasCurrentFact(targetOwner, test.target)).toBe(false)
    for (const id of retained) expect(await test.memory.hasCurrentFact(targetOwner, id)).toBe(true)
    const summaries = await test.memory.listEntitySummaries({ scopeIds: [targetSpace], limit: 20 })
    expect(summaries.find(row => row.entityName === 'Shared entity'))
      .toEqual(sharedBefore.find(row => row.entityName === 'Shared entity'))
  })

  it('leaves the source and watermark unchanged when preparing a later candidate fails', async () => {
    let failing = false
    const test = await fixture({ embedding: { model: 'synthetic-atomicity', dimensions: 2 } }, {
      embedder: { embed: (_model, texts) => {
        if (failing && texts.some(text => text.includes('second candidate'))) return Promise.reject(new Error('Synthetic embedding failure'))
        return Promise.resolve(texts.map(() => [1, 0]))
      } },
    })
    const before = stored(test.path, test.target, `${targetSpace}:${targetProject}`)
    provideMockLlm(test.ctx, () => distilled([
      'A first candidate records the new pipeline release policy.',
      'A second candidate records the rollback procedure.',
    ]))
    failing = true
    await expect(test.memory.backfillWorkspaceMemory({ spaceId: targetSpace, force: true })).rejects.toThrow('Synthetic embedding failure')
    expect(stored(test.path, test.target, `${targetSpace}:${targetProject}`)).toEqual(before)
    const visible = await test.memory.listFacts({ resident: targetOwner, scopes: [{ layer: 'project', id: targetSpace }], limit: 20 })
    expect(visible.items.map(fact => fact.id)).toEqual([test.target])
    await test.fiber.dispose()
    const reopened = await mount(test.config, { embedder: { embed: (_model, texts) => Promise.resolve(texts.map(() => [1, 0])) } })
    expect(await reopened.memory.hasCurrentFact(targetOwner, test.target)).toBe(true)
  })
})
