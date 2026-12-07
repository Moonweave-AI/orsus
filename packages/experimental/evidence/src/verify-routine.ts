/**
 * Verification routine behind `evidence_verify`: re-fetch URL and file sources, check that cited
 * excerpts are still present and support (or contradict) the claim text, rerun experiment runs,
 * and record the verdict as a status change.
 * @module @moonweaveai/cantilune-experimental-evidence/verify-routine
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'
import { assertNever } from '@moonweaveai/cantilune-util-values'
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
 * Re-executes a recorded run in a branch environment. Provided by `ctx.evidenceRerunner` or derived from
 * `ctx.environments`; `evidence_verify` fails closed with `EVIDENCE_VERIFY_UNAVAILABLE` while neither is mounted.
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

/** Rendered page returned by a URL reader, including whether retrieval or rendering cut the body. */
export interface FetchedPage {
  /** Rendered page text. */
  readonly text: string
  /** True when the fetch provider or HTML/text renderer truncated the response before returning it. */
  readonly truncated: boolean
}

/** Stance of a cited excerpt relative to the claim text. */
export type ExcerptStance = 'supports' | 'contradicts' | 'inconclusive'

/** Input passed to an {@link ExcerptComparator}. */
export interface ExcerptComparisonInput {
  /** Claim text under verification. */
  readonly claimText: string
  /** Stored excerpt confirmed to still appear in the retrieved source. */
  readonly excerpt: string
  /** Link relation recorded between the claim and source. */
  readonly relation: LinkRelation
  /** Retrieved source text containing the excerpt. */
  readonly sourceText: string
}

/**
 * Judges whether a verified excerpt supports, contradicts, or is inconclusive with respect to a claim.
 * Provided as `ctx.evidenceComparator`; when absent from {@link VerifyReaders}, {@link assessExcerptSupport}
 * provides a deterministic check.
 */
export interface ExcerptComparator {
  /**
   * Assess whether the cited excerpt supports, contradicts, or is inconclusive for the claim text.
   * @param input - claim text, stored excerpt, link relation, and retrieved source text.
   * @param signal - aborts comparison.
   * @returns the excerpt stance relative to the claim.
   */
  compare(input: ExcerptComparisonInput, signal: AbortSignal): Promise<ExcerptStance> | ExcerptStance
}

/** Retrieval functions of one verification; each is absent when its service is not mounted. */
export interface VerifyReaders {
  /** Fetch a URL and return its rendered text (or a {@link FetchedPage} with truncation metadata). */
  readonly fetchPage?: ((url: string, signal: AbortSignal) => Promise<string | FetchedPage>) | undefined
  /** Read a file by locator and return its bytes. */
  readonly readFile?: ((locator: string, signal: AbortSignal) => Promise<Uint8Array>) | undefined
  /** Rerun a recorded run. */
  readonly rerunner?: RunRerunner | undefined
  /** Optional comparator judging whether a retrieved excerpt supports or contradicts the claim. */
  readonly compareExcerpt?: ExcerptComparator | undefined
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
  /** Optional subset of linked source ids to check in this batch; omitted checks every linked source. */
  readonly sourceIds?: readonly SourceId[] | undefined
}

/** How a source was checked. */
export type VerifyMethod = 'refetch' | 'rerun' | 'none'

/** What checking one source found. */
export type CheckOutcome =
  /** The source still holds its excerpt with compatible stance, or the rerun reproduced the metrics hash. */
  | 'confirmed'
  /** The excerpt or content is gone, or the rerun produced a different metrics hash. */
  | 'changed'
  /** A supporting source's excerpt is present in the source but contradicts the claim text. */
  | 'contradicted'
  /** The source could not be checked completely or its stance was inconclusive; the reason is in `detail`. */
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
  /** Whether the verdict was recorded as a status change; false when no decisive verdict could be reached. */
  readonly recorded: boolean
  /** Per-source results in link order. */
  readonly checks: readonly SourceCheck[]
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'shall', 'should',
  'may', 'might', 'must', 'can', 'could', 'of', 'to', 'in', 'for', 'on', 'with',
  'at', 'by', 'from', 'as', 'into', 'about', 'that', 'this', 'these', 'those',
  'it', 'its', 'they', 'them', 'their', 'we', 'our', 'he', 'she', 'his', 'her',
  'and', 'or', 'but', 'if', 'then', 'than', 'so', 'very', 'just', 'also', 'only',
  'there', 'here', 'all', 'any', 'some', 'each', 'every', 'both', 'such', 'when',
  'where', 'while', 'which', 'who', 'whom', 'whose', 'what', 'how',
])

