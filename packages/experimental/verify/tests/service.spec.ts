import { claimIdOf, EvidenceActorId, type EvidenceActor } from '@moonweaveai/cantilune-experimental-evidence'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { VerifyError, type Verdict, type Verifier } from '../src/index.ts'
import { bootVerify, callOptions, finished, rejectedCode, type BootedVerify } from './support/harness.ts'

const ACTOR: EvidenceActor = { kind: 'system', id: EvidenceActorId('tester') }

let booted: BootedVerify | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

const emptyArtifact = z.object({}).strict()

function fixedVerifier(verdict: Verdict): Verifier<Record<string, never>> {
  return { schema: emptyArtifact, run: () => Promise.resolve(verdict) }
}

const SUPPORTED: Verdict = { status: 'supported', confidence: 1, findings: [], subject: { label: 'check/output', content: 'ok' } }

describe('verifier registry', () => {
  it('registers the built-in kinds', async () => {
    booted = await bootVerify()
    expect(booted.verifiers.kinds()).toEqual([
      'executable',
      'rubric',
      'cross-model',
      'formal',
      'data',
      'latex-claim-consistency',
      'latex-compile-log',
    ])
  })

  it('removes a registration through its disposer and ignores a stale disposer', async () => {
    booted = await bootVerify()
    const first = booted.verifiers.register('custom', fixedVerifier(SUPPORTED))
    expect(booted.verifiers.kinds()).toContain('custom')
    first()
    expect(booted.verifiers.kinds()).not.toContain('custom')
    const second = booted.verifiers.register('custom', fixedVerifier(SUPPORTED))
    first()
    expect(booted.verifiers.kinds()).toContain('custom')
    second()
  })

  it('refuses a taken or malformed kind', async () => {
    booted = await bootVerify()
    expect(() => booted?.verifiers.register('executable', fixedVerifier(SUPPORTED))).toThrow(/already registered/)
    expect(() => booted?.verifiers.register('Bad Kind', fixedVerifier(SUPPORTED))).toThrow(/kebab-case/)
  })

  it('refuses an unknown kind', async () => {
    booted = await bootVerify()
    expect(await rejectedCode(booted.verifiers.verify('nope', {}, callOptions()))).toBe('VERIFY_KIND_UNKNOWN')
  })

  it('names the invalid artifact fields without echoing values', async () => {
    booted = await bootVerify()
    const failure = await booted.verifiers.verify('executable', { argv: [], secret: 'hunter2' }, callOptions()).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(VerifyError)
    expect(failure).toMatchObject({ code: 'VERIFY_ARTIFACT_INVALID' })
    expect(String(failure)).toContain('argv')
    expect(String(failure)).not.toContain('hunter2')
  })

  it('refuses malformed call options', async () => {
    booted = await bootVerify()
    const artifact = { argv: ['true'] }
    expect(await rejectedCode(booted.verifiers.verify('executable', artifact, callOptions({ claim: '   ' })))).toBe('VERIFY_OPTIONS_INVALID')
    expect(await rejectedCode(booted.verifiers.verify('executable', artifact, callOptions({ seq: -1 })))).toBe('VERIFY_OPTIONS_INVALID')
    expect(await rejectedCode(booted.verifiers.verify('executable', artifact, callOptions({ cwd: '' })))).toBe('VERIFY_OPTIONS_INVALID')
  })
})

