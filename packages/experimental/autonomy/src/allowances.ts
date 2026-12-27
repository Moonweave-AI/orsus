/**
 * Service Provider of `ctx.autonomyAllowances` over the `autonomy_allowances` table of the `autonomy_cap` domain.
 * @module @moonweaveai/orsus-experimental-autonomy/allowances
 */

import { createHash, randomUUID } from 'node:crypto'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { PrincipalId, ResidentId, ResidentView } from '@moonweaveai/orsus-experimental-resident/types'
import {
  ALWAYS_ALLOWANCE_MS, AllowanceId, HOUR_ALLOWANCE_MS, ONCE_ALLOWANCE_MS,
  type AllowanceCall, type AllowanceChange, type AllowanceFilter, type AllowanceMatcher, type AllowanceRecord, type AllowanceStatus,
  type AutonomyAllowanceService, type GrantAllowanceRequest, type SimilarCall,
} from './allowance-types.ts'
import type { autonomyCapDomainSpec } from './caps-schema.ts'
import { AllowanceClosed, AllowanceInvalid, AllowanceNotFound } from './errors.ts'
import { similarKeysCover } from './similar.ts'

/** Dependencies of {@link AutonomyAllowances}. */
export interface AutonomyAllowancesOptions {
  /** The opened `autonomy_cap` domain, closed by the caller after {@link AutonomyAllowances.dispose}. */
  readonly domain: Domain<typeof autonomyCapDomainSpec>
  /** Time source of grants, expiry, and the sweep. */
  readonly clock: Clock
  /** Reads the current view of a resident. */
  readonly resident: (id: ResidentId) => ResidentView | undefined
  /** Reads the exact durable resident binding of a Session. */
  readonly boundResident: (session: SessionId) => ResidentId | undefined
  /** Lifetime of a `session` allowance in milliseconds, so a Session left open does not hold one forever. */
  readonly sessionLifetimeMs: number
  /** How long an ended record stays listed before the sweep deletes it, in milliseconds. */
  readonly retentionMs: number
  /** Receives each committed change; must not throw. */
  readonly notify: (change: AllowanceChange) => void
}

/** Canonical UI capability umbrellas mapped to the runtime tools they authorize. */
const CAPABILITY_UMBRELLA_TOOLS: Readonly<Record<string, ReadonlySet<string>>> = {
  'run-code': new Set(['bash', 'pwsh', 'run_code']),
  'terminal-input': new Set(['terminal_send']),
  'plugin-write': new Set(['workspace_act', 'write', 'edit', 'str_replace_editor']),
  'widen-run': new Set(['working_directory', 'environment']),
}

/**
 * Whether an allowance granted for `grantedTool` covers a runtime call to `callTool`.
 * Matches exact tool names as well as canonical UI capability umbrellas (`run-code`, `terminal-input`,
 * `plugin-write`, `widen-run`).
 * @param grantedTool - tool name or capability umbrella recorded on the allowance.
 * @param callTool - runtime tool name being invoked.
 * @returns true when the allowance covers the tool.
 */
export function allowanceToolMatches(grantedTool: string, callTool: string): boolean {
  if (grantedTool === callTool) return true
  return CAPABILITY_UMBRELLA_TOOLS[grantedTool]?.has(callTool) === true
}

/**
 * Whether a matcher covers a call's arguments.
 * @param matcher - the allowance's matcher.
 * @param args - parsed model arguments.
 * @returns true when the call is covered.
 */
export function matcherCovers(matcher: AllowanceMatcher, args: unknown): boolean {
  switch (matcher.kind) {
    case 'any': return true
    case 'arguments': return createHash('sha256').update(JSON.stringify(args ?? null)).digest('hex') === matcher.sha256
    case 'operation': {
      const value = typeof args === 'object' && args !== null ? (args as Record<string, unknown>)[matcher.field] : undefined
      return value === matcher.value
    }
    // Similar calls are matched by their keys, see `useSimilar`.
    case 'similar': return false
    default: return assertNever(matcher)
  }
}

function assertNever(value: never): never {
  throw new TypeError(`unknown allowance matcher ${JSON.stringify(value)}`)
}

