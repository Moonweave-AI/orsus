---
description: "Browse authoritative sources through stable references, preserve exact evidence, and coordinate durable recoverable changes."
kind: "package-reference"
---

# @moonweaveai/cantilune-data-tree

English | [中文](README.zh.md)

## Summary

Browse pages, mounted files, and Session objects through stable logical references while each source keeps its own storage. Pin exact versions, capture bounded evidence snapshots, and inspect durable write receipts after restart. Current permissions apply to retained evidence as well as live content. Snapshot coverage, verification, and recoverability are reported separately.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount the service after a configured storage-domain provider and register authoritative source adapters through their owning plugins. Hosts provide trusted caller identity, source scopes, optional object working sets, and fresh policy callbacks. Model JSON cannot provide these permissions.

The service rejects reads above `maxReadBytes`, pages above `maxPageSize`, and serialized responses above `maxResultBytes`. Snapshot callers provide item and byte budgets within the deployment limits; snapshot byte accounting includes metadata and retained content. The service schema owns all defaults in [the implementation](src/index.ts).

The public `retain` operation captures one exact pinned version through its source adapter within `maxSnapshotBytes`. Unsupported capture, exceeded budgets, and a different returned version remain explicit failures. Trusted execution version selection applies to resolve, read, and retention; it cannot replace a different explicitly requested version.

Writes carry stable request and operation ids. Repeating identical fields returns the durable receipt after current authorization; reusing an identity for different fields returns a conflict. An interrupted source write remains ambiguous until its adapter reconciles the actual outcome. Multi-source writes retain each completed step and never imply a shared transaction. Large receipt responses omit object metadata and echoed content while preserving operation status and exact output references.

Fixed references identify exact versions. Metadata-only observations cannot restore bytes. Named references use revision comparison, and an accepted reference identifies evidence without deciding task completion. Snapshot reads, backlinks, history, and retention candidates all recheck current permissions.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[Adapters](src/types.ts) own identity, authorization, content, source history, and actual write guarantees. The service owns a durable catalog, operation receipts, named pointers, retained snapshot bytes, a rebuildable backlink index, and a sequence of observation invalidations in the `data_tree` storage domain. Read and query responses expose actual source capabilities. Sources without watchers report `rescanRequired`, and registering a known source after restart or unload records a durable scope invalidation. File watchers request reconciliation rather than establishing authoritative deletion.

Snapshot capture enumerates bounded containers, reads exact versions, and rereads object and directory revisions. Verification describes those observations and cannot establish atomicity across stores. Inaccessible members or exceeded budgets make coverage partial. Retention planning protects catalog heads, snapshots, named pointers, pinned backlinks, and registered task/evidence roots. Source-owned and retained content remain protected; only obsolete metadata-only observations can become candidates. Planning produces candidates without deleting content or user files.

Registry owners attach the returned asynchronous disposer to `ctx.effect`. It removes the source registration, stops observation callbacks, and awaits admitted service operations. Service teardown drains outstanding work before releasing storage.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Workspace sources](../README.md)
- [Storage domains](../../storage/storage-domain/README.md)
- [Capability architecture](../../../docs/capability-seams.md)

<a id="model-experience"></a>
## Model Experience

### Source-neutral data coordination

#### What the model sees

Nothing directly. `ctx.dataTree` registers no model-facing tools; consumer tools decide which authorized bounded data and durable receipts reach the Session log.

#### Token effect

The service adds no prompt or tool declarations. Consumer reads determine result tokens; explicit byte and item limits bound each request.

#### KV Cache effect

The service does not modify request prefixes. Consumers own the Session records and request text produced from data results.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Source verification is observational and provides no transaction across stores.
- Backlinks describe an observed, rebuildable index; an empty query does not establish that no references exist.
- Retention produces review candidates only. It never purges adapter content or user files.
- Source adapters may report unavailable historical bytes, ambiguous identity, unsupported writes, or an unresolved operation outcome.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
