import { afterEach, describe, expect, it, vi } from 'vitest'
import { HarnessError } from '@moonweaveai/cantilune-llm'
import {
  REDACTED,
  SourceId,
  assessExcerptSupport,
  hashContent,
  verifyClaim,
  type ClaimId,
  type EvidenceService,
  type RunRerunner,
  type SourceInput,
  type VerifyReaders,
} from '../src/index.ts'
import { ACTOR, bootEvidence, claimInput, completeRun, overriding, rejectedWith, urlSource, type BootedEvidence } from './support/harness.ts'

let booted: BootedEvidence | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

const EXCERPT = 'The pilot study enrolled 42 participants.'

async function boot(): Promise<BootedEvidence> {
  booted = await bootEvidence()
  return booted
}

function request(
  claimId: ClaimId,
  overrides: { maxSources?: number; signal?: AbortSignal; sourceIds?: readonly SourceId[] } = {},
) {
  return { claimId, actor: ACTOR, maxSources: 8, signal: new AbortController().signal, ...overrides }
}

/** Record a claim that cites the given sources under the given relations. */
async function claimWith(evidence: EvidenceService, sources: readonly CitedSource[], text = 'The pilot had 42 participants.') {
  const cited = []
  for (const { relation, ...input } of sources) {
    cited.push({ sourceId: (await evidence.addSource(input)).id, ...relation === undefined ? {} : { relation } })
  }
  return evidence.addClaim(claimInput(text, { sources: cited }))
}

const page = (text: string): VerifyReaders => ({ fetchPage: () => Promise.resolve(text) })
type CitedSource = SourceInput & { relation?: 'supports' | 'contradicts' }
const urlWith = (excerpt?: string, overrides: Partial<CitedSource> = {}): CitedSource =>
  urlSource(excerpt ?? 'page', { ...excerpt === undefined ? {} : { excerpt }, ...overrides })

