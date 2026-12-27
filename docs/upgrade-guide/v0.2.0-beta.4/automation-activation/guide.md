---
kind: upgrade-guide
description: "Rules that agents create now need a member to allow or switch them on."
---

# Approve agent-created automations

English | [中文](guide.zh.md)

## Change

Before, a rule that `automation_create` saved started immediately when it acted only inside Orsus. Now `automation_create` shows the member one approval card, and such a rule is on only once they allow it. It is saved off when nobody can be asked (approval policy `never`) or when it acts on a connected app or another outside service. Rules and schedules that agents create through workspace actions start disabled. An agent cannot switch a rule on or off, and can edit or delete only a disabled rule. Existing rules keep their current state.

## Migration

1. Update integrations that call `automation_create` to read `running: false` as a saved rule that waits for a member. Remove `enable` and `disable` calls to `automation_update`. Hosts acting for agents pass `byAgent: true` and omit `enabled: true` and `approveExternal`.
2. In Automations, review the trigger, conditions and actions, then turn the rule on. Before you ask an agent to edit an active rule, turn it off.
3. Verify with a test rule that notifies only you and has an outside action. Confirm that it stays off until you switch it on and that the next trigger produces a run.
