/** Content addressing, the run tuple rule, links, status changes, and teardown of `ctx.evidence`. */

import { afterEach, describe, expect, it } from 'vitest'
import { MemoryStorageMedia } from '@moonweaveai/cantilune-agent-loop-testkit'
import { SessionId } from '@moonweaveai/cantilune-session'
import {
  Config,
  ClaimId,
  ContentHash,
  MAX_EPOCH_MS,
  RUN_TUPLE_FIELDS,
  RunId,
  SourceId,
  claimIdOf,
  hashContent,
  isCompleteRun,
  isContentHash,
  missingRunFields,
  runRecordSchema,
  type EvidenceRunRecord,
  type EvidenceService,
  sourceIdOf,
  type RunInput,
  type RunTupleField,
  EvidenceActorId,
} from '../src/index.ts'
import { seedLedger } from './support/ledger-fixture.ts'
import { ACTOR, bootEvidence, claimInput, completeRun, rejectedWith, urlSource, SESSION, type BootedEvidence } from './support/harness.ts'

let booted: BootedEvidence | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

async function boot(): Promise<BootedEvidence> {
  booted = await bootEvidence()
  return booted
}

describe('content addressing', () => {
  it('stores identical source content once and keeps the first retrieval time', async () => {
    const { evidence } = await boot()
    const first = await evidence.addSource(urlSource('same body'))
    const again = await evidence.addSource(urlSource('same body', { retrievedAt: 1_800_000_000_000 }))

    expect(again).toEqual(first)
    expect(again.retrievedAt).toBe(1_700_000_000_000)
  })

  it('addresses sources with different content, locators, or located passages separately', async () => {
    const { evidence } = await boot()
    const base = await evidence.addSource(urlSource('body one'))
    const otherContent = await evidence.addSource(urlSource('body two'))
    const otherLocator = await evidence.addSource(urlSource('body one', { locator: 'https://example.org/other' }))
    const otherPage = await evidence.addSource(urlSource('body one', { page: 4, section: '2.1', figure: 'Fig. 3', excerpt: 'quoted' }))

    expect(new Set([base.id, otherContent.id, otherLocator.id, otherPage.id]).size).toBe(4)
    expect(otherPage).toMatchObject({ page: 4, section: '2.1', figure: 'Fig. 3', excerpt: 'quoted' })
    expect(base.id).toBe(sourceIdOf({ kind: 'url', locator: 'https://example.org/paper', contentHash: hashContent('body one') }))
  })

  it('stores a claim of the same kind and text once and merges later links', async () => {
    const { evidence } = await boot()
    const one = await evidence.addSource(urlSource('one'))
    const two = await evidence.addSource(urlSource('two'))
    const first = await evidence.addClaim(claimInput('Water boils at 100 C at sea level.', { sources: [{ sourceId: one.id }] }))
    const again = await evidence.addClaim(claimInput('  Water boils at 100 C at sea level.  ', {
      confidence: 0.1,
      seq: 99,
      sources: [{ sourceId: one.id }, { sourceId: two.id }],
    }))

    expect(again).toEqual(first)
    expect(again.confidence).toBe(0.8)
    expect(evidence.listClaims()).toHaveLength(1)
    expect(evidence.linksOf(first.id).map(link => link.sourceId).sort()).toEqual([one.id, two.id].sort())
    expect(first.id).toBe(claimIdOf('fact', 'Water boils at 100 C at sea level.'))
  })

  it('addresses claims with different text or kind separately', async () => {
    const { evidence } = await boot()
    const fact = await evidence.addClaim(claimInput('Seven is prime.'))
    const hypothesis = await evidence.addClaim(claimInput('Seven is prime.', { kind: 'hypothesis' }))
    const other = await evidence.addClaim(claimInput('Eleven is prime.'))

    expect(new Set([fact.id, hypothesis.id, other.id]).size).toBe(3)
    expect(evidence.listClaims().map(claim => claim.id)).toEqual([fact.id, hypothesis.id, other.id].sort())
  })

  it('accepts only lowercase SHA-256 digests as content hashes', () => {
    expect(isContentHash(hashContent('x'))).toBe(true)
    expect(isContentHash('ABC')).toBe(false)
    expect(() => ContentHash('ABC')).toThrow(TypeError)
    expect(ContentHash(hashContent('x'))).toBe(hashContent('x'))
    expect(hashContent(new Uint8Array([1, 2, 3]))).toBe(hashContent(new Uint8Array([1, 2, 3])))
  })
})

