/**
 * Verification routine behind `evidence_verify`: re-fetch URL and file sources and rerun experiment runs,
 * then record the verdict as a status change.
 * @module @moonweaveai/dsh-experimental-evidence/verify-routine
 */

import { HarnessError } from '@moonweaveai/dsh-llm'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { EvidenceError } from './errors.ts'
import { RunId, hashContent, type ClaimId, type ClaimStatus, type ContentHash, type LinkRelation, type SourceId, type SourceKind } from './ids.ts'
import { linkedSources, type LinkedSource } from './links.ts'
import { REDACTED } from './redact.ts'
import { isCompleteRun, missingRunFields } from './run-tuple.ts'
import type { EvidenceActor, EvidenceService, Run, SourceRecord } from './types.ts'

/** Result of re-executing a recorded run. */
export interface RerunOutcome {
  /** Hash of the metrics artifact the rerun produced. */
  readonly metricsHash: ContentHash
}

/**
 * Re-executes a recorded run in a branch environment. Provided as `ctx.evidenceRerunner` by the package that owns
 * branch environments; `evidence_verify` fails closed with `EVIDENCE_VERIFY_UNAVAILABLE` while none is mounted.
 */
export interface RunRerunner {
  /**
   * Run the command of a complete run in a fresh branch of its environment and hash the metrics it produces.
   * @param run - complete run to repeat; its `command` holds no redacted values.
   * @param signal - aborts the rerun and releases the branch environment.
   * @returns the metrics hash of the rerun.
   * @throws Error when the branch cannot be created or the command cannot run; the verdict is then unknown.
   */
  rerun(run: Run, signal: AbortSignal): Promise<RerunOutcome>
}

/** Retrieval functions of one verification; each is absent when its service is not mounted. */
export interface VerifyReaders {
  /** Fetch a URL and return its rendered text. */
  readonly fetchPage?: ((url: string, signal: AbortSignal) => Promise<string>) | undefined
  /** Read a file by locator and return its bytes. */
  readonly readFile?: ((locator: string, signal: AbortSignal) => Promise<Uint8Array>) | undefined
  /** Rerun a recorded run. */
  readonly rerunner?: RunRerunner | undefined
}

/** Call options of {@link verifyClaim}. */
export interface VerifyRequest {
  /** Claim to verify. */
  readonly claimId: ClaimId
  /** Principal recording the verdict. */
  readonly actor: EvidenceActor
  /** Most linked sources one verification may check. */
  readonly maxSources: number
  /** Aborts retrieval and rerun. */
  readonly signal: AbortSignal
}

/** How a source was checked. */
export type VerifyMethod = 'refetch' | 'rerun' | 'none'

/** What checking one source found. */
export type CheckOutcome =
  /** The source still says what was recorded, or the rerun reproduced the metrics hash. */
  | 'confirmed'
  /** The excerpt or content is gone, or the rerun produced a different metrics hash. */
  | 'changed'
  /** The source could not be checked; the reason is in `detail`. */
  | 'unchecked'

/** Result of checking one linked source. */
export interface SourceCheck {
  /** Checked source. */
  readonly sourceId: SourceId
  /** Source kind. */
  readonly kind: SourceKind
  /** Source locator. */
  readonly locator: string
  /** Relation of the link. */
  readonly relation: LinkRelation
  /** How the source was checked. */
  readonly method: VerifyMethod
  /** What the check found. */
  readonly outcome: CheckOutcome
  /** Short reason; never a credential or a Host path. */
  readonly detail: string
}

/** Result of {@link verifyClaim}. */
export interface VerifyReport {
  /** Verified claim. */
  readonly claimId: ClaimId
  /** Status before the verification. */
  readonly previousStatus: ClaimStatus
  /** Status after the verification. */
  readonly status: ClaimStatus
  /** Whether the verdict was recorded as a status change; false when no source could be checked. */
  readonly recorded: boolean
  /** Per-source results in link order. */
  readonly checks: readonly SourceCheck[]
}