describe('refetch verification', () => {
  it('marks a claim supported when the stored excerpt is still present, ignoring whitespace', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith(EXCERPT)])
    const report = await verifyClaim(evidence, page('Intro.\n\nThe pilot   study enrolled\n42 participants.  Outro.'), request(claim.id))

    expect(report).toMatchObject({ previousStatus: 'unverified', status: 'supported', recorded: true })
    expect(report.checks).toEqual([expect.objectContaining({ method: 'refetch', outcome: 'confirmed', relation: 'supports' })])
    const history = evidence.statusHistory(claim.id)
    expect(history[1]).toMatchObject({ status: 'supported', verifier: 'evidence_verify:refetch', changedBy: ACTOR, note: '1 confirmed, 0 changed, 0 unchecked' })
    expect(evidence.getClaim(claim.id)).toMatchObject({ status: 'supported', verifier: 'evidence_verify:refetch' })
  })

  it('marks a claim unverified when the excerpt is no longer present and keeps the claim and links', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith(EXCERPT)])
    const report = await verifyClaim(evidence, page('The pilot study enrolled 37 participants.'), request(claim.id))

    expect(report).toMatchObject({ status: 'unverified', recorded: true })
    expect(report.checks[0]).toMatchObject({ outcome: 'changed', detail: 'the stored excerpt is no longer present' })
    expect(evidence.linksOf(claim.id)).toHaveLength(1)
  })

  it('marks a claim contradicted when a contradicting source still holds its excerpt', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [
      urlWith(EXCERPT),
      urlWith('Corrected: 37 participants.', { locator: 'https://example.org/erratum', relation: 'contradicts' }),
    ])
    const fetchPage = (url: string) => Promise.resolve(url.endsWith('erratum') ? 'Corrected: 37 participants.' : EXCERPT)
    const report = await verifyClaim(evidence, { fetchPage }, request(claim.id))

    expect(report.status).toBe('contradicted')
    expect(report.checks.map(check => [check.relation, check.outcome])).toEqual([['supports', 'confirmed'], ['contradicts', 'confirmed']])
    expect(evidence.statusHistory(claim.id)[1]).toMatchObject({ status: 'contradicted', previousStatus: 'unverified' })
    expect(evidence.getClaim(claim.id)).toBeDefined()
  })

  it('does not contradict a claim whose contradicting excerpt is gone', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [
      urlWith(EXCERPT),
      urlWith('Corrected: 37 participants.', { locator: 'https://example.org/erratum', relation: 'contradicts' }),
    ])
    const report = await verifyClaim(evidence, { fetchPage: url => Promise.resolve(url.endsWith('erratum') ? 'Nothing.' : EXCERPT) }, request(claim.id))
    expect(report.status).toBe('supported')
  })

  it('compares the content hash of a source stored without an excerpt', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [{ kind: 'file', locator: 'paper.md', contentHash: hashContent('paper v1') }])
    const readers = (text: string): VerifyReaders => ({ readFile: () => Promise.resolve(new TextEncoder().encode(text)) })

    expect(await verifyClaim(evidence, readers('paper v1'), request(claim.id))).toMatchObject({ status: 'supported' })
    const changed = await verifyClaim(evidence, readers('paper v2'), request(claim.id))
    expect(changed.status).toBe('unverified')
    expect(changed.checks[0]).toMatchObject({ method: 'refetch', outcome: 'changed', detail: 'the content hash changed and no excerpt was stored' })
  })

  it('reads file excerpts as text', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [{ kind: 'file', locator: 'notes.txt', contentHash: hashContent(EXCERPT), excerpt: EXCERPT }])
    const report = await verifyClaim(evidence, { readFile: () => Promise.resolve(new TextEncoder().encode(`> ${EXCERPT}`)) }, request(claim.id))
    expect(report.status).toBe('supported')
  })

  it('reports a retrieval failure by code and records nothing when nothing could be checked', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith(EXCERPT)])
    const notFound = { fetchPage: () => Promise.reject(new HarnessError('missing', 'HTTP_404')) }
    const report = await verifyClaim(evidence, notFound, request(claim.id))

    expect(report).toMatchObject({ status: 'unverified', recorded: false })
    expect(report.checks[0]).toMatchObject({ outcome: 'unchecked', detail: 'the source could not be retrieved (HTTP_404)' })
    expect(evidence.statusHistory(claim.id)).toHaveLength(1)

    const plain = await verifyClaim(evidence, { fetchPage: () => Promise.reject(new TypeError('boom')) }, request(claim.id))
    expect(plain.checks[0]?.detail).toBe('the source could not be retrieved (TypeError)')
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A provider may reject with a value that is not an Error.
    const odd = await verifyClaim(evidence, { fetchPage: () => Promise.reject('plain string') }, request(claim.id))
    expect(odd.checks[0]?.detail).toBe('the source could not be retrieved (failure)')
  })

  it('does not re-check source kinds it cannot retrieve', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [
      { kind: 'doi', locator: '10.1000/xyz', contentHash: hashContent('doi') },
      { kind: 'arxiv', locator: '2401.00001', contentHash: hashContent('arxiv') },
      { kind: 'dataset', locator: 'hf://datasets/example/x', contentHash: hashContent('dataset') },
      { kind: 'session-event', locator: 'session-evidence-1#3', contentHash: hashContent('event') },
    ])
    const report = await verifyClaim(evidence, {}, request(claim.id))

    expect(report.recorded).toBe(false)
    expect(report.checks.map(check => [check.kind, check.method, check.outcome]).sort()).toEqual([
      ['arxiv', 'none', 'unchecked'], ['dataset', 'none', 'unchecked'], ['doi', 'none', 'unchecked'], ['session-event', 'none', 'unchecked'],
    ])
  })

  it('records nothing when only a contradicting source was checked and it no longer holds its excerpt', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith('Corrected: 37.', { relation: 'contradicts' })])
    const report = await verifyClaim(evidence, page('Nothing relevant.'), request(claim.id))
    expect(report).toMatchObject({ recorded: false, status: 'unverified' })
    expect(report.checks[0]).toMatchObject({ relation: 'contradicts', outcome: 'changed' })
  })

  it('records nothing for a claim with no linked sources', async () => {
    const { evidence } = await boot()
    const claim = await evidence.addClaim(claimInput('Unsourced.'))
    expect(await verifyClaim(evidence, {}, request(claim.id))).toMatchObject({ recorded: false, checks: [] })
  })

  it('lets a contradicted claim be verified again', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith(EXCERPT)])
    await verifyClaim(evidence, page('different'), request(claim.id))
    expect((await verifyClaim(evidence, page(EXCERPT), request(claim.id))).status).toBe('supported')
    expect(evidence.statusHistory(claim.id).map(change => change.status)).toEqual(['unverified', 'unverified', 'supported'])
  })
})

