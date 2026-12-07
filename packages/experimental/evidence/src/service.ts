/**
 * `ctx.evidence`: claim ledger over the `evidence` storage domain.
 * @module @moonweaveai/cantilune-experimental-evidence/service
 */

import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import type { z } from 'zod'
import { formatBibTeX, formatCslJson } from './bibliography.ts'
import { EvidenceError } from './errors.ts'
import {
  ClaimId,
  MAX_EPOCH_MS,
  RUN_TUPLE_FIELDS,
  RunId,
  claimIdOf,
  isContentHash,
  isValidCommit,
  isValidEpochMs,
  isValidImageDigest,
  sourceIdOf,
  type LinkRelation,
  type SourceId,
  type ClaimStatus,
  type RunTupleField,
} from './ids.ts'
import { buildProvJsonLd } from './prov.ts'
import { redactCommand, sensitiveNameMatcher } from './redact.ts'
import { buildRoCrate } from './ro-crate.ts'
import { missingRunFields } from './run-tuple.ts'
import {
  claimRecordSchema,
  claimSourceKey,
  claimSourceRecordSchema,
  runRecordSchema,
  statusChangeKey,
  statusChangeRecordSchema,
  sourceRecordSchema,
  type EvidenceDomain,
} from './schema.ts'
import type { LedgerSnapshot } from './snapshot.ts'
import { normalizeLocator, type LocatorPolicy } from './locator.ts'
import type {
  ClaimFilter,
  ClaimInput,
  ClaimRecord,
  ClaimSourceRecord,
  CslItem,
  EvidenceActor,
  EvidenceService,
  ExportScope,
  LinkInput,
  ProvJsonLdDocument,
  RoCrateDocument,
  RoCrateOptions,
  RunInput,
  EvidenceRunRecord,
  SourceInput,
  SourceRecord,
  StatusChangeRecord,
  StatusUpdate,
} from './types.ts'

/** One source a new claim cites, with the relation it is cited under. */
interface RequestedLink {
  readonly source: SourceRecord
  readonly relation: LinkRelation
}

/** Validated limits the service enforces. */
export interface EvidenceLimits {
  /** Longest accepted claim text, in UTF-16 code units. */
  readonly maxClaimTextChars: number
  /** Longest accepted source excerpt, in UTF-16 code units. */
  readonly maxExcerptChars: number
  /** Longest accepted locator, in UTF-16 code units. */
  readonly maxLocatorChars: number
  /** Longest accepted section, figure, seed, or command text, in UTF-16 code units. */
  readonly maxFieldChars: number
  /** Absolute POSIX path prefixes accepted in `file` and `dataset` locators as agent-environment paths. */
  readonly agentPathPrefixes: readonly string[]
  /** Lowercase names that refuse a URL locator carrying them as parameters and whose values are redacted from run commands. */
  readonly sensitiveParams: readonly string[]
}

/** Same-process dependencies of {@link EvidenceServiceImpl}. */
export interface EvidenceServiceOptions {
  /** Opened `evidence` domain; the caller closes it after {@link EvidenceServiceImpl.dispose}. */
  readonly domain: EvidenceDomain
  /** Validated limits. */
  readonly limits: EvidenceLimits
  /** Clock stamping creation, link, retrieval defaults, and crate publication times. */
  readonly clock: Clock
  /** Run id minter; defaults to a random UUID. */
  readonly newRunId?: (() => RunId) | undefined
}

function invalid(message: string): EvidenceError {
  return new EvidenceError(message, 'EVIDENCE_INPUT_INVALID')
}

/**
 * Parse a record with the durable schema of its table so that every accepted write reopens.
 * The message names the failing fields and never their values.
 */
function checked<T>(schema: z.ZodType<T>, what: string, record: T): T {
  const result = schema.safeParse(record)
  if (result.success) return result.data
  const fields = [...new Set(result.error.issues.map(issue => issue.path.map(String).join('.')))].join(', ')
  throw invalid(`${what} is invalid at: ${fields}`)
}

