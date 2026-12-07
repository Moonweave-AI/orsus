/**
 * Budget ledger vocabulary: account identity, entries, and `ctx.budget`.
 * @module @moonweaveai/cantilune-experimental-budget/types
 */

import type { Branded } from '@moonweaveai/cantilune-brand'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { ResidentId, ResidentView } from '@moonweaveai/cantilune-experimental-resident/types'
import type { SessionId } from '@moonweaveai/cantilune-session'

/** Identifies one budget account across restarts. */
export type BudgetAccountId = Branded<'BudgetAccountId'>

/**
 * Brand a budget account id.
 * @param value - id minted by the caller.
 * @returns the same string with its compile-time brand.
 */
export function BudgetAccountId(value: string): BudgetAccountId {
  return brandString<BudgetAccountId>(value)
}

/**
 * Who pays from an account. `ref` is the resident id, circle id, project id,
 * or the caller's global name. The union is closed; switch on `kind` and end
 * with `assertNever`.
 */
export type BudgetOwner =
  | { readonly kind: 'resident'; readonly ref: string }
  | { readonly kind: 'circle'; readonly ref: string }
  | { readonly kind: 'project'; readonly ref: string }
  | { readonly kind: 'global'; readonly ref: string }

/**
 * Why an entry was written. The union is closed; switch on it and end with
 * `assertNever`. `human-reset` is a marker and is not spend. `environment-usage` records metered
 * environment resources, which carry no provider cost and never count toward the daily, monthly, or breaker limits.
 */
export type BudgetEntryReason = 'model-usage' | 'human-reset' | 'environment-usage'

/** Upper bounds, in micros, that derived limits keep. */
export interface BudgetCeilings {
  /** Highest monthly limit a charter change may leave. */
  readonly monthly?: number | undefined
  /** Highest breaker rate a charter change may leave. */
  readonly breakerRate?: number | undefined
}

/** One budget account. Amounts are integer millionths of one US dollar. */
export interface BudgetAccount {
  /** Account id. */
  readonly id: BudgetAccountId
  /**
   * Monthly limit and breaker rate set apart from the daily limit. A charter daily limit change never raises
   * either above its ceiling. Absent until such a change meets a limit that its daily limit does not derive.
   */
  readonly ceilings?: BudgetCeilings | undefined
  /** Closed accounts reject new spending admission; absent means open for existing records. */
  readonly closed?: boolean | undefined
  /** Payer this account belongs to. */
  readonly owner: BudgetOwner
  /** Daily spend limit in micros. Recorded spend above it on the UTC day refuses new spending. */
  readonly daily: number
  /** Monthly spend limit in micros. Recorded spend above it in the UTC month refuses new spending. */
  readonly monthly: number
  /** Spend in the breaker window, in micros, above which {@link BudgetService.isTripped} is true. */
  readonly breakerRate: number
}

/** Fields required to store an account. */
export interface BudgetAccountInput {
  /** Caller-minted id. An empty id is rejected. */
  readonly id: BudgetAccountId
  /** Payer. `ref` must be non-empty. One account per owner. */
  readonly owner: BudgetOwner
  /** Daily cap in micros. */
  readonly daily: number
  /** Monthly cap in micros. */
  readonly monthly: number
  /** Breaker threshold in micros. */
  readonly breakerRate: number
}

/** Terms of an account created for a resident that has none. */
export interface ResidentAccountTerms {
  /** Daily cap in US dollars for a resident whose charter names no daily cost limit. */
  readonly dailyCostLimitUsd: number
  /** The monthly cap is the daily cap times this many days. */
  readonly monthlyDays: number
  /** The breaker threshold is the daily cap times this fraction. */
  readonly breakerDailyFraction: number
}

/** One ledger row. Amounts are non-negative safe integers. */
export interface BudgetEntry {
  /** Account this row charges or resets. */
  readonly accountId: BudgetAccountId
  /** Epoch milliseconds. */
  readonly at: number
  /** Prompt tokens, including cache read and cache write. */
  readonly tokensIn: number
  /** Output tokens. */
  readonly tokensOut: number
  /** Provider cost in micros. Zero when the provider omitted a fee. */
  readonly costMicros: number
  /** Session the row is about. Absent on `environment-usage` rows, which belong to an environment. */
  readonly sessionId?: SessionId | undefined
  /** `model-usage`, `human-reset`, or `environment-usage`. */
  readonly reason: BudgetEntryReason
  /** Metered resources of one environment; present exactly on `environment-usage` rows. */
  readonly environment?: BudgetEnvironmentMeter | undefined
}

