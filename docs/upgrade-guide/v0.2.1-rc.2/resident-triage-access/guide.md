---
kind: upgrade-guide
description: "Resident triage Sessions require Duty for mutable access and cannot be forked."
---

# Accessing resident triage Sessions

English | [中文](guide.zh.md)

## Change

A daily triage thread previously opened through the resident's ordinary Agent preset. Duty now opens it through a restricted Agent on the original Session. Ordinary Agent creation, resume, prompt, and fork refuse retained and new triage identities. A profile without Resident ownership also refuses mutable access to managed resident Session IDs, including work and main threads. Read-only history inspection remains available.

## Migration

1. For a daily triage run, deliver the event through `ctx.duties.deliver` from the organization profile. Replace any call to `ctx.residents.openThread` for a `triage:YYYY-MM-DD` topic.
2. Open a resident's main or work thread in a profile that loads its Resident owner. Move direct human prompts from triage to one of those threads.
3. Inspect the daily triage history through the read-only Session query. Confirm that it retains its existing Session ID and that an ordinary fork or resume request is refused.
