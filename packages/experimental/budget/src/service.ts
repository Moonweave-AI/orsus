/**
 * Budget ledger service: accounts, usage rows, and derived breakers.
 * @module @moonweaveai/cantilune-experimental-budget/service
 */

import type { Context } from '@moonweaveai/cordis'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { lastAssistantStreamChunk, type GenerateOptions, type StreamChunk, type TokenUsage } from '@moonweaveai/cantilune-llm'
import type {} from '@moonweaveai/cantilune-llm-retry/types'
import type {} from '@moonweaveai/cantilune-session-projection'
import type {} from '@moonweaveai/cantilune-token-meter'
import type {} from '@moonweaveai/cantilune-agent'
import { admitResidentModelCall, residentBindingForSession, type ResidentBindingService } from '@moonweaveai/cantilune-experimental-resident'
import type { ResidentId, ResidentView } from '@moonweaveai/cantilune-experimental-resident/types'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/cantilune-session'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { BudgetAccountId } from './types.ts'
import { BudgetError } from './errors.ts'
import { dailyMicros, DEFAULT_LIMIT_RATIOS, followDailyLimit, limitsFromDaily, limitState, ownerKey } from './ledger.ts'
import { environmentUsageKey, humanResetKey, modelUsageKey, type budgetAccountDomainSpec, type budgetEntryDomainSpec } from './schema.ts'
import type {
  BudgetAccount, BudgetAccountInput, BudgetAttribution, BudgetEntry, BudgetLimitState,
  BudgetEnvironmentUsage, BudgetOwner, BudgetService, BudgetUsage, ResidentAccountTerms,
} from './types.ts'
import { beginTurn, noteRetry, noteSample, turnCharge, type OpenTurn, type UsageTotals } from './usage.ts'

/** Daily cost limits that resident charters approved, in US dollars. */
export interface CharterDailyLimits {
  /**
   * Read the current charter's limit.
   * @param residentRef - resident id.
   * @returns the limit, or `undefined` when the current charter names none.
   */
  current(residentRef: string): number | undefined
  /**
   * Read the limit of the newest charter revision that names one.
   * @param residentRef - resident id.
   * @returns the limit, or `undefined` when no revision named one.
   */
  lastNamed(residentRef: string): number | undefined
}

/** Where a missing token-usage projection or a rejected turn is reported. */
export interface BudgetLog {
  /**
   * Report one ledger failure. The turn that produced it is already logged.
   * @param message - what was not recorded and which account or session it concerns.
   */
  error(message: string): void
}

/** Same-process dependencies of {@link BudgetServiceImpl}. */
export interface BudgetServiceDeps {
  /** Clock for `isTripped`, `state`, and `reset` when the caller omits `at`. */
  readonly clock: Pick<Clock, 'now'>
  /** Breaker window in minutes. The plugin checks this before construction. */
  readonly breakerWindowMinutes: number
  /**
   * Cumulative provider tokens. Omitted, reads the token meter's `tokenUsage` projection.
   * @param session - session whose totals to read.
   * @returns totals, or `undefined` when the projection is not registered.
   */
  totalsOf?: ((session: Session) => UsageTotals | undefined) | undefined
  /** Failure log. Omitted, uses `ctx.logger`. */
  log?: BudgetLog | undefined
  /** Terms for accounts created by {@link BudgetService.ensureResidentAccount}. Omitted, none is created. */
  residentBackfill?: ResidentAccountTerms | undefined
}

/** One turn this process saw start, with the resident that pays for it. */
interface TrackedTurn {
  readonly residentId: ResidentId
  readonly open: OpenTurn
}

/**
 * `ctx.budget`. Charges write `budget_entry` only. `isTripped` sums those rows.
 */
export class BudgetServiceImpl implements BudgetService {
  private readonly windowMs: number
  private readonly clock: Pick<Clock, 'now'>
  private readonly totalsOf: (session: Session) => UsageTotals | undefined
  private readonly log: BudgetLog
  private readonly turns = new Map<string, TrackedTurn>()
  private readonly sources: BudgetAttribution[] = []
  private readonly pending = new Set<Promise<void>>()
  private readonly backfill: ResidentAccountTerms | undefined
  private charterLimits: CharterDailyLimits | undefined
  private closed = false