describe('source locators', () => {
  it('normalizes each kind before addressing', async () => {
    const { evidence } = await boot()
    const hash = hashContent('c')
    const doiA = await evidence.addSource({ kind: 'doi', locator: 'https://doi.org/10.1000/ABC.1', contentHash: hash })
    const doiB = await evidence.addSource({ kind: 'doi', locator: 'doi:10.1000/abc.1', contentHash: hash })
    const arxiv = await evidence.addSource({ kind: 'arxiv', locator: 'arXiv:2401.01234v2', contentHash: hash })
    const url = await evidence.addSource({ kind: 'url', locator: 'https://Example.org', contentHash: hash })

    expect(doiA.id).toBe(doiB.id)
    expect(doiA.locator).toBe('10.1000/abc.1')
    expect(arxiv.locator).toBe('2401.01234v2')
    expect(url.locator).toBe('https://example.org/')
  })

  it.each([
    ['url', 'ftp://example.org/x'],
    ['url', 'https://user:secret@example.org/'],
    ['url', 'not a url'],
    ['doi', '11.1/x'],
    ['arxiv', '24.1'],
    ['session-event', 'no-sequence'],
    ['file', ''],
    ['file', 'a\u0000b'],
    ['dataset', 'x'.repeat(3000)],
    ['file', '/Users/alice/project/results.csv'],
    ['file', 'C:\\Users\\alice\\results.csv'],
    ['file', '\\\\server\\share\\results.csv'],
    ['file', '//server/share/results.csv'],
    ['file', '~/results.csv'],
    ['file', 'file:///Users/alice/results.csv'],
    ['file', '../outside/results.csv'],
    ['file', 'notes/../../outside.csv'],
    ['file', '.'],
    ['file', '/workspace/../etc/passwd'],
    ['file', '/workspacex/results.csv'],
    ['dataset', '/var/data/bench'],
    ['dataset', 'hf://user:token@datasets/example/set'],
    ['dataset', 'hf://datasets/example/set?api_key=abc'],
    ['dataset', 'hf://datasets/example/set#access_token=abc'],
    ['url', 'https://example.org/data?API_KEY=abc'],
    ['url', 'https://example.org/data?id=1&X-Amz-Signature=abc'],
    ['url', 'https://example.org/callback#access_token=abc&state=1'],
  ] as const)('refuses a %s locator %j', async (kind, locator) => {
    const { evidence } = await boot()
    await rejectedWith(evidence.addSource({ kind, locator, contentHash: hashContent('c') }), 'EVIDENCE_INPUT_INVALID')
  })

  it('accepts session-event, file, and dataset locators', async () => {
    const { evidence } = await boot()
    const hash = hashContent('c')
    await evidence.addSource({ kind: 'session-event', locator: 'session-1#12', contentHash: hash })
    await evidence.addSource({ kind: 'file', locator: 'notes/results.csv', contentHash: hash })
    await evidence.addSource({ kind: 'dataset', locator: 'hf://datasets/example/set', contentHash: hash })
  })

  it('keeps file locators workspace-relative with forward slashes', async () => {
    const { evidence } = await boot()
    const hash = hashContent('c')
    const relative = await evidence.addSource({ kind: 'file', locator: 'notes\\.\\results.csv', contentHash: hash })
    const same = await evidence.addSource({ kind: 'file', locator: './notes//results.csv', contentHash: hash })
    const environment = await evidence.addSource({ kind: 'file', locator: '/workspace/out//metrics.json', contentHash: hash })
    const dataset = await evidence.addSource({ kind: 'dataset', locator: 'data/bench', contentHash: hash })

    expect(relative.locator).toBe('notes/results.csv')
    expect(same.id).toBe(relative.id)
    expect(environment.locator).toBe('/workspace/out/metrics.json')
    expect(dataset.locator).toBe('data/bench')
    await evidence.addSource({ kind: 'url', locator: 'https://example.org/page?id=7&page=2#section-3', contentHash: hash })
  })

  it('names no refused locator in the error message', async () => {
    const { evidence } = await boot()
    const error = await rejectedWith(evidence.addSource({ kind: 'file', locator: '/Users/alice/secret.csv', contentHash: hashContent('c') }), 'EVIDENCE_INPUT_INVALID')
    expect(error.message).not.toContain('alice')
  })

  it('applies configured locator policy', async () => {
    booted = await bootEvidence({ config: { agentPathPrefixes: ['/mnt/lab/'], sensitiveParams: ['Session'], maxLocatorChars: 40, maxFieldChars: 6 } })
    const { evidence } = booted
    const hash = hashContent('c')
    await expect(evidence.addSource({ kind: 'file', locator: '/mnt/lab/run.csv', contentHash: hash })).resolves.toMatchObject({ locator: '/mnt/lab/run.csv' })
    await rejectedWith(evidence.addSource({ kind: 'file', locator: '/workspace/run.csv', contentHash: hash }), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addSource({ kind: 'url', locator: 'https://example.org/?session=1', contentHash: hash }), 'EVIDENCE_INPUT_INVALID')
    await evidence.addSource({ kind: 'url', locator: 'https://example.org/?token=1', contentHash: hash })
    await rejectedWith(evidence.addSource({ kind: 'url', locator: `https://example.org/${'x'.repeat(30)}`, contentHash: hash }), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addSource(urlSource('a', { section: 'toolong' })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addSource(urlSource('a', { figure: 'toolong' })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.recordRun({ seed: 'toolong' }), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.recordRun({ command: 'toolong' }), 'EVIDENCE_INPUT_INVALID')
    await evidence.addSource(urlSource('a', { section: 'short' }))
  })

  it('refuses malformed located fields', async () => {
    const { evidence } = await boot()
    await rejectedWith(evidence.addSource(urlSource('a', { excerpt: '' })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addSource(urlSource('a', { excerpt: 'x'.repeat(4001) })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addSource(urlSource('a', { page: 0 })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addSource(urlSource('a', { section: ' ' })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addSource(urlSource('a', { figure: ' ' })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addSource(urlSource('a', { retrievedAt: -1 })), 'EVIDENCE_INPUT_INVALID')
  })

  it('stamps retrievedAt from the clock when omitted', async () => {
    const { evidence, clock } = await boot()
    const { retrievedAt: _omit, ...input } = urlSource('clocked')
    const source = await evidence.addSource(input)
    expect(source.retrievedAt).toBe(clock.now().getTime())
  })
})

describe('result claims and the run tuple', () => {
  async function runSource(evidence: BootedEvidence['evidence'], run: RunInput) {
    const recorded = await evidence.recordRun(run)
    const source = await evidence.addSource({ kind: 'experiment-run', locator: recorded.id, contentHash: hashContent(`run-${recorded.id}`) })
    return { recorded, source }
  }

  it('accepts a result claim that cites a complete run', async () => {
    const { evidence } = await boot()
    const { recorded, source } = await runSource(evidence, completeRun())
    const claim = await evidence.addClaim(claimInput('Accuracy is 91.2 on the held-out set.', { kind: 'result', sources: [{ sourceId: source.id }] }))

    expect(isCompleteRun(recorded)).toBe(true)
    expect(claim.kind).toBe('result')
    expect(evidence.linksOf(claim.id)).toHaveLength(1)
  })

  it('accepts a complete run without a patch hash', async () => {
    const { evidence } = await boot()
    const { patchHash: _patch, ...tuple } = completeRun()
    const { source } = await runSource(evidence, tuple)
    await evidence.addClaim(claimInput('Clean checkout result.', { kind: 'result', sources: [{ sourceId: source.id }] }))
  })

  it.each(RUN_TUPLE_FIELDS)('refuses a result claim when the run lacks %s', async (field: RunTupleField) => {
    const { evidence } = await boot()
    const { recorded, source } = await runSource(evidence, completeRun({ [field]: undefined }))

    const error = await rejectedWith(
      evidence.addClaim(claimInput('Unreproducible result.', { kind: 'result', sources: [{ sourceId: source.id }] })),
      'EVIDENCE_RUN_TUPLE_INCOMPLETE',
    )
    expect(error.missingFields).toEqual([field])
    expect(error.runId).toBe(recorded.id)
    expect(error.sourceId).toBe(source.id)
    expect(error.message).toContain(field)
    expect(missingRunFields(evidence.getRun(recorded.id) ?? recorded)).toEqual([field])
    expect(evidence.listClaims()).toEqual([])
  })

  it('reports every missing field of an empty run', async () => {
    const { evidence } = await boot()
    const { source } = await runSource(evidence, {})
    const error = await rejectedWith(
      evidence.addClaim(claimInput('Nothing recorded.', { kind: 'result', sources: [{ sourceId: source.id }] })),
      'EVIDENCE_RUN_TUPLE_INCOMPLETE',
    )
    expect(error.missingFields).toEqual(RUN_TUPLE_FIELDS)
  })

  it('accepts the claim after the run is completed', async () => {
    const { evidence } = await boot()
    const { recorded, source } = await runSource(evidence, completeRun({ metricsHash: undefined, endedAt: undefined }))
    const draft = claimInput('Late metrics.', { kind: 'result', sources: [{ sourceId: source.id }] })
    await rejectedWith(evidence.addClaim(draft), 'EVIDENCE_RUN_TUPLE_INCOMPLETE')

    await evidence.updateRun(recorded.id, { metricsHash: hashContent('metrics'), endedAt: 1_700_000_060_000 })
    await expect(evidence.addClaim(draft)).resolves.toMatchObject({ kind: 'result' })
  })

  it('refuses a result claim that co-cites an incomplete run next to a complete one', async () => {
    const { evidence } = await boot()
    const incomplete = await runSource(evidence, completeRun({ seed: undefined }))
    const complete = await runSource(evidence, completeRun())
    const error = await rejectedWith(
      evidence.addClaim(claimInput('Second run reproduces it.', {
        kind: 'result',
        sources: [{ sourceId: complete.source.id }, { sourceId: incomplete.source.id }],
      })),
      'EVIDENCE_RUN_TUPLE_INCOMPLETE',
    )
    expect(error.runId).toBe(incomplete.recorded.id)
    expect(error.missingFields).toEqual(['seed'])
    expect(evidence.listClaims()).toEqual([])
  })

  it('refuses to add an incomplete supporting run to a stored result claim', async () => {
    const { evidence } = await boot()
    const complete = await runSource(evidence, completeRun())
    const incomplete = await runSource(evidence, completeRun({ metricsHash: undefined }))
    const claim = await evidence.addClaim(claimInput('Accuracy is 90.8.', { kind: 'result', sources: [{ sourceId: complete.source.id }] }))

    const again = await rejectedWith(
      evidence.addClaim(claimInput('Accuracy is 90.8.', { kind: 'result', sources: [{ sourceId: incomplete.source.id }] })),
      'EVIDENCE_RUN_TUPLE_INCOMPLETE',
    )
    const linked = await rejectedWith(evidence.linkSource({ claimId: claim.id, sourceId: incomplete.source.id, actor: ACTOR }), 'EVIDENCE_RUN_TUPLE_INCOMPLETE')
    await rejectedWith(evidence.linkSource({ claimId: claim.id, sourceId: incomplete.source.id, relation: 'supports', actor: ACTOR }), 'EVIDENCE_RUN_TUPLE_INCOMPLETE')

    expect(again.missingFields).toEqual(['metricsHash'])
    expect(linked).toMatchObject({ claimId: claim.id, runId: incomplete.recorded.id, missingFields: ['metricsHash'] })
    expect(evidence.linksOf(claim.id).map(link => link.sourceId)).toEqual([complete.source.id])
  })

  it('lets an incomplete run contradict a result claim and a completed run support it', async () => {
    const { evidence } = await boot()
    const complete = await runSource(evidence, completeRun())
    const later = await runSource(evidence, completeRun({ endedAt: undefined }))
    const claim = await evidence.addClaim(claimInput('Stable result.', { kind: 'result', sources: [{ sourceId: complete.source.id }] }))

    await expect(evidence.linkSource({ claimId: claim.id, sourceId: later.source.id, relation: 'contradicts', actor: ACTOR })).resolves.toMatchObject({ relation: 'contradicts' })
    await evidence.updateRun(later.recorded.id, { endedAt: 1_700_000_060_000 })
    await expect(evidence.linkSource({ claimId: claim.id, sourceId: later.source.id, actor: ACTOR })).resolves.toMatchObject({ relation: 'supports' })
  })

  it('lets non-run sources support a stored result claim', async () => {
    const { evidence } = await boot()
    const complete = await runSource(evidence, completeRun())
    const web = await evidence.addSource(urlSource('context'))
    const claim = await evidence.addClaim(claimInput('Context helps.', { kind: 'result', sources: [{ sourceId: complete.source.id }] }))
    await expect(evidence.linkSource({ claimId: claim.id, sourceId: web.id, actor: ACTOR })).resolves.toMatchObject({ relation: 'supports' })
  })

  it('reports the first cited run when every cited run is incomplete', async () => {
    const { evidence } = await boot()
    const first = await runSource(evidence, completeRun({ seed: undefined }))
    const second = await runSource(evidence, completeRun({ command: undefined }))
    const error = await rejectedWith(
      evidence.addClaim(claimInput('Neither run is complete.', {
        kind: 'result',
        sources: [{ sourceId: first.source.id }, { sourceId: second.source.id }],
      })),
      'EVIDENCE_RUN_TUPLE_INCOMPLETE',
    )
    expect(error.runId).toBe(first.recorded.id)
    expect(error.missingFields).toEqual(['seed'])
  })

  it('refuses a result claim without a supporting run source', async () => {
    const { evidence } = await boot()
    const web = await evidence.addSource(urlSource('web'))
    const { source } = await runSource(evidence, completeRun())

    await rejectedWith(evidence.addClaim(claimInput('No sources.', { kind: 'result' })), 'EVIDENCE_RUN_SOURCE_REQUIRED')
    await rejectedWith(
      evidence.addClaim(claimInput('Web only.', { kind: 'result', sources: [{ sourceId: web.id }] })),
      'EVIDENCE_RUN_SOURCE_REQUIRED',
    )
    const error = await rejectedWith(
      evidence.addClaim(claimInput('Run contradicts it.', { kind: 'result', sources: [{ sourceId: source.id, relation: 'contradicts' }] })),
      'EVIDENCE_RUN_SOURCE_REQUIRED',
    )
    expect(error.claimId).toBe(claimIdOf('result', 'Run contradicts it.'))
  })

  it('refuses a run source that names no recorded run', async () => {
    const { evidence } = await boot()
    await rejectedWith(
      evidence.addSource({ kind: 'experiment-run', locator: 'run-missing', contentHash: hashContent('x') }),
      'EVIDENCE_RUN_NOT_FOUND',
    )
  })

  it('does not require a run for other claim kinds', async () => {
    const { evidence } = await boot()
    for (const kind of ['fact', 'number', 'citation', 'hypothesis'] as const) {
      await evidence.addClaim(claimInput(`A ${kind} claim.`, { kind }))
    }
  })
})

describe('runs', () => {
  it('fills missing fields and keeps equal values', async () => {
    const { evidence } = await boot()
    const run = await evidence.recordRun({ command: 'make eval', seed: '1' })
    const updated = await evidence.updateRun(run.id, { seed: '1', commit: 'c'.repeat(40), command: undefined })

    expect(updated).toMatchObject({ command: 'make eval', seed: '1', commit: 'c'.repeat(40) })
    expect(evidence.getRun(run.id)).toEqual(updated)
  })

  it('refuses to replace a field that already holds another value', async () => {
    const { evidence } = await boot()
    const run = await evidence.recordRun({ seed: '1' })
    const error = await rejectedWith(evidence.updateRun(run.id, { seed: '2' }), 'EVIDENCE_RUN_FIELD_SET')
    expect(error.field).toBe('seed')
    expect(error.runId).toBe(run.id)
    expect(evidence.getRun(run.id)?.seed).toBe('1')
  })

  it('refuses updates to an unknown run', async () => {
    const { evidence } = await boot()
    await rejectedWith(evidence.updateRun(RunId('run-absent'), {}), 'EVIDENCE_RUN_NOT_FOUND')
  })

  it.each([
    [{ commit: 'xyz' }],
    [{ imageDigest: 'latest' }],
    [{ lockfileHash: 'abc' as RunInput['lockfileHash'] }],
    [{ seed: ' ' }],
    [{ command: '' }],
    [{ startedAt: -1 }],
    [{ endedAt: 1.5 }],
    [{ startedAt: 10, endedAt: 5 }],
  ] satisfies [RunInput][])('refuses malformed run fields %j', async (input) => {
    const { evidence } = await boot()
    await rejectedWith(evidence.recordRun(input), 'EVIDENCE_INPUT_INVALID')
  })

  it('refuses an update that ends a run before it started', async () => {
    const { evidence } = await boot()
    const run = await evidence.recordRun({ startedAt: 100 })
    await rejectedWith(evidence.updateRun(run.id, { endedAt: 50 }), 'EVIDENCE_INPUT_INVALID')
  })

  it('mints a distinct id per recorded run by default', async () => {
    const ctxBoot = await boot()
    expect(await ctxBoot.evidence.recordRun({})).not.toEqual(await ctxBoot.evidence.recordRun({}))
  })
})

describe('links, status, and reads', () => {
  it('links a source once per relation', async () => {
    const { evidence } = await boot()
    const source = await evidence.addSource(urlSource('s'))
    const claim = await evidence.addClaim(claimInput('Linked claim.'))
    const first = await evidence.linkSource({ claimId: claim.id, sourceId: source.id, actor: ACTOR })
    const again = await evidence.linkSource({ claimId: claim.id, sourceId: source.id, relation: 'supports', actor: ACTOR })
    const contradicts = await evidence.linkSource({ claimId: claim.id, sourceId: source.id, relation: 'contradicts', actor: ACTOR })

    expect(again).toEqual(first)
    expect(contradicts.relation).toBe('contradicts')
    expect(evidence.linksOf(claim.id)).toHaveLength(2)
  })

  it('refuses links to unknown claims and sources', async () => {
    const { evidence } = await boot()
    const source = await evidence.addSource(urlSource('s'))
    const claim = await evidence.addClaim(claimInput('Known.'))
    await rejectedWith(evidence.linkSource({ claimId: ClaimId('claim-x'), sourceId: source.id, actor: ACTOR }), 'EVIDENCE_CLAIM_NOT_FOUND')
    await rejectedWith(evidence.linkSource({ claimId: claim.id, sourceId: SourceId('source-x'), actor: ACTOR }), 'EVIDENCE_SOURCE_NOT_FOUND')
    await rejectedWith(evidence.addClaim(claimInput('Dangling.', { sources: [{ sourceId: SourceId('source-x') }] })), 'EVIDENCE_SOURCE_NOT_FOUND')
    expect(evidence.listClaims().map(item => item.text)).toEqual(['Known.'])
  })

  it('records status, verifier, and confidence changes', async () => {
    const { evidence } = await boot()
    const claim = await evidence.addClaim(claimInput('Checked later.', { verifier: 'first' }))
    const supported = await evidence.setStatus(claim.id, 'supported', { actor: ACTOR, verifier: 'rubric', confidence: 0.95 })
    const retracted = await evidence.setStatus(claim.id, 'retracted', { actor: ACTOR })

    expect(supported).toMatchObject({ status: 'supported', verifier: 'rubric', confidence: 0.95 })
    expect(retracted).toMatchObject({ status: 'retracted', confidence: 0.95 })
    expect(retracted.verifier).toBeUndefined()
    expect(evidence.statusHistory(claim.id).map(change => change.verifier)).toEqual(['first', 'rubric', undefined])
    expect(evidence.getClaim(claim.id)).toEqual(retracted)
  })

  it('refuses invalid status updates and claim fields', async () => {
    const { evidence } = await boot()
    const claim = await evidence.addClaim(claimInput('Bounded.'))
    await rejectedWith(evidence.setStatus(claim.id, 'supported', { actor: ACTOR, confidence: 1.5 }), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.setStatus(ClaimId('claim-x'), 'supported', { actor: ACTOR }), 'EVIDENCE_CLAIM_NOT_FOUND')
    await rejectedWith(evidence.addClaim(claimInput(' ')), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addClaim(claimInput('x'.repeat(2001))), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addClaim(claimInput('Bad confidence.', { confidence: -0.1 })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addClaim(claimInput('Bad seq.', { seq: -1 })), 'EVIDENCE_INPUT_INVALID')
  })

  it('lists claims in creation order and filters them', async () => {
    const { evidence, clock } = await boot()
    await evidence.addClaim(claimInput('First.', { kind: 'fact' }))
    await clock.advance(1000)
    const second = await evidence.addClaim(claimInput('Second.', { kind: 'number', status: 'supported' }))

    expect(evidence.listClaims().map(item => item.text)).toEqual(['First.', 'Second.'])
    expect(evidence.listClaims({ kind: 'number' })).toEqual([second])
    expect(evidence.listClaims({ status: 'supported' })).toEqual([second])
    expect(evidence.listClaims({ session: SESSION })).toHaveLength(2)
    expect(evidence.listClaims({ session: SESSION, status: 'retracted' })).toEqual([])
    expect(evidence.getSource(SourceId('source-x'))).toBeUndefined()
    expect(evidence.getClaim(ClaimId('claim-x'))).toBeUndefined()
  })
})

describe('configuration, persistence, and teardown', () => {
  it('applies configured limits', async () => {
    booted = await bootEvidence({ config: { maxClaimTextChars: 5, maxExcerptChars: 3 } })
    await rejectedWith(booted.evidence.addClaim(claimInput('too long')), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(booted.evidence.addSource(urlSource('a', { excerpt: 'four' })), 'EVIDENCE_INPUT_INVALID')
    await booted.evidence.addClaim(claimInput('short'))
  })

  it('fails at load on an unknown configuration key', async () => {
    const misspelled = { maxClaimTextChars: 1, maxClaimsTextChars: 1 }
    await expect(bootEvidence({ config: misspelled })).rejects.toThrow('unknown config key "maxClaimsTextChars"')
  })

  it('keeps ledger state across a restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await bootEvidence({ media })
    const source = await first.evidence.addSource(urlSource('durable'))
    const claim = await first.evidence.addClaim(claimInput('Survives restarts.', { sources: [{ sourceId: source.id }] }))
    await first.dispose()

    booted = await bootEvidence({ media })
    expect(booted.evidence.getClaim(claim.id)).toEqual(claim)
    expect(booted.evidence.getSource(source.id)).toEqual(source)
    expect(booted.evidence.linksOf(claim.id)).toHaveLength(1)
  })

  it.each([
    ['a blank claim verifier', (evidence: EvidenceService) => evidence.addClaim(claimInput('Blank verifier.', { verifier: ' ' }))],
    ['an empty claim verifier', (evidence: EvidenceService) => evidence.addClaim(claimInput('Empty verifier.', { verifier: '' }))],
    ['a blank creator id', (evidence: EvidenceService) => evidence.addClaim(claimInput('Blank creator.', { createdBy: { kind: 'human', id: EvidenceActorId('') } }))],
    ['an empty session', (evidence: EvidenceService) => evidence.addClaim(claimInput('Empty session.', { session: SessionId('') }))],
    ['an unknown creator kind', (evidence: EvidenceService) => evidence.addClaim(claimInput('Odd creator.', { createdBy: { kind: 'robot' as 'system', id: EvidenceActorId('x') } }))],
    ['a blank status verifier', async (evidence: EvidenceService) => evidence.setStatus((await evidence.addClaim(claimInput('Seed.'))).id, 'supported', { actor: ACTOR, verifier: '' })],
    ['an unknown status', async (evidence: EvidenceService) => evidence.setStatus((await evidence.addClaim(claimInput('Seed.'))).id, 'maybe' as 'supported', { actor: ACTOR })],
  ])('refuses %s so the ledger still reopens', async (_label, write) => {
    const media = new MemoryStorageMedia()
    const first = await bootEvidence({ media })
    await rejectedWith(write(first.evidence), 'EVIDENCE_INPUT_INVALID')
    const before = first.evidence.listClaims()
    await first.dispose()

    booted = await bootEvidence({ media })
    expect(booted.evidence.listClaims()).toEqual(before)
  })

  it('reopens a ledger holding every record shape the service accepts', async () => {
    const media = new MemoryStorageMedia()
    const first = await bootEvidence({ media })
    const ids = await seedLedger(first)
    await first.evidence.setStatus(ids.claims.result, 'supported', { actor: ACTOR, verifier: 'rerun', confidence: 0.99 })
    const claims = first.evidence.listClaims()
    const links = claims.map(claim => first.evidence.linksOf(claim.id))
    await first.dispose()

    booted = await bootEvidence({ media })
    expect(booted.evidence.listClaims()).toEqual(claims)
    expect(claims.map(claim => booted?.evidence.linksOf(claim.id))).toEqual(links)
    expect(booted.evidence.getSource(ids.sources.run)).toBeDefined()
  })

  it('rejects an invalid agent path prefix at load', async () => {
    expect(() => Config({ agentPathPrefixes: ['/'] })).toThrow()
    expect(() => Config({ agentPathPrefixes: ['relative'] })).toThrow()
    await expect(bootEvidence({ config: { agentPathPrefixes: ['/work/../etc'] } })).rejects.toThrow('agentPathPrefixes')
  })

  it('refuses calls after disposal', async () => {
    const { evidence, ctx } = await boot()
    await ctx.fiber.dispose()
    await expect(evidence.addSource(urlSource('late'))).rejects.toMatchObject({ code: 'EVIDENCE_CLOSED' })
    expect(() => evidence.listClaims()).toThrow(expect.objectContaining({ code: 'EVIDENCE_CLOSED' }))
    expect(() => evidence.exportBibTeX()).toThrow(expect.objectContaining({ code: 'EVIDENCE_CLOSED' }))
  })
})

describe('durable run tuple and timestamp validation (findings 3, 8, 9)', () => {
  it('atomically refuses setStatus with refuseRetracted when a claim is retracted (finding 3)', async () => {
    const { evidence } = await boot()
    const claim = await evidence.addClaim(claimInput('Retracted atomically.'))
    await evidence.setStatus(claim.id, 'retracted', { actor: ACTOR, note: 'wrong' })
    await rejectedWith(
      evidence.setStatus(claim.id, 'supported', { actor: ACTOR, verifier: 'v', refuseRetracted: true }),
      'EVIDENCE_VERIFY_RETRACTED',
    )
    expect(evidence.getClaim(claim.id)?.status).toBe('retracted')
  })

  it('rejects whitespace-only run tuple fields and inverted timestamps in runRecordSchema and isCompleteRun (finding 8)', () => {
    const base: EvidenceRunRecord = { id: RunId('run-1'), ...completeRun() }
    expect(runRecordSchema.safeParse(base).success).toBe(true)
    expect(isCompleteRun(base)).toBe(true)

    const badCases: readonly [string, Partial<EvidenceRunRecord>, RunTupleField][] = [
      ['blank commit', { commit: '   ' }, 'commit'],
      ['blank imageDigest', { imageDigest: '   ' }, 'imageDigest'],
      ['blank seed', { seed: '   ' }, 'seed'],
      ['blank command', { command: '   ' }, 'command'],
      ['endedAt before startedAt', { startedAt: 200, endedAt: 100 }, 'endedAt'],
      ['out-of-bounds startedAt', { startedAt: MAX_EPOCH_MS + 1 }, 'startedAt'],
      ['out-of-bounds endedAt', { endedAt: MAX_EPOCH_MS + 1 }, 'endedAt'],
    ]
    for (const [_label, override, expectedField] of badCases) {
      const candidate: EvidenceRunRecord = { ...base, ...override }
      expect(runRecordSchema.safeParse(candidate).success).toBe(false)
      expect(isCompleteRun(candidate)).toBe(false)
      expect(missingRunFields(candidate)).toContain(expectedField)
    }
  })

  it('refuses out-of-range timestamps at ingest and accepts valid Date bounds (finding 9)', async () => {
    const { evidence } = await boot()
    await rejectedWith(evidence.addSource(urlSource('over', { retrievedAt: MAX_EPOCH_MS + 1 })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addSource(urlSource('nan', { retrievedAt: Number.NaN })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.addSource(urlSource('inf', { retrievedAt: Number.POSITIVE_INFINITY })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.recordRun({ startedAt: MAX_EPOCH_MS + 1 }), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.recordRun({ endedAt: MAX_EPOCH_MS + 1 }), 'EVIDENCE_INPUT_INVALID')

    const epochZero = await evidence.addSource(urlSource('zero', { retrievedAt: 0 }))
    const epochMax = await evidence.addSource(urlSource('max', { retrievedAt: MAX_EPOCH_MS }))
    expect(epochZero.retrievedAt).toBe(0)
    expect(epochMax.retrievedAt).toBe(MAX_EPOCH_MS)
  })
})