const NEGATION_WORDS = new Set([
  'not', 'no', 'never', 'none', 'neither', 'nor', 'without', 'cannot',
  'cant', 'can\'t', 'won\'t', 'don\'t', 'doesn\'t', 'didn\'t', 'isn\'t',
  'aren\'t', 'wasn\'t', 'weren\'t', 'hasn\'t', 'haven\'t', 'hadn\'t',
  'shouldn\'t', 'wouldn\'t', 'couldn\'t',
])

type PolarityAxis = 'trend' | 'truth' | 'order'
type PolarityEntry = readonly [PolarityAxis, 1 | -1]

const POLARITY_LEXICON = new Map<string, PolarityEntry>([
  ...['rise', 'rises', 'rose', 'risen', 'rising', 'grow', 'grows', 'grew', 'grown', 'growing', 'growth',
    'increase', 'increases', 'increased', 'increasing', 'higher', 'high', 'above', 'more', 'gain', 'gains',
    'gained', 'gaining', 'up', 'upward', 'positive', 'improve', 'improves', 'improved', 'improving',
    'improvement', 'better', 'faster', 'exceed', 'exceeds', 'exceeded', 'surpass', 'surpasses', 'surpassed',
    'expand', 'expands', 'expanded'].map((word): [string, PolarityEntry] => [word, ['trend', 1]]),
  ...['fall', 'falls', 'fell', 'fallen', 'falling', 'shrink', 'shrinks', 'shrank', 'shrunk', 'shrinking',
    'decrease', 'decreases', 'decreased', 'decreasing', 'decline', 'declines', 'declined', 'declining',
    'drop', 'drops', 'dropped', 'dropping', 'lower', 'low', 'below', 'less', 'loss', 'losses', 'lost',
    'down', 'downward', 'negative', 'worsen', 'worsens', 'worsened', 'worsening', 'worse', 'slower', 'under',
    'contract', 'contracts', 'contracted'].map((word): [string, PolarityEntry] => [word, ['trend', -1]]),
  ...['true', 'yes', 'present', 'exists', 'exist', 'existed', 'confirmed', 'confirm', 'valid', 'passed',
    'pass', 'succeeded', 'succeed', 'enabled', 'enable', 'allowed', 'allow', 'supported', 'support',
    'accepted', 'accept', 'included', 'include', 'proven', 'proved'].map((word): [string, PolarityEntry] => [word, ['truth', 1]]),
  ...['false', 'absent', 'missing', 'refuted', 'refute', 'disproved', 'disprove', 'invalid', 'failed',
    'fail', 'disabled', 'disable', 'denied', 'deny', 'refused', 'refuse', 'rejected', 'reject',
    'excluded', 'exclude', 'wrong', 'incorrect', 'untrue'].map((word): [string, PolarityEntry] => [word, ['truth', -1]]),
  ...['before', 'earlier', 'first', 'start', 'started', 'begin', 'began'].map((word): [string, PolarityEntry] => [word, ['order', 1]]),
  ...['after', 'later', 'last', 'end', 'ended', 'stop', 'stopped'].map((word): [string, PolarityEntry] => [word, ['order', -1]]),
])

interface TextSignals {
  readonly content: ReadonlySet<string>
  readonly numbers: ReadonlySet<number>
  readonly negated: boolean
  readonly axes: ReadonlyMap<PolarityAxis, -1 | 0 | 1>
}

function extractNumbers(text: string): ReadonlySet<number> {
  const numbers = new Set<number>()
  for (const match of text.matchAll(/(?:^|[^\p{L}\p{N}_])([-+]?\d+(?:\.\d+)?)(?![\p{L}\p{N}_])/gu)) {
    const raw = match[1]
    if (raw === undefined) continue
    const value = Number(raw)
    if (Number.isFinite(value)) numbers.add(value)
  }
  return numbers
}