  /**
   * @param ctx - host context. The token-usage projection is read from it unless `deps.totalsOf` is set.
   * @param accounts - open `budget_account` domain.
   * @param entries - open `budget_entry` domain.
   * @param bindings - resident session ownership.
   * @param deps - clock, window, and optional test replacements for totals and logging.
   */
  constructor(
    private readonly ctx: Context,
    private readonly accountDomain: Domain<typeof budgetAccountDomainSpec>,
    private readonly entryDomain: Domain<typeof budgetEntryDomainSpec>,
    private readonly bindings: ResidentBindingService,
    deps: BudgetServiceDeps,
  ) {
    this.clock = deps.clock
    this.windowMs = deps.breakerWindowMinutes * 60_000
    this.totalsOf = deps.totalsOf ?? (session =>
      this.ctx.sessionProjections.snapshot(session, ['tokenUsage']).values.tokenUsage)
    this.log = deps.log ?? { error: (message) => { this.ctx.logger.error(message) } }
    this.backfill = deps.residentBackfill
  }

  /**
   * Enforce the daily cost limit of each resident's current charter on that resident's account. Every read and
   * admission applies it at once; {@link storeCharterLimits} makes the stored row match. When the current charter
   * names none, each limit is the stricter of the stored one and the one the last named value gives, so a limit
   * that was approved but not yet stored stays in force.
   * @param limits - charter daily cost limits by resident.
   * @returns a disposer that returns to the stored limits.
   */
  followCharterLimits(limits: CharterDailyLimits): () => void {
    this.charterLimits = limits
    return () => { this.charterLimits = undefined }
  }

  /**
   * Store the limits a resident's current charter names on the resident account, keeping entries and reset markers.
   * @param residentId - resident whose charter may have changed.
   * @returns after the write settles. A failed write is logged; the charter limit stays enforced.
   */
  storeCharterLimits(residentId: ResidentId): Promise<void> {
    if (this.closed) return Promise.resolve()
    const key = ownerKey({ kind: 'resident', ref: residentId })
    return this.track(this.accountDomain.transaction((tx) => {
      const table = tx.table('accounts')
      const row = [...table.entries()].find(([, account]) => ownerKey(account.owner) === key)?.[1]
      if (row === undefined) return
      const { account } = this.underCharter(row)
      if (account !== row) table.put(account.id, account)
    }).catch((error: unknown) => {
      this.log.error(`budget: the charter limits of resident '${residentId}' could not be stored; they stay enforced: ${String(error)}`)
    }))
  }

  /** Stop intake. In-flight writes stay the caller's to drain. */
  close(): void {
    this.closed = true
  }

  /**
   * Wait for usage writes started before {@link close}.
   * @returns after those writes settle. A write that failed has already been logged.
   */
  async drain(): Promise<void> {
    await Promise.allSettled(this.pending)
  }

  /**
   * Fold one committed session event. A resident Session, and a subagent or fork Session descended from one,
   * charges on `turn/end` when this process saw that turn's `turn/start`; the rows keep that Session's id. Other
   * sessions are ignored.
   * A recording failure is logged and does not reject the caller.
   * @param session - session that committed the event.
   * @param event - committed event.
   * @returns after a charge write settles, or immediately when the event records nothing.
   */
  observe(session: Session, event: SessionEvent): Promise<void> {
    if (this.closed) return Promise.resolve()
    switch (event.type) {
      case 'turn/start':
        return this.openTurn(session, event.data.turn)
      case 'turn/end':
        return this.closeTurn(session, event)
      case 'llm/retry-started':
        return this.retry(session.id, event.data.turn, event.data.step)
      case 'assistant/message':
      case 'assistant/attempt':
        return this.sample(session.id, event)
      default:
        return Promise.resolve()
    }
  }

