---
description: "Workspace domain core: entity kind and action registries, authority, approval replay, activity, undo, and the change stream behind the workspace Remote."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-workspace-domain

English | [中文](README.zh.md)

## Summary

Product areas register entity kinds and actions here. The package runs every action the same way for a member and for an agent: it validates the input, checks authority, applies the change through the owning service, writes an activity row with its undo, and publishes entity patches with revisions. The `workspace` Remote serves queries, actions, undo, activity, and the change stream to Space members. The package registers one example kind, `label`; other kinds belong to the areas that own them.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the package with `ctx.storageDomain`, `ctx.spaceRegistry`, `ctx.residents`, and `ctx.humanInbox`. `ctx.autonomyCaps` is optional. The organization profile mounts it.

```yaml
- name: '@moonweaveai/cantilune-experimental-workspace-domain'
  config:
    approvalTtlMinutes: 1440
    activityPageSize: 50
    activityScanLimit: 2000
```

`approvalTtlMinutes` is how long an unanswered approval stays open. `activityPageSize` (1 to 500) caps the rows of one `activity` call. `activityScanLimit` caps the ledger rows one `activity` call reads while it looks for matching rows.

### Service

`ctx.workspaceDomain` is the Service Definition in [definition.ts](src/definition.ts); the wire types are in the browser-safe [types.ts](src/types.ts).

- `registerKind(kind, adapter)` registers the reader of one entity kind: `list(filter, actor)` and `get(id, actor)`, both synchronous and viewer-aware. It returns the disposer; call it inside `ctx.effect()`.
- `registerAction(name, { authority, actionClass?, input, plan })` registers one action and returns the disposer. `authority` is `routine`, `sensitive`, or `never`. `input` is a validator such as a zod schema. `plan(input, actor)` changes nothing; it returns the `target`, the past-tense `text`, optional `ask`, `consequence`, `bindings`, `forbid`, `capability`, `silent`, and `sensitive`, `apply()`, and optional `inverse(outcome)`. `forbid` refuses the call for this actor as `forbidden`; `sensitive` gates an agent's call although the action is routine; `silent` writes no activity row and offers no undo; `capability` names a repeatable capability for `onSettled`. An action may also define `preapproval(input, actor)`, which names the member whose stored allowance already covers an agent's sensitive call. `apply()` returns the value and the `EntityPatch` list with the revision each entity has afterwards.
- `act(name, input, actor, { force })` runs an action and returns an `ActResult`: `ok` (value, activity id, `undo` handle, patches), `pending` (`itemId`), `in-use` (`bindings`), or `refused`, `invalid`, `forbidden` with an `I18nText` reason (`key` and `params`). A request problem is a result; a bug in an action throws.
- `undo(activityId, actor, requestId?)` runs the stored inverse and refuses with `undo.changed-since` when a touched entity moved on.
- `query(kind, filter, actor)`, `get(kind, id, actor)`, and `activity(filter, actor)` read.
- `watch(listener)` observes the change stream, `announce(spaceId, patches)` publishes patches of a change the owning service made outside an action, `onSettled(listener)` observes a settled approval before the action replays, and `flush()` resolves when approval replays in flight have finished.

An actor is `{ kind: 'human' | 'agent', id, spaceId }`. The Remote builds it from the authenticated transport Peer; no request field names who acts.

### Remote

The `workspace` namespace has `query`, `get`, `act`, `undo`, `activity`, and the `watch` stream. The unary routes are on the member allowlist of [space-peer-auth](../space-peer-auth/README.md); `watch` is a stream and stays off the proof allowlist, like `inbox/watchApprovals`. A `put` patch on the stream carries the entity as the viewing member may read it, and a patch for an entity the member may not read is dropped.

<a id="understand-the-implementation"></a>
## Understand the implementation

