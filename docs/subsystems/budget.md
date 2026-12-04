# Budget ledger

English | [中文](budget.zh.md)

The budget subsystem records provider token and fee reports for resident Sessions and answers whether one account's spending-rate breaker is tripped. `ctx.budget` is the ledger. The [package contract](../../packages/experimental/budget/README.md) records configuration, entry fields, and limits. Accounts are stored in `budget_account` and charges in `budget_entry`. A charge writes only entries. `isTripped` sums that account's recent cost and does not read any other account.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxbudget--budgetservice"></a>

### `ctx.budget` — `BudgetService`

Ledger of model spend and per-account spending-rate breakers. A tripped breaker is visible only on that account.

```ts cordis-catalog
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
```

Types: [ResidentId](resident.md) · [ResidentView](resident.md) · [SessionId](core.md)

Source: [`packages/experimental/budget/src/types.ts`](../../packages/experimental/budget/src/types.ts)
<!-- END GENERATED cordis-surface -->
