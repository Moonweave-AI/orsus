import { afterEach, describe, expect, it } from 'vitest'
import { MemoryStorageMedia } from '@moonweaveai/cantilune-agent-loop-testkit'
import { EvidenceActorId, REDACTED, redactCommand, sensitiveNameMatcher, type EvidenceActor } from '../src/index.ts'
import { ACTOR, bootEvidence, claimInput, completeRun, rejectedWith, urlSource, type BootedEvidence } from './support/harness.ts'

let booted: BootedEvidence | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

const REVIEWER: EvidenceActor = { kind: 'human', id: EvidenceActorId('reviewer') }
const OTHER: EvidenceActor = { kind: 'resident', id: EvidenceActorId('other-resident') }

describe('status history', () => {
  it('records the initial status and every later change with its verifier, actor, and time', async () => {
    booted = await bootEvidence()
    const { evidence, clock } = booted
    const claim = await evidence.addClaim(claimInput('Tracked.', { status: 'supported', verifier: 'creator-check', confidence: 0.7 }))
    await clock.advance(1000)
    await evidence.setStatus(claim.id, 'contradicted', { actor: ACTOR, verifier: 'rerun', confidence: 0.2, note: 'metrics differ' })
    await clock.advance(1000)
    const retracted = await evidence.setStatus(claim.id, 'retracted', { actor: REVIEWER, note: 'superseded' })

    const history = evidence.statusHistory(claim.id)
    expect(history.map(({ index, status, previousStatus, verifier }) => ({ index, status, previousStatus, verifier }))).toEqual([
      { index: 0, status: 'supported', previousStatus: undefined, verifier: 'creator-check' },
      { index: 1, status: 'contradicted', previousStatus: 'supported', verifier: 'rerun' },
      { index: 2, status: 'retracted', previousStatus: 'contradicted', verifier: undefined },
    ])
    expect(history.map(change => change.changedBy)).toEqual([claim.createdBy, ACTOR, REVIEWER])
    expect(history.map(change => change.note)).toEqual([undefined, 'metrics differ', 'superseded'])
    expect(history.map(change => change.confidence)).toEqual([0.7, 0.2, 0.2])
    expect(history[2]!.changedAt - history[0]!.changedAt).toBe(2000)
    expect(retracted.verifier).toBeUndefined()
  })

  it('keeps every earlier verifier after later status changes', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const claim = await evidence.addClaim(claimInput('Verified twice.'))
    await evidence.setStatus(claim.id, 'supported', { actor: ACTOR, verifier: 'first-verifier' })
    await evidence.setStatus(claim.id, 'retracted', { actor: ACTOR })

    expect(evidence.getClaim(claim.id)?.verifier).toBeUndefined()
    expect(evidence.statusHistory(claim.id).flatMap(change => change.verifier ?? [])).toEqual(['first-verifier'])
  })

  it('does not append a history entry when the claim already exists', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const claim = await evidence.addClaim(claimInput('Once.'))
    await evidence.addClaim(claimInput('Once.', { status: 'supported' }))
    expect(evidence.statusHistory(claim.id)).toHaveLength(1)
  })

  it('returns an empty history for an unknown claim and refuses a blank actor or note', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const claim = await evidence.addClaim(claimInput('Validated.'))
    expect(evidence.statusHistory(claim.id.replace('claim', 'other') as typeof claim.id)).toEqual([])
    await rejectedWith(evidence.setStatus(claim.id, 'supported', { actor: { kind: 'system', id: EvidenceActorId(' ') } }), 'EVIDENCE_INPUT_INVALID')
    await rejectedWith(evidence.setStatus(claim.id, 'supported', { actor: ACTOR, note: ' ' }), 'EVIDENCE_INPUT_INVALID')
    expect(evidence.statusHistory(claim.id)).toHaveLength(1)
  })

  it('persists history across a restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await bootEvidence({ media })
    const claim = await first.evidence.addClaim(claimInput('Durable history.'))
    await first.evidence.setStatus(claim.id, 'supported', { actor: ACTOR, verifier: 'v' })
    await first.dispose()

    booted = await bootEvidence({ media })
    expect(booted.evidence.statusHistory(claim.id)).toHaveLength(2)
    expect(booted.evidence.statusHistory(claim.id)[1]).toMatchObject({ status: 'supported', verifier: 'v', changedBy: ACTOR })
  })

  it('refuses a status change after the service is closed', async () => {
    const closing = await bootEvidence()
    const claim = await closing.evidence.addClaim(claimInput('Closed.'))
    const { evidence } = closing
    await closing.dispose()
    await rejectedWith(evidence.setStatus(claim.id, 'supported', { actor: ACTOR }), 'EVIDENCE_CLOSED')
    expect(() => evidence.statusHistory(claim.id)).toThrow(expect.objectContaining({ code: 'EVIDENCE_CLOSED' }))
  })
})

