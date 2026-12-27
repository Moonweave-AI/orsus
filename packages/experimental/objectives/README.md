---
description: "Objective tree: objectives with an owner and participants, and key results whose values follow bound records."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-objectives

English | [中文](README.zh.md)

## Summary

`ctx.objectives` stores a tree of objectives, each with an owner and optional participants, and the key results that measure them. A key result is either recorded by hand or bound to records: a resolver computes its value, and the service refreshes it when an adapter reports a change and on a timer. Choose it when residents and people need shared, measurable goals that update without anyone retyping numbers.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Check-ins and manual value history keep the authorizing member. When an agent writes using a human principal, the optional `agentAuthored` flag distinguishes these entries from manual updates. Publishing a draft preserves that flag.

### When to choose it

Choose it when a workspace states an aim, breaks it into objectives, and wants each objective's progress computed from key results. Other packages call the service. This package registers no model tools and no resolver; an adapter that knows where the records live registers the resolver.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-objectives'
  config:
    refreshMinutes: 15
```

The plugin needs `storageDomain`. Every field has a default.

| Field | Default | Meaning |
|---|---|---|
| `refreshMinutes` | 15 | Minutes between refreshes of every bound key result, from 1 to 35791. |
| `refreshConcurrency` | 4 | Most bound key results resolved at the same time, from 1 to 32. |
| `resolveTimeoutSeconds` | 30 | Seconds a resolver may take before its read is aborted, from 1 to 3600. |
| `maxDepth` | 6 | Most levels of the objective tree, from 1 to 32. |
| `maxObjectives` | 500 | Most objectives the workspace may hold. |
| `maxKeyResultsPerObjective` | 20 | Most key results one objective may hold. |
| `maxParticipantsPerObjective` | 50 | Most participants one objective may list, from 1 to 500. |
| `maxProjectsPerObjective` | 20 | Most linked projects one objective may list, from 1 to 200. |
| `maxCheckInsPerObjective` | 200 | Most check-ins, drafts included, one objective may hold, from 1 to 1000. |
| `maxHistory` | 200 | Most history points kept per key result; the oldest are dropped. |

### Using the service

The service is an in-process capability for trusted Host plugins. Operations that can change what a human set take the acting member (`MemberRef`) as an argument; the package trusts the caller to pass the real actor.

| Member | Purpose |
|---|---|
| `createObjective` / `updateObjective` / `removeObjective` / `objective` / `objectives` | Manage the tree. `createObjective` can also store key results with the objective, all or none. Remove only deletes an objective that has no child objective and no key result. |
| `createKeyResult` / `updateKeyResult` / `removeKeyResult` / `keyResult` / `keyResults` | Manage key results. Reads include the computed `progress`. |
| `recordValue` | Record the value of a manual key result. A bound key result rejects it with `key-result-bound`. |
| `postCheckIn` / `publishCheckIn` / `removeCheckIn` / `checkIn` / `checkIns` | Goal-level check-ins: author, text, the confidence assessed, and time. |
| `progress` / `tree` | Read an objective's progress, or the nested tree with progress and key results. |
| `registerResolver(kind, resolver)` | Register the resolver of `task-rate` or `record-aggregate` bindings. Returns the disposer. One resolver per kind. |
| `refresh` / `refreshAll` / `notifyChanged` | Recompute one key result, every bound key result, or those a source or scope change affects. |

A key result target is `number` (`start`, `goal`, optional `unit`), `currency` (`start`, `goal`, ISO `currency`), `boolean`, or `task-rate`. A binding is `manual`, `task-rate` (a `scope` of tasks), or `record-aggregate` (a `source`, an `op` of `count`, `sum`, `avg`, `min`, or `max`, a `property` for every op except `count`, and an equality `filter` of at most 16 entries). A `boolean` target takes only a manual binding, a `task-rate` target takes only manual or `task-rate`, and `number` and `currency` targets take manual or `record-aggregate`.

A resolver returns `{ value, sampledAt }`, `{ missing: true }` when the source is gone, or `{ denominator: 0 }` for a rate over nothing. The package depends on no Space or project-graph package; adapters supply resolvers and call `notifyChanged({ kind: 'source', source })` or `notifyChanged({ kind: 'scope', scope })` when matching records change.

`participants` lists the members who contribute besides the owner. The service drops repeats and the owner, stores no empty list, and rejects a list longer than `maxParticipantsPerObjective`; an update replaces the whole list. It does not check that a participant is still a member, so the caller applies its own membership rule. `projects` lists the Space project pages an objective is linked to. The service drops repeats, stores no empty list, and rejects a list longer than `maxProjectsPerObjective`; an update replaces the whole list. It does not check that a page exists or is a project, because this package has no Space dependency; the caller validates ids. A goal-level check-in is a member's written status. Posting a published check-in sets the objective's confidence to the one it assessed in the same transaction. A draft (an agent's check-in awaiting a member) changes nothing until `publishCheckIn` applies its confidence. `removeCheckIn` deletes a published check-in or discards a draft and leaves the confidence as it is; an agent cannot delete a check-in a human wrote. Removing an objective deletes its check-ins. `checkIns` lists newest first. `description` holds up to 2000 characters of free text; a blank or `null` description is not stored. Each key result view carries `lastChange`: the member or binding that wrote its newest value, or the member who last edited its definition, with the time. Owner confidence assessments are stored with their records. A manual check-in note records a history point even when the value stays the same. Archiving a leaf removes it from the active tree and preserves its key results. Restore keeps its original status and confidence. `createdBy` records who created an objective. `trashed: true` moves an objective to the trash without deleting a record: `trashedAt` is set, `tree` leaves it out like an archived one, and `trashed: false` takes it out again. An objective with children cannot be trashed. Objective write callbacks may revalidate authorization against the row in the storage transaction.

<a id="understand-the-implementation"></a>
## Understand the implementation

### Progress

A numeric or currency key result has progress `clamp((current - start) / (goal - start), 0, 1)`; a goal equal to the start is complete when `current` reaches it. A boolean key result is 0 or 1, and a task-rate key result is its value clamped to 0 through 1. An objective's progress is the weighted mean of its key results' progress (weights are positive, default 1), and 0 without key results. Child objectives do not feed the parent's progress.

### Key result states

| State | Meaning | Progress |
|---|---|---|
| `ok` | `current` is a real value. | From `current`. |
| `no-data` | A bound key result has no reading yet, or its denominator is 0. | 0 |
| `source-missing` | The bound source is gone. `current` keeps the last value. | From the last value. |

A reading must be exactly `{ value, sampledAt }`, `{ missing: true }`, or `{ denominator: 0 }` with own properties only; anything else, a non-finite value, a value or target bound beyond 10^12 in magnitude, or a `sampledAt` more than a day ahead of the service clock is rejected as `binding-invalid-reading`. Weights are at most 10^6, and binding text is at most 200 characters, so progress is always finite between 0 and 1. A value sampled before the newest stored sample is not applied, an equal sample time never replaces a stored value, and an equal value with a newer sample time only advances the stored sample time; the first two still advance the refresh stamp. Every reading, including `missing` and `denominator: 0`, is ignored when its refresh started before the newest committed refresh, so a slow refresh cannot overwrite a newer one. Refreshes are ordered by start time and then by a per-service start counter, so two refreshes that start in the same millisecond are still ordered. Every fresh reading advances that stored stamp, even when the value and state do not change, and the stored start time never exceeds the write time; a stored start time later than the clock is a clock set back and is not trusted, so it cannot block later refreshes. A restarted service seeds its counter from the clock. Changing a binding clears the stored sample time and refresh start.

### Refresh

`refresh`, `refreshAll`, `notifyChanged`, and the interval timer share one path. Refreshes of one key result run one at a time: a request made while one runs waits for it, and all requests made in that time share a single follow-up run, so two resolver reads for the same key result never overlap. The resolver runs outside the write queue under the `resolveTimeoutSeconds` limit and an `AbortSignal`; the result is applied in one storage transaction that first re-reads the key result. If the key result was removed or its binding changed during the read, the outcome is `superseded` and nothing is written. A resolver failure, a missing resolver, or an invalid reading is returned as a `failed` outcome with a typed error and leaves the key result unchanged; the timer logs it. A storage failure is rethrown. History gains a point only when the value or state changes.

### Authority

Every definition (`target`, `weight`, `binding`) records `setBy`. An agent cannot change or delete a definition a human set and gets `authority-denied`; a human may overwrite an agent's, which then becomes human-set. Only the service writes `current` of a bound key result.

### Tree

An objective may have one parent. Placement checks that the parent exists, that the objective is not its own ancestor, and that the objective plus its subtree stays within `maxDepth`. Records are bounded by `maxObjectives` and `maxKeyResultsPerObjective`. All checks and writes run inside one storage transaction, so concurrent writes cannot pass a limit together.

### Storage

The `objective` domain holds `objectives`, `key_results`, `check_ins`, and `north_stars`. A store written before `check_ins` and `description` existed opens unchanged (the table starts empty and the field is optional), so the domain version stays 1; a release that predates them drops `check_ins` when it rewrites the unit. One domain keeps removals and rebinding atomic. The service neither reads nor writes `north_stars`; the table stays declared because the JSON storage backend rewrites a domain from its declared tables, so removing the declaration would erase rows an earlier release stored.

<a id="further-exploration"></a>
## Further Exploration

- [`org`](../org/README.md) supplies the circle ids an objective may be owned by.

<a id="model-experience"></a>
## Model Experience

### Objective records

#### What the model sees

This package adds no prompt text, tool declaration, or Session event. Host code calls `ctx.objectives`; later packages that expose goals to a model will document their own surface.

#### Token effect

No model request gains tokens from this package.

#### KV Cache effect

This package does not change a model request, so it leaves an already reusable prompt prefix unchanged.

## Known Limitations and Deferred Work

- No resolver ships here. Until an adapter registers `task-rate` and `record-aggregate` resolvers, bound key results stay `no-data` and `refresh` reports `no-resolver`.
- A resolver failure is visible only in the refresh outcome and the log. The key result does not record the last failure.
- A boolean key result cannot be bound.
- Deleting an objective requires removing its key results and child objectives first.
- Nothing connects a project to a key result yet.

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
