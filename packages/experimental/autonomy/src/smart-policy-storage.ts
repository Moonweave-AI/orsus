/**
 * Durable storage for the unified smart risk audit log (bounded ring retention) and
 * Work Session standing allowances keyed by workspace or session scope.
 * @module @moonweaveai/orsus-experimental-autonomy/smart-policy-storage
 */

import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { z } from 'zod'
import { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import { SessionId } from '@moonweaveai/orsus-session'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/orsus-storage-domain'
import { ResidentId, type PrincipalId } from '@moonweaveai/orsus-experimental-resident/types'
import { allowanceMatcherSchema } from './allowance-schema.ts'
import type { AllowanceMatcher } from './allowance-types.ts'
import { allowanceToolMatches, matcherCovers } from './allowances.ts'
import { similarKeysCover } from './similar.ts'
import {
  matchesPolicyPattern,
  type RiskAuditEntry,
  type RiskImpactScope,
} from './risk-policy.ts'

/** Default maximum persisted risk audit entries retained across restarts. */
export const DEFAULT_DURABLE_RISK_AUDIT_MAX = 2_000

/** Durable allowance record granting repeated execution for ordinary Work Sessions without a Resident id. */
export interface WorkAllowanceRecord {
  /** Stable record identifier. */
  readonly id: string
  /** Owning scope key (for example `workspace:/abs/path` or `session:<id>`). */
  readonly scopeKey: string
  /** Grant lifetime: `'session'` covers one session; `'always'` persists across sessions in the scope. */
  readonly scope: 'session' | 'always'
  /** Session id when `scope === 'session'`. */
  readonly sessionId?: SessionId | undefined
  /** Tool name or capability umbrella covered by this grant. */
  readonly toolName: string
  /** Key of the calls it covers (for example `bash:npm install`, see `similarScopeOf`); absent on a tool-wide record. */
  readonly pattern?: string | undefined
  /** Argument matcher restricting which invocations are covered. */
  readonly matcher: AllowanceMatcher
  /** Person who granted it; absent when none was known, and on records stored without one. */
  readonly grantedBy?: PrincipalId | undefined
  /** Epoch milliseconds when granted. */
  readonly createdAt: number
}

const riskAuditRecordSchema: z.ZodType<RiskAuditEntry> = z.object({
  timestamp: z.number().int().nonnegative(),
  sessionId: z.string().min(1).transform(value => SessionId(value)),
  residentId: z.string().min(1).transform(value => ResidentId(value)).optional(),
  toolName: z.string().min(1),
  callId: z.string().min(1).transform(value => ToolCallId(value)).optional(),
  mode: z.enum(['ask', 'auto', 'full']),
  tier: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  riskLevel: z.enum(['low', 'medium', 'high', 'critical']),
  impactScope: z.string().min(1) as z.ZodType<RiskImpactScope>,
  decision: z.enum(['auto-approved', 'escalated', 'denied']),
  rule: z.string().min(1),
  reason: z.string(),
  reviewerOutcome: z.enum(['allow', 'ask', 'deny', 'uncertain', 'skipped']).optional(),
})

const workAllowanceRecordSchema: z.ZodType<WorkAllowanceRecord> = z.object({
  id: z.string().min(1),
  scopeKey: z.string().min(1),
  scope: z.enum(['session', 'always']),
  sessionId: z.string().min(1).transform(value => SessionId(value)).optional(),
  toolName: z.string().min(1),
  pattern: z.string().min(1).optional(),
  matcher: allowanceMatcherSchema,
  grantedBy: z.string().min(1).optional(),
  createdAt: z.number().int().nonnegative(),
})

/**
 * Dedicated storage domain (`autonomy_smart_policy`, v1) holding the bounded ring of
 * persisted {@link RiskAuditEntry} records and durable Work Session allowances.
 */
export const smartPolicyDomainSpec = defineDomain({
  name: 'autonomy_smart_policy',
  version: 1,
  tables: {
    risk_audit_entries: domainTable<string, RiskAuditEntry>(riskAuditRecordSchema),
    work_allowances: domainTable<string, WorkAllowanceRecord>(workAllowanceRecordSchema),
  },
})

/**
 * Derive a stable scope key for durable Work Session allowances from workspace roots or the Session id.
 * @param sessionId - active Session id.
 * @param writeRoots - workspace root paths for this Session.
 * @returns canonical scope key (`workspace:<abs>` or `session:<id>`).
 */
export function workSessionScopeKey(sessionId: SessionId, writeRoots: readonly string[]): string {
  const firstRoot = writeRoots.find(root => root.trim().length > 0)
  if (firstRoot !== undefined) {
    return `workspace:${resolve(firstRoot)}`
  }
  return `session:${sessionId}`
}

/**
 * Durable ring-bounded store for {@link RiskAuditEntry} records backed by `autonomy_smart_policy`.
 * Hydrates existing records at startup and serializes writes/pruning without blocking tool execution.
 */
export class DurableRiskAuditStore {
  private readonly orderedKeys: string[] = []
  private readonly records = new Map<string, RiskAuditEntry>()
  private sequence = 0
  private chain: Promise<unknown> = Promise.resolve()
  private closed = false

  /**
   * @param domain - opened `autonomy_smart_policy` storage domain.
   * @param maxEntries - maximum entries retained in the ring (defaults to {@link DEFAULT_DURABLE_RISK_AUDIT_MAX}).
   */
  constructor(
    private readonly domain: Domain<typeof smartPolicyDomainSpec>,
    private readonly maxEntries: number = DEFAULT_DURABLE_RISK_AUDIT_MAX,
  ) {
    const existing = [...domain.table('risk_audit_entries').entries()]
      .sort(([left], [right]) => left.localeCompare(right))
    for (const [key, entry] of existing) {
      this.orderedKeys.push(key)
      this.records.set(key, entry)
    }
    this.sequence = existing.length
  }

  /**
   * Return all hydrated and live audit entries in chronological order.
   * @param sessionId - optional Session id filter.
   * @returns chronological {@link RiskAuditEntry} list.
   */
  entries(sessionId?: SessionId): readonly RiskAuditEntry[] {
    const out: RiskAuditEntry[] = []
    for (const key of this.orderedKeys) {
      const entry = this.records.get(key)
      if (entry === undefined) continue
      if (sessionId !== undefined && entry.sessionId !== sessionId) continue
      out.push(entry)
    }
    return out
  }

  /**
   * Append one audit entry and schedule durable persistence with bounded ring pruning.
   * @param entry - structured risk audit entry to persist.
   */
  record(entry: RiskAuditEntry): void {
    if (this.closed) return
    this.sequence += 1
    const key = `${String(Math.max(0, Math.floor(entry.timestamp))).padStart(16, '0')}:${String(this.sequence).padStart(8, '0')}:${randomUUID().slice(0, 8)}`
    this.orderedKeys.push(key)
    this.records.set(key, entry)
    const evicted: string[] = []
    while (this.orderedKeys.length > this.maxEntries) {
      const oldest = this.orderedKeys.shift()
      if (oldest !== undefined) {
        this.records.delete(oldest)
        evicted.push(oldest)
      }
    }
    const work = this.chain.then(async () => {
      if (this.closed) return
      const table = this.domain.table('risk_audit_entries')
      await table.put(key, entry)
      for (const staleKey of evicted) {
        await table.delete(staleKey)
      }
    })
    this.chain = work.catch(() => undefined)
  }

  /** Wait for all queued audit writes to commit to durable storage. */
  async flush(): Promise<void> {
    await this.chain
  }

  /** Stop accepting new writes and wait for in-flight commits before domain close. */
  async dispose(): Promise<void> {
    this.closed = true
    await this.chain
  }
}

/**
 * Durable and session-scoped allowance store for ordinary Work Sessions without a Resident id.
 */
export class WorkAllowanceStore {
  private readonly sessionRecords = new Map<string, WorkAllowanceRecord[]>()
  private chain: Promise<unknown> = Promise.resolve()
  private closed = false

  /**
   * @param domain - opened `autonomy_smart_policy` storage domain.
   * @param now - clock returning epoch milliseconds.
   */
  constructor(
    private readonly domain: Domain<typeof smartPolicyDomainSpec>,
    private readonly now: () => number,
  ) {}

  private newRecord(input: Omit<WorkAllowanceRecord, 'id' | 'createdAt'>): WorkAllowanceRecord {
    return {
      id: randomUUID(),
      scopeKey: input.scopeKey,
      scope: input.scope,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      toolName: input.toolName,
      ...(input.pattern === undefined ? {} : { pattern: input.pattern }),
      matcher: input.matcher,
      ...(input.grantedBy === undefined ? {} : { grantedBy: input.grantedBy }),
      createdAt: this.now(),
    }
  }

  /**
   * Record an in-memory session-scoped allowance for one ordinary Work Session.
   * @param input - scope key, session id, tool name, optional pattern, and argument matcher.
   * @returns the created {@link WorkAllowanceRecord}.
   */
  grantSession(input: {
    readonly scopeKey: string
    readonly sessionId: SessionId
    readonly toolName: string
    readonly pattern?: string | undefined
    readonly matcher: AllowanceMatcher
    readonly grantedBy?: PrincipalId | undefined
  }): WorkAllowanceRecord {
    const record = this.newRecord({ ...input, scope: 'session' })
    const list = this.sessionRecords.get(input.sessionId) ?? []
    list.push(record)
    this.sessionRecords.set(input.sessionId, list)
    return record
  }

  /**
   * Persist a durable `'always'` allowance keyed on `scopeKey` (for example workspace root) so it survives restarts.
   * @param input - scope key, tool name, optional pattern, and argument matcher.
   * @returns the persisted {@link WorkAllowanceRecord}.
   */
  grantDurable(input: {
    readonly scopeKey: string
    readonly toolName: string
    readonly pattern?: string | undefined
    readonly matcher: AllowanceMatcher
    readonly grantedBy?: PrincipalId | undefined
  }): Promise<WorkAllowanceRecord> {
    const run = this.chain.then(async () => {
      const record = this.newRecord({ ...input, scope: 'always' })
      if (!this.closed) {
        await this.domain.table('work_allowances').put(record.id, record)
      }
      return record
    })
    this.chain = run.catch(() => undefined)
    return run
  }

  /**
   * Store the answer of a person for all calls similar to the approved one, as one record for each key.
   * @param input - scope key, Session, tool of the approved call, keys, lifetime, and person.
   */
  async grantSimilar(input: {
    readonly scopeKey: string
    readonly sessionId: SessionId
    readonly toolName: string
    readonly keys: readonly string[]
    readonly scope: 'session' | 'always'
    readonly grantedBy?: PrincipalId | undefined
  }): Promise<void> {
    const { scope, sessionId, keys, ...rest } = input
    for (const pattern of keys) {
      const record = { ...rest, pattern, matcher: { kind: 'any' } as const }
      if (scope === 'session') this.grantSession({ ...record, sessionId })
      else await this.grantDurable(record)
    }
  }

  /**
   * Find the answers that together cover every key of a call.
   * @param query - scope key, Session, and keys of the pending call.
   * @returns the record that covers the first key, or undefined when a key is not covered.
   */
  findSimilar(query: {
    readonly scopeKey: string
    readonly sessionId: SessionId
    readonly keys: readonly string[]
  }): WorkAllowanceRecord | undefined {
    const records = [
      ...this.sessionRecords.get(query.sessionId) ?? [],
      ...this.listDurable().filter(record => record.scopeKey === query.scopeKey || record.scopeKey === `session:${query.sessionId}`),
    ]
    const patterns = records.flatMap(record => record.pattern === undefined ? [] : [record.pattern])
    if (!similarKeysCover(patterns, query.keys)) return undefined
    const first = query.keys.slice(0, 1)
    return records.find(record => record.pattern !== undefined && similarKeysCover([record.pattern], first))
  }

  /**
   * Take back one stored answer.
   * @param id - record id.
   * @returns true when a stored answer with this id existed.
   */
  revokeDurable(id: string): Promise<boolean> {
    const run = this.chain.then(async () => {
      const table = this.domain.table('work_allowances')
      if (this.closed || table.get(id) === undefined) return false
      await table.delete(id)
      return true
    })
    this.chain = run.catch(() => undefined)
    return run
  }

  /**
   * Find the first matching session or durable allowance covering a Work Session tool invocation.
   * @param query - scope key, session id, tool name, parsed arguments, and optional canonical pattern key.
   * @returns matching {@link WorkAllowanceRecord}, or `undefined` when none covers the call.
   */
  findCovering(query: {
    readonly scopeKey: string
    readonly sessionId: SessionId
    readonly toolName: string
    readonly arguments: unknown
    readonly patternKey?: string | undefined
  }): WorkAllowanceRecord | undefined {
    const covers = (record: WorkAllowanceRecord): boolean => {
      if (!allowanceToolMatches(record.toolName, query.toolName)) return false
      if (record.pattern !== undefined) {
        return query.patternKey !== undefined && matchesPolicyPattern(record.pattern, query.patternKey)
      }
      return matcherCovers(record.matcher, query.arguments)
    }

    const sessionList = this.sessionRecords.get(query.sessionId)
    if (sessionList !== undefined) {
      for (const record of sessionList) {
        if (covers(record)) return record
      }
    }

    for (const [, record] of this.domain.table('work_allowances').entries()) {
      if (record.scope !== 'always') continue
      if (record.scopeKey !== query.scopeKey && record.scopeKey !== `session:${query.sessionId}`) continue
      if (covers(record)) return record
    }
    return undefined
  }

  /**
   * List durable Work Session allowances, optionally filtered by `scopeKey`.
   * @param scopeKey - optional workspace or session scope key.
   * @returns persisted durable allowances newest-first.
   */
  listDurable(scopeKey?: string): readonly WorkAllowanceRecord[] {
    return [...this.domain.table('work_allowances').entries()]
      .map(([, record]) => record)
      .filter(record => scopeKey === undefined || record.scopeKey === scopeKey)
      .sort((left, right) => right.createdAt - left.createdAt)
  }

  /**
   * Drop in-memory session-scoped allowances when a Session disposes.
   * @param sessionId - disposed Session id.
   */
  disposeSession(sessionId: SessionId): void {
    this.sessionRecords.delete(sessionId)
  }

  /** Stop accepting durable writes and wait for pending commits before domain close. */
  async dispose(): Promise<void> {
    this.closed = true
    this.sessionRecords.clear()
    await this.chain
  }
}