/** Resources one environment used, as recorded on an `environment-usage` row. */
export interface BudgetEnvironmentMeter {
  /** Environment that used the resources. */
  readonly environmentId: string
  /** CPU seconds used since the previous row of the same environment. */
  readonly cpuSeconds: number
  /** GPU seconds used since the previous row of the same environment. */
  readonly gpuSeconds: number
  /** Disk in use at the sample instant, in MiB. A gauge: never sum it across rows. Absent when the provider cannot measure it. */
  readonly diskMiB?: number | undefined
}

/** Environment resources charged to one payer's account. */
export interface BudgetEnvironmentUsage {
  /** Payer that owns the environment. */
  readonly owner: BudgetOwner
  /** Environment that used the resources. */
  readonly environmentId: string
  /** Epoch milliseconds of the sample. */
  readonly at: number
  /** CPU seconds used since the previous sample. Non-negative and finite. */
  readonly cpuSeconds: number
  /** GPU seconds used since the previous sample. Non-negative and finite. */
  readonly gpuSeconds: number
  /** Disk in use at the sample instant, in MiB. Omitted when the provider cannot measure it. */
  readonly diskMiB?: number | undefined
}

/** One resident turn's provider usage, charged to every paying account. */
export interface BudgetUsage {
  /** Resident whose session produced the usage. */
  readonly residentId: ResidentId
  /** Session the turn belongs to. */
  readonly sessionId: SessionId
  /** Turn number from `turn/end`. */
  readonly turn: number
  /** Epoch milliseconds of the usage. */
  readonly at: number
  /** Prompt tokens, including cache read and cache write. */
  readonly tokensIn: number
  /** Output tokens. */
  readonly tokensOut: number
  /** Provider cost in micros. */
  readonly costMicros: number
}

/** Spend of one account at one instant. */
export interface BudgetLimitState {
  /** True when window spend is above `breakerRate`. */
  readonly tripped: boolean
  /** Model-usage micros inside the breaker window and after the latest human reset. */
  readonly windowSpendMicros: number
  /** Model-usage micros on the UTC day of the query instant. */
  readonly dailySpendMicros: number
  /** Model-usage micros in the UTC month of the query instant. */
  readonly monthlySpendMicros: number
  /** True when {@link dailySpendMicros} is above the account's daily cap. */
  readonly dailyExceeded: boolean
  /** True when {@link monthlySpendMicros} is above the account's monthly cap. */
  readonly monthlyExceeded: boolean
}

/**
 * Tells the ledger which circle and project also pay for a resident turn.
 * The first registered source that returns a non-empty ref wins.
 */
export interface BudgetAttribution {
  /**
   * Circle that shares this resident's model spend.
   * @param residentId - resident that produced the usage.
   * @returns the circle id, or `undefined` when the resident has no circle.
   */
  circleOf(residentId: ResidentId): string | undefined
  /**
   * Project charged for this turn.
   * @param sessionId - session that produced the usage.
   * @param turn - turn number.
   * @returns the project id, or `undefined` when the turn has no project.
   */
  projectOf(sessionId: SessionId, turn: number): string | undefined
}

/**
 * Ledger of model spend and per-account spending-rate breakers.
 * A tripped breaker is visible only on that account.
 */
export interface BudgetService {
  /**
   * Store an account. Amounts are integer micros.
   * @param input - id, owner, and caps.
   * @returns the stored account.
   * @throws BudgetError `BUDGET_INPUT_INVALID` when an id, ref, or amount is unusable.
   * @throws BudgetError `BUDGET_ACCOUNT_EXISTS` when the id or owner is already stored.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   */
  createAccount(input: BudgetAccountInput): Promise<BudgetAccount>

  /**
   * Close spending admission idempotently, retaining the account id and all usage history.
   * Delayed accounting through `recordUsage` remains accepted.
   * @param id - account to close.
   * @returns the closed account.
   * @throws BudgetError when the account is missing or the service has stopped.
   */
  closeAccount(id: BudgetAccountId): Promise<BudgetAccount>

  /**
   * Reopen spending admission idempotently without resetting spend or breaker history.
   * The caller owns approval of the new engagement.
   * @param id - account to reopen.
   * @returns the open account.
   * @throws BudgetError when the account is missing or the service has stopped.
   */
  reopenAccount(id: BudgetAccountId): Promise<BudgetAccount>

  /**
   * Refuse new spending on an account that is missing, closed, over its daily or monthly limit, or has a tripped
   * breaker, judged from recorded spend at the service clock. Accounting of admitted work uses `recordUsage` instead.
   * @param id - account admitting work.
   * @throws BudgetError `BUDGET_ACCOUNT_CLOSED`, `BUDGET_LIMIT_EXCEEDED`, `BUDGET_ACCOUNT_NOT_FOUND`,
   *   `BUDGET_STORE_INVALID`, or `BUDGET_CLOSED`.
   */
  assertAdmissible(id: BudgetAccountId): void

