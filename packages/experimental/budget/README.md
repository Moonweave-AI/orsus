---
description: "Budget ledger and spending-rate breakers for resident, circle, and project model spend."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-budget

English | [中文](README.zh.md)

## Summary

`ctx.budget` records provider token and fee reports for resident Sessions and refuses a resident that has no open account. One turn charges that resident's account and, when a registered attribution names them, the resident's circle account and the turn's project account. An account that spent more than its daily or monthly limit, or whose recent spend exceeds its own rate, admits no new resident work.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose it to keep a durable micros ledger of resident model spend and to refuse new work once recorded spend passes a resident account's daily limit, monthly limit, or spending-rate breaker. These are not hard spending caps; see [Known limitations](#known-limitations-and-deferred-work).

### Minimal configuration

```yaml
- name: '@moonweaveai/cantilune-experimental-budget'
  config:
    breakerWindowMinutes: 15
```

| Field | Default | Meaning |
|---|---|---|
| `breakerWindowMinutes` | `15` | Minutes of model-usage cost compared with each account's `breakerRate`. A value below 1, a non-integer, or a value whose millisecond window is not a safe integer fails when the loader reads the plugin. |
| `residentBackfill` | absent | Terms of the accounts created for residents that have none: `dailyCostLimitUsd` (required, 0.01 to 1000000), `monthlyDays` (default 30, 1 to 366), and `breakerDailyFraction` (default 0.5, 0.01 to 1). A charter daily cost limit overrides `dailyCostLimitUsd`. The monthly limit is daily × `monthlyDays`; the breaker rate is daily × `breakerDailyFraction`. Incomplete or out-of-range terms fail at load. |

The plugin requires `storageDomain`, `residentBindings`, `tokenMeter`, and `sessionProjections`. Load the resident plugin and the token meter first.

### Using the service

Amounts on accounts and entries are integer millionths of one US dollar. `tokensIn` includes uncached input, cache read, and cache write. `tokensOut` is output tokens.

| Method | Purpose |
|---|---|
| `createAccount({ id, owner, daily, monthly, breakerRate })` | Stores one account. `owner.kind` is `resident`, `circle`, `project`, or `global`. One account per owner. |
| `closeAccount(id)` / `reopenAccount(id)` | Idempotently close or reopen admission, retaining the account id, limits, entries, and breaker history. Delayed `recordUsage` remains accepted while closed. |
| `assertAdmissible(id)` | Rejects a closed account with `BUDGET_ACCOUNT_CLOSED`, and spend above the daily limit, monthly limit, or breaker rate with `BUDGET_LIMIT_EXCEEDED`. The resident pre-step hook and the `llm/stream` gate perform these checks. Reopening approval belongs to the caller; reopening does not clear a limit. |
| `admissionRefusal(residentId)` | The reason the resident is refused: no account, a closed account, a passed limit or tripped breaker, or a stopped service. `undefined` when admitted. |
| `ensureResidentAccount(resident)` | Returns the resident account, creating `budget-<id>` from `residentBackfill` when it is missing. An existing account is returned with its current [charter limits](#understand-the-implementation). `undefined` without terms. |
| `getAccount(id)` / `accountFor(owner)` | Reads an account by id or by payer. |
| `isTripped(id, at?)` | True when model-usage cost in the breaker window, after the latest human reset, is above `breakerRate`. |
| `state(id, at?)` | Returns breaker, daily, and monthly spend at that instant. |
| `reset(id, actor, sessionId, at?)` | Writes a `human-reset` marker so earlier cost no longer trips the breaker. Daily and monthly totals still include it. `actor` must be a non-empty human principal and is not stored. |
| `registerAttribution({ circleOf, projectOf })` | Names the circle and project that also pay for a resident turn. The first source that returns a non-empty ref wins. |
| `recordUsage(usage)` | Charges the resident account and any attributed circle and project. One turn overwrites that turn's rows. |
| `recordEnvironmentUsage(usage)` | Records CPU-seconds, GPU-seconds, and disk of one environment under the owner's account, as an `environment-usage` row. Samples at the same instant merge. Returns `undefined`, after logging, when the owner has no account. |
| `entries(id)` | Returns that account's rows, oldest first. |
| `drain()` | Waits until usage writes started from session events have settled. |

`isTripped` throws `BudgetError` with `BUDGET_ACCOUNT_NOT_FOUND` when the id is not stored. `accountFor` returns `undefined` for a payer that has no account. A missing payer during `recordUsage` is logged and the other payers are still charged.

<a id="understand-the-implementation"></a>
## Understand the implementation

Accounts live in domain `budget_account`. Entries live in domain `budget_entry`. A storage transaction cannot span domains, so a charge writes only entry rows. The account row is not updated when spend crosses `breakerRate`. `isTripped` sums `model-usage` rows for that account whose `at` is inside the window and strictly after the latest `human-reset` row at or before the query instant. Another account's rows are not in that sum.

**Admission.** A resident without an open account is refused at thread open and Session use (`residents.registerAdmissionPrecondition`), duty delivery (`duties.registerLifecycleAdmission`), each agent step, and each model request through `llm/stream`, including compaction, titles, and reviews. A step or request also counts for a resident when the initiating or stamped Session descends from its thread; a missing account fails with `BUDGET_ACCOUNT_REQUIRED`. This includes a stored child Session that is no longer live, whose ancestry is read from Session storage. Limits are judged from recorded spend, which is charged at `turn/end`: spend equal to a limit is admitted, and the running turn and turns running concurrently can pass a limit before the next check refuses. Each refusal also clears by itself: a daily or monthly one when its UTC day or month ends, and the breaker when the spend leaves its window. `reset` only clears the breaker earlier; raising the charter limit clears any of them when the spend fits. Unknown or `null` config keys fail the load. A resident whose account cannot be created, for example because of an unusable charter limit, stays refused and is reported while the others are backfilled. At each start, `residentBackfill` creates the missing accounts of unarchived residents and keeps existing ones, closed ones included. Without terms the plugin stays mounted, logs the refused residents, and creates nothing. Other Sessions are unaffected.

**Environment usage.** An `environment-usage` row carries `environment` (`environmentId`, `cpuSeconds`, `gpuSeconds`, optional `diskMiB`) and no Session. It costs zero micros and counts toward no daily limit, monthly limit, or breaker, so metering never refuses admission. Its key is derived from the account, environment, and instant.

**Charter limits.** While residents are mounted, a resident account enforces the `dailyCostLimitUsd` of the resident's current charter, which changes only with a human editor's approval; a proposal changes nothing until applied. A new value applies to every read and admission as soon as the amendment resolves, and the plugin then stores it, retrying from the charter at the next start, so a change made while this plugin was down applies at load. When the daily limit changes, a monthly limit or breaker rate that the old daily limit derives (daily × `monthlyDays` and daily × `breakerDailyFraction`, 30 and 0.5 without `residentBackfill`) follows the new daily limit. Any other value, such as one set with `createAccount` or derived with other ratios, is stored in `ceilings`, and later daily changes never raise that limit above it; no operation raises a ceiling. While the daily limit matches, the stored limits stand. The charter replaces a different daily limit set with `createAccount`, even a stricter one, so the effective limit can rise. When the current charter names no limit, each limit is the lower of the stored one and the one that follows from the newest charter revision that names a limit, so an approved limit whose write failed stays in force after its removal. With no such revision, the account keeps its limits. A value too large for an account refuses the resident with `BUDGET_INPUT_INVALID`. Entries and reset markers are kept, and a tripped breaker is not reset: recorded spend is judged against the new limits, so raising them can admit the resident at once and lowering them can refuse it at once.

For a resident Session and its subagent or fork descendants, the plugin watches `session/event`; a descendant turn is charged to the resident under the child Session id. It starts a turn at `turn/start`, keeps provider `costUsd` from `assistant/message` and `assistant/attempt`, and on `turn/end` reads the token meter's `tokenUsage` projection. The charged tokens are the projection's increase since `turn/start`. Prompt tokens are uncached input plus cache read and cache write. A missing `costUsd` contributes zero micros. The same turn writes one row per paying account, keyed so a repeated report replaces the row.

The registered `budget` precondition also refuses duty lifecycle admission for a refused resident. Circle and project accounts do not gate admission; a caller that drops an activation for them resolves each with `accountFor` and calls `isTripped(account.id)`.

<a id="further-exploration"></a>
## Further Exploration

- [Resident identities](../resident/README.md) bind a Session to the resident whose account is charged.
- [Token meter](../../llm/token-meter/README.md) publishes the `tokenUsage` projection this ledger reads.
- [Duty admission](../duty/README.md) consults the registered admission precondition.

<a id="model-experience"></a>
## Model Experience

### Ledger recording

#### What the model sees

No prompt text. After a turn is logged, the package reads provider `usage` on `assistant/message` and `assistant/attempt`.

#### Token effect

Token counts come from the token meter's `tokenUsage` projection. Recording adds no request tokens.

#### KV Cache effect

The package appends no model-visible message, so an existing prompt prefix stays reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Limits are not hard caps.** Spend is charged at `turn/end`: a long turn is not stopped by its own spend, and concurrent turns are not counted until they end.
- **Only reported fees count.** Among the repository's LLM providers only `llm-cantilune` sets `costUsd`; spend through another provider records zero. Only `assistant/message` and `assistant/attempt` fees of a turn are recorded, so compaction, title, and review calls appear uncharged although admission gates them.
- **Admission needs a loaded plugin.** The `budget` entry is required at startup. After an unload or reload, only a resident row with `requireBudgetAdmission: true` refuses residents while this plugin is absent.
- **Circle and project accounts** do not gate admission. No UI calls `ctx.budget.reset`.
- **Circle and project payers** are charged only after `registerAttribution`. This branch has no organization service and no turn task-context field to register that attribution.
- **A provider report without `costUsd`** records zero micros, so it cannot trip a breaker. The breaker compares cost micros, not tokens.
- **Global accounts** can be stored. Model recording does not charge `kind: 'global'`.
- **A turn is recorded only when this process saw its `turn/start`.** Spend already in the log when the plugin starts is not appended again.
- **`reset` does not store the human principal.** An entry has no actor field. The marker's reason is `human-reset`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