  /** @inheritdoc */
  async createAccount(input: BudgetAccountInput): Promise<BudgetAccount> {
    this.assertOpen()
    requireText(input.id, 'account id')
    requireText(input.owner.ref, 'owner ref')
    requireCount(input.daily, 'daily')
    requireCount(input.monthly, 'monthly')
    requireCount(input.breakerRate, 'breakerRate')
    const key = ownerKey(input.owner)
    const stored: BudgetAccount = {
      id: input.id,
      owner: input.owner,
      daily: input.daily,
      monthly: input.monthly,
      breakerRate: input.breakerRate,
    }
    return this.accountDomain.transaction((tx) => {
      const table = tx.table('accounts')
      if (table.get(input.id) !== undefined) {
        throw new BudgetError(`budget account '${input.id}' already exists`, 'BUDGET_ACCOUNT_EXISTS')
      }
      for (const account of table.entries()) {
        if (ownerKey(account[1].owner) === key) {
          throw new BudgetError(
            `budget account for ${input.owner.kind} '${input.owner.ref}' already exists`,
            'BUDGET_ACCOUNT_EXISTS',
          )
        }
      }
      table.put(input.id, stored)
      return stored
    })
  }

  /**
   * Check a resident's paying accounts before its new model step. The Session or its nearest bound ancestor names the
   * resident, so subagent and fork steps need the same account. Other Sessions are unchanged.
   * @param session - exact Session of the Agent being admitted.
   * @param turn - turn whose project attribution is checked.
   * @throws BudgetError when the resident has no account, a paying account refuses new spending, or the service
   *   has stopped.
   * @throws Error when a parent Session needed to name the resident cannot be read.
   */
  admitSession(session: Session, turn: number): void {
    this.assertOpen()
    const residentId = this.residentOf(session)
    if (residentId === undefined) return
    this.assertResidentAdmissible(residentId)
    for (const owner of this.ownersFor({ residentId, sessionId: session.id, turn })) {
      const account = this.accountFor(owner)
      if (account !== undefined) this.assertAdmissible(account.id)
    }
  }

  /**
   * Check a model request before it reaches a provider, including requests made outside an agent step. Both the
   * initiating Agent and the Session stamped on the request must have admissible resident accounts when they name
   * one, directly or through their parent chain. A stamped Session that is not live is resolved from stored headers.
   * @param options - the model request.
   * @param next - dispatches the request.
   * @returns the dispatched stream. A refusal decided from stored headers is thrown when the stream is first read.
   * @throws BudgetError when a named resident's account refuses new spending, or the service has stopped.
   * @throws Error when a parent Session needed to name the resident cannot be read.
   */
  admitModelCall(options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    return admitResidentModelCall(this.ctx, this.bindings, options, (residentId) => {
      this.assertResidentAdmissible(residentId)
    }, next)
  }

  /** @inheritdoc */
  admissionRefusal(residentId: ResidentId): string | undefined {
    if (this.closed) return 'Budget service is closed.'
    const account = this.accountFor({ kind: 'resident', ref: residentId })
    if (account === undefined) {
      return 'Resident has no budget account. Create one, or configure budget `residentBackfill` and restart.'
    }
    return account.closed === true ? `Resident budget account '${account.id}' is closed.` : this.spendRefusal(account.id)?.message
  }

  /** @inheritdoc */
  async ensureResidentAccount(resident: Pick<ResidentView, 'id' | 'charter'>): Promise<BudgetAccount | undefined> {
    const owner = { kind: 'resident', ref: resident.id } as const
    const existing = this.accountFor(owner)
    if (existing !== undefined || this.backfill === undefined) return existing
    const limits = limitsFromDaily(
      resident.charter.budget.dailyCostLimitUsd ?? this.backfill.dailyCostLimitUsd, this.backfill)
    if (limits === undefined) {
      throw new BudgetError('the daily cost limit does not fit an account', 'BUDGET_INPUT_INVALID')
    }
    try {
      return await this.createAccount({ id: BudgetAccountId(`budget-${resident.id}`), owner, ...limits })
    } catch (error) {
      // A concurrent call may have created the account after the check above.
      const created = this.accountFor(owner)
      if (created === undefined) throw error
      return created
    }
  }

