---
description: "Organization registry of circles, roles, assignments, and integrative decision records."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-org

English | [中文](README.zh.md)

## Summary

`ctx.org` stores circles, the roles inside them, who fills each role, and integrative decisions. A circle names a purpose, responsibility labels, an optional parent, and a coordinator role. Two unresolved objection rounds are posted to the configured owner through `ctx.humanInbox`. Choose it when several residents share work by circle and a decision needs a recorded proposal, rounds, and an escalation.

Role edits preserve the circle and active assignments. The registry checks edit authority when it commits revised names, purposes and responsibilities.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose it when residents are grouped into circles with a coordinator, or when a proposal that affects one or more circles must keep its rounds and escalate to the owner after two unresolved objection rounds. Other packages call the service. This package does not register model tools.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-org'
  config:
    ownerPrincipal: owner
```

The plugin needs `storageDomain` and `humanInbox`. `ownerPrincipal` has no default; a missing or empty value fails when the plugin loads.

| Field | Default | Meaning |
|---|---|---|
| `ownerPrincipal` | required | Human principal who receives escalated proposals and is recognized by organization views that check the configured owner. |

### Using the service

Create a circle, then store its coordinator role with the minted id, then assign a member. `coordinatorOf` reads those three records and returns the member on the open assignment.

| Member | Purpose |
|---|---|
| `createCircle` / `circle` / `circles` | Store a circle. The returned `coordinatorRole` is an id only; the role row is a later `createRole`. |
| `updateCircle` | `CirclePatch` changes the name, purpose, responsibility labels, or parent. A null parent moves the circle to the root. |
| `createRole` / `role` / `roles` | Store a role in an existing circle. Pass the circle's `coordinatorRole` as `id` for that role. |
| `deleteRole` / `restoreRole` / `moveRole` | Tombstone a role that nobody fills, bring it back, or move it to another active circle with its assignments. The coordinator role cannot be deleted or moved. `role` and `roles` take `includeDeleted`. |
| `assignVacant` | Atomically fill a vacant role; an occupied role fails with `OrgAssignmentInvalid` without ending its assignment. |
| `assign` / `endAssignment` / `assignments` | Open an assignment, or set `until` on the open one. A new assignment closes the previous open assignment of that role. |
| `coordinatorOf(circleId)` | Return the member who currently fills the circle's coordinator role. |
| `openDecision` / `addRound` / `resolve` / `decision` | Open a proposal, append a `clarify`, `react`, `amend`, or `object` round, and record `accepted` or `rejected`. |

An objection round is unresolved when one entry is not marked `resolved: true`. An objection round with no such entry, including an empty round, is consent and the unresolved count returns to zero. Clarify, react, and amend rounds do not change the count. The round that makes the count two is delivered to `ownerPrincipal` as an inbox `proposal`, and the decision becomes `escalated`.

`resolve('accepted')` requires a zero count. `resolve('rejected')` is refused once the count is already two.

`readRegisteredSpaces(ctx)` lists the Spaces of the optional `spaceRegistry` service, or returns `undefined` without one; plugins use it to choose where rows stored without a Space go.

<a id="understand-the-implementation"></a>
## Understand the implementation

`handoffAssignment` compares the complete original open assignment, closes it and assigns the successor with a receipt in one transaction. Replaying the original request preserves later seat changes; a different request or a concurrent ownership change rejects without writing.

### Storage

The `circle`, `role`, `assignment`, and `decision_record` domains each have a `records` table. Creating a circle saves its minted coordinator role id. Assignment history stays in the assignment domain, keyed by role id and `since`. Role domain version 2 adds the optional `deletedAt` tombstone; opening a version 1 role domain upgrades it by changing only the version stamp.

Circle creation, edits, archive, and restore write the new revision and its history entry in one transaction. Archived circles are omitted from active reads. Archival requires no held roles, active children, or open decisions. Restoring requires an active parent if one is recorded. Restoring an earlier revision updates its name, purpose, domains, and parent as a new active revision. Edits can compare the revision displayed to the owner.

The storage route for each domain must support atomic batches, as SQLite and single-document JSON do. The plugin fails to load on an unsupported route and closes any domain it had already opened.

### Escalation

`addRound` appends the round in the decision domain, then posts to `ctx.humanInbox` when two objection rounds stand. The post uses kind `proposal`, section `decisions`, and `from` set to the first standing entry of the latest standing objection round. `escalatedTo` is `{ kind: 'human', principal: ownerPrincipal }` and is written only after the inbox accepts the item.

If the post fails, the decision stays `open` and the round remains stored. The next `addRound` retries the post and does not append another round. A stop after the inbox accepts the item and before `escalatedTo` is stored can post a second item on retry.

<a id="further-exploration"></a>
## Further Exploration

- [`human-inbox`](../human-inbox/README.md) receives the escalated proposal.
- [`resident`](../resident/README.md) defines `MemberRef`, the member stored on an assignment.

<a id="model-experience"></a>
## Model Experience

### Organization records

#### What the model sees

This package adds no prompt text, tool declaration, or Session event. Host code calls `ctx.org`.

#### Token effect

No model request gains tokens from this package. Escalation posts one `proposal` item through `ctx.humanInbox`.

#### KV Cache effect

This package does not change a model request, so it leaves an already reusable prompt prefix unchanged.

## Known Limitations and Deferred Work

- Circle and role fields stay as written at creation. Parent, purpose, and accountabilities have no later edit.
- The owner's inbox decision does not write `accepted` or `rejected` back onto the decision record.
- A failed inbox post leaves the decision `open`. The following `addRound` retries delivery and drops the round it was given.
- A stop after the inbox accepts the item and before the decision is marked `escalated` can post a second item on retry.
- `coordinatorOf` reads the circle, the role, and the assignment as three separate lookups.

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
