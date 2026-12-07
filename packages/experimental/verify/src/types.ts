/**
 * Verdicts, call options, the verifier contract, and the `ctx.verifiers` service interface.
 * @module @moonweaveai/cantilune-experimental-verify/types
 */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type { ClaimId, ClaimKind, EvidenceActor, EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { z } from 'zod'
import type { FilePort, JudgePort, ModelRoute, ProcessPort } from './ports.ts'
import type { VerifierSettings } from './settings.ts'

/** Outcomes a verifier may reach; they map one-to-one to the evidence claim statuses they set. */
export const VERDICT_STATUSES = ['supported', 'contradicted', 'unverified'] as const

/** Outcome of one verification: the evidence supports the claim, contradicts it, or does not settle it. */
export type VerdictStatus = (typeof VERDICT_STATUSES)[number]

/** One observation behind a verdict. */
export interface Finding {
  /** Stable code of the finding, for example `UNDEFINED_CITATION`. */
  readonly code: string
  /** Description that names no Host paths or credentials. */
  readonly message: string
  /** Where the finding applies, such as a relative file label with a line. */
  readonly location?: string | undefined
}

/** Content a verdict was reached from; its hash is recorded as a `file` source of the claim. */
export interface VerdictSubject {
  /** Relative label of the content, never an absolute Host path. */
  readonly label: string
  /** Verified content. */
  readonly content: string
}

/** What a verifier returns; the registry records it as an evidence claim. */
export interface Verdict {
  /** Outcome. */
  readonly status: VerdictStatus
  /** Confidence in `[0, 1]`; deterministic checks report `1`. */
  readonly confidence: number
  /** Observations behind the outcome; every non-`supported` verdict carries at least one. */
  readonly findings: readonly Finding[]
  /** Verified content to hash as the claim's source; absent records no source. */
  readonly subject?: VerdictSubject | undefined
}

/** Call options of {@link VerifierService.verify}. */
export interface VerifyOptions {
  /** Statement being verified; recorded as the claim text. */
  readonly claim: string
  /** Claim kind; defaults to `fact`. */
  readonly claimKind?: ClaimKind | undefined
  /** Principal recording the claim. */
  readonly createdBy: EvidenceActor
  /** Session whose log holds the event that requested the verification. */
  readonly session: SessionId
  /** Sequence number of that event. */
  readonly seq: number
  /** Working directory in the Session's execution world; processes start here and file paths resolve against it. */
  readonly cwd: string
  /** Stops the verification when aborted. */
  readonly signal?: AbortSignal | undefined
  /** Agent that parents judge subagents; required by `rubric` and `cross-model`. */
  readonly parent?: Agent | undefined
  /** Model that produced the verified artifact; required by `cross-model`, which refuses to ask the same model. */
  readonly producer?: ModelRoute | undefined
}

/** What a verifier sees besides its artifact. */
export interface VerifierRuntime {
  /** Resolved deployment settings. */
  readonly settings: VerifierSettings
  /** Call options. */
  readonly options: VerifyOptions
  /** Cancellation of this call: the caller's signal combined with service disposal. */
  readonly signal: AbortSignal
  /** Process runner in the Session's environment. */
  readonly process: ProcessPort
  /** File reader in the Session's environment. */
  readonly files: FilePort
  /** Model judge. */
  readonly judge: JudgePort
  /** Evidence ledger, for verifiers that check claims. */
  readonly evidence: EvidenceService
}

/** One verifier: an artifact schema and the check that runs on a validated artifact. */
export interface Verifier<A> {
  /** Validates the artifact at the model or tool JSON boundary. */
  readonly schema: z.ZodType<A>
  /**
   * Check one validated artifact.
   * @param artifact - validated artifact.
   * @param runtime - settings, ports, and call options.
   * @returns the verdict to record.
   * @throws VerifyError when the check cannot run, as opposed to running and failing.
   */
  run(artifact: A, runtime: VerifierRuntime): Promise<Verdict>
}

/** Result of {@link VerifierService.verifyDetailed}. */
export interface VerifyResult {
  /** Claim that records the verdict. */
  readonly claimId: ClaimId
  /** Registered kind that produced it. */
  readonly verifier: string
  /** Outcome recorded as the claim status. */
  readonly status: VerdictStatus
  /** Confidence recorded on the claim. */
  readonly confidence: number
  /** Observations behind the outcome. */
  readonly findings: readonly Finding[]
}

/** The `ctx.verifiers` registry. */
export interface VerifierService {
  /**
   * Register a verifier under a kind.
   * @param kind - lowercase kebab-case name, unique in the registry.
   * @param verifier - artifact schema and check.
   * @returns a disposer that removes the registration.
   * @throws VerifyError `VERIFY_KIND_REGISTERED` when the kind is taken or malformed.
   */
  register<A>(kind: string, verifier: Verifier<A>): () => void

  /**
   * List registered kinds.
   * @returns kinds in registration order.
   */
  kinds(): readonly string[]

  /**
   * Verify an artifact and record the verdict as an evidence claim with `verifier` set to `kind`.
   * @param kind - registered verifier kind.
   * @param artifact - artifact in the verifier's JSON form.
   * @param options - claim text, recording principal, producing event, and environment directory.
   * @returns the claim that records the verdict.
   * @throws VerifyError for unknown kinds, invalid artifacts or options, an unavailable tool or model, a retracted claim,
   * abort, or disposal.
   */
  verify(kind: string, artifact: unknown, options: VerifyOptions): Promise<ClaimId>

  /**
   * Verify like {@link verify} and also return the verdict details.
   * @param kind - registered verifier kind.
   * @param artifact - artifact in the verifier's JSON form.
   * @param options - claim text, recording principal, producing event, and environment directory.
   * @returns claim id, status, confidence, and findings.
   * @throws VerifyError as {@link verify}.
   */
  verifyDetailed(kind: string, artifact: unknown, options: VerifyOptions): Promise<VerifyResult>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Verifier registry whose results are evidence claims. */
    verifiers: VerifierService
  }
}