describe('unmounted services', () => {
  it.each([
    ['url', urlWith(EXCERPT), 'web'],
    ['file', { kind: 'file', locator: 'a.txt', contentHash: hashContent('a') } satisfies SourceInput, 'fs'],
  ])('fails loudly for a %s source and records nothing', async (_kind, source, service) => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [source])
    const error = await rejectedWith(verifyClaim(evidence, {}, request(claim.id)), 'EVIDENCE_VERIFY_UNAVAILABLE')
    expect(error.service).toBe(service)
    expect(error.message).toContain(`\`${service}\``)
    expect(evidence.statusHistory(claim.id)).toHaveLength(1)
  })

  it('fails before retrieving any source when a later source needs a missing service', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith(EXCERPT), { kind: 'file', locator: 'a.txt', contentHash: hashContent('a') }])
    const fetchPage = vi.fn(() => Promise.resolve(EXCERPT))
    await rejectedWith(verifyClaim(evidence, { fetchPage }, request(claim.id)), 'EVIDENCE_VERIFY_UNAVAILABLE')
    expect(fetchPage).not.toHaveBeenCalled()
  })

  it('fails closed for a run when no rerunner is mounted', async () => {
    const { evidence } = await boot()
    const run = await evidence.recordRun(completeRun())
    const claim = await claimWith(evidence, [{ kind: 'experiment-run', locator: run.id, contentHash: run.metricsHash! }])
    const error = await rejectedWith(verifyClaim(evidence, {}, request(claim.id)), 'EVIDENCE_VERIFY_UNAVAILABLE')
    expect(error.service).toBe('evidenceRerunner')
  })
})

describe('run rerun verification', () => {
  async function runClaim(evidence: EvidenceService, command = 'python train.py --seed 1234') {
    const run = await evidence.recordRun(completeRun({ command }))
    const claim = await claimWith(evidence, [{ kind: 'experiment-run', locator: run.id, contentHash: run.metricsHash! }], 'Accuracy is 90.8.')
    return { run, claim }
  }

  it('marks the claim supported when the rerun reproduces the metrics hash', async () => {
    const { evidence } = await boot()
    const { run, claim } = await runClaim(evidence)
    const rerun = vi.fn((_run, _signal: AbortSignal) => Promise.resolve({ metricsHash: run.metricsHash! }))
    const rerunner: RunRerunner = { rerun }
    const signal = new AbortController().signal
    const report = await verifyClaim(evidence, { rerunner }, request(claim.id, { signal }))

    expect(report).toMatchObject({ status: 'supported', recorded: true })
    expect(report.checks[0]).toMatchObject({ method: 'rerun', outcome: 'confirmed', detail: 'the rerun reproduced the stored metrics hash' })
    expect(rerun).toHaveBeenCalledWith(expect.objectContaining({ id: run.id, command: 'python train.py --seed 1234' }), signal)
    expect(evidence.getClaim(claim.id)?.verifier).toBe('evidence_verify:rerun')
  })

  it('marks the claim contradicted when the rerun produces different metrics', async () => {
    const { evidence } = await boot()
    const { claim } = await runClaim(evidence)
    const report = await verifyClaim(evidence, { rerunner: { rerun: () => Promise.resolve({ metricsHash: hashContent('other metrics') }) } }, request(claim.id))

    expect(report.status).toBe('contradicted')
    expect(report.checks[0]).toMatchObject({ outcome: 'changed', detail: 'the rerun produced a different metrics hash' })
    expect(evidence.getClaim(claim.id)).toMatchObject({ status: 'contradicted', text: 'Accuracy is 90.8.' })
  })

  it('names every method in the verifier when a claim mixes refetch and rerun', async () => {
    const { evidence } = await boot()
    const run = await evidence.recordRun(completeRun())
    const claim = await claimWith(evidence, [urlWith(EXCERPT), { kind: 'experiment-run', locator: run.id, contentHash: run.metricsHash! }])
    const rerunner = { rerun: () => Promise.resolve({ metricsHash: run.metricsHash! }) }
    const readers = { fetchPage: () => Promise.resolve(EXCERPT), rerunner }
    const report = await verifyClaim(evidence, readers, request(claim.id))
    expect(report.status).toBe('supported')
    expect(evidence.getClaim(claim.id)?.verifier).toBe('evidence_verify:refetch+rerun')
  })

  it('refuses to rerun a command whose secrets were redacted', async () => {
    const { evidence } = await boot()
    const { claim } = await runClaim(evidence, 'API_KEY=hunter2 python train.py')
    const rerun = vi.fn()
    const error = await rejectedWith(verifyClaim(evidence, { rerunner: { rerun } }, request(claim.id)), 'EVIDENCE_VERIFY_COMMAND_REDACTED')
    expect(rerun).not.toHaveBeenCalled()
    expect(error.message).not.toContain('hunter2')
    expect(REDACTED).toBe('[REDACTED]')
  })

  it('reports a failed rerun as an unknown verdict and records nothing', async () => {
    const { evidence } = await boot()
    const { claim } = await runClaim(evidence)
    const error = await rejectedWith(verifyClaim(evidence, { rerunner: { rerun: () => Promise.reject(new HarnessError('no capacity', 'ENV_CAPACITY')) } }, request(claim.id)), 'EVIDENCE_VERIFY_RERUN_FAILED')
    expect(error.message).toContain('ENV_CAPACITY')
    expect(error.cause).toBeInstanceOf(HarnessError)
    expect(evidence.statusHistory(claim.id)).toHaveLength(1)
  })

  it('refuses to rerun an incomplete run', async () => {
    const { evidence } = await boot()
    const run = await evidence.recordRun({ command: 'python train.py' })
    const claim = await claimWith(evidence, [{ kind: 'experiment-run', locator: run.id, contentHash: hashContent('m') }])
    const error = await rejectedWith(verifyClaim(evidence, { rerunner: { rerun: () => Promise.reject(new Error('unreachable')) } }, request(claim.id)), 'EVIDENCE_RUN_TUPLE_INCOMPLETE')
    expect(error.missingFields).toContain('metricsHash')
  })

  it('fails when the run row of a stored source is missing', async () => {
    const { evidence } = await boot()
    const { claim } = await runClaim(evidence)
    const missing = overriding(evidence, { getRun: () => undefined })
    await rejectedWith(verifyClaim(missing, { rerunner: { rerun: () => Promise.reject(new Error('unreachable')) } }, request(claim.id)), 'EVIDENCE_RUN_NOT_FOUND')
  })
})

