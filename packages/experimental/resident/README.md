---
description: "Resident agent registry for maintainers composing durable agent identities: provision, read, amend by compare-and-set revision, and archive residents with their charters."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-resident

English | [中文](README.zh.md)

## Summary

Give an agent a durable identity that outlives Sessions: `ctx.residents` provisions a resident, stores its charter as numbered revisions, and changes the charter only by compare-and-set on the revision, so two writers cannot overwrite each other. Choose it when other packages need one registry of residents. Load fails if stored data points at a missing record. The package starts no Agent and adds nothing to model requests.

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

### When to choose it

Choose it when residents, their charters, and their lifecycle state must survive restarts and be shared by several packages. Use an Agent Team instead for short-lived teammates inside one activation; team members are not residents.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-resident'
  config:
    maxResidents: 24
```

| Field | Default | Meaning |
|---|---|---|
| `maxResidents` | `24` | Most non-archived residents; provisioning one more fails with `ResidentLimitReached`. Archived residents do not count. |
| `threadIdleCloseMinutes` | `120` | Validated for work-thread idle closing, which the package does not perform yet. |

Both fields must be integers of at least 1; a plugin row with another value fails when it loads. The generated [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-resident) is the exhaustive source for every accepted field.

### Using the service

`ctx.residents` is the `ResidentService` type exported by this package.

| Call | Result |
|---|---|
| `provision({ name, charter, state? }, approval)` | Creates the resident at charter revision 1 and records `approval` on it. The state is `active` unless `probation` is requested. |
| `get(id)` / `list()` | Read residents with their current charter; `list` includes archived residents, ordered by creation time and then id. |
| `amendCharter(id, patch, expectedRevision, approval?)` | Replaces the patched charter fields. It succeeds only when `expectedRevision` is the current revision, and then appends revision `expectedRevision + 1`. |
| `archive(id, approval)` | Marks the resident `archived` and records `approval` as `archivedBy` with `archivedAt`; its charter and revisions stay readable. |
| `onChange(listener)` | Reports `provisioned`, `charter-amended`, and `archived` after each change is durable, and returns a function that removes the subscription. |
| `openThread(id, topic)` | Fails with `ResidentThreadsUnavailable`. |

Failures are `ResidentError` subclasses with a stable `code`: `not-found`, `archived`, `revision-conflict`, `limit-reached`, `input-invalid`, `threads-unavailable`, and `store-invalid`. A `CharterRevisionConflict` carries `expected` and `current`. Read the resident again and resubmit against `current`. Every refused call leaves storage unchanged. An input that violates the stored record schemas, such as an empty name, rejects with `ResidentInputInvalid`, which lists every `{ path, message }` issue, before anything is written.

`@moonweaveai/dsh-experimental-resident/types` exports the browser-safe types (`ResidentId`, `Charter`, `DutySpec`, `AutonomyLevel`, `ActionClass`, `MemberRef`, `ResidentView`) for client packages.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The `resident` storage domain holds two tables: `residents` keyed by resident id and append-only `charter_revisions` keyed by `<residentId>:<revision>`. They share one domain unit because a charter amendment writes a revision record and moves the resident record to it in one transaction, and a domain transaction cannot span domains. These records are domain data, not Session events, so the Session persistence-type catalog does not list them and no persistence acknowledgement applies.

Every write validates its complete records against the stored schemas before staging them, so data the registry writes always loads again. Loading checks that each resident's revisions 1 through current exist, that each revision belongs to a stored resident, and that each key matches the id inside its record. Any inconsistency fails the plugin load with `ResidentStoreInvalid`, which lists every issue. Nothing is repaired or deleted, and the domain is released.

The charter fields that name other objects (`presetId`, skills, scopes, escalation members, the persona page) are stored as written. The registry does not check that they resolve, and it does not check approvals.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config`, domain open, load check, service provision |
| [`src/service.ts`](src/service.ts) | `ResidentService` and the change vocabulary |
| [`src/registry.ts`](src/registry.ts) | The provider: transactions, compare-and-set, listeners |
| [`src/schema.ts`](src/schema.ts) | Record schemas and the `resident` domain declaration |
| [`src/integrity.ts`](src/integrity.ts) | The load-time reference check |
| [`src/errors.ts`](src/errors.ts) | Typed failures |
| [`src/types.ts`](src/types.ts) | Browser-safe ids, charter, and view types |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Resident agents and duty admission](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) — the design this package starts to build.
- [Storage domain](../../storage/storage-domain/README.md) — the domain data form and its transaction rules.
- [Experimental packages](../README.md) — the group this package belongs to.

-----

<a id="model-experience"></a>
## Model Experience

### Durable resident records

#### What the model sees

Nothing. The package registers no tools, injects no prompts, and appends no Session events; it stores resident records behind `ctx.residents` for other packages to read.

#### Token effect

Zero: no text from this package enters any model request.

#### KV Cache effect

Independent: registry reads and writes never touch request prefixes, so nothing here can invalidate provider cache reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These are current package constraints, not a task backlog.

- **No work threads** — `openThread` always rejects and `threadIdleCloseMinutes` has no effect, so no resident can run an Agent through this package yet.
- **No charter validation or approval checks** — unknown presets, skills, scopes, or escalation members are accepted and stored, and any `ApprovalRef` is recorded as given.
- **Single-process writes** — change listeners and compare-and-set serialize within one Host process only; the storage domain provides no cross-process write ordering.
- **No state changes besides archiving** — a resident keeps the state it was provisioned in until it is archived; archiving cannot be undone.
- **Revisions have no read API** — `get` serves the current charter only; earlier revisions stay in storage.
- **Storage grows with history** — charter revisions are append-only and never pruned, and each transaction works on copies of the `residents` and `charter_revisions` tables, so write cost grows with the number of residents and revisions.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
