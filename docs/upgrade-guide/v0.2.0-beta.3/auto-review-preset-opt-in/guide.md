---
kind: upgrade-guide
description: "Installing the Auto review package no longer adds the Auto review permission mode; set registerAutoPreset to offer it."
---

# The Auto review mode is opt-in

English | [中文](guide.zh.md)

## Change

- `registerAutoPreset` of `@moonweaveai/orsus-experimental-auto-review` defaults to `false`. Before, installing the package always added a fourth permission mode named Auto review.
- Without the setting, the package only reviews actions of Sessions in the "Approve for me" mode. The permission pickers show three modes, and `/permission auto` is refused.
- A Session saved in the Auto review mode does not open until the setting is on.

## Migration

1. To keep the mode, set it on the `auto-review` row of your profile's `cordis.patch.yml`:

   ```yaml
   - id: auto-review
     config:
       registerAutoPreset: true
   ```

2. To confirm, open the permission menu under the message box: it lists Auto review with an `EXP` badge.
