---
description: "Navigate current project facts through bounded relationships, exact evidence references, and durable project checkpoints."
kind: "package-reference"
---

# @moonweaveai/cantilune-project-graph

English | [中文](README.zh.md)

## Summary

Read a project's current phases, milestones, tasks, people, execution attempts and acceptance evidence through one authorized graph. Expand a neighborhood or follow dependencies without copying source document bodies. Compare retained observations and save metadata checkpoints that survive restart. Task completion and acceptance remain decisions of their existing business owners.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount the service after `spaceRegistry` and `storageDomain`. Callers provide authenticated actor and project identities, a stable delegated scope key, and current page read/write callbacks. Permission callbacks come from the host; model arguments cannot grant access. A host may provide `withObservation` to validate shared authority within each synchronous rebuild. Initial projection and post-persistence verification open separate scopes; scoped callbacks expire when the rebuild ends and cannot carry authorization across the asynchronous wait. Related business modules contribute current records with `registerSource`, owning the returned disposer through `ctx.effect`.

Overview searches and owner, phase, state and node-kind filters run over the complete currently authorized projection before pagination; containment ancestors supply navigation context. Each response repeats every returned edge’s endpoints within the item and byte caps. Overview and neighborhood responses include graph revision, current source watermarks, observation time, and explicit observational consistency. Their complete serialized UTF-8 bytes include nodes, edges, metadata and continuation cursors. Continuation is bound to the actor, project, delegated scope, query and current authorized revision; changed permissions or facts require restarting the query. Current authorization is repeated after observation persistence before a result returns.

Overview defaults to current facts. Set `history: true` to include retained verification aliases, superseded runs, plans, decisions, and old output versions marked `details.historical`. Inspect and expand accept the same explicit history option without weakening current permissions. Current task outputs come from the selected output projection; historical `references.output` rows never become current outputs. Cursors and change baselines bind the history selection; start a fresh overview when switching views. Historical graph records and their original evidence remain intact.

| Field | Default | Meaning |
|---|---|---|
| `maxPageSize` | `100` | Maximum combined node and edge entries per response. |
| `maxResultBytes` | `65536` | Complete serialized response byte cap. |
| `maxProjectionBytes` | `4194304` | Complete in-memory projection admission cap. |
| `maxObservations` | `32` | Retained comparison baselines per actor and scope. |
| `maxDepth` | `8` | Maximum neighborhood or path hops. |
| `maxCheckpoints` | `1000` | Durable checkpoints per actor and scope. |

Change queries compare persisted fingerprints. Removed identities are omitted after current permission checks and `requiresRefresh` tells consumers to replace their previous view. Expired or differently scoped baselines fail explicitly. Project checkpoints retain observed metadata watermarks, never source file bytes; checkpoint reads recheck current access and writes require current project write permission. Repeating a request id with the same title returns its checkpoint; changed fields conflict.

Execution-next explains dependency readiness, assignment, current write permission and active attempts. Completed tasks whose acceptance is no longer current remain visible with a request-review action; they are never dispatch candidates. Task details expose the retained historical receipt, selected evidence identity, and working-copy drift separately from current acceptance and its pending reason. A later working revision neither erases an earlier decision nor inherits its approval. Successful Space tool reads add fixed-version `USES` relations distinct from declared inputs; selected candidates preserve their observed-read associations without copying bodies. Candidates remain conditional: actual dispatch checks current versions, assignee ownership, working scope, tool capabilities, sandbox availability and unknown outcomes through the existing execution owner. Evidence references distinguish readable, metadata-only, unavailable and unobserved source versions; source adapters decide whether the requested bytes remain readable. `setTaskOwner` compare-and-set replaces `ownerPrincipalId` when the caller supplies the current task agreement revision from `details.taskRevision` or `taskRevision()`; a stale revision fails. `independentAcceptance` and `assertIndependentReviewer` refuse an acceptor who authored a candidate, currently owns the task, or is its assignee, so producer and reviewer stay different.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The service rebuilds authorized metadata from Space records on every read and stores bounded fingerprint observations in the `project_graph` storage domain. It reobserves sources after persistence to detect concurrent fact or permission changes. Contributors retain responsibility for their own review, execution and evidence authorization; contributed nodes additionally require an accessible owning page. Source records remain authoritative and independently replaceable. Graph revisions are comparison identities, never domain mutation preconditions.

The [projection](src/projection.ts) derives relations, the [service](src/index.ts) owns limits and durable observations, [ownership](src/ownership.ts) compare-and-set the task owner and lists candidate authors, and [types](src/types.ts) define the shared Host and Client results.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Space facts and acceptance](../space/README.md)
- [Data Tree source references](../data-tree/README.md)
- [Workspace tools](../cantilune-tools/README.md)
- [Linear milestones](https://linear.app/docs/project-milestones): task aggregation around project outcomes.
- [W3C PROV data model](https://www.w3.org/TR/prov-dm/): separate entities, activities and agents.
- [GraphRAG research](https://arxiv.org/abs/2404.16130): progressively scoped queries; this service generates no embeddings or global summaries.
- [Cedar authorization](https://docs.cedarpolicy.com/auth/authorization.html): current principal, resource and action checks on every read.

<a id="model-experience"></a>
## Model Experience

### Project navigation

#### What the model sees

Nothing directly. `@moonweaveai/cantilune-cantilune-tools` exposes bounded authorized graph results in the Session tool log.

#### Token effect

The service adds no prompt or tool declarations. Consumers determine the result text while item and complete-response byte limits bound each query.

#### KV Cache effect

The service adds no prompts or tool schemas and does not rewrite existing Session history. Consumer result pages append tokens; source and permission changes produce a new graph revision and new result text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Observations cover independent source reads and never imply a shared transaction or atomic data snapshot.
- Queries rebuild the complete authorized metadata projection before applying output limits; large projects still pay the source scanning cost.
- Checkpoints retain metadata only and cannot restore files, resume an Agent, or reverse domain mutations.
- Change baselines expire after the configured retention count; removed identities require a refreshed view.
- External resources without a registered Data Tree source retain declared metadata and unobserved availability.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