/** Verifier name recorded with a verdict, by the methods that produced it. */
function verifierName(methods: readonly VerifyMethod[]): string {
  const used = [...new Set(methods)].filter(method => method !== 'none').sort()
  return `evidence_verify:${used.join('+')}`
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function failureLabel(error: unknown): string {
  if (error instanceof HarnessError) return error.code
  return error instanceof Error ? error.name : 'failure'
}

/** Compare retrieved content with the stored excerpt, or with the stored hash when no excerpt was kept. */
function compareContent(source: SourceRecord, text: string, bytes: string | Uint8Array): Pick<SourceCheck, 'outcome' | 'detail'> {
  if (source.excerpt !== undefined) {
    return collapse(text).includes(collapse(source.excerpt))
      ? { outcome: 'confirmed', detail: 'the stored excerpt is still present' }
      : { outcome: 'changed', detail: 'the stored excerpt is no longer present' }
  }
  return hashContent(bytes) === source.contentHash
    ? { outcome: 'confirmed', detail: 'the content hash is unchanged' }
    : { outcome: 'changed', detail: 'the content hash changed and no excerpt was stored' }
}

function unmounted(service: string, kind: SourceKind): EvidenceError {
  return new EvidenceError(
    `A ${kind} source cannot be verified because the \`${service}\` service is not mounted. Mount it, or verify the claim after unlinking that source.`,
    'EVIDENCE_VERIFY_UNAVAILABLE',
    { service },
  )
}

function needed<T>(reader: T | undefined, service: string, kind: SourceKind): T {
  if (reader === undefined) throw unmounted(service, kind)
  return reader
}

type Outcome = Pick<SourceCheck, 'outcome' | 'detail'>
type Retrieved = Readonly<{ text: string; bytes: string | Uint8Array }>

async function checkRefetch(source: SourceRecord, read: () => Promise<Retrieved>, signal: AbortSignal): Promise<Outcome> {
  try {
    const { text, bytes } = await read()
    return compareContent(source, text, bytes)
  } catch (error) {
    signal.throwIfAborted()
    return { outcome: 'unchecked', detail: `the source could not be retrieved (${failureLabel(error)})` }
  }
}

async function checkRun(evidence: EvidenceService, source: SourceRecord, rerunner: RunRerunner, signal: AbortSignal): Promise<Outcome> {
  const runId = RunId(source.locator)
  const stored = evidence.getRun(runId)
  if (stored === undefined) {
    throw new EvidenceError('a stored source names a run that is missing from the ledger', 'EVIDENCE_RUN_NOT_FOUND', { runId, sourceId: source.id })
  }
  if (!isCompleteRun(stored)) {
    const missingFields = missingRunFields(stored)
    throw new EvidenceError(
      `run lacks required tuple fields: ${missingFields.join(', ')}`,
      'EVIDENCE_RUN_TUPLE_INCOMPLETE',
      { runId, sourceId: source.id, missingFields },
    )
  }
  const run = stored
  if (run.command.includes(REDACTED)) {
    throw new EvidenceError(
      'The run command holds redacted values, so it cannot be repeated. Record a run whose command takes secrets from the environment.',
      'EVIDENCE_VERIFY_COMMAND_REDACTED',
      { runId, sourceId: source.id },
    )
  }
  let outcome: Awaited<ReturnType<RunRerunner['rerun']>>
  try {
    outcome = await rerunner.rerun(run, signal)
  } catch (cause) {
    signal.throwIfAborted()
    throw new EvidenceError(
      `The rerun failed (${failureLabel(cause)}), so the claim was not verified.`,
      'EVIDENCE_VERIFY_RERUN_FAILED',
      { runId, sourceId: source.id, cause },
    )
  }
  return outcome.metricsHash === run.metricsHash
    ? { outcome: 'confirmed', detail: 'the rerun reproduced the stored metrics hash' }
    : { outcome: 'changed', detail: 'the rerun produced a different metrics hash' }
}

type Probe = (signal: AbortSignal) => Promise<SourceCheck>

/** Resolve the service a source needs, failing before anything is retrieved when it is not mounted. */
function probeOf(evidence: EvidenceService, { link, source }: LinkedSource, readers: VerifyReaders): Probe {
  const base = { sourceId: source.id, kind: source.kind, locator: source.locator, relation: link.relation }
  switch (source.kind) {
    case 'url': {
      const fetchPage = needed(readers.fetchPage, 'web', source.kind)
      return async signal => ({
        ...base,
        method: 'refetch',
        ...await checkRefetch(source, async () => {
          const text = await fetchPage(source.locator, signal)
          return { text, bytes: text }
        }, signal),
      })
    }
    case 'file': {
      const readFile = needed(readers.readFile, 'fs', source.kind)
      return async signal => ({
        ...base,
        method: 'refetch',
        ...await checkRefetch(source, async () => {
          const bytes = await readFile(source.locator, signal)
          return { text: new TextDecoder().decode(bytes), bytes }
        }, signal),
      })
    }
    case 'experiment-run': {
      const rerunner = needed(readers.rerunner, 'evidenceRerunner', source.kind)
      return async signal => ({ ...base, method: 'rerun', ...await checkRun(evidence, source, rerunner, signal) })
    }
    case 'doi':
    case 'arxiv':
    case 'session-event':
    case 'dataset':
      return () => Promise.resolve({ ...base, method: 'none', outcome: 'unchecked', detail: `${source.kind} sources are not re-checked` })
    /* v8 ignore next 2 -- SourceKind is a closed union; this arm only makes adding a kind a compile error. */
    default:
      return assertNever(source.kind, 'unhandled source kind')
  }
}

/** Decide the verdict: a confirmed contradiction or a changed rerun contradicts, and a lost excerpt leaves the claim unverified. */
function decide(checks: readonly SourceCheck[]): ClaimStatus | undefined {
  const checked = checks.filter(check => check.outcome !== 'unchecked')
  if (checked.length === 0) return undefined
  const contradicted = checked.some(check =>
    (check.relation === 'contradicts' && check.outcome === 'confirmed')
    || (check.relation === 'supports' && check.method === 'rerun' && check.outcome === 'changed'))
  if (contradicted) return 'contradicted'
  const lostSupport = checked.some(check => check.relation === 'supports' && check.outcome === 'changed')
  if (lostSupport) return 'unverified'
  return checked.some(check => check.relation === 'supports' && check.outcome === 'confirmed') ? 'supported' : undefined
}

/**
 * Verify one claim against its linked sources and record the verdict as a status change with the verifier name
 * `evidence_verify:<methods>`. URL and file sources are re-retrieved and must still hold the stored excerpt (or the
 * stored content hash when no excerpt was kept); an experiment-run source is rerun and must reproduce the stored
 * metrics hash. A confirmed contradicting source or a failed rerun marks the claim `contradicted`; a lost
 * supporting excerpt marks it `unverified`; otherwise confirmed support marks it `supported`. The claim, its links,
 * and its history stay. Whether an excerpt supports the claim is the recorded link relation, which is not
 * judged again here.
 * @param evidence - the ledger.
 * @param readers - retrieval functions and the rerun provider; a needed one that is absent fails the call before anything is retrieved.
 * @param request - claim, principal, source bound, and cancellation.
 * @returns the per-source checks and the recorded status.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_VERIFY_RETRACTED`, `EVIDENCE_INPUT_INVALID` when the claim has more
 * linked sources than `maxSources`, `EVIDENCE_SOURCE_NOT_FOUND`, `EVIDENCE_VERIFY_UNAVAILABLE`, `EVIDENCE_RUN_NOT_FOUND`,
 * `EVIDENCE_RUN_TUPLE_INCOMPLETE`, `EVIDENCE_VERIFY_COMMAND_REDACTED`, `EVIDENCE_VERIFY_RERUN_FAILED`, or `EVIDENCE_CLOSED`.
 * Cancellation rethrows the abort reason.
 */
export async function verifyClaim(evidence: EvidenceService, readers: VerifyReaders, request: VerifyRequest): Promise<VerifyReport> {
  const claim = evidence.getClaim(request.claimId)
  if (claim === undefined) throw new EvidenceError('claim does not exist', 'EVIDENCE_CLAIM_NOT_FOUND', { claimId: request.claimId })
  if (claim.status === 'retracted') {
    throw new EvidenceError('The claim is retracted and is not verified again.', 'EVIDENCE_VERIFY_RETRACTED', { claimId: claim.id })
  }
  const linked = linkedSources(evidence, claim.id)
  if (linked.length > request.maxSources) {
    throw new EvidenceError(`The claim has ${linked.length} linked sources; one verification checks at most ${request.maxSources}.`, 'EVIDENCE_INPUT_INVALID', { claimId: claim.id })
  }
  const probes = linked.map(item => probeOf(evidence, item, readers))
  const checks: SourceCheck[] = []
  for (const probe of probes) {
    request.signal.throwIfAborted()
    checks.push(await probe(request.signal))
  }
  const status = decide(checks)
  if (status === undefined) return { claimId: claim.id, previousStatus: claim.status, status: claim.status, recorded: false, checks }
  const count = (outcome: CheckOutcome): number => checks.filter(check => check.outcome === outcome).length
  const updated = await evidence.setStatus(claim.id, status, {
    actor: request.actor,
    verifier: verifierName(checks.filter(check => check.outcome !== 'unchecked').map(check => check.method)),
    note: `${count('confirmed')} confirmed, ${count('changed')} changed, ${count('unchecked')} unchecked`,
  })
  return { claimId: claim.id, previousStatus: claim.status, status: updated.status, recorded: true, checks }
}