describe('request validation', () => {
  it('fails for an unknown claim and a retracted claim', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith(EXCERPT)])
    await rejectedWith(verifyClaim(evidence, page(EXCERPT), request(claim.id.replace('claim', 'other') as ClaimId)), 'EVIDENCE_CLAIM_NOT_FOUND')
    await evidence.setStatus(claim.id, 'retracted', { actor: ACTOR, note: 'wrong' })
    const fetchPage = vi.fn(() => Promise.resolve(EXCERPT))
    await rejectedWith(verifyClaim(evidence, { fetchPage }, request(claim.id)), 'EVIDENCE_VERIFY_RETRACTED')
    expect(fetchPage).not.toHaveBeenCalled()
  })

  it('refuses a claim with more linked sources than the bound', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith('a'), urlWith('b', { locator: 'https://example.org/b' })])
    await rejectedWith(verifyClaim(evidence, page('a b'), request(claim.id, { maxSources: 1 })), 'EVIDENCE_INPUT_INVALID')
  })

  it('fails when a stored link names a missing source', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith(EXCERPT)])
    const dangling = overriding(evidence, { getSource: () => undefined })
    await rejectedWith(verifyClaim(dangling, page(EXCERPT), request(claim.id)), 'EVIDENCE_SOURCE_NOT_FOUND')
  })

  it('stops on cancellation instead of reporting an unchecked source', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith(EXCERPT)])
    const controller = new AbortController()
    const fetchPage = () => { controller.abort(new Error('cancelled')); return Promise.reject(new Error('socket closed')) }
    await expect(verifyClaim(evidence, { fetchPage }, request(claim.id, { signal: controller.signal }))).rejects.toThrow('cancelled')
    expect(evidence.statusHistory(claim.id)).toHaveLength(1)

    const before = new AbortController()
    before.abort(new Error('already cancelled'))
    await expect(verifyClaim(evidence, page(EXCERPT), request(claim.id, { signal: before.signal }))).rejects.toThrow('already cancelled')
  })

  it('stops a rerun on cancellation', async () => {
    const { evidence } = await boot()
    const run = await evidence.recordRun(completeRun())
    const claim = await claimWith(evidence, [{ kind: 'experiment-run', locator: run.id, contentHash: run.metricsHash! }])
    const controller = new AbortController()
    const rerun = () => { controller.abort(new Error('stop rerun')); return Promise.reject(new Error('killed')) }
    await expect(verifyClaim(evidence, { rerunner: { rerun } }, request(claim.id, { signal: controller.signal }))).rejects.toThrow('stop rerun')
  })
})

