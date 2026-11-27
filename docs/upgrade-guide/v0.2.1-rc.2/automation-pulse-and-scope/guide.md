---
kind: upgrade-guide
description: "Dashboard pulse reports automation health and agent load instead of spend, rule scope changes are refused, and rules gain an optional team or channel binding."
---

# Dashboard pulse metrics, fixed rule scope, and rule bindings

English | [中文](guide.zh.md)

## Change

The `dashboardPage/pulse` response drops `spend` and adds `automations` and `load`, and its drill-downs open in the shell side peek. The `client-ui-goals-dashboards` Host plugin no longer requires the workforce or budget services. `automationsPage/save` now refuses an update whose `scopePage` differs from the stored one; it used to ignore it and report success. The `automationsPage/disable` method is new. Stored automation rules can hold an optional `binding` field (a team or channel). A build without this change rejects a stored rule that holds `binding`.

Who is affected: callers of these Remote methods and operators who downgrade after binding a rule.

## Migration

1. Read `automations` and `load` instead of `spend` from the pulse response. Budget figures remain on the owning budget surfaces.
2. Send the stored `scopePage` when updating a rule. To use another scope, create a new rule.
3. Before a downgrade, set every bound rule back to Not bound and save it. Earlier revisions of a rule that held a binding keep the field, so keep a backup of the storage from before the upgrade if a downgrade is possible.
4. Confirm by opening Dashboards and the Automations page: four pulse metrics load, and saving a rule succeeds.