  /**
   * Create the missing accounts of existing residents and store charter limit changes on the existing ones. Archived
   * residents are skipped; repeating the pass changes nothing. A resident whose account cannot be created is logged and
   * does not stop the pass.
   * @param residents - stored residents.
   * @returns the ids still without an account.
   */
  async backfillResidents(residents: readonly ResidentView[]): Promise<readonly ResidentId[]> {
    const missing: ResidentId[] = []
    for (const resident of residents) {
      if (resident.state === 'archived') continue
      try {
        if (await this.ensureResidentAccount(resident) === undefined) missing.push(resident.id)
        else await this.storeCharterLimits(resident.id)
      } catch (error) {
        this.log.error(`budget: the account of resident '${resident.id}' could not be created: ${String(error)}`)
        missing.push(resident.id)
      }
    }
    return missing
  }

  /** @inheritdoc */
  closeAccount(id: BudgetAccountId): Promise<BudgetAccount> {
    return this.setAccountClosed(id, true)
  }

  /** @inheritdoc */
  reopenAccount(id: BudgetAccountId): Promise<BudgetAccount> {
    return this.setAccountClosed(id, false)
  }

  /** @inheritdoc */
  assertAdmissible(id: BudgetAccountId): void {
    const account = this.getAccount(id)
    if (account === undefined) throw missing(id)
    if (account.closed === true) {
      throw new BudgetError(`budget account '${id}' is closed`, 'BUDGET_ACCOUNT_CLOSED')
    }
    const refusal = this.spendRefusal(id)
    if (refusal !== undefined) throw refusal
  }

  /**
   * Why an open account refuses new spending now: a charter limit that cannot be enforced, or recorded spend over a
   * daily or monthly limit or past the breaker rate.
   */
  private spendRefusal(id: BudgetAccountId): BudgetError | undefined {
    const row = this.accountDomain.table('accounts').get(id)
    if (row !== undefined && this.underCharter(row).unusable) {
      return new BudgetError(
        `Budget account '${id}': the charter daily cost limit cannot be enforced; lower it.`, 'BUDGET_INPUT_INVALID')
    }
    const { dailyExceeded, monthlyExceeded, tripped } = this.evaluate(id, this.clock.now())
    const over = (what: string) => new BudgetError(`Budget account '${id}' ${what}.`, 'BUDGET_LIMIT_EXCEEDED')
    if (dailyExceeded) return over('has spent more than its daily limit')
    if (monthlyExceeded) return over('has spent more than its monthly limit')
    return tripped ? over('has a tripped spending-rate breaker') : undefined
  }

  /**
   * One stored account under its resident's charter. While the charter's daily limit equals the stored one, the
   * stored limits stand; otherwise they follow the charter as {@link followDailyLimit} describes. The same object
   * is returned when nothing changes.
   */
  private underCharter(account: BudgetAccount): { readonly account: BudgetAccount; readonly unusable: boolean } {
    if (account.owner.kind !== 'resident') return { account, unusable: false }
    const ratios = this.backfill ?? DEFAULT_LIMIT_RATIOS
    const current = this.charterLimits?.current(account.owner.ref)
    const usd = current ?? this.charterLimits?.lastNamed(account.owner.ref)
    if (usd === undefined || dailyMicros(usd) === account.daily) return { account, unusable: false }
    const followed = followDailyLimit(account, usd, ratios)
    if (current !== undefined) {
      return followed === undefined ? { account, unusable: true } : { account: followed, unusable: false }
    }
    return { account: followed === undefined ? account : stricter(account, followed), unusable: false }
  }

  private async setAccountClosed(id: BudgetAccountId, closed: boolean): Promise<BudgetAccount> {
    this.assertOpen()
    return this.accountDomain.transaction((tx) => {
      const accounts = tx.table('accounts')
      const current = accounts.get(id)
      if (current === undefined) throw missing(id)
      const updated = { ...current, closed }
      accounts.put(id, updated)
      return updated
    })
  }

  /** @inheritdoc */
  getAccount(id: BudgetAccountId): BudgetAccount | undefined {
    this.assertOpen()
    const row = this.accountDomain.table('accounts').get(id)
    return row === undefined ? undefined : this.underCharter(row).account
  }