/** Stores allowances. Writes run one at a time, so two concurrent calls cannot spend the same `once` allowance. */
export class AutonomyAllowances implements AutonomyAllowanceService {
  private chain: Promise<unknown> = Promise.resolve()
  private closed = false

  /** @param options - dependencies. */
  constructor(private readonly options: AutonomyAllowancesOptions) {}

  /** Refuse further changes and wait for changes in progress, before the domain closes. */
  async dispose(): Promise<void> {
    this.closed = true
    await this.chain
  }

  private get table() {
    return this.options.domain.table('autonomy_allowances')
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new AllowanceClosed())
    const run = this.chain.then(() => {
      if (this.closed) throw new AllowanceClosed()
      return work()
    })
    this.chain = run.catch(() => undefined)
    return run
  }

  private now(): number {
    return this.options.clock.now().getTime()
  }

  /** @inheritdoc */
  statusOf(record: AllowanceRecord): AllowanceStatus {
    if (record.revokedAt !== undefined) return 'revoked'
    if (record.usesLeft !== undefined && record.usesLeft <= 0) return 'used'
    if (record.expiredAt !== undefined || record.expiresAt <= this.now()) return 'expired'
    return 'active'
  }

  /** @inheritdoc */
  grant(request: GrantAllowanceRequest): Promise<AllowanceRecord> {
    return this.serial(async () => {
      const { scope, residentId, sessionId } = request
      const resident = this.options.resident(residentId)
      if (resident === undefined || resident.state === 'archived') throw new AllowanceInvalid(`resident '${residentId}' is missing or archived.`)
      const crossSession = scope === 'hour' || scope === 'always'
      if (crossSession && sessionId !== undefined) throw new AllowanceInvalid(`a ${scope} allowance covers every Session of the resident; omit the Session.`)
      if (!crossSession) {
        if (sessionId === undefined) {
          // A `once` allowance is spent by one call, so it needs no Session: an approved draft may name none.
          if (scope === 'session') throw new AllowanceInvalid(`a ${scope} allowance needs the Session it covers.`)
        } else if (this.options.boundResident(sessionId) !== residentId) {
          throw new AllowanceInvalid(`Session '${sessionId}' is not bound to resident '${residentId}'.`)
        }
      }
      if (request.toolName.length === 0) throw new AllowanceInvalid('the tool name is empty.')
      const now = this.now()
      const lifetimeMs = scope === 'always'
        ? ALWAYS_ALLOWANCE_MS
        : scope === 'hour'
          ? HOUR_ALLOWANCE_MS
          : scope === 'once'
            ? ONCE_ALLOWANCE_MS
            : this.options.sessionLifetimeMs
      const record: AllowanceRecord = {
        id: AllowanceId(randomUUID()),
        scope,
        residentId,
        ...crossSession || sessionId === undefined ? {} : { sessionId },
        toolName: request.toolName,
        matcher: request.matcher ?? { kind: 'any' },
        createdAt: now,
        expiresAt: now + lifetimeMs,
        ...scope === 'once' ? { usesLeft: 1 } : {},
        ...request.grantedBy === undefined ? {} : { grantedBy: request.grantedBy },
        approvalRef: request.approvalRef,
        uses: 0,
      }
      await this.table.put(record.id, record)
      this.options.notify({ kind: 'granted', allowance: record })
      return record
    })
  }

  /** @inheritdoc */
  use(call: AllowanceCall): Promise<AllowanceRecord | undefined> {
    return this.serial(async () => {
      const covering = this.records()
        .filter(record => record.residentId === call.residentId && allowanceToolMatches(record.toolName, call.toolName)
          && this.statusOf(record) === 'active'
          && (record.scope === 'hour' || record.scope === 'always' || record.sessionId === call.sessionId
            || (record.scope === 'once' && record.sessionId === undefined))
          && (call.oneTimeOnly !== true || (record.scope === 'once' && record.matcher.kind === 'arguments'))
          && matcherCovers(record.matcher, call.arguments))
        .sort((left, right) => left.createdAt - right.createdAt)[0]
      return covering === undefined ? undefined : this.countUse(covering)
    })
  }

  /** @inheritdoc */
  useSimilar(call: SimilarCall): Promise<AllowanceRecord | undefined> {
    return this.serial(async () => {
      const live = this.records().flatMap(record => record.residentId === call.residentId && record.matcher.kind === 'similar'
        && this.statusOf(record) === 'active' && (record.sessionId === undefined || record.sessionId === call.sessionId)
        ? [{ record, keys: record.matcher.keys }]
        : [])
      if (!similarKeysCover(live.flatMap(({ keys }) => keys), call.keys)) return undefined
      const covering = live.find(({ keys }) => similarKeysCover(keys, call.keys.slice(0, 1)))
      return covering === undefined ? undefined : this.countUse(covering.record)
    })
  }

  private async countUse(covering: AllowanceRecord): Promise<AllowanceRecord> {
    const used: AllowanceRecord = {
      ...covering,
      uses: covering.uses + 1,
      lastUsedAt: this.now(),
      ...covering.usesLeft === undefined ? {} : { usesLeft: covering.usesLeft - 1 },
    }
    await this.table.put(used.id, used)
    this.options.notify({ kind: 'used', allowance: used })
    return used
  }

  /** @inheritdoc */
  revoke(id: AllowanceId, by: PrincipalId): Promise<AllowanceRecord> {
    return this.serial(async () => {
      const record = this.table.get(id)
      if (record === undefined) throw new AllowanceNotFound(id)
      if (record.revokedAt !== undefined) return record
      return await this.end(record, by)
    })
  }

  /** @inheritdoc */
  revokeResident(residentId: ResidentId): Promise<readonly AllowanceRecord[]> {
    return this.serial(async () => {
      const revoked: AllowanceRecord[] = []
      for (const record of this.records()) {
        if (record.residentId === residentId && this.statusOf(record) === 'active') revoked.push(await this.end(record, 'system'))
      }
      return revoked
    })
  }

  private async end(record: AllowanceRecord, by: PrincipalId): Promise<AllowanceRecord> {
    const ended: AllowanceRecord = { ...record, revokedAt: this.now(), revokedBy: by }
    await this.table.put(ended.id, ended)
    this.options.notify({ kind: 'revoked', allowance: ended })
    return ended
  }

  private records(): AllowanceRecord[] {
    return [...this.table.entries()].map(([, record]) => record)
  }

  /** @inheritdoc */
  list(filter: AllowanceFilter = {}): readonly AllowanceRecord[] {
    return this.records()
      .filter(record => (filter.residentId === undefined || record.residentId === filter.residentId)
        && (filter.includeEnded === true || this.statusOf(record) === 'active'))
      .sort((left, right) => right.createdAt - left.createdAt)
  }

  /**
   * Expire the allowances given "for this session", when another job starts in it. Allowances for one hour or for
   * good stay. Runs in order with `grant` and `use`, so a call of the new job cannot spend one.
   * @param sessionId - the Session.
   * @returns the allowances that ended.
   */
  endSession(sessionId: SessionId): Promise<readonly AllowanceRecord[]> {
    return this.serial(async () => {
      const ended: AllowanceRecord[] = []
      for (const record of this.records()) {
        if (record.scope !== 'session' || record.sessionId !== sessionId || this.statusOf(record) !== 'active') continue
        const marked: AllowanceRecord = { ...record, expiredAt: this.now() }
        await this.table.put(marked.id, marked)
        this.options.notify({ kind: 'expired', allowance: marked })
        ended.push(marked)
      }
      return ended
    })
  }

  /** @inheritdoc */
  get(id: AllowanceId): AllowanceRecord | undefined {
    return this.table.get(id)
  }

  /** @inheritdoc */
  sweep(): Promise<readonly AllowanceRecord[]> {
    return this.serial(async () => {
      const now = this.now()
      const expired: AllowanceRecord[] = []
      for (const record of this.records()) {
        const endedAt = record.revokedAt ?? record.expiredAt ?? (record.usesLeft === 0 ? record.lastUsedAt : undefined)
        if (endedAt !== undefined && now - endedAt > this.options.retentionMs) {
          await this.table.delete(record.id)
        } else if (record.expiredAt === undefined && record.revokedAt === undefined && this.statusOf(record) === 'expired') {
          const marked: AllowanceRecord = { ...record, expiredAt: now }
          await this.table.put(marked.id, marked)
          this.options.notify({ kind: 'expired', allowance: marked })
          expired.push(marked)
        }
      }
      return expired
    })
  }
}
