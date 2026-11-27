---
kind: upgrade-guide
description: "Residents without an open budget account are refused, and credential grants apply to resident and descendant Sessions."
---

# Resident access checks fail closed

English | [中文](guide.zh.md)

## Change

- With budget mounted, a resident without an open account cannot open or use a thread, receive duty work, run a step, or send a model request. Earlier releases skipped this. Subagent and fork Sessions of a resident thread are checked too.
- New resident work is also refused (`BUDGET_LIMIT_EXCEEDED`) when its account spent more than the daily or monthly limit or its rate breaker is tripped; reopening clears neither. These are not hard caps: spend is charged at turn end, and only reported `costUsd` counts (only `llm-cantilune` among LLM providers sets it). Subagent and fork turns are now charged to the resident.
- A resident account now follows the charter, so an effective limit can rise on upgrade; see [spend limits](../resident-spend-limits/guide.md).
- Budget config rejects unknown and `null` keys.
- `budget` and `workforce` entries are required at startup. The organization system profile sets the new resident keys `requireBudgetAdmission` and `requireWorkforceAdmission` (default `false`), which refuse residents while that owner is absent.
- If removal reconciliation fails, Workforce stays mounted, logs the error, and keeps every resident refused.
- The budget config accepts `residentBackfill` (`dailyCostLimitUsd`, `monthlyDays`, `breakerDailyFraction`). At startup it creates missing accounts of unarchived residents. The organization system profile sets 5 USD a day, 30 days, and 0.5; a charter daily cost limit takes precedence.
- Workforce enforces credential grants and provides `ctx.workforceCredentialGrants`. A managed credential name is denied to descendant Sessions of a resident that has no active grant for it.
- `ctx.residentRevocation` is new. Stored unfinished offboardings are fenced again at startup; the service stays unpublished if this fails.
- `BudgetService` adds `admissionRefusal` and `ensureResidentAccount`. `BudgetServiceImpl.admitSession` takes a `Session` instead of a Session id and resident id. `BudgetErrorCode` adds `BUDGET_ACCOUNT_REQUIRED`.

## Migration

1. In a custom profile with budget and existing residents, add `residentBackfill.dailyCostLimitUsd` to the budget row, or create each account with `ctx.budget.createAccount`.
2. A resident denied a managed credential stays denied; no shipped command issues a new grant.
3. If you implement `BudgetService`, add the two methods.
4. Set the two `require*Admission` keys in a custom profile that mounts budget or Workforce. To admit a refused resident, raise its approved charter daily limit, or wait for the UTC day, month, or breaker window to pass (`ctx.budget.reset` clears only the breaker).
5. Start the release and confirm the log has no `residents without an account are refused` line and each resident can open a thread.
