import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  type EnvironmentProvider,
} from '@moonweaveai/cantilune-experimental-environment'
import type { RemoteHelperConnection as HelperConnection } from '@moonweaveai/cantilune-remote-helper'
import { ResidentId } from '@moonweaveai/cantilune-experimental-memory'
import { SessionId } from '@moonweaveai/cantilune-session'
import { claimIdOf, hashContent, REDACTED, type RunRerunner } from '../src/index.ts'
import { completeRun } from './support/harness.ts'
import { call, pageOf, setup, teardown, textOf, valueOf, type ToolFixture } from './support/tool-harness.ts'

afterEach(teardown)

const CLAIM = 'The pilot study enrolled 42 participants.'
const EXCERPT = 'enrolled 42 participants'

interface AddValue {
  claimId: string
  kind: string
  status: string
  alreadyRecorded: boolean
  sources: { id: string; kind: string; locator: string; relation: string; linkedBy: { kind: string; id: string } }[]
}

interface VerifyValue {
  claimId: string
  action: string
  previousStatus: string
  status: string
  recorded: boolean
  checks: { kind: string; method: string; outcome: string; detail: string }[]
}

interface QueryValue {
  total: number
  claims: { id: string; kind: string; status: string; text: string; verifier?: string }[]
  detail?: {
    claim: { text: string }
    createdBy: { kind: string; id: string }
    sources: {
      id: string
      kind: string
      locator: string
      relation: string
      excerpt?: string
      page?: number
      section?: string
      figure?: string
      linkedBy: { kind: string; id: string }
    }[]
    runs: { id: string; command?: string }[]
    history: {
      index: number
      status: string
      previousStatus?: string
      verifier?: string
      by: { kind: string; id: string }
      note?: string
    }[]
  }
}

async function addClaim(fixture: ToolFixture, args: object = {}): Promise<AddValue> {
  const body = {
    text: CLAIM,
    kind: 'fact',
    confidence: 0.8,
    sources: [{ kind: 'url', locator: 'https://example.org/paper', excerpt: EXCERPT, page: 3, section: '2.1' }],
    ...args,
  }
  // JSON round trip drops the `undefined` values that a test uses to omit a default field.
  return valueOf<AddValue>(await call(fixture, 'evidence_add', JSON.parse(JSON.stringify(body))))
}

