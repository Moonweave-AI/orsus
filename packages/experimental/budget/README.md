---
description: "Budget ledger and spending-rate breakers for resident, circle, and project model spend."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-budget

English | [中文](README.zh.md)

## Summary

`ctx.budget` records provider token and fee reports for resident Sessions and refuses a resident that has no open account. One turn charges that resident's account and, when a registered attribution names them, the resident's circle account and the turn's project account. A breaker trips only the account whose recent spend exceeds its own rate.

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

Choose it to keep a durable micros ledger of resident model spend and to ask whether one account's spending-rate breaker is tripped. Daily and monthly caps are reported beside the breaker. They do not trip it.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-budget'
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
| `assertAdmissible(id)` | Reject a closed account with `BUDGET_ACCOUNT_CLOSED`. The resident pre-step hook and the `llm/stream` gate perform this check. Reopening approval belongs to the caller. |
| `admissionRefusal(residentId)` | The reason the resident is refused: no account, a closed account, or a stopped service. `undefined` when admitted. |
| `ensureResidentAccount(resident)` | Returns the resident account, creating `budget-<id>` from `residentBackfill` when it is missing. `undefined` without terms. |
| `getAccount(id)` / `accountFor(owner)` | Reads an account by id or by payer. |
| `isTripped(id, at?)` | True when model-usage cost in the breaker window, after the latest human reset, is above `breakerRate`. |
| `state(id, at?)` | Returns breaker, daily, and monthly spend at that instant. |
| `reset(id, actor, sessionId, at?)` | Writes a `human-reset` marker so earlier cost no longer trips the breaker. Daily and monthly totals still include it. `actor` must be a non-empty human principal and is not stored. |
| `registerAttribution({ circleOf, projectOf })` | Names the circle and project that also pay for a resident turn. The first source that returns a non-empty ref wins. |
| `recordUsage(usage)` | Charges the resident account and any attributed circle and project. One turn overwrites that turn's rows. |
| `entries(id)` | Returns that account's rows, oldest first. |
| `drain()` | Waits until usage writes started from session events have settled. |

`isTripped` throws `BudgetError` with `BUDGET_ACCOUNT_NOT_FOUND` when the id is not stored. `accountFor` returns `undefined` for a payer that has no account. A missing payer during `recordUsage` is logged and the other payers are still charged.

<a id="understand-the-implementation"></a>
## Understand the implementation

Accounts live in domain `budget_account`. Entries live in domain `budget_entry`. A storage transaction cannot span domains, so a charge writes only entry rows. The account row is not updated when spend crosses `breakerRate`. `isTripped` sums `model-usage` rows for that account whose `at` is inside the window and strictly after the latest `human-reset` row at or before the query instant. Another account's rows are not in that sum.

**Admission.** A resident without an open account is refused at thread open and Session use (`residents.registerAdmissionPrecondition`), duty delivery (`duties.registerLifecycleAdmission`), each agent step, and each model request through `llm/stream`, including compaction, titles, and reviews. A step or request also counts for a resident when the initiating or stamped Session descends from its thread; a missing account fails with `BUDGET_ACCOUNT_REQUIRED`. At each start, `residentBackfill` creates the missing accounts of unarchived residents and keeps existing ones, closed ones included. Without terms the plugin stays mounted, logs the refused residents, and creates nothing. Other Sessions are unaffected.

For a resident Session, the plugin watches `session/event`. It starts a turn at `turn/start`, keeps provider `costUsd` from `assistant/message` and `assistant/attempt`, and on `turn/end` reads the token meter's `tokenUsage` projection. The charged tokens are the projection's increase since `turn/start`. Prompt tokens are uncached input plus cache read and cache write. A missing `costUsd` contributes zero micros. The same turn writes one row per paying account, keyed so a repeated report replaces the row.

Duty admission does not call this package. To drop an activation, resolve each account the activation charges with `accountFor`, then call `isTripped(account.id)`. Drop the activation with reason `budget` when that call returns true.

<a id="further-exploration"></a>
## Further Exploration

- [Resident identities](../resident/README.md) bind a Session to the resident whose account is charged.
- [Token meter](../../llm/token-meter/README.md) publishes the `tokenUsage` projection this ledger reads.
- [Duty admission](../duty/README.md) is the caller that should reject a tripped account.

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

- **Descendant spend is not recorded.** Subagent and fork Sessions need the resident account, but only turns of bound Sessions are charged.
- **Admission needs a loaded plugin.** When invalid config stops this plugin from loading and the application continues without it, residents are not checked.
- **Duty admission** does not drop tripped activations. Call `ctx.budget.isTripped(accountId)` and drop with reason `budget` when it returns true. Resolve `accountId` with `ctx.budget.accountFor`.
- **Circle and project payers** are charged only after `registerAttribution`. This branch has no organization service and no turn task-context field to register that attribution.
- **A provider report without `costUsd`** records zero micros, so it cannot trip a breaker. The breaker compares cost micros, not tokens.
- **Global accounts** can be stored. Model recording does not charge `kind: 'global'`.
- **A turn is recorded only when this process saw its `turn/start`.** Spend already in the log when the plugin starts is not appended again.
- **`reset` does not store the human principal.** An entry has no actor field. The marker's reason is `human-reset`.
- **Daily and monthly caps** are visible on `state`. They do not make `isTripped` true.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
