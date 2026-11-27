---
kind: upgrade-guide
description: "The residentProfile charter draft Remotes are removed, and the agent profile edits only model, system prompt, and plugin permissions."
---

# Agent profiles replace charter drafts with direct configuration

English | [中文](guide.zh.md)

## Change

- The Remotes `residentProfile/draftCharter` and `residentProfile/applyCharterProposal`, their request and result types, and `PendingCharterDraft` are removed. `getProfile` no longer returns `pendingCharter`.
- The controller no longer injects `residentCharters`, and it resolves no `resident-charter` approval section. A pending charter approval in the Inbox cannot be applied. The `resident_charter_propose` tool is [removed](../retired-organization-workflows/guide.md).
- Capabilities change only through `updateAgent`, which requires the organization owner. A non-owner editor of a persona page can no longer change capabilities or budget.
- The agent profile has two tabs: prompt and plugin permissions, and roles and work sessions. The charter editor, duties, autonomy matrix, activity summary, and memory fact list are removed from the browser. `listFacts` and `correctFact` remain available as Remotes.
- The `resident.charter.creator` slot has no occupant, and the profile ignores the owner props `circleName`, `initialTab`, `openDraft`, `openOffboarding`, `lifecycle`, and `loadActivation`. The Client export `LoadCapabilityOptions` is removed.

## Migration

1. Replace calls to the removed Remotes with `updateAgent`, sending the revision from `getProfile` as `expectedRevision` and the whole `pluginPermissions` map when it changes.
2. Sign in as the organization owner to change an agent's configuration.
3. Make pending charter changes again on the agent's profile.
4. To open an agent profile or the create form from another page, inject the `uiResidentAgents` service.