describe('recording verdicts as evidence claims', () => {
  it('records a supported verdict with the verifier, producing event, and a supporting source', async () => {
    booted = await bootVerify()
    booted.process.next(finished('all passed'))
    const claimId = await booted.verifiers.verify('executable', { argv: ['pytest'] }, callOptions({ claim: 'The tests pass.' }))

    const claim = booted.ctx.evidence.getClaim(claimId)
    expect(claim).toMatchObject({ text: 'The tests pass.', kind: 'fact', status: 'supported', verifier: 'executable', confidence: 1, seq: 3 })
    expect(claimId).toBe(claimIdOf('fact', 'The tests pass.'))
    const links = booted.ctx.evidence.linksOf(claimId)
    expect(links).toHaveLength(1)
    expect(links[0]?.relation).toBe('supports')
    expect(booted.ctx.evidence.getSource(links[0]!.sourceId)?.locator).toBe('process/pytest')
  })

  it('records a contradicted verdict with a contradicting source and its findings as the excerpt', async () => {
    booted = await bootVerify()
    booted.process.next(finished('', { exitCode: 2, stderr: 'boom' }))
    const result = await booted.verifiers.verifyDetailed('executable', { argv: ['pytest'] }, callOptions())

    expect(result.status).toBe('contradicted')
    expect(result.findings.map(finding => finding.code)).toEqual(['EXIT_CODE'])
    const [link] = booted.ctx.evidence.linksOf(result.claimId)
    expect(link?.relation).toBe('contradicts')
    expect(booted.ctx.evidence.getSource(link!.sourceId)?.excerpt).toBe('the command exited with code 2, expected 0')
  })

  it('updates the stored claim when the same statement is verified again', async () => {
    booted = await bootVerify()
    booted.process.next(finished('', { exitCode: 1 })).next(finished('fixed'))
    const first = await booted.verifiers.verify('executable', { argv: ['pytest'] }, callOptions())
    expect(booted.ctx.evidence.getClaim(first)?.status).toBe('contradicted')
    const second = await booted.verifiers.verify('executable', { argv: ['pytest'] }, callOptions())

    expect(second).toBe(first)
    expect(booted.ctx.evidence.getClaim(second)).toMatchObject({ status: 'supported', verifier: 'executable' })
    expect(booted.ctx.evidence.listClaims()).toHaveLength(1)
  })

  it('keeps the stored claim when a repeated verdict changes nothing', async () => {
    booted = await bootVerify()
    booted.process.next(finished('a')).next(finished('a'))
    const first = await booted.verifiers.verify('executable', { argv: ['pytest'] }, callOptions())
    const before = booted.ctx.evidence.getClaim(first)
    await booted.verifiers.verify('executable', { argv: ['pytest'] }, callOptions())
    expect(booted.ctx.evidence.getClaim(first)).toEqual(before)
  })

  it('records an unverified verdict without a source and honors the claim kind', async () => {
    booted = await bootVerify()
    booted.process.next(finished('', { timedOut: true, exitCode: null }))
    const result = await booted.verifiers.verifyDetailed('executable', { argv: ['sleep'] }, callOptions({ claimKind: 'hypothesis' }))

    expect(result.status).toBe('unverified')
    expect(booted.ctx.evidence.getClaim(result.claimId)).toMatchObject({ kind: 'hypothesis', status: 'unverified' })
    expect(booted.ctx.evidence.linksOf(result.claimId)).toEqual([])
  })

  it('omits the excerpt when a supported verdict has no findings and bounds it otherwise', async () => {
    booted = await bootVerify({ config: { maxExcerptChars: 12 } })
    booted.verifiers.register('wordy', fixedVerifier({
      status: 'contradicted',
      confidence: 0.5,
      findings: [{ code: 'A', message: 'a long finding message' }],
      subject: { label: 'wordy/output', content: 'x' },
    }))
    const wordy = await booted.verifiers.verifyDetailed('wordy', {}, callOptions({ claim: 'Wordy.' }))
    const [link] = booted.ctx.evidence.linksOf(wordy.claimId)
    expect(booted.ctx.evidence.getSource(link!.sourceId)?.excerpt).toBe('a long findi')

    booted.process.next(finished('ok'))
    const quiet = await booted.verifiers.verifyDetailed('executable', { argv: ['true'] }, callOptions({ claim: 'Quiet.' }))
    const [quietLink] = booted.ctx.evidence.linksOf(quiet.claimId)
    expect(booted.ctx.evidence.getSource(quietLink!.sourceId)?.excerpt).toBeUndefined()
  })

  it('records no source when the verdict has no subject', async () => {
    booted = await bootVerify()
    booted.verifiers.register('bare', fixedVerifier({ status: 'supported', confidence: 0.9, findings: [] }))
    const result = await booted.verifiers.verifyDetailed('bare', {}, callOptions())
    expect(booted.ctx.evidence.linksOf(result.claimId)).toEqual([])
    expect(booted.ctx.evidence.getClaim(result.claimId)?.confidence).toBe(0.9)
  })

  it('caps the findings a verdict lists', async () => {
    booted = await bootVerify({ config: { maxFindings: 3 } })
    const findings = Array.from({ length: 5 }, (_, index) => ({ code: 'F', message: `finding ${index}` }))
    booted.verifiers.register('many', fixedVerifier({ status: 'contradicted', confidence: 1, findings }))
    const result = await booted.verifiers.verifyDetailed('many', {}, callOptions())
    expect(result.findings.map(finding => finding.code)).toEqual(['F', 'F', 'F', 'FINDINGS_OMITTED'])
    expect(result.findings.at(-1)?.message).toBe('2 more findings were omitted')
  })
})

