---
kind: upgrade-guide
description: "Resident change listeners receive an activated event when a passing Workforce probation takes effect."
---

# Resident listeners receive probation activation events

English | [中文](guide.zh.md)

## Change

A passing probation advances both the Workforce record and the resident runtime. The Resident registry emits an `activated` change after it durably sets the resident to `active`. Extensions that handle the closed `ResidentChange` union receive this additional variant.

## Migration

1. Add a case for `change.kind === 'activated'` in each exhaustive handler registered through `ctx.residents.onChange`. Refresh views that track the runtime state with `change.resident`.
2. If your extension implements `ResidentService`, implement `activateProbation(id, settledAt)` with the documented enrollment and admission checks.
3. Complete a passing Workforce probation and verify that the listener sees one `activated` event carrying a resident with `state: 'active'`.