function compareClaims(a: ClaimRecord, b: ClaimRecord): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

/** Copy of `base` with every defined property of `patch` applied. */
function withDefined<T extends object>(base: T, patch: Partial<T>): T {
  const result = { ...base }
  for (const key of Object.keys(patch) as (keyof T)[]) {
    const value = patch[key]
    if (value !== undefined) result[key] = value
  }
  return result
}

/** Fail loudly when a stored `experiment-run` source names a run row that is gone. */
function requireRun(run: EvidenceRunRecord | undefined, runId: RunId): EvidenceRunRecord {
  if (run === undefined) throw new EvidenceError('a stored source names a run that is missing from the ledger', 'EVIDENCE_RUN_NOT_FOUND', { runId })
  return run
}

function requireClaim(claim: ClaimRecord | undefined, claimId: ClaimId): ClaimRecord {
  if (claim === undefined) throw new EvidenceError('claim does not exist', 'EVIDENCE_CLAIM_NOT_FOUND', { claimId })
  return claim
}

function byId<T extends { readonly id: string }>(items: Iterable<T>): T[] {
  return [...items].sort((a, b) => a.id.localeCompare(b.id))
}

/** Claim ledger implementation behind `ctx.evidence`. */
export class EvidenceServiceImpl implements EvidenceService {
  private readonly domain: EvidenceDomain
  private readonly limits: EvidenceLimits
  private readonly clock: Clock
  private readonly newRunId: () => RunId
  private readonly locatorPolicy: LocatorPolicy
  private readonly isSensitiveName: (name: string) => boolean
  private closed = false

  /**
   * @param options - opened domain, limits, clock, and optional run id minter.
   */
  constructor(options: EvidenceServiceOptions) {
    this.domain = options.domain
    this.limits = options.limits
    this.locatorPolicy = {
      maxChars: options.limits.maxLocatorChars,
      agentPathPrefixes: options.limits.agentPathPrefixes,
      sensitiveParams: options.limits.sensitiveParams,
    }
    this.isSensitiveName = sensitiveNameMatcher(options.limits.sensitiveParams)
    this.clock = options.clock
    this.newRunId = options.newRunId ?? (() => RunId(`run-${randomUUID()}`))
  }

  /**
   * Refuse all later operations; the caller then closes the domain.
   * @returns resolution once the service is closed.
   */
  dispose(): Promise<void> {
    this.closed = true
    return Promise.resolve()
  }

  addSource(input: SourceInput): Promise<SourceRecord> {
    return this.guard(() => {
      this.validateSourceFields(input)
      const locator = normalizeLocator(input.kind, input.locator, this.locatorPolicy)
      const identity = { ...input, locator }
      const id = sourceIdOf(identity)
      const retrievedAt = input.retrievedAt ?? this.nowMs()
      return this.domain.transaction((tx) => {
        const sources = tx.table('sources')
        const existing = sources.get(id)
        if (existing !== undefined) return existing
        if (input.kind === 'experiment-run' && tx.table('runs').get(RunId(locator)) === undefined) {
          throw new EvidenceError('an experiment-run source must name a recorded run', 'EVIDENCE_RUN_NOT_FOUND', { runId: RunId(locator) })
        }
        const record: SourceRecord = {
          id,
          kind: input.kind,
          locator,
          contentHash: input.contentHash,
          retrievedAt,
          ...(input.excerpt === undefined ? {} : { excerpt: input.excerpt }),
          ...(input.page === undefined ? {} : { page: input.page }),
          ...(input.section === undefined ? {} : { section: input.section }),
          ...(input.figure === undefined ? {} : { figure: input.figure }),
        }
        const stored = checked(sourceRecordSchema, 'source', record)
        sources.put(id, stored)
        return stored
      })
    })
  }