describe('excerpt-vs-claim comparison (finding 1)', () => {
  it('marks a claim contradicted when a supporting source excerpt says the opposite', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith('Q3 revenue fell.')], 'Q3 revenue rose.')
    const report = await verifyClaim(evidence, page('Q3 revenue fell.'), request(claim.id))

    expect(report).toMatchObject({ status: 'contradicted', recorded: true })
    expect(report.checks[0]).toMatchObject({ relation: 'supports', outcome: 'contradicted', detail: 'the stored excerpt contradicts the claim' })
    expect(evidence.getClaim(claim.id)?.status).toBe('contradicted')
    expect(evidence.statusHistory(claim.id)[1]?.note).toContain('1 contradicted')
  })

  it('detects negation polarity, conflicting numbers, negated-antonym agreement, and unrelated excerpts', () => {
    expect(assessExcerptSupport('Q3 revenue rose.', 'Q3 revenue fell.')).toBe('contradicts')
    expect(assessExcerptSupport('Q3 revenue rose.', 'Q3 revenue did not rise.')).toBe('contradicts')
    expect(assessExcerptSupport('Q3 revenue rose.', 'Q3 revenue did not fall.')).toBe('supports')
    expect(assessExcerptSupport('The sky is blue.', 'The sky is not blue.')).toBe('contradicts')
    expect(assessExcerptSupport('Q3 revenue grew 12 percent.', 'Q3 revenue grew 9 percent.')).toBe('contradicts')
    expect(assessExcerptSupport('Q3 revenue grew 12 percent.', 'Q3 revenue grew 12 percent.')).toBe('supports')
    expect(assessExcerptSupport('Q3 revenue rose.', 'The office coffee machine broke.')).toBe('inconclusive')
    expect(assessExcerptSupport('Q3 revenue rose after falling.', 'Q3 revenue rose.')).toBe('supports')
  })

  it('leaves a claim unverified when a supporting excerpt is unrelated or a contradicting excerpt agrees', async () => {
    const { evidence } = await boot()
    const unrelated = await claimWith(evidence, [urlWith('The office coffee machine broke.')], 'Q3 revenue rose.')
    const report = await verifyClaim(evidence, page('The office coffee machine broke.'), request(unrelated.id))
    expect(report).toMatchObject({ status: 'unverified', recorded: false })
    expect(report.checks[0]).toMatchObject({ outcome: 'unchecked', detail: 'the stored excerpt does not establish support for the claim' })

    const mislabeled = await claimWith(evidence, [urlWith('Q4 revenue rose.', { relation: 'contradicts' })], 'Q4 revenue rose.')
    const mislabeledReport = await verifyClaim(evidence, page('Q4 revenue rose.'), request(mislabeled.id))
    expect(mislabeledReport).toMatchObject({ status: 'unverified', recorded: false })
    expect(mislabeledReport.checks[0]).toMatchObject({ outcome: 'unchecked', detail: 'the stored excerpt does not contradict the claim' })

    const unrelatedContra = await claimWith(evidence, [urlWith('Unrelated memo.', { relation: 'contradicts' })], 'Q2 revenue rose.')
    const unrelatedContraReport = await verifyClaim(evidence, page('Unrelated memo.'), request(unrelatedContra.id))
    expect(unrelatedContraReport).toMatchObject({ status: 'unverified', recorded: false })
    expect(unrelatedContraReport.checks[0]).toMatchObject({ outcome: 'unchecked', detail: 'the stored excerpt does not establish contradiction of the claim' })
  })

  it('uses an injected compareExcerpt port and reports comparator failures as unchecked', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith('Revenue rose marginally.')], 'Revenue tripled.')
    const compare = vi.fn(() => Promise.resolve('contradicts' as const))
    const report = await verifyClaim(evidence, { fetchPage: () => Promise.resolve('Revenue rose marginally.'), compareExcerpt: { compare } }, request(claim.id))
    expect(report.status).toBe('contradicted')
    expect(compare).toHaveBeenCalledWith(expect.objectContaining({
      claimText: 'Revenue tripled.',
      excerpt: 'Revenue rose marginally.',
      relation: 'supports',
    }), expect.any(AbortSignal))

    const failing = await verifyClaim(evidence, {
      fetchPage: () => Promise.resolve('Revenue rose marginally.'),
      compareExcerpt: { compare: () => Promise.reject(new HarnessError('model down', 'LLM_UNAVAILABLE')) },
    }, request(claim.id))
    expect(failing).toMatchObject({ recorded: false })
    expect(failing.checks[0]).toMatchObject({ outcome: 'unchecked', detail: 'the excerpt could not be compared (LLM_UNAVAILABLE)' })
  })
})