  /** @inheritdoc */
  accountFor(owner: BudgetOwner): BudgetAccount | undefined {
    this.assertOpen()
    const key = ownerKey(owner)
    for (const [, account] of this.accountDomain.table('accounts').entries()) {
      if (ownerKey(account.owner) === key) return this.underCharter(account).account
    }
    return undefined
  }

  /** @inheritdoc */
  isTripped(id: BudgetAccountId, at: Date = this.clock.now()): boolean {
    return this.evaluate(id, at).tripped
  }

  /** @inheritdoc */
  state(id: BudgetAccountId, at: Date = this.clock.now()): BudgetLimitState {
    return this.evaluate(id, at)
  }

  /** @inheritdoc */
  async reset(id: BudgetAccountId, actor: string, sessionId: SessionId, at: Date = this.clock.now()): Promise<BudgetEntry> {
    this.assertOpen()
    if (this.getAccount(id) === undefined) throw missing(id)
    requireText(actor, 'actor')
    requireText(sessionId, 'session id')
    const entry: BudgetEntry = {
      accountId: id,
      at: requireEpoch(at, 'reset time'),
      tokensIn: 0,
      tokensOut: 0,
      costMicros: 0,
      sessionId,
      reason: 'human-reset',
    }
    await this.entryDomain.table('entries').put(humanResetKey(id, entry.at), entry)
    return entry
  }

  /** @inheritdoc */
  async recordUsage(usage: BudgetUsage): Promise<readonly BudgetEntry[]> {
    this.assertOpen()
    requireText(usage.residentId, 'resident id')
    requireText(usage.sessionId, 'session id')
    requireCount(usage.turn, 'turn')
    requireCount(usage.at, 'usage time')
    requireCount(usage.tokensIn, 'tokensIn')
    requireCount(usage.tokensOut, 'tokensOut')
    requireCount(usage.costMicros, 'costMicros')
    const owners = this.ownersFor(usage)
    const found: BudgetAccount[] = []
    for (const owner of owners) {
      const account = this.accountFor(owner)
      if (account === undefined) {
        this.log.error(`budget: no ${owner.kind} account for '${owner.ref}'; that share was not recorded`)
      } else {
        found.push(account)
      }
    }
    if (found.length === 0) return []
    const rows = found.map(account => ({
      key: modelUsageKey(account.id, usage.sessionId, usage.turn),
      entry: {
        accountId: account.id,
        at: usage.at,
        tokensIn: usage.tokensIn,
        tokensOut: usage.tokensOut,
        costMicros: usage.costMicros,
        sessionId: usage.sessionId,
        reason: 'model-usage' as const,
      },
    }))
    await this.entryDomain.transaction((tx) => {
      const table = tx.table('entries')
      for (const row of rows) table.put(row.key, row.entry)
    })
    return rows.map(row => row.entry)
  }

  /** @inheritdoc */
  async recordEnvironmentUsage(usage: BudgetEnvironmentUsage): Promise<BudgetEntry | undefined> {
    this.assertOpen()
    requireText(usage.owner.ref, 'owner ref')
    requireText(usage.environmentId, 'environment id')
    requireCount(usage.at, 'usage time')
    requireAmount(usage.cpuSeconds, 'cpuSeconds')
    requireAmount(usage.gpuSeconds, 'gpuSeconds')
    if (usage.diskMiB !== undefined) requireAmount(usage.diskMiB, 'diskMiB')
    const account = this.accountFor(usage.owner)
    if (account === undefined) {
      this.log.error(`budget: no ${usage.owner.kind} account for '${usage.owner.ref}'; environment usage of '${usage.environmentId}' was not recorded`)
      return undefined
    }
    const key = environmentUsageKey(account.id, usage.environmentId, usage.at)
    // Two samples at one instant add up instead of one replacing the other.
    return await this.entryDomain.transaction((tx) => {
      const table = tx.table('entries')
      const earlier = table.get(key)?.environment
      const diskMiB = usage.diskMiB ?? earlier?.diskMiB
      const entry: BudgetEntry = {
        accountId: account.id,
        at: usage.at,
        tokensIn: 0,
        tokensOut: 0,
        costMicros: 0,
        reason: 'environment-usage',
        environment: {
          environmentId: usage.environmentId,
          cpuSeconds: usage.cpuSeconds + (earlier?.cpuSeconds ?? 0),
          gpuSeconds: usage.gpuSeconds + (earlier?.gpuSeconds ?? 0),
          ...(diskMiB === undefined ? {} : { diskMiB }),
        },
      }
      table.put(key, entry)
      return entry
    })
  }

