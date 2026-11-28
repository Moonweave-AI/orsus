---
kind: upgrade-guide
description: "Rule scope changes are refused, and rules gain an optional team or channel binding."
---

# Fixed rule scope and rule bindings

English | [中文](guide.zh.md)

## Change

The `client-ui-goals-dashboards` Host plugin no longer requires the workforce or budget services. `automationsPage/save` now refuses an update whose `scopePage` differs from the stored one; it used to ignore it and report success. The `automationsPage/disable` method is new. Stored automation rules can hold an optional `binding` field (a team or channel). A build without this change rejects a stored rule that holds `binding`.

Who is affected: callers of the automation Remote methods and operators who downgrade after binding a rule.

## Migration

1. Send the stored `scopePage` when updating a rule. To use another scope, create a new rule.
2. Before a downgrade, set every bound rule back to Not bound and save it. Earlier revisions of a rule that held a binding keep the field, so keep a backup of the storage from before the upgrade if a downgrade is possible.
3. Confirm by opening the Automations page and saving a rule.
