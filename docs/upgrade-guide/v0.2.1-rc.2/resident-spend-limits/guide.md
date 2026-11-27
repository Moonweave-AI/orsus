---
kind: upgrade-guide
description: "Resident accounts follow charter cost limits, which can raise an effective limit, and recorded duty usage now enforces daily token limits and the spending-rate breaker."
---

# Resident spend and token limits take effect

English | [中文](guide.zh.md)

## Change

- A resident account follows the charter's `dailyCostLimitUsd`, including at load. **An effective limit can rise on upgrade:** a stored daily limit stricter than the charter's, for example one set with `createAccount`, is replaced by the charter value, and a monthly limit or breaker rate derived from it rises too.
- A monthly limit or breaker rate that the old daily limit does not derive is kept as a ceiling in the account's new `ceilings` field. Later daily changes never raise that limit above it, and no operation raises a ceiling.
- When the current charter names no limit, each limit is the lower of the stored one and the one following from the newest revision that names a limit. This can lower a looser account.
- Duty records the token use and reported fees of work-thread turns. A charter `dailyTokenLimit` now drops triggers and direct messages with `token-cap` once the UTC day's recorded tokens reach it. The watchdog's `spending-rate-breaker` can now pause a resident's admissions. Earlier releases enforced neither. Usage from before the upgrade is not recorded.
- `ResidentService` adds `lastNamedDailyCostLimitUsd`, and `DutyService` adds `usageSince`.

## Migration

1. Before upgrading, compare each resident account's limits with its charter. To keep a stricter daily limit, lower the charter's `dailyCostLimitUsd` through an approved amendment.
2. Review each charter's `dailyTokenLimit` and `dailyCostLimitUsd`, and the watchdog's `breakerWindowMinutes`.
3. If you implement `ResidentService` or `DutyService`, add the new method.
4. Start the release and confirm that each resident account shows the intended limits.
