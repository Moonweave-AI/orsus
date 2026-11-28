---
kind: upgrade-guide
description: "Creating an agent now happens in one three-step dialog on the Org page, and the resident-new side peek is removed."
---

# Agent creation moves into one dialog

English | [中文](guide.zh.md)

## Change

- The side-peek kind `resident-new` and its create form are removed. `uiResidentAgents.create()` and `uiHireAgent()` now open the creation dialog over the current page and return `true`.
- The dialog has three steps: name and optional vacant role, model and system prompt, then plugin permissions. The saved values are still model, system prompt, and the `read`, `ask`, or `write` level per plugin.
- On the Org page, the separate Invite, New role, New team, and New agent buttons become one **New** menu. The Org page opens on the new Chart view; the filter chips become a kind select.
- Settings and the Plugins page keep their own creation entries for session presets, not agents. The Settings label "Agent presets" is now "Session presets".

## Migration

1. Stop registering or opening the `resident-new` peek kind. Call `uiResidentAgents.create({ roleId })` or `uiHireAgent()` instead.
2. Do not depend on the return value to learn whether the right side accepted the form; the dialog is not a side peek.
3. Confirm the change: choose **New → New agent** on the Org page, or run the command palette action **New agent**, and finish the three steps.