function analyzeText(text: string): TextSignals {
  const tokens = text.toLowerCase().match(/[a-z0-9]+(?:'[a-z]+)?/g) ?? []
  const content = new Set<string>()
  let negations = 0
  const rawAxes = new Map<PolarityAxis, -1 | 0 | 1>()
  for (const token of tokens) {
    if (NEGATION_WORDS.has(token)) {
      negations += 1
      continue
    }
    if (!STOP_WORDS.has(token)) content.add(token)
    const polarity = POLARITY_LEXICON.get(token)
    if (polarity !== undefined) {
      const [axis, sign] = polarity
      const existing = rawAxes.get(axis)
      if (existing === undefined) rawAxes.set(axis, sign)
      else if (existing !== sign) rawAxes.set(axis, 0)
    }
  }
  const negated = negations % 2 === 1
  const axes = new Map<PolarityAxis, -1 | 0 | 1>()
  for (const [axis, sign] of rawAxes) {
    axes.set(axis, sign === 0 ? 0 : negated ? (-sign as -1 | 1) : sign)
  }
  return { content, numbers: extractNumbers(text), negated, axes }
}

/**
 * Deterministically assess whether a cited excerpt supports, contradicts, or is inconclusive for a claim.
 * Checks shared content vocabulary, directional/truth polarity (accounting for negation), bare negation
 * parity, and numeric agreement.
 * @param claimText - claim statement under verification.
 * @param excerpt - cited passage verified to appear in the source.
 * @returns `'supports'`, `'contradicts'`, or `'inconclusive'`.
 */
export function assessExcerptSupport(claimText: string, excerpt: string): ExcerptStance {
  const claim = analyzeText(claimText)
  const passage = analyzeText(excerpt)
  const sharesContent = [...claim.content].some(token => passage.content.has(token))
  const sharesNumber = [...claim.numbers].some(value => passage.numbers.has(value))
  if (!sharesContent && !sharesNumber) return 'inconclusive'

  let sharedAxis = false
  for (const [axis, claimSign] of claim.axes) {
    const passageSign = passage.axes.get(axis)
    if (claimSign === 0 || passageSign === undefined || passageSign === 0) continue
    sharedAxis = true
    if (claimSign !== passageSign) return 'contradicts'
  }
  if (!sharedAxis && claim.negated !== passage.negated) return 'contradicts'
  if (claim.numbers.size > 0 && passage.numbers.size > 0) {
    for (const value of claim.numbers) {
      if (!passage.numbers.has(value)) return 'contradicts'
    }
  }
  return 'supports'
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

type Outcome = Pick<SourceCheck, 'outcome' | 'detail'>
type Retrieved = Readonly<{ text: string; bytes: string | Uint8Array; truncated: boolean }>

function outcomeForStance(relation: LinkRelation, stance: ExcerptStance): Outcome {
  if (relation === 'supports') {
    switch (stance) {
      case 'supports':
        return { outcome: 'confirmed', detail: 'the stored excerpt is still present' }
      case 'contradicts':
        return { outcome: 'contradicted', detail: 'the stored excerpt contradicts the claim' }
      case 'inconclusive':
        return { outcome: 'unchecked', detail: 'the stored excerpt does not establish support for the claim' }
      /* v8 ignore next 2 -- ExcerptStance is closed. */
      default:
        return assertNever(stance)
    }
  }
  switch (stance) {
    case 'contradicts':
      return { outcome: 'confirmed', detail: 'the stored excerpt is still present' }
    case 'supports':
      return { outcome: 'unchecked', detail: 'the stored excerpt does not contradict the claim' }
    case 'inconclusive':
      return { outcome: 'unchecked', detail: 'the stored excerpt does not establish contradiction of the claim' }
    /* v8 ignore next 2 -- ExcerptStance is closed. */
    default:
      return assertNever(stance)
  }
}

/** Compare retrieved content with the stored excerpt and claim text, or with the stored hash when no excerpt was kept. */
async function compareContent(
  claimText: string,
  relation: LinkRelation,
  source: SourceRecord,
  retrieved: Retrieved,
  comparator: ExcerptComparator | undefined,
  signal: AbortSignal,
): Promise<Outcome> {
  if (retrieved.truncated) {
    return { outcome: 'unchecked', detail: 'the retrieved content was truncated and could not be verified completely' }
  }
  if (source.excerpt !== undefined) {
    if (!collapse(retrieved.text).includes(collapse(source.excerpt))) {
      return { outcome: 'changed', detail: 'the stored excerpt is no longer present' }
    }
    let stance: ExcerptStance
    try {
      stance = comparator === undefined
        ? assessExcerptSupport(claimText, source.excerpt)
        : await comparator.compare({ claimText, excerpt: source.excerpt, relation, sourceText: retrieved.text }, signal)
    } catch (error: unknown) {
      signal.throwIfAborted()
      return { outcome: 'unchecked', detail: `the excerpt could not be compared (${failureLabel(error)})` }
    }
    return outcomeForStance(relation, stance)
  }
  return hashContent(retrieved.bytes) === source.contentHash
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

async function checkRefetch(
  claimText: string,
  relation: LinkRelation,
  source: SourceRecord,
  read: () => Promise<Retrieved>,
  comparator: ExcerptComparator | undefined,
  signal: AbortSignal,
): Promise<Outcome> {
  let retrieved: Retrieved
  try {
    retrieved = await read()
  } catch (error) {
    signal.throwIfAborted()
    return { outcome: 'unchecked', detail: `the source could not be retrieved (${failureLabel(error)})` }
  }
  signal.throwIfAborted()
  return compareContent(claimText, relation, source, retrieved, comparator, signal)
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
function probeOf(evidence: EvidenceService, claimText: string, { link, source }: LinkedSource, readers: VerifyReaders): Probe {
  const base = { sourceId: source.id, kind: source.kind, locator: source.locator, relation: link.relation }
  switch (source.kind) {
    case 'url': {
      const fetchPage = needed(readers.fetchPage, 'web', source.kind)
      return async signal => ({
        ...base,
        method: 'refetch',
        ...await checkRefetch(claimText, link.relation, source, async () => {
          const result = await fetchPage(source.locator, signal)
          const page = typeof result === 'string' ? { text: result, truncated: false } : result
          return { text: page.text, bytes: page.text, truncated: page.truncated }
        }, readers.compareExcerpt, signal),
      })
    }
    case 'file': {
      const readFile = needed(readers.readFile, 'fs', source.kind)
      return async signal => ({
        ...base,
        method: 'refetch',
        ...await checkRefetch(claimText, link.relation, source, async () => {
          const bytes = await readFile(source.locator, signal)
          return { text: new TextDecoder().decode(bytes), bytes, truncated: false }
        }, readers.compareExcerpt, signal),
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

/**
 * Decide the verdict: a confirmed contradiction, a supporting excerpt that contradicts the claim, or a
 * changed rerun contradicts; a lost supporting excerpt leaves the claim unverified; an unchecked or
 * omitted contradicting source blocks a positive `supported` verdict without erasing a prior `contradicted`.
 */
function decide(checks: readonly SourceCheck[], currentStatus: ClaimStatus, omittedContradiction: boolean): ClaimStatus | undefined {
  const checked = checks.filter(check => check.outcome !== 'unchecked')
  if (checked.length === 0) return undefined
  const contradicted = checked.some(check =>
    (check.relation === 'contradicts' && check.outcome === 'confirmed')
    || (check.relation === 'supports' && check.outcome === 'contradicted')
    || (check.relation === 'supports' && check.method === 'rerun' && check.outcome === 'changed'))
  if (contradicted) return 'contradicted'
  const lostSupport = checked.some(check => check.relation === 'supports' && check.outcome === 'changed')
  if (lostSupport) return 'unverified'
  const uncheckedContradiction = omittedContradiction || checks.some(check => check.relation === 'contradicts' && check.outcome === 'unchecked')
  if (uncheckedContradiction) return currentStatus === 'supported' ? 'unverified' : undefined
  return checked.some(check => check.relation === 'supports' && check.outcome === 'confirmed') ? 'supported' : undefined
}

function selectSources(
  claimId: ClaimId,
  linked: readonly LinkedSource[],
  request: VerifyRequest,
): { readonly selected: readonly LinkedSource[]; readonly omittedContradiction: boolean } {
  if (request.sourceIds === undefined) {
    if (linked.length > request.maxSources) {
      throw new EvidenceError(
        `The claim has ${linked.length} linked sources; one verification checks at most ${request.maxSources}. Pass sourceIds to check a subset of at most ${request.maxSources} sources.`,
        'EVIDENCE_INPUT_INVALID',
        { claimId },
      )
    }
    return { selected: linked, omittedContradiction: false }
  }
  if (request.sourceIds.length === 0) {
    throw new EvidenceError('sourceIds must list at least one linked source', 'EVIDENCE_INPUT_INVALID', { claimId })
  }
  const linkedIds = new Set(linked.map(item => item.source.id))
  const requested = new Set<SourceId>()
  for (const sourceId of request.sourceIds) {
    if (!linkedIds.has(sourceId)) {
      throw new EvidenceError('requested sourceId is not linked to this claim', 'EVIDENCE_SOURCE_NOT_FOUND', { claimId, sourceId })
    }
    requested.add(sourceId)
  }
  const selected = linked.filter(item => requested.has(item.source.id))
  if (selected.length > request.maxSources) {
    throw new EvidenceError(
      `The selected subset has ${selected.length} linked sources; one verification checks at most ${request.maxSources}.`,
      'EVIDENCE_INPUT_INVALID',
      { claimId },
    )
  }
  const omittedContradiction = linked.some(item => item.link.relation === 'contradicts' && !requested.has(item.source.id))
  return { selected, omittedContradiction }
}

/**
 * Verify one claim against its linked sources (or a caller-selected `sourceIds` batch) and record the
 * verdict as a status change with the verifier name `evidence_verify:<methods>`. URL and file sources
 * are re-retrieved without truncation; cited excerpts must still appear and align with the claim text
 * (hash-only sources are compared by SHA-256). An experiment-run source is rerun in an isolated branch
 * environment and must reproduce the stored metrics hash. A confirmed contradicting source, a supporting
 * excerpt that contradicts the claim, or a failed rerun marks the claim `contradicted`; a lost supporting
 * excerpt marks it `unverified`; an unchecked or omitted contradicting source blocks `supported`. Retraction
 * and cancellation are re-checked before committing the status change so in-flight verifications cannot
 * overwrite a retraction or commit after abort.
 * @param evidence - the ledger.
 * @param readers - retrieval functions, optional excerpt comparator, and rerun provider; an absent needed reader fails early.
 * @param request - claim, principal, source bound, optional source subset, and cancellation.
 * @returns the per-source checks and the recorded status.
 * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_VERIFY_RETRACTED`, `EVIDENCE_INPUT_INVALID`,
 * `EVIDENCE_SOURCE_NOT_FOUND`, `EVIDENCE_VERIFY_UNAVAILABLE`, `EVIDENCE_RUN_NOT_FOUND`,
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
  const { selected, omittedContradiction } = selectSources(claim.id, linked, request)
  const probes = selected.map(item => probeOf(evidence, claim.text, item, readers))
  const checks: SourceCheck[] = []
  for (const probe of probes) {
    request.signal.throwIfAborted()
    const check = await probe(request.signal)
    request.signal.throwIfAborted()
    checks.push(check)
  }
  request.signal.throwIfAborted()
  const current = evidence.getClaim(claim.id)
  if (current === undefined) throw new EvidenceError('claim does not exist', 'EVIDENCE_CLAIM_NOT_FOUND', { claimId: claim.id })
  if (current.status === 'retracted') {
    throw new EvidenceError('The claim is retracted and is not verified again.', 'EVIDENCE_VERIFY_RETRACTED', { claimId: claim.id })
  }
  const status = decide(checks, current.status, omittedContradiction)
  if (status === undefined) return { claimId: claim.id, previousStatus: current.status, status: current.status, recorded: false, checks }
  const count = (outcome: CheckOutcome): number => checks.filter(check => check.outcome === outcome).length
  const contradictedCount = count('contradicted')
  const note = contradictedCount === 0
    ? `${count('confirmed')} confirmed, ${count('changed')} changed, ${count('unchecked')} unchecked`
    : `${count('confirmed')} confirmed, ${contradictedCount} contradicted, ${count('changed')} changed, ${count('unchecked')} unchecked`
  request.signal.throwIfAborted()
  const updated = await evidence.setStatus(claim.id, status, {
    actor: request.actor,
    verifier: verifierName(checks.filter(check => check.outcome !== 'unchecked').map(check => check.method)),
    note,
    refuseRetracted: true,
  })
  return { claimId: claim.id, previousStatus: current.status, status: updated.status, recorded: true, checks }
}