  /**
   * Why a resident may not start work or spend on a model. A resident needs its own account, open and within its
   * limits.
   * Circle and project accounts are checked per turn and are not required to exist.
   * @param residentId - resident that would be admitted.
   * @returns the refusal reason, including when the service has stopped, or undefined when the account is admissible.
   */
  admissionRefusal(residentId: ResidentId): string | undefined

  /**
   * Return the resident's account, creating it from the configured backfill terms when it has none. An existing
   * account, open or closed, is returned without being recreated. A charter daily cost limit overrides the
   * configured daily limit, and while residents are mounted every resident account is read with the limits its
   * current charter names.
   * @param resident - resident that needs an account.
   * @returns the account, or `undefined` when it has none and no backfill terms are configured.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   * @throws BudgetError `BUDGET_INPUT_INVALID` when the resulting amounts are unusable.
   */
  ensureResidentAccount(resident: Pick<ResidentView, 'id' | 'charter'>): Promise<BudgetAccount | undefined>

  /**
   * Read one account.
   * @param id - account to read.
   * @returns the account, or `undefined` when none has that id.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   */
  getAccount(id: BudgetAccountId): BudgetAccount | undefined

  /**
   * Read the account for one payer.
   * @param owner - payer kind and ref.
   * @returns the account, or `undefined` when that payer has none.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   */
  accountFor(owner: BudgetOwner): BudgetAccount | undefined

  /**
   * Whether window spend after the latest human reset is above `breakerRate`.
   * @param id - account to test.
   * @param at - instant to test; omitted, the service clock.
   * @returns true only for this account.
   * @throws BudgetError `BUDGET_ACCOUNT_NOT_FOUND` when no account has that id.
   * @throws BudgetError `BUDGET_INPUT_INVALID` when `at` is not a valid time.
   * @throws BudgetError `BUDGET_STORE_INVALID` when stored spend is not a safe integer.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   */
  isTripped(id: BudgetAccountId, at?: Date): boolean

  /**
   * Read breaker, daily, and monthly spend at one instant.
   * @param id - account to read.
   * @param at - instant to test; omitted, the service clock.
   * @returns spend and whether each cap is exceeded.
   * @throws BudgetError `BUDGET_ACCOUNT_NOT_FOUND` when no account has that id.
   * @throws BudgetError `BUDGET_INPUT_INVALID` when `at` is not a valid time.
   * @throws BudgetError `BUDGET_STORE_INVALID` when stored spend is not a safe integer.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   */
  state(id: BudgetAccountId, at?: Date): BudgetLimitState

  /**
   * Ignore model spend at or before this instant for the breaker only.
   * Daily and monthly totals still include that spend.
   * @param id - account to reset.
   * @param actor - non-empty human principal. The entry does not store it.
   * @param sessionId - session the human is acting in.
   * @param at - reset instant; omitted, the service clock.
   * @returns the stored marker.
   * @throws BudgetError `BUDGET_ACCOUNT_NOT_FOUND` when no account has that id.
   * @throws BudgetError `BUDGET_INPUT_INVALID` when the actor, session, or time is unusable.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   */
  reset(id: BudgetAccountId, actor: string, sessionId: SessionId, at?: Date): Promise<BudgetEntry>

  /**
   * Charge the resident account and, when attribution names them, its circle
   * and project accounts. One turn overwrites that turn's rows.
   * @param usage - provider usage for one resident turn.
   * @returns the rows written, resident then circle then project.
   * @throws BudgetError `BUDGET_INPUT_INVALID` when a count or time is unusable.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   */
  recordUsage(usage: BudgetUsage): Promise<readonly BudgetEntry[]>

  /**
   * Charge metered environment resources to the owner's account. The row carries no provider cost, so it never
   * moves the daily, monthly, or breaker totals. Delayed accounting stays accepted on a closed account.
   * @param usage - owner, environment, instant, and resource amounts.
   * @returns the row written, or `undefined` when the owner has no account (the share is logged, not recorded).
   * @throws BudgetError `BUDGET_INPUT_INVALID` when an id, instant, or amount is unusable.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   */
  recordEnvironmentUsage(usage: BudgetEnvironmentUsage): Promise<BudgetEntry | undefined>

  /**
   * Wait until usage writes started by session events have settled.
   * Session delivery does not wait for those writes.
   * @returns after the writes settle. A write that failed has already been logged.
   */
  drain(): Promise<void>

  /**
   * Register who else pays for a resident turn.
   * @param source - circle and project lookup.
   * @returns a disposer. Calling it again has no effect.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   */
  registerAttribution(source: BudgetAttribution): () => void

  /**
   * Read every entry for one account, oldest first.
   * @param id - account whose entries to read.
   * @returns stored entries. An unknown account yields an empty list.
   * @throws BudgetError `BUDGET_CLOSED` when the service is stopped.
   */
  entries(id: BudgetAccountId): readonly BudgetEntry[]
}