  recordRun(input: RunInput): Promise<EvidenceRunRecord> {
    return this.guard(async () => {
      const safe = this.redactRun(input)
      this.validateRunFields(safe)
      const record = checked(runRecordSchema, 'run', { id: this.newRunId(), ...safe })
      await this.domain.table('runs').put(record.id, record)
      return record
    })
  }

  updateRun(id: RunId, input: RunInput): Promise<EvidenceRunRecord> {
    return this.guard(() => {
      const safe = this.redactRun(input)
      this.validateRunFields(safe)
      return this.domain.transaction((tx) => {
        const runs = tx.table('runs')
        const current = runs.get(id)
        if (current === undefined) throw new EvidenceError('run does not exist', 'EVIDENCE_RUN_NOT_FOUND', { runId: id })
        for (const field of [...RUN_TUPLE_FIELDS, 'patchHash'] as const) {
          const value = safe[field]
          const held = current[field]
          if (value !== undefined && held !== undefined && held !== value) {
            throw new EvidenceError(`run field \`${field}\` already holds a different value`, 'EVIDENCE_RUN_FIELD_SET', { runId: id, field })
          }
        }
        const next = withDefined(current, safe)
        if (next.startedAt !== undefined && next.endedAt !== undefined && next.endedAt < next.startedAt) {
          throw invalid('endedAt must not precede startedAt')
        }
        const stored = checked(runRecordSchema, 'run', next)
        runs.put(id, stored)
        return stored
      })
    })
  }

  addClaim(input: ClaimInput): Promise<ClaimRecord> {
    return this.guard(() => {
      const text = input.text.trim()
      if (text.length === 0 || text.length > this.limits.maxClaimTextChars) {
        throw invalid(`claim text must hold 1 to ${this.limits.maxClaimTextChars} characters`)
      }
      if (!(input.confidence >= 0 && input.confidence <= 1)) throw invalid('confidence must be within [0, 1]')
      if (!Number.isInteger(input.seq) || input.seq < 0) throw invalid('seq must be a non-negative integer')
      this.validateText('verifier', input.verifier)
      this.validateActor('createdBy', input.createdBy)
      this.validateText('session', input.session, true)
      const id = claimIdOf(input.kind, text)
      const linkedAt = this.nowMs()
      return this.domain.transaction((tx) => {
        const sources = tx.table('sources')
        const claims = tx.table('claims')
        const links = tx.table('claim_sources')
        const requested = (input.sources ?? []).map(({ sourceId, relation = 'supports' }) => {
          const source = sources.get(sourceId)
          if (source === undefined) throw new EvidenceError('source does not exist', 'EVIDENCE_SOURCE_NOT_FOUND', { claimId: id, sourceId })
          return { source, relation }
        })
        const existing = claims.get(id)
        if (input.kind === 'result') {
          this.requireCompleteRuns(id, requested, runId => tx.table('runs').get(runId), existing === undefined)
        }
        const claim: ClaimRecord = existing ?? checked(claimRecordSchema, 'claim', {
          id,
          text,
          kind: input.kind,
          status: input.status ?? 'unverified',
          confidence: input.confidence,
          createdBy: input.createdBy,
          session: input.session,
          seq: input.seq,
          createdAt: linkedAt,
          ...(input.verifier === undefined ? {} : { verifier: input.verifier }),
        })
        if (existing === undefined) {
          claims.put(id, claim)
          const initial = checked(statusChangeRecordSchema, 'status change', {
            claimId: id,
            index: 0,
            status: claim.status,
            confidence: claim.confidence,
            changedBy: input.createdBy,
            changedAt: linkedAt,
            ...(input.verifier === undefined ? {} : { verifier: input.verifier }),
          })
          tx.table('claim_status_changes').put(statusChangeKey(id, 0), initial)
        }
        for (const { source, relation } of requested) {
          const link: ClaimSourceRecord = { claimId: id, sourceId: source.id, relation, linkedAt, linkedBy: input.createdBy }
          const key = claimSourceKey(link)
          if (links.get(key) === undefined) links.put(key, checked(claimSourceRecordSchema, 'link', link))
        }
        return claim
      })
    })
  }

