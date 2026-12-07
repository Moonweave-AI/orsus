/** Space literature database writer: one row per paper through the workspace action service. */

import { describe, expect, it } from 'vitest'
import { EntityId, type ActResult, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { LITERATURE_COLUMNS, createLiteratureDatabase, type DatabaseStore } from '../src/literature/database.ts'
import { LiteratureError } from '../src/literature/errors.ts'
import type { PaperAnalysis } from '../src/literature/types.ts'
import { rsaCandidate } from './support/literature-harness.ts'

const ANALYSIS: PaperAnalysis = {
  problem: 'Attention is costly.', coreIdea: 'Route blocks.', keyEquations: ['s = qk'], datasets: ['LongBench'], baselines: ['BigBird'],
  headlineNumbers: ['91.2% accuracy'], limitations: ['Exact retrieval'], codeUrl: 'https://github.com/example-lab/rsa', figures: ['Table 1: accuracy'], claims: [],
}

type Step = { readonly name: string; readonly input: unknown }

function ok(value: unknown): ActResult {
  return { ok: true, value: value as never, id: 'activity-1' as never, patches: [] }
}

function workspace(options: { refuse?: string; noId?: boolean; entity?: (id: string) => unknown } = {}) {
  const steps: Step[] = []
  const actors: WorkspaceActor[] = []
  const rows = new Set<string>()
  const service: Pick<WorkspaceDomainService, 'act' | 'get'> = {
    act: (name, input, actor) => {
      steps.push({ name, input })
      actors.push(actor)
      if (name === options.refuse) return Promise.resolve({ ok: false, status: 'refused', reason: { key: 'x' } } as ActResult)
      if (name === 'createDoc') return Promise.resolve(ok(options.noId === true ? null : { id: 'doc-1' }))
      if (name === 'createDbRow') rows.add((input as { id: string }).id)
      return Promise.resolve(ok(null))
    },
    get: (_kind, id) => {
      const custom = options.entity?.(id)
      if (custom !== undefined) return custom as WorkspaceEntity
      return id === 'doc-1' ? { id: EntityId('doc-1'), rev: 1, db: { rows: [...rows].map(row => ({ id: row })) } } : undefined
    },
  }
  return { service, steps, actors }
}

function memoryStore(initial?: string): DatabaseStore & { saved: string[] } {
  let docId = initial
  const saved: string[] = []
  return {
    saved,
    get: () => docId,
    set: (_space, id) => {
      docId = id
      saved.push(id)
      return Promise.resolve()
    },
  }
}

async function failure(run: Promise<unknown>): Promise<LiteratureError> {
  const error = await run.then(() => undefined, (caught: unknown) => caught)
  if (!(error instanceof LiteratureError)) throw new Error(`expected a LiteratureError, got ${String(error)}`)
  return error
}

describe('literature database', () => {
  it('creates the database with its columns on first use and one row per paper', async () => {
    const ws = workspace()
    const store = memoryStore()
    const database = createLiteratureDatabase({ workspace: ws.service, store, spaceId: 'research', title: 'Literature' })
    const meta = { score: 0.9, route: 'arxiv-source' } as const
    const [a, b] = await Promise.all([
      database.upsert('ada', rsaCandidate(), ANALYSIS, meta),
      database.upsert('ada', rsaCandidate({ key: 'arxiv:2412.00003' as never, title: 'Another' }), ANALYSIS, meta),
    ])
    expect(a).not.toBe(b)
    expect(ws.steps.map(step => step.name)).toEqual(['createDoc', 'saveDbViews', 'createDbRow', 'createDbRow'])
    expect(ws.steps[0]?.input).toEqual({ title: 'Literature', kind: 'db' })
    expect(ws.steps[1]?.input).toEqual({ docId: 'doc-1', schema: LITERATURE_COLUMNS })
    expect(ws.steps[2]?.input).toMatchObject({
      docId: 'doc-1', title: 'Routed Sparse Attention for Long Context',
      values: { problem: 'Attention is costly.', idea: 'Route blocks.', equations: 's = qk', datasets: ['LongBench'], baselines: ['BigBird'], numbers: ['91.2% accuracy'], limitations: ['Exact retrieval'], code: 'https://github.com/example-lab/rsa', figures: ['Table 1: accuracy'], link: 'https://arxiv.org/abs/2412.00001', route: 'arxiv-source', score: 0.9 },
    })
    expect(ws.actors.every(actor => actor.kind === 'agent' && actor.id === 'ada' && actor.spaceId === 'research')).toBe(true)
    expect(store.saved).toEqual(['doc-1'])
  })

  it('updates the existing row of a paper and reuses the remembered database', async () => {
    const ws = workspace()
    const store = memoryStore('doc-1')
    const database = createLiteratureDatabase({ workspace: ws.service, store, spaceId: 'research', title: 'Literature' })
    const meta = { score: 0.5, route: 'europe-pmc' } as const
    const bare = rsaCandidate({ url: undefined })
    const first = await database.upsert('ada', bare, { ...ANALYSIS, codeUrl: undefined }, meta)
    const second = await database.upsert('ada', bare, ANALYSIS, meta)
    expect(second).toBe(first)
    expect(ws.steps.map(step => step.name)).toEqual(['createDbRow', 'updateDbRow'])
    expect(ws.steps[0]?.input).not.toHaveProperty('values.code')
    expect(ws.steps[0]?.input).not.toHaveProperty('values.link')
    expect(ws.steps[1]?.input).toMatchObject({ rowId: first, patch: { title: bare.title } })
  })

  it('creates a new database when the remembered one is gone', async () => {
    const ws = workspace()
    const store = memoryStore('doc-9')
    const database = createLiteratureDatabase({ workspace: ws.service, store, spaceId: 'research', title: 'Literature' })
    await database.upsert('ada', rsaCandidate(), ANALYSIS, { score: 1, route: 'zotero' })
    expect(store.saved).toEqual(['doc-1'])
  })

  it.each([
    ['a refused createDoc', { refuse: 'createDoc' }, /create the literature database \(refused\)/u],
    ['a missing document id', { noId: true }, /no document id/u],
    ['refused columns', { refuse: 'saveDbViews' }, /set the literature columns/u],
    ['a refused row', { refuse: 'createDbRow' }, /write the paper row/u],
  ])('fails loudly on %s', async (_name, options, message) => {
    const ws = workspace(options)
    const database = createLiteratureDatabase({ workspace: ws.service, store: memoryStore(), spaceId: 'research', title: 'Literature' })
    const error = await failure(database.upsert('ada', rsaCandidate(), ANALYSIS, { score: 1, route: 'zotero' }))
    expect(error.code).toBe('LITERATURE_DATABASE_FAILED')
    expect(error.message).toMatch(message)
  })

  it.each([
    ['an entity without a database', {}],
    ['a database without rows', { db: {} }],
    ['a null database', { db: null }],
    ['rows of other shapes', { db: { rows: [null, 1, { id: 2 }, {}] } }],
  ])('treats %s as holding no row', async (_name, entity) => {
    const ws = workspace({ entity: id => id === 'doc-1' ? { id: 'doc-1', rev: 1, ...entity } : undefined })
    const database = createLiteratureDatabase({ workspace: ws.service, store: memoryStore('doc-1'), spaceId: 'research', title: 'Literature' })
    await database.upsert('ada', rsaCandidate(), ANALYSIS, { score: 1, route: 'zotero' })
    expect(ws.steps.map(step => step.name)).toEqual(['createDbRow'])
  })
})
