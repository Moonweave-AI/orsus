/**
 * `ctx.verifiers`: the verifier registry. Every verification runs one registered verifier and records its verdict
 * as an evidence claim with `verifier` set to the kind.
 * @module @moonweaveai/cantilune-experimental-verify/service
 */

import { claimIdOf, hashContent, type ClaimId, type EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import { VerifyError } from './errors.ts'
import type { FilePort, JudgePort, ProcessPort } from './ports.ts'
import type { VerifierSettings } from './settings.ts'
import type { Finding, Verdict, Verifier, VerifierRuntime, VerifierService, VerifyOptions, VerifyResult } from './types.ts'

const KIND_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

/** Same-process dependencies of {@link VerifierServiceImpl}. */
export interface VerifierServiceOptions {
  /** Evidence ledger that records verdicts. */
  readonly evidence: EvidenceService
  /** Resolved settings. */
  readonly settings: VerifierSettings
  /** Process runner in the Session's environment. */
  readonly process: ProcessPort
  /** File reader in the Session's environment. */
  readonly files: FilePort
  /** Model judge. */
  readonly judge: JudgePort
}

/** One registration with its artifact validation folded into `execute`. */
interface Registration {
  execute(artifact: unknown, runtime: VerifierRuntime): Promise<Verdict>
}

interface ArtifactIssues {
  readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[]
}

function describeIssues(kind: string, error: ArtifactIssues): string {
  const issues = error.issues.slice(0, 5).map(issue => `${issue.path.map(String).join('.') || '(artifact)'}: ${issue.message}`)
  return `the ${kind} artifact is invalid: ${issues.join('; ')}`
}

function checkOptions(options: VerifyOptions): void {
  if (options.claim.trim().length === 0) throw new VerifyError('options.claim must name the statement being verified', 'VERIFY_OPTIONS_INVALID')
  if (!Number.isInteger(options.seq) || options.seq < 0) throw new VerifyError('options.seq must be a non-negative integer', 'VERIFY_OPTIONS_INVALID')
  if (options.cwd.length === 0) throw new VerifyError('options.cwd must name a working directory', 'VERIFY_OPTIONS_INVALID')
}

/** Cap the findings a verdict lists, keeping a count of the rest. */
export function capFindings(findings: readonly Finding[], max: number): readonly Finding[] {
  if (findings.length <= max) return findings
  const omitted = findings.length - max
  return [...findings.slice(0, max), { code: 'FINDINGS_OMITTED', message: `${omitted} more findings were omitted` }]
}

/** Registry implementation behind `ctx.verifiers`. */
export class VerifierServiceImpl implements VerifierService {
  private readonly registrations = new Map<string, Registration>()
  private readonly disposal = new AbortController()
  private readonly inFlight = new Set<Promise<unknown>>()

  /**
   * @param options - ledger, settings, and environment ports.
   */
  constructor(private readonly options: VerifierServiceOptions) {}

  register<A>(kind: string, verifier: Verifier<A>): () => void {
    if (!KIND_PATTERN.test(kind)) throw new VerifyError('a verifier kind must be lowercase kebab-case', 'VERIFY_KIND_REGISTERED')
    if (this.registrations.has(kind)) throw new VerifyError(`a verifier is already registered as "${kind}"`, 'VERIFY_KIND_REGISTERED')
    const registration: Registration = {
      execute: (artifact, runtime) => {
        const parsed = verifier.schema.safeParse(artifact)
        if (!parsed.success) return Promise.reject(new VerifyError(describeIssues(kind, parsed.error), 'VERIFY_ARTIFACT_INVALID'))
        return verifier.run(parsed.data, runtime)
      },
    }
    this.registrations.set(kind, registration)
    return () => {
      if (this.registrations.get(kind) === registration) this.registrations.delete(kind)
    }
  }

  kinds(): readonly string[] {
    return [...this.registrations.keys()]
  }

  async verify(kind: string, artifact: unknown, options: VerifyOptions): Promise<ClaimId> {
    return (await this.verifyDetailed(kind, artifact, options)).claimId
  }

  verifyDetailed(kind: string, artifact: unknown, options: VerifyOptions): Promise<VerifyResult> {
    if (this.disposal.signal.aborted) return Promise.reject(new VerifyError('the verifier registry is closed', 'VERIFY_CLOSED'))
    const run = this.execute(kind, artifact, options)
    this.inFlight.add(run)
    const forget = (): void => {
      this.inFlight.delete(run)
    }
    run.then(forget, forget)
    return run
  }

  /**
   * Abort running verifications, wait for them to settle, and refuse later calls.
   * @returns resolution once no verification is running.
   */
  async dispose(): Promise<void> {
    this.disposal.abort()
    await Promise.allSettled([...this.inFlight])
  }

  private async execute(kind: string, artifact: unknown, options: VerifyOptions): Promise<VerifyResult> {
    const registration = this.registrations.get(kind)
    if (registration === undefined) throw new VerifyError(`no verifier is registered as "${kind}"`, 'VERIFY_KIND_UNKNOWN')
    checkOptions(options)
    const claimKind = options.claimKind ?? 'fact'
    const existing = this.options.evidence.getClaim(claimIdOf(claimKind, options.claim.trim()))
    if (existing?.status === 'retracted') {
      throw new VerifyError('the claim is retracted and is not verified again', 'VERIFY_CLAIM_RETRACTED')
    }
    const signal = options.signal === undefined ? this.disposal.signal : AbortSignal.any([options.signal, this.disposal.signal])
    const verdict = await registration.execute(artifact, {
      settings: this.options.settings,
      options,
      signal,
      process: this.options.process,
      files: this.options.files,
      judge: this.options.judge,
      evidence: this.options.evidence,
    })
    if (signal.aborted) throw new VerifyError('verification was aborted', 'VERIFY_ABORTED')
    return this.record(kind, options, claimKind, verdict)
  }

  private async record(kind: string, options: VerifyOptions, claimKind: NonNullable<VerifyOptions['claimKind']>, verdict: Verdict): Promise<VerifyResult> {
    const { evidence, settings } = this.options
    const findings = capFindings(verdict.findings, settings.maxFindings)
    const sources = []
    if (verdict.subject !== undefined && verdict.status !== 'unverified') {
      const excerpt = findings.map(finding => finding.message).join('; ').slice(0, settings.maxExcerptChars)
      const source = await evidence.addSource({
        kind: 'file',
        locator: verdict.subject.label,
        contentHash: hashContent(verdict.subject.content),
        ...(excerpt === '' ? {} : { excerpt }),
      })
      sources.push({ sourceId: source.id, relation: verdict.status === 'supported' ? 'supports' as const : 'contradicts' as const })
    }
    let claim = await evidence.addClaim({
      text: options.claim,
      kind: claimKind,
      confidence: verdict.confidence,
      createdBy: options.createdBy,
      session: options.session,
      seq: options.seq,
      status: verdict.status,
      verifier: kind,
      sources,
    })
    if (claim.status === 'retracted') throw new VerifyError('the claim was retracted while it was verified', 'VERIFY_CLAIM_RETRACTED')
    if (claim.status !== verdict.status || claim.verifier !== kind || claim.confidence !== verdict.confidence) {
      claim = await evidence.setStatus(claim.id, verdict.status, {
        actor: options.createdBy,
        verifier: kind,
        confidence: verdict.confidence,
      })
    }
    return { claimId: claim.id, verifier: kind, status: verdict.status, confidence: verdict.confidence, findings }
  }
}