  linkSource(input: LinkInput): Promise<ClaimSourceRecord> {
    const { claimId, sourceId, relation = 'supports', actor } = input
    return this.guard(() => {
      this.validateActor('actor', actor)
      const linkedAt = this.nowMs()
      return this.domain.transaction((tx) => {
        const claim = tx.table('claims').get(claimId)
        if (claim === undefined) throw new EvidenceError('claim does not exist', 'EVIDENCE_CLAIM_NOT_FOUND', { claimId })
        const source = tx.table('sources').get(sourceId)
        if (source === undefined) throw new EvidenceError('source does not exist', 'EVIDENCE_SOURCE_NOT_FOUND', { claimId, sourceId })
        if (claim.kind === 'result') {
          this.requireCompleteRuns(claimId, [{ source, relation }], runId => tx.table('runs').get(runId), false)
        }
        const link: ClaimSourceRecord = { claimId, sourceId, relation, linkedAt, linkedBy: actor }
        const key = claimSourceKey(link)
        const links = tx.table('claim_sources')
        const existing = links.get(key)
        if (existing !== undefined) return existing
        const stored = checked(claimSourceRecordSchema, 'link', link)
        links.put(key, stored)
        return stored
      })
    })
  }

  setStatus(claimId: ClaimId, status: ClaimStatus, update: StatusUpdate): Promise<ClaimRecord> {
    return this.guard(() => {
      if (update.confidence !== undefined && !(update.confidence >= 0 && update.confidence <= 1)) {
        throw invalid('confidence must be within [0, 1]')
      }
      this.validateText('verifier', update.verifier)
      this.validateText('note', update.note)
      this.validateActor('actor', update.actor)
      const changedAt = this.nowMs()
      return this.domain.transaction((tx) => {
        const claims = tx.table('claims')
        const current = claims.get(claimId)
        if (current === undefined) throw new EvidenceError('claim does not exist', 'EVIDENCE_CLAIM_NOT_FOUND', { claimId })
        if (update.refuseRetracted === true && current.status === 'retracted') {
          throw new EvidenceError('The claim is retracted and is not verified again.', 'EVIDENCE_VERIFY_RETRACTED', { claimId })
        }
        const { verifier: _previous, ...unverified } = current
        const next = checked(claimRecordSchema, 'claim', {
          ...unverified,
          status,
          confidence: update.confidence ?? current.confidence,
          ...(update.verifier === undefined ? {} : { verifier: update.verifier }),
        })
        const history = tx.table('claim_status_changes')
        let index = 0
        while (history.get(statusChangeKey(claimId, index)) !== undefined) index += 1
        const change = checked(statusChangeRecordSchema, 'status change', {
          claimId,
          index,
          status,
          previousStatus: current.status,
          confidence: next.confidence,
          changedBy: update.actor,
          changedAt,
          ...(update.verifier === undefined ? {} : { verifier: update.verifier }),
          ...(update.note === undefined ? {} : { note: update.note }),
        })
        claims.put(claimId, next)
        history.put(statusChangeKey(claimId, index), change)
        return next
      })
    })
  }

  getClaim(id: ClaimId): ClaimRecord | undefined {
    this.assertOpen()
    return this.domain.table('claims').get(id)
  }

  getSource(id: SourceId): SourceRecord | undefined {
    this.assertOpen()
    return this.domain.table('sources').get(id)
  }

  getRun(id: RunId): EvidenceRunRecord | undefined {
    this.assertOpen()
    return this.domain.table('runs').get(id)
  }