describe('evidence_add', () => {
  it('records the claim and its source, citing the tool/call event and acting as the Session', async () => {
    const fixture = await setup()
    const value = await addClaim(fixture)

    expect(value).toMatchObject({ claimId: claimIdOf('fact', CLAIM), kind: 'fact', status: 'unverified', alreadyRecorded: false })
    expect(value.sources).toEqual([expect.objectContaining({
      kind: 'url',
      locator: 'https://example.org/paper',
      relation: 'supports',
      linkedBy: { kind: 'session', id: 'evidence-session' },
    })])
    const claim = fixture.ctx.evidence.getClaim(claimIdOf('fact', CLAIM))
    const seq = fixture.agent.session.snapshotEvents().find(event => event.type === 'tool/call')?.seq
    expect(claim).toMatchObject({ session: 'evidence-session', seq, createdBy: { kind: 'session', id: 'evidence-session' } })
    const source = fixture.ctx.evidence.getSource(value.sources[0]!.id as never)
    expect(source).toMatchObject({ contentHash: hashContent(EXCERPT), page: 3, section: '2.1', excerpt: EXCERPT })
  })

  it('acts as the owning resident when the Session belongs to one', async () => {
    const fixture = await setup()
    fixture.resident?.owners.set(SessionId('evidence-session'), ResidentId('researcher-1'))
    const value = await addClaim(fixture)
    expect(value.sources[0]?.linkedBy).toEqual({ kind: 'resident', id: 'researcher-1' })
    expect(fixture.ctx.evidence.getClaim(claimIdOf('fact', CLAIM))?.createdBy).toEqual({ kind: 'resident', id: 'researcher-1' })
  })

  it('acts as the Session when no resident link is mounted', async () => {
    const fixture = await setup({ residentLink: false })
    expect((await addClaim(fixture)).sources[0]?.linkedBy.kind).toBe('session')
  })

  it('reports an existing claim and adds only the new link', async () => {
    const fixture = await setup()
    await addClaim(fixture)
    const again = await addClaim(fixture, { sources: [{ kind: 'url', locator: 'https://example.org/second', excerpt: 'enrolled 42', relation: 'supports' }] })
    expect(again.alreadyRecorded).toBe(true)
    expect(fixture.ctx.evidence.linksOf(again.claimId as never)).toHaveLength(2)
  })

  it('records a claim without sources', async () => {
    const fixture = await setup()
    expect(await addClaim(fixture, { text: 'Hypothesis.', kind: 'hypothesis', sources: undefined })).toMatchObject({ sources: [], status: 'unverified' })
  })

  it('hashes a given content hash instead of the excerpt and keeps contradicting relations', async () => {
    const fixture = await setup()
    const contentHash = hashContent('whole page')
    const value = await addClaim(fixture, { sources: [{ kind: 'url', locator: 'https://example.org/paper', contentHash, relation: 'contradicts' }] })
    expect(value.sources[0]?.relation).toBe('contradicts')
    expect(fixture.ctx.evidence.getSource(value.sources[0]!.id as never)?.contentHash).toBe(contentHash)
  })

  it('records an experiment run from its tuple and backs a result claim', async () => {
    const fixture = await setup()
    const run = completeRun({ command: 'API_KEY=hunter2 python train.py' })
    const value = await addClaim(fixture, { text: 'Accuracy is 90.8.', kind: 'result', sources: [{ kind: 'experiment-run', run }] })

    expect(value.sources[0]).toMatchObject({ kind: 'experiment-run', locator: 'run-1' })
    expect(fixture.ctx.evidence.getRun('run-1' as never)?.command).toBe(`API_KEY=${REDACTED} python train.py`)
    expect(fixture.ctx.evidence.getSource(value.sources[0]!.id as never)?.contentHash).toBe(run.metricsHash)
  })

  it('tells the model which run to extend when a result claim lacks tuple fields, and accepts the follow-up', async () => {
    const fixture = await setup()
    const { commit, metricsHash, ...partial } = completeRun()
    const refused = await call(fixture, 'evidence_add', { text: 'Loss is 0.1.', kind: 'result', confidence: 0.9, sources: [{ kind: 'experiment-run', run: partial }] })
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toMatch(/commit, metricsHash/)
    expect(textOf(refused)).toContain('Run run-1 is recorded')

    const value = await addClaim(fixture, { text: 'Loss is 0.1.', kind: 'result', sources: [{ kind: 'experiment-run', locator: 'run-1', run: { commit, metricsHash } }] })
    expect(value.sources[0]?.locator).toBe('run-1')
    expect(fixture.ctx.evidence.getClaim(value.claimId as never)?.kind).toBe('result')
  })

  it('keeps an explicit content hash on a run source', async () => {
    const fixture = await setup()
    const contentHash = hashContent('metrics file')
    const value = await addClaim(fixture, { text: 'Hash kept.', kind: 'hypothesis', sources: [{ kind: 'experiment-run', run: completeRun(), contentHash }] })
    expect(fixture.ctx.evidence.getSource(value.sources[0]!.id as never)?.contentHash).toBe(contentHash)
  })

  it('cites an existing run by id and hashes the run id when the run has no metrics yet', async () => {
    const fixture = await setup()
    await fixture.ctx.evidence.recordRun({ command: 'make eval' })
    const value = await addClaim(fixture, { text: 'Hypothesis from a run.', kind: 'hypothesis', sources: [{ kind: 'experiment-run', locator: 'run-1' }] })
    expect(fixture.ctx.evidence.getSource(value.sources[0]!.id as never)?.contentHash).toBe(hashContent('run-1'))
  })

  it.each([
    ['too many sources', { sources: Array.from({ length: 3 }, (_, index) => ({ kind: 'url', locator: `https://example.org/${index}`, excerpt: 'x' })) }, 'cite at most 2 sources'],
    ['a source without a locator', { sources: [{ kind: 'url', excerpt: 'x' }] }, 'url source needs a locator'],
    ['a source without an excerpt or hash', { sources: [{ kind: 'url', locator: 'https://example.org/p' }] }, 'excerpt or a contentHash'],
    ['a malformed content hash', { sources: [{ kind: 'url', locator: 'https://example.org/p', contentHash: 'ABC' }] }, 'contentHash must be 64 lowercase hexadecimal digits'],
    ['a malformed run hash', { sources: [{ kind: 'experiment-run', run: { metricsHash: 'nope' } }] }, 'run.metricsHash must be 64'],
    ['a run source without a locator or run', { sources: [{ kind: 'experiment-run' }] }, 'needs a locator or a run'],
    ['an unknown run', { sources: [{ kind: 'experiment-run', locator: 'run-404' }] }, 'must name a recorded run'],
    ['a claim of the wrong kind of confidence', { confidence: 3 }, 'confidence must be within'],
  ])('refuses %s', async (_label, args, message) => {
    const fixture = await setup({ config: { maxToolSources: 2 } })
    const result = await call(fixture, 'evidence_add', { text: CLAIM, kind: 'fact', confidence: 0.5, ...args })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain(message)
  })

  it('accepts every optional run field', async () => {
    const fixture = await setup()
    const value = await addClaim(fixture, { text: 'Full tuple.', kind: 'hypothesis', sources: [{ kind: 'experiment-run', run: completeRun() }] })
    expect(fixture.ctx.evidence.getRun(value.sources[0]!.locator as never)).toMatchObject({ patchHash: hashContent('patch'), seed: '1234', startedAt: 1_700_000_000_000 })
  })

  it('fails without a calling Agent or a logged tool/call event', async () => {
    const fixture = await setup()
    const args = { text: CLAIM, kind: 'fact', confidence: 0.5 }
    expect(textOf(await call(fixture, 'evidence_add', args, { agent: null }))).toContain('need a calling Agent')
    expect(textOf(await call(fixture, 'evidence_add', args, { logCall: false }))).toContain('no source event')
    expect(fixture.ctx.evidence.listClaims()).toEqual([])
  })
})