describe('link actors', () => {
  it('records the creator on links made with the claim', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const source = await evidence.addSource(urlSource('s'))
    const claim = await evidence.addClaim(claimInput('Linked at creation.', { sources: [{ sourceId: source.id }] }))
    expect(evidence.linksOf(claim.id)[0]?.linkedBy).toEqual(claim.createdBy)
  })

  it('records who linked a later source and keeps the first recorder of a repeated link', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const source = await evidence.addSource(urlSource('s'))
    const claim = await evidence.addClaim(claimInput('Linked later.'))
    const first = await evidence.linkSource({ claimId: claim.id, sourceId: source.id, actor: REVIEWER })
    const repeated = await evidence.linkSource({ claimId: claim.id, sourceId: source.id, actor: OTHER })
    const contradicting = await evidence.linkSource({ claimId: claim.id, sourceId: source.id, relation: 'contradicts', actor: OTHER })

    expect(first.linkedBy).toEqual(REVIEWER)
    expect(repeated.linkedBy).toEqual(REVIEWER)
    expect(contradicting.linkedBy).toEqual(OTHER)
  })

  it('records the second writer of an existing claim on the links it adds', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const source = await evidence.addSource(urlSource('s'))
    const second = await evidence.addSource(urlSource('other', { locator: 'https://example.org/other' }))
    const claim = await evidence.addClaim(claimInput('Shared claim.', { sources: [{ sourceId: source.id }] }))
    await evidence.addClaim(claimInput('Shared claim.', { createdBy: OTHER, sources: [{ sourceId: second.id }] }))

    expect(evidence.linksOf(claim.id).map(link => link.linkedBy)).toEqual([claim.createdBy, OTHER])
  })

  it('refuses a blank link actor', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const source = await evidence.addSource(urlSource('s'))
    const claim = await evidence.addClaim(claimInput('Blank linker.'))
    await rejectedWith(
      evidence.linkSource({ claimId: claim.id, sourceId: source.id, actor: { kind: 'human', id: EvidenceActorId('') } }),
      'EVIDENCE_INPUT_INVALID',
    )
  })
})

describe('branded actor ids', () => {
  it('brands ids at compile time', () => {
    // @ts-expect-error a bare string is not an EvidenceActorId
    const bare: EvidenceActor = { kind: 'human', id: 'plain-string' }
    expect(bare.kind).toBe('human')
    expect(EvidenceActorId('resident-1')).toBe('resident-1')
  })
})

describe('run command redaction', () => {
  const matcher = sensitiveNameMatcher(['token', 'api_key', 'password', 'x-amz-signature', 'key'])

  it.each([
    ['OPENAI_API_KEY=sk-abc123 python train.py', `OPENAI_API_KEY=${REDACTED} python train.py`],
    ['python train.py --api-key abcdef --seed 7', `python train.py --api-key ${REDACTED} --seed 7`],
    ['python train.py --token=abc --seed=7', `python train.py --token=${REDACTED} --seed=7`],
    ['curl -H "Authorization: Bearer abcdefgh12345" https://x.test', `curl -H "Authorization: Bearer ${REDACTED}" https://x.test`],
    ['git clone https://user:pw123@example.org/repo.git', `git clone https://${REDACTED}@example.org/repo.git`],
    ['run ghp_abcdefghijklmnopqrstuvwxyz1234 now', `run ${REDACTED} now`],
    ['HF_TOKEN="a b c" python x.py', `HF_TOKEN=${REDACTED} python x.py`],
    ['python train.py --seed 7 --lr=0.1 PYTHONHASHSEED=0', 'python train.py --seed 7 --lr=0.1 PYTHONHASHSEED=0'],
    ['python train.py --max-token-count 5', 'python train.py --max-token-count 5'],
  ])('redacts %s', (command, expected) => {
    expect(redactCommand(command, matcher)).toBe(expected)
  })

  it('matches names at underscore and hyphen boundaries only', () => {
    expect(['--API-KEY', 'openai_api_key', 'TOKEN_FILE', '-token'].map(matcher)).toEqual([true, true, true, true])
    expect(['monkey', 'seed', 'tokenizer'].map(matcher)).toEqual([false, false, false])
  })

  it('stores and exports the redacted command, never the secret', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const run = await evidence.recordRun(completeRun({ command: 'API_KEY=hunter2secret python train.py --password swordfish' }))
    expect(run.command).toBe(`API_KEY=${REDACTED} python train.py --password ${REDACTED}`)
    const source = await evidence.addSource({ kind: 'experiment-run', locator: run.id, contentHash: run.metricsHash! })
    const claim = await evidence.addClaim(claimInput('Redacted result.', { kind: 'result', sources: [{ sourceId: source.id }] }))

    const exported = JSON.stringify([evidence.exportProvJsonLd({ claimIds: [claim.id] }), evidence.exportRoCrate({
      name: 'n',
      description: 'd',
      license: { id: 'https://creativecommons.org/licenses/by/4.0/', name: 'CC BY 4.0' },
      claimIds: [claim.id],
    })])
    expect(exported).not.toContain('hunter2secret')
    expect(exported).not.toContain('swordfish')
    expect(exported).toContain(REDACTED)
  })

  it('redacts on update and accepts a repeated redacted value without a field conflict', async () => {
    booted = await bootEvidence()
    const { evidence } = booted
    const run = await evidence.recordRun({ command: 'TOKEN=abc python x.py' })
    const again = await evidence.updateRun(run.id, { command: 'TOKEN=different python x.py', seed: '1' })
    expect(again.command).toBe(`TOKEN=${REDACTED} python x.py`)
    await rejectedWith(evidence.updateRun(run.id, { command: 'python y.py' }), 'EVIDENCE_RUN_FIELD_SET')
  })
})