  listClaims(filter: ClaimFilter = {}): readonly ClaimRecord[] {
    this.assertOpen()
    return [...this.domain.table('claims').entries()]
      .map(([, claim]) => claim)
      .filter(claim =>
        (filter.kind === undefined || claim.kind === filter.kind)
        && (filter.status === undefined || claim.status === filter.status)
        && (filter.session === undefined || claim.session === filter.session))
      .sort(compareClaims)
  }

  statusHistory(claimId: ClaimId): readonly StatusChangeRecord[] {
    this.assertOpen()
    return [...this.domain.table('claim_status_changes').entries()]
      .map(([, change]) => change)
      .filter(change => change.claimId === claimId)
      .sort((a, b) => a.index - b.index)
  }

  linksOf(claimId: ClaimId): readonly ClaimSourceRecord[] {
    this.assertOpen()
    return [...this.domain.table('claim_sources').entries()]
      .map(([, link]) => link)
      .filter(link => link.claimId === claimId)
      .sort((a, b) => a.linkedAt - b.linkedAt || a.sourceId.localeCompare(b.sourceId) || a.relation.localeCompare(b.relation))
  }

  exportProvJsonLd(scope: ExportScope = {}): ProvJsonLdDocument {
    return buildProvJsonLd(this.snapshot(scope))
  }

  exportRoCrate(options: RoCrateOptions): RoCrateDocument {
    if (options.name.trim().length === 0 || options.description.trim().length === 0) {
      throw invalid('an RO-Crate needs a name and a description')
    }
    if (!URL.canParse(options.license.id) || options.license.name.trim().length === 0) {
      throw invalid('an RO-Crate license needs an absolute IRI and a name')
    }
    return buildRoCrate(this.snapshot(options), options, this.nowMs())
  }

  exportBibTeX(scope: ExportScope = {}): string {
    return formatBibTeX(this.snapshot(scope).sources)
  }

  exportCslJson(scope: ExportScope = {}): readonly CslItem[] {
    return formatCslJson(this.snapshot(scope).sources)
  }

  private snapshot(scope: ExportScope): LedgerSnapshot {
    this.assertOpen()
    const claimsTable = this.domain.table('claims')
    const claims = scope.claimIds === undefined
      ? byId(this.listClaims())
      : byId([...new Set(scope.claimIds)].map(claimId => requireClaim(claimsTable.get(claimId), claimId)))
    const inScope = new Set<string>(claims.map(claim => claim.id))
    const links = [...this.domain.table('claim_sources').entries()]
      .map(([, link]) => link)
      .filter(link => inScope.has(link.claimId))
      .sort((a, b) => a.claimId.localeCompare(b.claimId) || a.sourceId.localeCompare(b.sourceId) || a.relation.localeCompare(b.relation))
    const sourcesTable = this.domain.table('sources')
    const sources = byId([...new Set(links.map(link => link.sourceId))].map((sourceId) => {
      const source = sourcesTable.get(sourceId)
      if (source === undefined) throw new EvidenceError('a stored link names a source that is missing from the ledger', 'EVIDENCE_SOURCE_NOT_FOUND', { sourceId })
      return source
    }))
    const runsTable = this.domain.table('runs')
    const runs = byId(sources.filter(source => source.kind === 'experiment-run').map((source) => {
      const runId = RunId(source.locator)
      return requireRun(runsTable.get(runId), runId)
    }))
    return { claims, links, sources, runs }
  }