describe('evidence_link', () => {
  it('links a stored source and records who linked it', async () => {
    const fixture = await setup()
    const added = await addClaim(fixture, { sources: undefined })
    const source = await fixture.ctx.evidence.addSource({ kind: 'url', locator: 'https://example.org/other', contentHash: hashContent('o'), excerpt: 'o' })
    const linked = valueOf<{ claimId: string; sourceId: string; relation: string; linkedBy: { kind: string } }>(
      await call(fixture, 'evidence_link', { claimId: added.claimId, sourceId: source.id, relation: 'contradicts' }),
    )
    expect(linked).toMatchObject({ claimId: added.claimId, sourceId: source.id, relation: 'contradicts', linkedBy: { kind: 'session' } })
  })

  it('records a new source and links it as support by default', async () => {
    const fixture = await setup()
    const added = await addClaim(fixture, { sources: undefined })
    const linked = valueOf<{ sourceId: string; relation: string }>(await call(fixture, 'evidence_link', {
      claimId: added.claimId,
      source: { kind: 'file', locator: 'notes.txt', excerpt: EXCERPT },
    }))
    expect(linked.relation).toBe('supports')
    expect(fixture.ctx.evidence.getSource(linked.sourceId as never)).toMatchObject({ kind: 'file', locator: 'notes.txt' })
  })

  it.each([
    ['both a source id and a source', { sourceId: 'source-x', source: { kind: 'file', locator: 'a', excerpt: 'a' } }, 'exactly one of sourceId and source'],
    ['neither', {}, 'exactly one of sourceId and source'],
    ['an unknown claim', { claimId: 'claim-x', sourceId: 'source-x' }, 'claim does not exist'],
    ['an unknown source', { sourceId: 'source-x' }, 'source does not exist'],
  ])('refuses %s', async (_label, args, message) => {
    const fixture = await setup()
    const added = await addClaim(fixture, { sources: undefined })
    const result = await call(fixture, 'evidence_link', { claimId: added.claimId, ...args })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain(message)
  })

  it('needs a calling Agent', async () => {
    const fixture = await setup()
    expect(textOf(await call(fixture, 'evidence_link', { claimId: 'claim-x', sourceId: 'source-x' }, { agent: null }))).toContain('need a calling Agent')
  })
})