  /** @inheritdoc */
  registerAttribution(source: BudgetAttribution): () => void {
    this.assertOpen()
    this.sources.push(source)
    let active = true
    return () => {
      if (!active) return
      active = false
      const index = this.sources.lastIndexOf(source)
      /* v8 ignore next -- a live registration is still in the source list. */
      if (index !== -1) this.sources.splice(index, 1)
    }
  }

  /** @inheritdoc */
  entries(id: BudgetAccountId): readonly BudgetEntry[] {
    this.assertOpen()
    return this.entriesOf(id).sort((left, right) => left.at - right.at || left.reason.localeCompare(right.reason))
  }

  private residentOf(session: Session): ResidentId | undefined {
    return residentBindingForSession(this.bindings, session, id => this.ctx.get('sessions')?.get(id))?.residentId
  }

  private assertResidentAdmissible(residentId: ResidentId): void {
    this.assertOpen()
    const account = this.accountFor({ kind: 'resident', ref: residentId })
    if (account === undefined) {
      throw new BudgetError(String(this.admissionRefusal(residentId)), 'BUDGET_ACCOUNT_REQUIRED')
    }
    this.assertAdmissible(account.id)
  }

  private openTurn(session: Session, turn: number): Promise<void> {
    this.turns.delete(session.id)
    let residentId: ResidentId | undefined
    try {
      residentId = this.residentOf(session)
    } catch (error) {
      this.log.error(`budget: session '${session.id}' turn ${turn} cannot be attributed and was not recorded: ${String(error)}`)
      return Promise.resolve()
    }
    if (residentId === undefined) return Promise.resolve()
    const baseline = this.totalsOf(session)
    if (baseline === undefined) {
      this.log.error('budget: token usage projection is not registered; resident usage was not recorded')
      return Promise.resolve()
    }
    this.turns.set(session.id, { residentId, open: beginTurn(turn, baseline) })
    return Promise.resolve()
  }

  private closeTurn(session: Session, event: SessionEvent<'turn/end'>): Promise<void> {
    const tracked = this.turns.get(session.id)
    if (tracked === undefined || tracked.open.turn !== event.data.turn) return Promise.resolve()
    this.turns.delete(session.id)
    const { residentId, open: state } = tracked
    if (!Number.isSafeInteger(event.time) || event.time < 0) {
      this.log.error(`budget: session '${session.id}' turn ${state.turn} has no usable event time and was not recorded`)
      return Promise.resolve()
    }
    return this.track(this.finishTurn(session, residentId, event.time, state).catch((error: unknown) => {
      this.log.error(`budget: recording session '${session.id}' turn ${state.turn} failed: ${String(error)}`)
    }))
  }

  /** Keep a write that reports its own failure visible to {@link drain}. */
  private track(task: Promise<void>): Promise<void> {
    this.pending.add(task)
    void task.finally(() => { this.pending.delete(task) })
    return task
  }

  private async finishTurn(session: Session, residentId: ResidentId, at: number, state: OpenTurn): Promise<void> {
    const current = this.totalsOf(session)
    if (current === undefined) {
      this.log.error('budget: token usage projection is not registered; resident usage was not recorded')
      return
    }
    const result = turnCharge(state, current)
    switch (result.kind) {
      case 'empty':
        return
      case 'invalid':
        this.log.error(`budget: session '${session.id}' turn ${state.turn} usage was not recorded because a provider fee was invalid`)
        return
      case 'regressed':
        this.log.error(`budget: session '${session.id}' turn ${state.turn} usage was not recorded because token totals moved backwards`)
        return
      case 'charge':
        await this.recordUsage({
          residentId,
          sessionId: session.id,
          turn: state.turn,
          at,
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
          costMicros: result.costMicros,
        })
        return
      /* v8 ignore start -- TurnCharge.kind is empty|invalid|regressed|charge. */
      default:
        return assertNever(result)
      /* v8 ignore stop */
    }
  }