`act` runs in this order: unknown action, input validation, `plan`, actor check, `never`, bindings, authority, `apply`, activity row, publish. An unknown human or agent is `invalid`. A guest member and a non-active resident are `forbidden` and logged as `refused`. A `plan` that throws `WorkspaceActionForbidden` (an action this actor may never run on this target) is logged as `refused` and returns `forbidden`. A `never` action is refused for everyone and logged. A plan may set `authority` to a stricter class than its action registered, for example `sensitive` for an agent that deletes an entity it does not own, or `never` for an agent that publishes its own draft; a lower class is ignored. A plan with bindings stops as `in-use` unless `force` is set; an agent that forces a routine action with bindings is treated as sensitive.

A sensitive action by an agent runs at once when the agent is Full: its charter autonomy for the action's class is level 3 or higher and no persistent cap holds it at level 1. Otherwise it is Ask: the domain stores the request in the `pending` table, posts a `workspace-action` approval to the Space's owners and admins, logs a `pending` row, and returns `pending`. When the inbox settles the item, the domain replays the stored action as the original agent with `approvedBy` set to the deciding member, or logs a `denied` row. A decider that is not a human is refused and logged. The inbox's approver policy decides who may decide; the domain adds no approver rule of its own.

An applied action stores one activity row in the Space audit ledger through `recordActivity`: action, authority, result, `allowedBy`, source, `entity`, localizable `text`, `itemId`, and the inverse. The inverse is the `workspace.inverse` undo operation with the inverse action, its input, and the `touched` list of `{ kind, id, rev, op }`. Undo is the Space ledger's `undoActivity`: its `check` compares every touched entity's current revision with the stored one and refuses with `activity/changed-since`; its `run` repeats the check and executes the inverse action as the undoing member without a second row. A removal is satisfied by an absent entity or by the removal revision.

The stream is the typed `workspace/changed` event, a sibling of `space/changed`. `space/changed` is an invalidation signal with a reason and no per-entity data, and its consumers read it as such, so extending its payload would put patches on every ledger write. `workspace/changed` carries `{ spaceId, epoch, seq, activityId?, patches }` with entity ids and revisions only; the Remote adds each `put` value per viewer. `seq` counts from 1 per Space for each `epoch`, which names the Host process. A client that sees a new `epoch`, a gap in `seq`, or a reconnect reloads with `query`. The ledger still emits `space/changed` for every row.

Storage is the `workspace_domain` storage domain (version 1) with the `pending` table and the `label` table of the example kind. The audit row fields `entity`, `text`, and `itemId` are optional, so earlier rows stay valid and the `space` domain version does not change. An action's change and its row are separate writes; when the row fails after the change, `act` publishes the patches and throws `WorkspaceActivityLost`.

<a id="further-exploration"></a>
## Further Exploration

- [Space](../../workspace/space/README.md) — the audit ledger, `recordActivity`, and `undoActivity`.
- [Human inbox](../human-inbox/README.md) — approvals and the approver policy.
- [Autonomy](../autonomy/README.md) — charter levels and caps that decide Ask or Full.
- [Space peer auth](../space-peer-auth/README.md) — the member allowlist.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the services that own each entity kind, which log their own model-visible changes; the domain adds no model input.

#### KV Cache effect

Independent; the domain contributes nothing to a model request, so it cannot change prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Allowances.** The domain neither consumes nor grants allowances. An action's `preapproval` consults them and an `onSettled` observer grants them; both live in the package that owns the allowance kind.
- **Agent undo.** An agent can request `undo`, but the Space ledger requires an editor member for the undoing actor, so only members undo today.
- **Per-process stream numbers.** `seq` and `epoch` are not stored; a Host restart starts a new epoch and clients reload.
- **Approval text.** The inbox item title and body carry the dictionary keys as English fallback; the client localizes from the `pending` activity row.
- **Kinds.** Only `label` is registered here. The communication kinds live in [workspace-comms](../workspace-comms/README.md); other kinds and actions belong to the areas that own them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