describe('evidence_verify', () => {
  async function verified(fixture: ToolFixture, args: object = {}): Promise<VerifyValue> {
    const added = await addClaim(fixture)
    return valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId, ...args }))
  }

  it('re-fetches a URL and marks the claim supported while the excerpt is present', async () => {
    const fixture = await setup()
    fixture.pages.set('https://example.org/paper', pageOf(`Methods. The pilot study ${EXCERPT}. Results.`))
    const value = await verified(fixture)

    expect(value).toMatchObject({ action: 'verify', previousStatus: 'unverified', status: 'supported', recorded: true })
    expect(value.checks).toEqual([expect.objectContaining({ kind: 'url', method: 'refetch', outcome: 'confirmed' })])
    expect(fixture.fetched).toEqual(['https://example.org/paper'])
    const history = fixture.ctx.evidence.statusHistory(claimIdOf('fact', CLAIM))
    expect(history[1]).toMatchObject({ status: 'supported', verifier: 'evidence_verify:refetch', changedBy: { kind: 'session' } })
  })

  it('renders fetched HTML to text before comparing', async () => {
    const fixture = await setup()
    const html = '<html><body><h1>Pilot</h1><p>The pilot study\n   enrolled 42 participants.</p><script>ignored()</script></body></html>'
    fixture.pages.set('https://example.org/paper', pageOf(html, { body: { kind: 'html', content: html } }))
    expect((await verified(fixture)).status).toBe('supported')
  })

  it('marks the claim unverified when the excerpt changed and contradicted when a contradicting source holds', async () => {
    const fixture = await setup()
    fixture.pages.set('https://example.org/paper', pageOf('The pilot study enrolled 37 participants.'))
    const changed = await verified(fixture)
    expect(changed.status).toBe('unverified')

    fixture.pages.set('https://example.org/erratum', pageOf('Erratum: 37 participants were enrolled.'))
    await call(fixture, 'evidence_link', {
      claimId: changed.claimId,
      source: { kind: 'url', locator: 'https://example.org/erratum', excerpt: '37 participants were enrolled' },
      relation: 'contradicts',
    })
    const contradicted = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: changed.claimId }))
    expect(contradicted).toMatchObject({ status: 'contradicted', previousStatus: 'unverified' })
    expect(fixture.ctx.evidence.getClaim(changed.claimId as never)?.text).toBe(CLAIM)
  })

  it('reads a workspace file and notices when it changes', async () => {
    const fixture = await setup()
    await writeFile(join(fixture.root, 'report.txt'), `Header\n${EXCERPT}\n`)
    const added = await addClaim(fixture, { sources: [{ kind: 'file', locator: 'report.txt', excerpt: EXCERPT }] })
    const first = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId }))
    expect(first).toMatchObject({ status: 'supported', checks: [expect.objectContaining({ kind: 'file', method: 'refetch', outcome: 'confirmed' })] })

    await writeFile(join(fixture.root, 'report.txt'), 'Header\nenrolled 37 participants\n')
    expect(valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId })).status).toBe('unverified')
  })

  it('reports an unreadable file or page by code without changing the status', async () => {
    const fixture = await setup({ config: { maxVerifyBytes: 4 } })
    await writeFile(join(fixture.root, 'big.txt'), 'much longer than four bytes')
    const file = await addClaim(fixture, { text: 'File claim.', sources: [{ kind: 'file', locator: 'big.txt', excerpt: 'much' }] })
    const tooLarge = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: file.claimId }))
    expect(tooLarge).toMatchObject({ recorded: false, status: 'unverified' })
    expect(tooLarge.checks[0]?.detail).toMatch(/FS_TOO_LARGE/)

    const missing = await addClaim(fixture, { text: 'Missing file.', sources: [{ kind: 'file', locator: 'absent.txt', excerpt: 'x' }] })
    expect(valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: missing.claimId })).checks[0]?.detail).toMatch(/FS_NOT_FOUND/)

    fixture.pages.set('https://example.org/paper', pageOf('gone', { statusCode: 404 }))
    const gone = await addClaim(fixture, { text: 'Gone page.' })
    expect(valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: gone.claimId })).checks[0]?.detail).toContain('HTTP_404')
  })

  it('verifies a file source when no working directory service is mounted', async () => {
    const fixture = await setup({ workingDirectory: false })
    await writeFile(join(fixture.root, 'report.txt'), EXCERPT)
    const added = await addClaim(fixture, { sources: [{ kind: 'file', locator: 'report.txt', excerpt: EXCERPT }] })
    expect(valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId })).status).toBe('supported')
  })

  it('fails loudly when a needed service is not mounted and records nothing', async () => {
    const fixture = await setup({ web: false })
    const added = await addClaim(fixture)
    const result = await call(fixture, 'evidence_verify', { claimId: added.claimId })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('`web` service is not mounted')
    expect(fixture.ctx.evidence.statusHistory(added.claimId as never)).toHaveLength(1)

    const noFs = await setup({ fs: false })
    const file = await addClaim(noFs, { sources: [{ kind: 'file', locator: 'a.txt', excerpt: 'a' }] })
    expect(textOf(await call(noFs, 'evidence_verify', { claimId: file.claimId }))).toContain('`fs` service is not mounted')
  })

  it('reruns an experiment run through the mounted rerunner and compares metrics hashes', async () => {
    const fixture = await setup()
    const run = completeRun()
    const added = await addClaim(fixture, { text: 'Accuracy is 90.8.', kind: 'result', sources: [{ kind: 'experiment-run', run }] })
    const missing = await call(fixture, 'evidence_verify', { claimId: added.claimId })
    expect(textOf(missing)).toContain('`evidenceRerunner` service is not mounted')

    const rerun = vi.fn((_run, _signal: AbortSignal) => Promise.resolve({ metricsHash: run.metricsHash! }))
    const rerunner: RunRerunner = { rerun }
    fixture.ctx.provide('evidenceRerunner', rerunner)
    expect(valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId }))).toMatchObject({ status: 'supported' })
    expect(rerun).toHaveBeenCalledOnce()

    rerun.mockResolvedValueOnce({ metricsHash: hashContent('different') })
    expect(valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId })).status).toBe('contradicted')
    expect(fixture.ctx.evidence.statusHistory(added.claimId as never).map(change => change.status)).toEqual(['unverified', 'supported', 'contradicted'])
  })

  it('retracts a claim as a status change with the reason, never a deletion', async () => {
    const fixture = await setup()
    fixture.pages.set('https://example.org/paper', pageOf(EXCERPT))
    const verifiedValue = await verified(fixture)
    const retracted = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: verifiedValue.claimId, retract: true, reason: 'Superseded by the corrected table.' }))

    expect(retracted).toMatchObject({ action: 'retract', previousStatus: 'supported', status: 'retracted', recorded: true, checks: [] })
    const claim = fixture.ctx.evidence.getClaim(verifiedValue.claimId as never)
    expect(claim).toMatchObject({ status: 'retracted', text: CLAIM })
    expect(fixture.ctx.evidence.linksOf(claim!.id)).toHaveLength(1)
    const history = fixture.ctx.evidence.statusHistory(claim!.id)
    expect(history.map(change => change.status)).toEqual(['unverified', 'supported', 'retracted'])
    expect(history[1]?.verifier).toBe('evidence_verify:refetch')
    expect(history[2]).toMatchObject({ note: 'Superseded by the corrected table.', changedBy: { kind: 'session' } })

    const again = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: claim!.id, retract: true, reason: 'Again.' }))
    expect(again).toMatchObject({ recorded: false, status: 'retracted' })
    expect(fixture.ctx.evidence.statusHistory(claim!.id)).toHaveLength(3)

    const refused = await call(fixture, 'evidence_verify', { claimId: claim!.id })
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toContain('retracted')
  })

  it.each([
    ['without a reason', { retract: true }, 'retract needs a reason'],
    ['with a blank reason', { retract: true, reason: '  ' }, 'retract needs a reason'],
    ['of an unknown claim', { claimId: 'claim-x', retract: true, reason: 'why' }, 'claim does not exist'],
    ['of an unknown claim without retract', { claimId: 'claim-x' }, 'claim does not exist'],
  ])('refuses a verification %s', async (_label, args, message) => {
    const fixture = await setup()
    const added = await addClaim(fixture)
    const result = await call(fixture, 'evidence_verify', { claimId: added.claimId, ...args })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain(message)
  })

  it('needs a calling Agent and bounds the sources it checks, while allowing sourceIds batches (finding 7)', async () => {
    const fixture = await setup({ config: { maxToolSources: 1 } })
    expect(textOf(await call(fixture, 'evidence_verify', { claimId: 'claim-x' }, { agent: null }))).toContain('need a calling Agent')
    const added = await addClaim(fixture)
    const linked = valueOf<{ sourceId: string }>(await call(fixture, 'evidence_link', {
      claimId: added.claimId,
      source: { kind: 'url', locator: 'https://example.org/b', excerpt: 'enrolled 42 participants' },
    }))
    expect(textOf(await call(fixture, 'evidence_verify', { claimId: added.claimId }))).toContain('checks at most 1')

    fixture.pages.set('https://example.org/paper', pageOf(`The pilot study ${EXCERPT}.`))
    fixture.pages.set('https://example.org/b', pageOf(`Second report: ${EXCERPT}.`))
    const firstBatch = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', {
      claimId: added.claimId,
      sourceIds: [added.sources[0]!.id],
    }))
    expect(firstBatch).toMatchObject({ status: 'supported', recorded: true })
    expect(firstBatch.checks).toHaveLength(1)

    const secondBatch = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', {
      claimId: added.claimId,
      sourceIds: [linked.sourceId],
    }))
    expect(secondBatch).toMatchObject({ status: 'supported', recorded: true })
    expect(secondBatch.checks).toHaveLength(1)

    const badRetract = await call(fixture, 'evidence_verify', {
      claimId: added.claimId,
      retract: true,
      reason: 'invalid combo',
      sourceIds: [linked.sourceId],
    })
    expect(badRetract.isError).toBe(true)
    expect(textOf(badRetract)).toContain('sourceIds cannot be used with retract')
  })

  it('refuses to mark a claim supported when a fetched page is truncated by provider or renderer (finding 5)', async () => {
    const fixture = await setup({ config: { maxVerifyChars: 24 } })
    const added = await addClaim(fixture)
    fixture.pages.set('https://example.org/paper', pageOf('short prefix', { truncated: true }))
    const providerTruncated = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId }))
    expect(providerTruncated).toMatchObject({ status: 'unverified', recorded: false })
    expect(providerTruncated.checks[0]).toMatchObject({ outcome: 'unchecked' })
    expect(providerTruncated.checks[0]?.detail).toContain('truncated')

    fixture.pages.set('https://example.org/paper', pageOf(`${'x'.repeat(40)} ${EXCERPT}`, { truncated: false }))
    const rendererTruncated = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId }))
    expect(rendererTruncated).toMatchObject({ status: 'unverified', recorded: false })
    expect(rendererTruncated.checks[0]).toMatchObject({ outcome: 'unchecked' })
    expect(rendererTruncated.checks[0]?.detail).toContain('truncated')
  })

  it('marks a claim contradicted when a supporting passage says the opposite and supports ctx.evidenceComparator (finding 1)', async () => {
    const fixture = await setup()
    const added = await addClaim(fixture, {
      text: 'Q3 revenue rose.',
      sources: [{ kind: 'url', locator: 'https://example.org/q3', excerpt: 'Q3 revenue fell.' }],
    })
    fixture.pages.set('https://example.org/q3', pageOf('Summary: Q3 revenue fell.'))
    const result = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId }))
    expect(result).toMatchObject({ status: 'contradicted', recorded: true })
    expect(result.checks[0]).toMatchObject({ outcome: 'contradicted' })

    fixture.ctx.provide('evidenceComparator', { compare: () => Promise.resolve('supports') })
    const overridden = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId }))
    expect(overridden).toMatchObject({ status: 'supported', recorded: true })
  })

  it('wires a production branch-environment rerunner automatically when ctx.environments is mounted (finding 2)', async () => {
    const fixture = await setup()
    await fixture.ctx.plugin(createEnvironmentPlugin({ clock: fixture.clock }), EnvironmentConfig({ providers: ['mock-branch'] }))
    const metricsBytes = Buffer.from('{"acc":90.8}\n')
    const removed: { instanceId: string; keepVolumes: boolean }[] = []
    const helper: HelperConnection = {
      ready: Promise.resolve({
        protocol: 2,
        hash: hashContent('helper'),
        kind: 'node-script',
        platform: 'linux',
        nodeVersion: 'v22.19.0',
        executable: '/usr/bin/node',
        root: '/',
        workspace: '/workspace',
      }),
      ptcLaunch: { kind: 'embedded', executable: '/usr/bin/node' },
      connectStream: () => Promise.reject(new Error('unused')),
      dispose: () => Promise.resolve(),
      request: <T>(method: string, params: unknown, schema: { parse(value: unknown): T }): Promise<T> => {
        if (method === 'process.prepare') return Promise.resolve(schema.parse({ id: 'proc-tool-1' }))
        if (method === 'process.start') return Promise.resolve(schema.parse({}))
        if (method === 'process.done') return Promise.resolve(schema.parse({ outcome: { exitCode: 0, signal: null } }))
        if (method === 'fs.resolve') {
          const { path } = params as { path: string }
          return Promise.resolve(schema.parse({ targetKey: `/workspace/${path}`, displayPath: path }))
        }
        if (method === 'fs.readBytes') return Promise.resolve(schema.parse(metricsBytes.toString('base64')))
        return Promise.reject(new Error(`unexpected ${method}`))
      },
    }
    const provider: EnvironmentProvider = {
      kind: 'mock-branch',
      isolation: 'container',
      probe: () => Promise.resolve({ available: true, isolation: 'container' }),
      create: () => Promise.resolve({ instanceId: 'branch-1' }),
      start: () => Promise.resolve(),
      stop: () => Promise.resolve(),
      remove: (instanceId, keepVolumes) => {
        removed.push({ instanceId, keepVolumes })
        return Promise.resolve()
      },
      connect: () => Promise.resolve({ kind: 'remote-helper', transport: 'exec-stdio', connection: helper, close: () => Promise.resolve() }),
      stats: () => Promise.resolve({ cpuSeconds: 0, memoryMiB: 16, running: true }),
    }
    fixture.ctx.environments.registerProvider(provider)

    const run = completeRun({ metricsHash: hashContent(metricsBytes) })
    const added = await addClaim(fixture, { text: 'Accuracy is 90.8.', kind: 'result', sources: [{ kind: 'experiment-run', run }] })
    const verifiedResult = valueOf<VerifyValue>(await call(fixture, 'evidence_verify', { claimId: added.claimId }))
    expect(verifiedResult).toMatchObject({ status: 'supported', recorded: true })
    expect(verifiedResult.checks[0]).toMatchObject({ method: 'rerun', outcome: 'confirmed' })
    expect(removed).toEqual([{ instanceId: 'branch-1', keepVolumes: false }])
  })
})