describe('retraction and cancellation races (finding 3)', () => {
  it('refuses to overwrite a retraction recorded while verification is in flight', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith(EXCERPT)])
    const gate = Promise.withResolvers<string>()
    const running = verifyClaim(evidence, { fetchPage: () => gate.promise }, request(claim.id))
    await evidence.setStatus(claim.id, 'retracted', { actor: ACTOR, note: 'withdrawn mid-flight' })
    gate.resolve(EXCERPT)

    await rejectedWith(running, 'EVIDENCE_VERIFY_RETRACTED')
    expect(evidence.getClaim(claim.id)?.status).toBe('retracted')
    expect(evidence.statusHistory(claim.id).map(entry => entry.status)).toEqual(['unverified', 'retracted'])
  })

  it('refuses to commit a verdict when cancelled while the final fetch resolves', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith(EXCERPT)])
    const controller = new AbortController()
    const gate = Promise.withResolvers<string>()
    const running = verifyClaim(evidence, { fetchPage: () => gate.promise }, request(claim.id, { signal: controller.signal }))
    controller.abort(new Error('cancelled while pending'))
    gate.resolve(EXCERPT)

    await expect(running).rejects.toThrow('cancelled while pending')
    expect(evidence.getClaim(claim.id)?.status).toBe('unverified')
    expect(evidence.statusHistory(claim.id)).toHaveLength(1)
  })
})

describe('unreadable contradicting sources (finding 4)', () => {
  it('does not mark a claim supported when a contradicting source is unreachable', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [
      urlWith(EXCERPT),
      urlWith('Corrected: 37 participants.', { locator: 'https://example.org/erratum', relation: 'contradicts' }),
    ])
    const fetchPage = (url: string) => url.endsWith('erratum')
      ? Promise.reject(new HarnessError('server error', 'HTTP_500'))
      : Promise.resolve(EXCERPT)

    const unverifiedReport = await verifyClaim(evidence, { fetchPage }, request(claim.id))
    expect(unverifiedReport).toMatchObject({ status: 'unverified', recorded: false })
    expect(evidence.getClaim(claim.id)?.status).toBe('unverified')

    await evidence.setStatus(claim.id, 'contradicted', { actor: ACTOR, note: 'confirmed earlier' })
    const stayedContradicted = await verifyClaim(evidence, { fetchPage }, request(claim.id))
    expect(stayedContradicted).toMatchObject({ status: 'contradicted', recorded: false })
    expect(evidence.getClaim(claim.id)?.status).toBe('contradicted')

    await evidence.setStatus(claim.id, 'supported', { actor: ACTOR, note: 'before erratum broke' })
    const downgraded = await verifyClaim(evidence, { fetchPage }, request(claim.id))
    expect(downgraded).toMatchObject({ previousStatus: 'supported', status: 'unverified', recorded: true })
    expect(evidence.getClaim(claim.id)?.status).toBe('unverified')
  })
})

