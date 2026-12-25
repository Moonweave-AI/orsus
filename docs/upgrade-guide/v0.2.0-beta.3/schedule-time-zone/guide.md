---
kind: upgrade-guide
description: "New and edited schedules run in a stored time zone instead of UTC, unreadable schedule text is refused under its own key, and duplicated automations start paused."
---

# Schedules run in a stored time zone

English | [中文](guide.zh.md)

## Change

- A weekly, daily, monthly or cron schedule now stores an IANA `timeZone` and follows its daylight saving. A member saving a schedule in the app supplies their own zone. A schedule created without one, by an agent or an API call, takes the `scheduleTimeZone` of `@moonweaveai/orsus-experimental-automations`, which defaults to the Host system's zone. Before, "Daily 09:00" ran at 09:00 UTC.
- A schedule saved before this release keeps its old timing until its schedule is edited: saving it in the app applies the member's zone, and changing its timing elsewhere applies the Host zone. A nonzero `utcOffsetMinutes` stays as written.
- A duplicate of an old schedule is a new rule, so it takes the Host zone.
- A local time that a daylight-saving change repeats fires once; one that it skips does not fire that day.
- Schedule text that cannot be read is refused with `automation.schedule-unparsed` instead of `automation.invalid`.
- Duplicating a schedule or automation in the app creates a paused copy. Before, the copy of an enabled rule was enabled.
- An earlier release cannot read a stored rule that carries `timeZone`.

## Migration

1. To run zone-less schedules somewhere other than the Host's zone, set `scheduleTimeZone` on the `automations` entry, for example `Europe/Paris`. Set `UTC` to keep agent and API schedules in UTC.
2. Open each old schedule you want in local time and save it.
3. Update API clients that match `automation.invalid` for schedule text.
4. Resume duplicated rules that should run.
5. To confirm, create a "Daily 09:00" schedule and check that its next run reads 09:00 in your zone.
