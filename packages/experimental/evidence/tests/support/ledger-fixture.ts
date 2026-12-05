/** Deterministic ledger used by the export tests and their golden fixtures. */

import type { ClaimId, SourceId } from '../../src/index.ts'
import { EvidenceActorId, hashContent } from '../../src/index.ts'
import type { BootedEvidence } from './harness.ts'
import { ACTOR, claimInput, completeRun } from './harness.ts'

/** Identifiers of the seeded ledger. */
export interface SeededLedger {
  readonly claims: {
    readonly citation: ClaimId
    readonly contradicted: ClaimId
    readonly result: ClaimId
    readonly retracted: ClaimId
  }
  readonly sources: {
    readonly doi: SourceId
    readonly arxiv: SourceId
    readonly web: SourceId
    readonly dataset: SourceId
    readonly file: SourceId
    readonly sessionEvent: SourceId
    readonly run: SourceId
  }
}

/**
 * Fill a booted ledger with one claim of each interesting shape.
 * @param booted - booted harness; its fake clock advances by a minute per claim.
 * @returns the ids of the seeded records.
 */
export async function seedLedger({ evidence, clock }: BootedEvidence): Promise<SeededLedger> {
  const hash = (label: string) => hashContent(label)
  const doi = await evidence.addSource({
    kind: 'doi', locator: '10.1000/Example.2024.1', contentHash: hash('doi'), retrievedAt: 1_700_000_100_000,
    excerpt: 'Adam reaches 91.2% top-1 accuracy.', page: 7, section: '4.2', figure: 'Table 3',
  })
  const arxiv = await evidence.addSource({ kind: 'arxiv', locator: '2401.01234v2', contentHash: hash('arxiv'), retrievedAt: 1_700_000_200_000 })
  const web = await evidence.addSource({ kind: 'url', locator: 'https://example.org/blog/post?id=7&lang=en', contentHash: hash('web'), retrievedAt: 1_700_000_300_000 })
  const dataset = await evidence.addSource({ kind: 'dataset', locator: 'hf://datasets/example/bench-v2', contentHash: hash('dataset'), retrievedAt: 1_700_000_400_000 })
  const file = await evidence.addSource({ kind: 'file', locator: 'notes/results.csv', contentHash: hash('file'), retrievedAt: 1_700_000_500_000 })
  const sessionEvent = await evidence.addSource({ kind: 'session-event', locator: 'session-evidence-1#12', contentHash: hash('event'), retrievedAt: 1_700_000_600_000 })
  const run = await evidence.recordRun(completeRun())
  const runSource = await evidence.addSource({ kind: 'experiment-run', locator: run.id, contentHash: hash('run'), retrievedAt: 1_700_000_700_000 })

  await clock.advance(60_000)
  const citation = await evidence.addClaim(claimInput('Adam reaches 91.2% top-1 accuracy on the benchmark.', {
    kind: 'citation',
    status: 'supported',
    verifier: 'excerpt-check',
    confidence: 0.9,
    sources: [{ sourceId: doi.id }, { sourceId: arxiv.id }],
  }))
  await clock.advance(60_000)
  const contradicted = await evidence.addClaim(claimInput('The benchmark has 10,000 test items.', {
    kind: 'number',
    status: 'contradicted',
    confidence: 0.4,
    seq: 9,
    createdBy: { kind: 'human', id: EvidenceActorId('owner') },
    sources: [{ sourceId: web.id, relation: 'contradicts' }, { sourceId: dataset.id }, { sourceId: file.id }],
  }))
  await clock.advance(60_000)
  const result = await evidence.addClaim(claimInput('Our run reaches 90.8% accuracy.', {
    kind: 'result',
    confidence: 0.95,
    seq: 12,
    createdBy: { kind: 'session', id: EvidenceActorId('session-evidence-1') },
    sources: [{ sourceId: runSource.id }, { sourceId: sessionEvent.id }],
  }))
  await clock.advance(60_000)
  const retracted = await evidence.addClaim(claimInput('Learning rate 3e-4 is optimal.', { kind: 'hypothesis', confidence: 0.3 }))
  await evidence.setStatus(retracted.id, 'retracted', { actor: ACTOR, verifier: 'owner-review' })

  return {
    claims: { citation: citation.id, contradicted: contradicted.id, result: result.id, retracted: retracted.id },
    sources: {
      doi: doi.id, arxiv: arxiv.id, web: web.id, dataset: dataset.id, file: file.id, sessionEvent: sessionEvent.id, run: runSource.id,
    },
  }
}
