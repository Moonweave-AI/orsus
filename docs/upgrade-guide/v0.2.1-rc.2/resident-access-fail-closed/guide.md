---
kind: upgrade-guide
description: "Residents without an open budget account are refused, A2A requires Workforce admission by default, and credential grants apply without offboarding and to descendant Sessions."
---

# Resident access checks fail closed

English | [中文](guide.zh.md)

## Change

- With budget mounted, a resident without an open account cannot open or use a thread, receive duty work, run a step, send a model request, or be an offboarding successor or A2A resident. Earlier releases skipped this. Subagent and fork Sessions of a resident thread are checked too.
- New resident work is also refused (`BUDGET_LIMIT_EXCEEDED`) when its account spent more than the daily or monthly limit or its rate breaker is tripped; reopening clears neither. These are not hard caps: spend is charged at turn end, and only reported `costUsd` counts (only `llm-cantilune` among LLM providers sets it). Subagent and fork turns are now charged to the resident.
- A resident account now follows the charter's `dailyCostLimitUsd`, including at load; a changed daily limit rederives monthly and breaker limits.
- Budget config rejects unknown and `null` keys.
- `budget` and `workforce` entries are required at startup. The organization system profile sets the new resident keys `requireBudgetAdmission` and `requireWorkforceAdmission` (default `false`), which refuse residents while that owner is absent.
- If offboarding reconciliation fails, Workforce stays mounted, logs the error, and keeps every resident refused.
- The budget config accepts `residentBackfill` (`dailyCostLimitUsd`, `monthlyDays`, `breakerDailyFraction`). At startup it creates missing accounts of unarchived residents; rehire uses the same terms. The organization system profile sets 5 USD a day, 30 days, and 0.5; a charter daily cost limit takes precedence.
- A2A has a new `requireWorkforceAdmission` key, default `true`. Without Workforce, exposed residents fail to load.
- Workforce now enforces credential grants and provides `ctx.workforceCredentialGrants`, even without `offboarding`. A managed credential name is denied to descendant Sessions of a resident that has no active grant for it.
- `ctx.residentRevocation` is new. Unfinished offboardings are fenced again at startup even without `offboarding` config; the service stays unpublished if this fails.
- `BudgetService` adds `admissionRefusal` and `ensureResidentAccount`. `BudgetServiceImpl.admitSession` takes a `Session` instead of a Session id and resident id. `BudgetErrorCode` adds `BUDGET_ACCOUNT_REQUIRED`.

## Migration

1. In a custom profile with budget and existing residents, add `residentBackfill.dailyCostLimitUsd` to the budget row, or create each account with `ctx.budget.createAccount`.
2. In an A2A composition without Workforce, set `requireWorkforceAdmission: false`. With Workforce, give the A2A row `inject: [workforceAdmission]`.
3. For a resident that is now denied a credential, grant the name through an approved requisition or rehire.
4. If you implement `BudgetService`, add the two methods.
5. Set the two `require*Admission` keys in a custom profile that mounts budget or Workforce. To admit a refused resident, raise its approved charter daily limit, or wait for the UTC day, month, or breaker window to pass (`ctx.budget.reset` clears only the breaker).
6. Start the release and confirm the log has no `residents without an account are refused` line and each resident can open a thread.