describe('truncated retrievals (finding 5)', () => {
  it('treats truncated pages as unchecked instead of changed for both excerpt and hash-only sources', async () => {
    const { evidence } = await boot()
    const withExcerpt = await claimWith(evidence, [urlWith(EXCERPT)])
    const truncatedExcerpt = await verifyClaim(evidence, {
      fetchPage: () => Promise.resolve({ text: 'Intro prefix only.', truncated: true }),
    }, request(withExcerpt.id))
    expect(truncatedExcerpt).toMatchObject({ status: 'unverified', recorded: false })
    expect(truncatedExcerpt.checks[0]).toMatchObject({
      outcome: 'unchecked',
      detail: 'the retrieved content was truncated and could not be verified completely',
    })

    const hashOnly = await claimWith(evidence, [urlSource('full body text')])
    const truncatedHash = await verifyClaim(evidence, {
      fetchPage: () => Promise.resolve({ text: 'full', truncated: true }),
    }, request(hashOnly.id))
    expect(truncatedHash).toMatchObject({ status: 'unverified', recorded: false })
    expect(truncatedHash.checks[0]?.outcome).toBe('unchecked')
  })
})

describe('batched verification via sourceIds (finding 7)', () => {
  it('verifies a claim with more than maxSources links in batches without deadlocking', async () => {
    const { evidence } = await boot()
    const sources: CitedSource[] = Array.from({ length: 9 }, (_, index) =>
      urlWith(`The pilot had 42 participants in cohort ${index}.`, { locator: `https://example.org/p${index}` }))
    const claim = await claimWith(evidence, sources)
    const allIds = evidence.linksOf(claim.id).map(link => link.sourceId)
    expect(allIds).toHaveLength(9)

    await rejectedWith(verifyClaim(evidence, {
      fetchPage: url => Promise.resolve(`The pilot had 42 participants in cohort ${url.slice(-1)}.`),
    }, request(claim.id, { maxSources: 8 })), 'EVIDENCE_INPUT_INVALID')

    const batch1 = await verifyClaim(evidence, {
      fetchPage: url => Promise.resolve(`The pilot had 42 participants in cohort ${url.slice(-1)}.`),
    }, request(claim.id, { maxSources: 8, sourceIds: allIds.slice(0, 8) }))
    expect(batch1).toMatchObject({ status: 'supported', recorded: true })
    expect(batch1.checks).toHaveLength(8)

    const batch2 = await verifyClaim(evidence, {
      fetchPage: url => Promise.resolve(`The pilot had 42 participants in cohort ${url.slice(-1)}.`),
    }, request(claim.id, { maxSources: 8, sourceIds: allIds.slice(8) }))
    expect(batch2).toMatchObject({ status: 'supported', recorded: true })
    expect(batch2.checks).toHaveLength(1)
  })

  it('does not mark a claim supported when a sourceIds batch omits a linked contradicting source', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [
      urlWith(EXCERPT, { locator: 'https://example.org/support' }),
      urlWith('Corrected: 37 participants.', { locator: 'https://example.org/erratum', relation: 'contradicts' }),
    ])
    const links = evidence.linksOf(claim.id)
    const supportId = links.find(link => link.relation === 'supports')!.sourceId
    const contraId = links.find(link => link.relation === 'contradicts')!.sourceId

    const partial = await verifyClaim(evidence, page(EXCERPT), request(claim.id, { maxSources: 1, sourceIds: [supportId] }))
    expect(partial).toMatchObject({ status: 'unverified', recorded: false })

    const checkedContra = await verifyClaim(evidence, page('Corrected: 37 participants.'), request(claim.id, { maxSources: 1, sourceIds: [contraId] }))
    expect(checkedContra).toMatchObject({ status: 'contradicted', recorded: true })
  })

  it('refuses empty, oversized, or unlinked sourceIds', async () => {
    const { evidence } = await boot()
    const claim = await claimWith(evidence, [urlWith('a'), urlWith('b', { locator: 'https://example.org/b' })])
    const ids = evidence.linksOf(claim.id).map(link => link.sourceId)

    await rejectedWith(verifyClaim(evidence, page('a b'), request(claim.id, { maxSources: 1, sourceIds: [] })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(verifyClaim(evidence, page('a b'), request(claim.id, { maxSources: 1, sourceIds: ids })), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(verifyClaim(evidence, page('a b'), request(claim.id, { maxSources: 2, sourceIds: [SourceId('source-missing')] })), 'EVIDENCE_SOURCE_NOT_FOUND')
  })
})