describe('evidence_query', () => {
  it('lists claims in creation order with shortened text and filters them', async () => {
    const fixture = await setup({ config: { queryTextChars: 10 } })
    const first = await addClaim(fixture)
    await fixture.clock.advance(1000)
    await addClaim(fixture, { text: 'Second finding: it works.', kind: 'number', sources: undefined })
    await fixture.ctx.evidence.setStatus(first.claimId as never, 'supported', { actor: { kind: 'system', id: 'v' as never }, verifier: 'check' })

    const all = valueOf<QueryValue>(await call(fixture, 'evidence_query', {}))
    expect(all.total).toBe(2)
    expect(all.claims.map(claim => claim.text)).toEqual(['The pilot…', 'Second fi…'])
    expect(all.claims[0]).toMatchObject({ status: 'supported', verifier: 'check' })
    expect(all.detail).toBeUndefined()

    expect(valueOf<QueryValue>(await call(fixture, 'evidence_query', { text: 'WORKS' })).claims).toHaveLength(1)
    expect(valueOf<QueryValue>(await call(fixture, 'evidence_query', { kind: 'number' })).claims).toHaveLength(1)
    expect(valueOf<QueryValue>(await call(fixture, 'evidence_query', { status: 'supported' })).claims).toHaveLength(1)
    expect(valueOf<QueryValue>(await call(fixture, 'evidence_query', { mine: true })).total).toBe(2)
    expect(valueOf<QueryValue>(await call(fixture, 'evidence_query', { limit: 1 }))).toMatchObject({ total: 2, claims: [expect.anything()] })
  })

  it('limits mine to the calling Session and applies the configured default limit', async () => {
    const fixture = await setup({ config: { defaultQueryLimit: 1, maxQueryLimit: 3 } })
    await addClaim(fixture)
    await fixture.ctx.evidence.addClaim({
      text: 'Elsewhere.', kind: 'fact', confidence: 0.5, createdBy: { kind: 'human', id: 'o' as never }, session: SessionId('other-session'), seq: 1,
    })
    expect(valueOf<QueryValue>(await call(fixture, 'evidence_query', { mine: true })).total).toBe(1)
    expect(valueOf<QueryValue>(await call(fixture, 'evidence_query', {})).claims).toHaveLength(1)
    expect(valueOf<QueryValue>(await call(fixture, 'evidence_query', { limit: 3 })).claims).toHaveLength(2)
    expect(textOf(await call(fixture, 'evidence_query', { limit: 4 }))).toContain('limit must be from 1 to 3')
    expect(textOf(await call(fixture, 'evidence_query', { limit: 0 }))).toContain('limit must be from 1 to 3')
    expect(textOf(await call(fixture, 'evidence_query', { mine: true }, { agent: null }))).toContain('need a calling Agent')
  })

  it('returns one claim with its sources, locators, linkers, runs, and status history', async () => {
    const fixture = await setup()
    const run = completeRun({ command: 'TOKEN=abc python train.py' })
    const added = await addClaim(fixture, {
      text: 'Accuracy is 90.8.',
      kind: 'result',
      sources: [
        { kind: 'experiment-run', run },
        { kind: 'url', locator: 'https://example.org/paper', excerpt: 'Table 2 reports 90.8', page: 4, section: '3', figure: 'Table 2' },
      ],
    })
    fixture.pages.set('https://example.org/paper', pageOf('Table 2 reports 90.8'))
    await fixture.ctx.evidence.setStatus(added.claimId as never, 'supported', { actor: { kind: 'human', id: 'reviewer' as never }, verifier: 'manual', note: 'checked by hand' })

    const detail = valueOf<QueryValue>(await call(fixture, 'evidence_query', { claimId: added.claimId })).detail!
    expect(detail.claim.text).toBe('Accuracy is 90.8.')
    expect(detail.createdBy).toEqual({ kind: 'session', id: 'evidence-session' })
    expect(detail.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'url', locator: 'https://example.org/paper', page: 4, section: '3', figure: 'Table 2', excerpt: 'Table 2 reports 90.8', linkedBy: { kind: 'session', id: 'evidence-session' } }),
      expect.objectContaining({ kind: 'experiment-run', locator: 'run-1' }),
    ]))
    expect(detail.runs).toEqual([expect.objectContaining({ id: 'run-1', command: `TOKEN=${REDACTED} python train.py` })])
    expect(detail.history).toEqual([
      expect.objectContaining({ index: 0, status: 'unverified', by: { kind: 'session', id: 'evidence-session' } }),
      expect.objectContaining({ index: 1, status: 'supported', previousStatus: 'unverified', verifier: 'manual', note: 'checked by hand', by: { kind: 'human', id: 'reviewer' } }),
    ])
    expect(JSON.stringify(detail)).not.toContain('abc python')
  })

  it('shows only the run fields that are recorded', async () => {
    const fixture = await setup()
    const added = await addClaim(fixture, { text: 'Partial run.', kind: 'hypothesis', sources: [{ kind: 'experiment-run', run: { seed: '3' } }] })
    const [run] = valueOf<QueryValue>(await call(fixture, 'evidence_query', { claimId: added.claimId })).detail!.runs
    expect(run).toEqual({ id: 'run-1', seed: '3' })
  })

  it('shows a recorded run command', async () => {
    const fixture = await setup()
    const added = await addClaim(fixture, { text: 'Command run.', kind: 'hypothesis', sources: [{ kind: 'experiment-run', run: { command: 'make eval' } }] })
    const [run] = valueOf<QueryValue>(await call(fixture, 'evidence_query', { claimId: added.claimId })).detail!.runs
    expect(run).toEqual({ id: 'run-1', command: 'make eval' })
  })

  it('fails for an unknown claim id', async () => {
    const fixture = await setup()
    expect(textOf(await call(fixture, 'evidence_query', { claimId: 'claim-x' }))).toContain('claim does not exist')
  })
})

describe('registration', () => {
  it('lets queries overlap with other calls and nothing else', async () => {
    const fixture = await setup()
    expect(fixture.ctx.tools.get('evidence_query')?.isConcurrencySafe?.({})).toBe(true)
    expect(fixture.ctx.tools.get('evidence_add')).not.toHaveProperty('isConcurrencySafe')
  })

  it('registers four tools with write effects except the query', async () => {
    const fixture = await setup()
    const names = ['evidence_add', 'evidence_link', 'evidence_verify', 'evidence_query']
    const registered = fixture.ctx.tools.schemas().map(schema => schema.name)
    expect(registered).toEqual(expect.arrayContaining(names))
    const effects = names.map(name => fixture.ctx.tools.attestedEffect(fixture.ctx.tools.get(name)!)?.effect)
    expect(effects).toEqual(['write', 'write', 'write', 'read'])
  })
})
