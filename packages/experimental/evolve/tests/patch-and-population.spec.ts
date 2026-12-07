import { hashContent } from '@moonweaveai/cantilune-experimental-evidence'
import { describe, expect, it } from 'vitest'
import {
  CandidateId,
  EvolutionRunId,
  NicheKey,
  PopulationStore,
  applyCandidatePatch,
  parsePopulationSnapshot,
  type CandidateRecord,
} from '../src/index.ts'
import { FakeFiles, rejectedCode } from './support/harness.ts'

describe('applyCandidatePatch', () => {
  it('applies a valid unified diff preserving trailing newline', () => {
    const parent = [
      'export function sum(arr) {',
      '  let total = 0',
      '  for (let i = 0; i < arr.length; i++) {',
      '    total += arr[i]',
      '  }',
      '  return total',
      '}',
      '',
    ].join('\n')

    const diff = [
      '--- a/solver.js',
      '+++ b/solver.js',
      '@@ -1,7 +1,3 @@',
      ' export function sum(arr) {',
      '-  let total = 0',
      '-  for (let i = 0; i < arr.length; i++) {',
      '-    total += arr[i]',
      '-  }',
      '-  return total',
      '+  return arr.reduce((a, b) => a + b, 0)',
      ' }',
    ].join('\n')

    const updated = applyCandidatePatch(parent, diff, 'unified-diff', 10_000)
    expect(updated).toBe([
      'export function sum(arr) {',
      '  return arr.reduce((a, b) => a + b, 0)',
      '}',
      '',
    ].join('\n'))
  })

  it('rejects mismatched context, malformed hunks, and oversized diffs', () => {
    const parent = 'const a = 1\nconst b = 2\n'
    const badContext = '@@ -1,2 +1,2 @@\n-const a = 999\n+const a = 2\n const b = 2'
    expect(() => applyCandidatePatch(parent, badContext, 'unified-diff', 10_000)).toThrow(/deletion mismatch/)
    expect(() => applyCandidatePatch(parent, 'not a diff', 'unified-diff', 10_000)).toThrow(/unexpected line/)
    expect(() => applyCandidatePatch(parent, 'x'.repeat(20), 'full', 10)).toThrow(/outside \(0, 10\]/)
  })
})

describe('PopulationStore persistence and diversity archive', () => {
  function makeCandidate(overrides: Partial<CandidateRecord> & { id: string; niche: string; score: number }): CandidateRecord {
    return {
      id: CandidateId(overrides.id),
      runId: overrides.runId ?? EvolutionRunId('evolve-run-1'),
      parentId: overrides.parentId ?? null,
      generation: overrides.generation ?? 0,
      island: overrides.island ?? 0,
      nicheKey: NicheKey(overrides.niche),
      features: overrides.features ?? [1, 1],
      patch: overrides.patch ?? '',
      patchHash: hashContent(overrides.patch ?? ''),
      sourceHash: hashContent(overrides.id),
      rationale: overrides.rationale ?? overrides.id,
      status: overrides.status ?? 'accepted',
      score: overrides.score,
      measurement: null,
      evidenceClaimId: null,
      evidenceRunId: null,
      costUsd: 0,
      createdAt: 100,
    }
  }

  it('persists and reloads the population snapshot from the environment FilePort', async () => {
    const files = new FakeFiles()
    const signal = new AbortController().signal
    const opts = { islandCount: 2, elitesPerNiche: 1, maxPopulationSize: 50, migrationInterval: 2 }
    const store = new PopulationStore(opts)
    const seed = makeCandidate({ id: CandidateId('cand-seed'), niche: 'island-0:mem-mid:size-compact', score: 1.0 })
    const child = makeCandidate({
      id: CandidateId('cand-fast'),
      parentId: seed.id,
      generation: 1,
      island: 1,
      niche: 'island-1:mem-low:size-compact',
      score: 2.5,
    })

    store.addCandidate(seed)
    store.addCandidate(child)
    await store.save(files, '.evolve/population.json', '/workspace', signal)

    const reloaded = await PopulationStore.load(files, '.evolve/population.json', '/workspace', signal, opts)
    expect(reloaded.elites().map(c => c.id)).toEqual([child.id, seed.id])
    expect(reloaded.lineageOf(child.id).map(c => c.id)).toEqual([seed.id, child.id])
  })

  it('fails loud with EVOLVE_STORE_CORRUPT on invalid JSON or dangling archive references', async () => {
    const files = new FakeFiles({
      '.evolve/bad-json.json': '{not json',
      '.evolve/bad-ref.json': JSON.stringify({
        version: 1,
        candidates: [],
        archive: { 'island-0:mem-mid': ['cand-missing'] },
      }),
    })
    const signal = new AbortController().signal
    const opts = { islandCount: 2, elitesPerNiche: 1, maxPopulationSize: 50, migrationInterval: 2 }

    expect(await rejectedCode(PopulationStore.load(files, '.evolve/bad-json.json', '/workspace', signal, opts))).toBe('EVOLVE_STORE_CORRUPT')
    expect(await rejectedCode(PopulationStore.load(files, '.evolve/bad-ref.json', '/workspace', signal, opts))).toBe('EVOLVE_STORE_CORRUPT')
    expect(() => parsePopulationSnapshot('{"version": 2}')).toThrow(/schema validation/)
  })

  it('preserves lineage ancestors and distinct elites under maxPopulationSize pruning', () => {
    const store = new PopulationStore({ islandCount: 2, elitesPerNiche: 1, maxPopulationSize: 3, migrationInterval: 2 })
    const seed = makeCandidate({ id: CandidateId('cand-seed'), niche: 'island-0:niche-a', score: 1.0, generation: 0 })
    const mid = makeCandidate({ id: CandidateId('cand-mid'), parentId: seed.id, niche: 'island-0:niche-a', score: 1.5, generation: 1 })
    const junk1 = makeCandidate({ id: CandidateId('cand-junk-1'), parentId: seed.id, niche: 'island-0:niche-a', score: 0.5, generation: 1 })
    const junk2 = makeCandidate({ id: CandidateId('cand-junk-2'), parentId: seed.id, niche: 'island-0:niche-a', score: 0.6, generation: 1 })
    const best = makeCandidate({ id: CandidateId('cand-best'), parentId: mid.id, niche: 'island-0:niche-a', score: 3.0, generation: 2 })

    store.addCandidate(seed)
    store.addCandidate(mid)
    store.addCandidate(junk1)
    store.addCandidate(junk2)
    store.addCandidate(best)

    // Lineage seed -> mid -> best is protected even though mid was displaced as the niche-a elite.
    expect(store.lineageOf(best.id).map(c => c.id)).toEqual([seed.id, mid.id, best.id])
    expect(store.get(junk1.id)).toBeUndefined()
    expect(store.get(junk2.id)).toBeUndefined()
  })
})