describe('retracted claims', () => {
  it('refuses to verify a retracted claim before running the verifier', async () => {
    booted = await bootVerify()
    booted.process.next(finished('ok'))
    const claimId = await booted.verifiers.verify('executable', { argv: ['true'] }, callOptions())
    await booted.ctx.evidence.setStatus(claimId, 'retracted', { actor: ACTOR })

    expect(await rejectedCode(booted.verifiers.verify('executable', { argv: ['true'] }, callOptions()))).toBe('VERIFY_CLAIM_RETRACTED')
    expect(booted.process.requests).toHaveLength(1)
    expect(booted.ctx.evidence.getClaim(claimId)?.status).toBe('retracted')
  })

  it('refuses to overwrite a retraction that lands while the verifier runs', async () => {
    booted = await bootVerify()
    booted.process.next(finished('ok'))
    const claimId = await booted.verifiers.verify('executable', { argv: ['true'] }, callOptions({ claim: 'Raced.' }))
    booted.verifiers.register('racer', {
      schema: emptyArtifact,
      run: async (_artifact, runtime) => {
        await runtime.evidence.setStatus(claimId, 'retracted', { actor: ACTOR })
        return SUPPORTED
      },
    })

    expect(await rejectedCode(booted.verifiers.verify('racer', {}, callOptions({ claim: 'Raced.' })))).toBe('VERIFY_CLAIM_RETRACTED')
    expect(booted.ctx.evidence.getClaim(claimId)?.status).toBe('retracted')
  })
})

describe('cancellation and disposal', () => {
  it('reports an abort that arrives while the verifier runs', async () => {
    booted = await bootVerify()
    const controller = new AbortController()
    booted.verifiers.register('abortable', {
      schema: emptyArtifact,
      run: (_artifact, runtime) => {
        controller.abort()
        expect(runtime.signal.aborted).toBe(true)
        return Promise.resolve(SUPPORTED)
      },
    })
    expect(await rejectedCode(booted.verifiers.verify('abortable', {}, callOptions({ signal: controller.signal })))).toBe('VERIFY_ABORTED')
    expect(booted.ctx.evidence.listClaims()).toEqual([])
  })

  it('aborts running verifications on disposal and refuses later calls', async () => {
    booted = await bootVerify()
    const { verifiers } = booted
    let started!: () => void
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    verifiers.register('waiting', {
      schema: emptyArtifact,
      run: (_artifact, runtime) => new Promise<Verdict>((resolve) => {
        runtime.signal.addEventListener('abort', () => {
          resolve(SUPPORTED)
        })
        started()
      }),
    })
    const pending = rejectedCode(verifiers.verify('waiting', {}, callOptions()))
    await running
    await booted.dispose()
    booted = undefined

    expect(await pending).toBe('VERIFY_ABORTED')
    expect(await rejectedCode(verifiers.verify('waiting', {}, callOptions()))).toBe('VERIFY_CLOSED')
  })
})