  /**
   * Refuse a supporting link from an incomplete `experiment-run` source to a `result` claim.
   * When `requireOne`, the claim must also cite at least one supporting run.
   */
  private requireCompleteRuns(
    claimId: ClaimId,
    requested: readonly RequestedLink[],
    readRun: (id: RunId) => EvidenceRunRecord | undefined,
    requireOne: boolean,
  ): void {
    const supporting = requested.filter(({ source, relation }) => source.kind === 'experiment-run' && relation === 'supports')
    if (requireOne && supporting.length === 0) {
      throw new EvidenceError('a result claim must cite a supporting experiment-run source', 'EVIDENCE_RUN_SOURCE_REQUIRED', { claimId })
    }
    for (const { source } of supporting) {
      const runId = RunId(source.locator)
      const missingFields: readonly RunTupleField[] = missingRunFields(requireRun(readRun(runId), runId))
      if (missingFields.length > 0) {
        throw new EvidenceError(`run lacks required tuple fields: ${missingFields.join(', ')}`, 'EVIDENCE_RUN_TUPLE_INCOMPLETE', {
          claimId,
          sourceId: source.id,
          runId,
          missingFields,
        })
      }
    }
  }

  private validateSourceFields(input: SourceInput): void {
    if (input.excerpt !== undefined && (input.excerpt.length === 0 || input.excerpt.length > this.limits.maxExcerptChars)) {
      throw invalid(`excerpt must hold 1 to ${this.limits.maxExcerptChars} characters`)
    }
    if (input.page !== undefined && (!Number.isInteger(input.page) || input.page < 1)) throw invalid('page must be a positive integer')
    this.validateText('section', input.section)
    this.validateText('figure', input.figure)
    if (input.retrievedAt !== undefined && !isValidEpochMs(input.retrievedAt)) {
      throw invalid(`retrievedAt must be an epoch millisecond count from 0 to ${MAX_EPOCH_MS}`)
    }
  }

  /** Redact credential-like values from the run command so neither storage nor any later projection holds them. */
  private redactRun(input: RunInput): RunInput {
    if (input.command === undefined) return input
    return { ...input, command: redactCommand(input.command, this.isSensitiveName) }
  }

  private validateActor(field: string, actor: EvidenceActor): void {
    this.validateText(`${field}.id`, actor.id, true)
  }

  private validateRunFields(input: RunInput): void {
    if (input.commit !== undefined && !isValidCommit(input.commit)) throw invalid('commit must be a 40 or 64 digit lowercase hexadecimal object id')
    if (input.imageDigest !== undefined && !isValidImageDigest(input.imageDigest)) throw invalid('imageDigest must be sha256:<64 lowercase hexadecimal digits>')
    for (const field of ['patchHash', 'lockfileHash', 'datasetHash', 'metricsHash'] as const) {
      const value = input[field]
      if (value !== undefined && !isContentHash(value)) throw invalid(`${field} must be 64 lowercase hexadecimal digits`)
    }
    this.validateText('seed', input.seed)
    this.validateText('command', input.command)
    for (const field of ['startedAt', 'endedAt'] as const) {
      const value = input[field]
      if (value !== undefined && !isValidEpochMs(value)) throw invalid(`${field} must be an epoch millisecond count from 0 to ${MAX_EPOCH_MS}`)
    }
    if (input.startedAt !== undefined && input.endedAt !== undefined && input.endedAt < input.startedAt) {
      throw invalid('endedAt must not precede startedAt')
    }
  }

  /** Refuse blank text and, unless `unbounded`, text longer than `maxFieldChars`. */
  private validateText(field: string, value: string | undefined, unbounded = false): void {
    if (value === undefined) return
    if (value.trim().length === 0) throw invalid(`${field} must not be blank`)
    if (!unbounded && value.length > this.limits.maxFieldChars) throw invalid(`${field} must hold at most ${this.limits.maxFieldChars} characters`)
  }

  private nowMs(): number {
    const ms = this.clock.now().getTime()
    if (!isValidEpochMs(ms)) throw invalid(`clock timestamp must be an epoch millisecond count from 0 to ${MAX_EPOCH_MS}`)
    return ms
  }

  private assertOpen(): void {
    if (this.closed) throw new EvidenceError('the evidence service is closed', 'EVIDENCE_CLOSED')
  }

  private async guard<T>(operation: () => Promise<T>): Promise<T> {
    this.assertOpen()
    return await operation()
  }
}