  private retry(sessionId: string, turn: number, step: number): Promise<void> {
    const tracked = this.turns.get(sessionId)
    if (tracked === undefined) return Promise.resolve()
    this.turns.set(sessionId, { ...tracked, open: noteRetry(tracked.open, turn, step) })
    return Promise.resolve()
  }

  private sample(sessionId: string, event: SessionEvent<'assistant/message' | 'assistant/attempt'>): Promise<void> {
    const usage = usageOf(event)
    if (usage === undefined) return Promise.resolve()
    const tracked = this.turns.get(sessionId)
    if (tracked === undefined) return Promise.resolve()
    this.turns.set(sessionId, { ...tracked, open: noteSample(tracked.open, event.data.turn, event.data.step, usage) })
    return Promise.resolve()
  }

  private evaluate(id: BudgetAccountId, at: Date): BudgetLimitState {
    this.assertOpen()
    const account = this.getAccount(id)
    if (account === undefined) throw missing(id)
    return limitState({
      entries: this.entriesOf(id),
      at: requireEpoch(at, 'query time'),
      windowMs: this.windowMs,
      daily: account.daily,
      monthly: account.monthly,
      breakerRate: account.breakerRate,
    })
  }

  private entriesOf(id: BudgetAccountId): BudgetEntry[] {
    const rows: BudgetEntry[] = []
    for (const [, entry] of this.entryDomain.table('entries').entries()) {
      if (entry.accountId === id) rows.push(entry)
    }
    return rows
  }

  private ownersFor(usage: Pick<BudgetUsage, 'residentId' | 'sessionId' | 'turn'>): BudgetOwner[] {
    const owners: BudgetOwner[] = [{ kind: 'resident', ref: usage.residentId }]
    const circle = this.firstRef(source => source.circleOf(usage.residentId))
    if (circle !== undefined) owners.push({ kind: 'circle', ref: circle })
    const project = this.firstRef(source => source.projectOf(usage.sessionId, usage.turn))
    if (project !== undefined) owners.push({ kind: 'project', ref: project })
    return owners
  }

  private firstRef(read: (source: BudgetAttribution) => string | undefined): string | undefined {
    for (const source of this.sources) {
      const value = read(source)
      if (value !== undefined && value.length > 0) return value
    }
    return undefined
  }

  private assertOpen(): void {
    if (this.closed) throw new BudgetError('budget service is closed', 'BUDGET_CLOSED')
  }
}

/** Each limit's lower value; `stored` itself when `followed` lowers none. */
function stricter(stored: BudgetAccount, followed: BudgetAccount): BudgetAccount {
  const daily = Math.min(stored.daily, followed.daily)
  const monthly = Math.min(stored.monthly, followed.monthly)
  const breakerRate = Math.min(stored.breakerRate, followed.breakerRate)
  return daily === stored.daily && monthly === stored.monthly && breakerRate === stored.breakerRate
    ? stored
    : { ...followed, daily, monthly, breakerRate }
}

function missing(id: BudgetAccountId): BudgetError {
  return new BudgetError(`budget account '${id}' does not exist`, 'BUDGET_ACCOUNT_NOT_FOUND')
}

function requireCount(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new BudgetError(`${label} must be a non-negative safe integer`, 'BUDGET_INPUT_INVALID')
  }
}

function requireAmount(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new BudgetError(`${label} must be a non-negative finite number`, 'BUDGET_INPUT_INVALID')
  }
}

function requireText(value: string, label: string): void {
  if (value.length === 0) throw new BudgetError(`${label} must not be empty`, 'BUDGET_INPUT_INVALID')
}

function requireEpoch(at: Date, label: string): number {
  const ms = at.getTime()
  if (!Number.isSafeInteger(ms) || ms < 0) {
    throw new BudgetError(`${label} must be a valid time`, 'BUDGET_INPUT_INVALID')
  }
  return ms
}

function usageOf(event: SessionEvent<'assistant/message' | 'assistant/attempt'>): TokenUsage | undefined {
  if (event.type === 'assistant/message') {
    return event.data.usage ?? lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
  }
  return lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
}
