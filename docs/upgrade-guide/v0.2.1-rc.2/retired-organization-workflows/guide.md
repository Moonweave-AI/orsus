---
kind: upgrade-guide
description: "The hiring, probation, scorecard, trial, template, and offboarding workflows are removed with their tools, services, config keys, and four packages."
---

# Removed organization workflows

English | [中文](guide.zh.md)

## Change

- Packages `@moonweaveai/cantilune-experimental-` `task-market`, `tool-workforce`, `rituals`, and `a2a` are removed.
- Tools `call_for_proposals`, `award`, `workforce_read`, `workforce_draft_requisition`, `workforce_propose_offboarding`, and `resident_charter_propose` are removed. `resident_charter_read` remains.
- Services `ctx.taskMarket`, `rituals`, `a2aPeers`, `scorecards`, `experiments`, `probation`, `roleTemplates`, `skillPromotions`, `workforceOffboarding`, and `workforceOffboardingHost` are removed. `ctx.workforce` keeps only `record`, `records`, and `assembling`; `createWorkforcePlugin` and the other workflow exports are removed.
- Workforce has no config keys. Old keys log a warning and have no effect. `listRoster` no longer returns `workforceState`.
- Admission, credential grants, resident revocation, and budget checks remain. Stored records still [refuse residents](../../../../packages/experimental/workforce/README.md#understand-the-implementation), and nothing advances them.
- Archiving a half-offboarded agent reuses its stored human approval. Its stored handoffs and knowledge draft are not performed. Without that approval, archive is refused.
- Open Inbox requests with a `workforce:` trigger expire at startup. `HumanInboxService` requires `expireRetiredRequests`.
- Stored requisitions, scorecards, trials, templates, promotions, and removed packages' data stay on disk. A running trial leaves the charter at its last applied version. Skills that promotion withheld are no longer withheld.
- Dashboards drop stored `workforce` cards when reading, and refuse writes that contain one.
- `a2a-call` automation actions fail unless a deployment provides `ctx.a2aPeers`.
- The `G M` and `G W` shortcuts are removed.
- `CalendarView` no longer accepts `occurrences`, and `client-ui-space-views` no longer exports `CalendarOccurrence` or `CalendarRitualKind`. The calendar ignores `includeRituals`.
- Knowledge answers require an active assistant that Workforce admits for assignment.
- `agent-bus` registers the organization directory itself when `ctx.org` is mounted.

## Migration

1. Back up the storage backend if you may need the earlier release.
2. In `cordis.yml` and patches, delete the `task-market`, `rituals`, `a2a`, and `tool-workforce` rows. Delete the whole `config` block of the `workforce` row, and keep the row wherever residents are mounted.
3. Remove the four packages from your dependencies, and `workforce` cards from dashboard documents you write.
4. Remove code that calls the removed tools, services, or exports. Add `expireRetiredRequests` to your own `HumanInboxService`. Do not register a second directory on `ctx.agentBus` when it mounts with `ctx.org`.
5. Delete or edit `a2a-call` actions.
6. To finish a half-offboarded agent, reassign its open work, then archive it on the organization page.
7. Start the Host. Confirm the log has no `config keys` warning from `workforce` and that a resident in `offboarding` still cannot open a thread.
