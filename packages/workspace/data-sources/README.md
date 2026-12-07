---
description: "Resolve space revisions and bounded Session messages through the shared Data Tree."
kind: "package-reference"
---

# @moonweaveai/cantilune-data-sources

English | [中文](README.zh.md)

## Summary

Expose authoritative page trees, immutable page bodies, and visible Session messages through the [Data Tree](../data-tree/README.md). Source storage, access control, and Session history remain owned by their original providers. The adapter registers task and accepted-evidence revisions as retention roots.

## Table of Contents

- [Use this package](#use-this-package)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

Mount the plugin with `dataTree`, `spaceRegistry`, and `sessionQuery`. Registration and observation lifetimes follow the Cordis owner. Each reference contains `sourceKind`, logical-space `scopeId`, and stable `objectId`; `root` lists one source's top level. Spaces use existing page IDs. Sessions use existing Session IDs; message IDs are `event:<URL-encoded-session-id>:<sequence>`.

Page versions select immutable body revisions. Current page names and locations remain live metadata and carry a separate `stateRevision`; metadata mutations compare that complete state as well as the body revision. Restoring creates a new revision. A pinned body does not promise a historical page title or hierarchy; retain a snapshot for those observations. Block anchors resolve within the selected revision.

Session versions are `prefix:<sequence>` and `event:<sequence>`. A prefix describes an immutable observed log cut; it is metadata-only. List a Session to obtain bounded visible user/assistant message objects, then read an exact message. Raw tool arguments, system context, and hidden events are not exposed. Continuations retain their original prefix across appends. Delegated callers can read their own Session or explicitly granted Session objects, subject to current source bindings.

Mutations recheck the Host's synchronous authority callback inside the page queue. Reads recheck the current work set, principal grants, and exact version. Cross-space moves and mounted-file writes reject here; mounted bytes use the [file adapter](../data-files/README.md). Changes with an uncertain commit result retain an unknown outcome rather than replaying the write.

Retention roots include actual execution read references across sources, all historical task candidates’ outputs and fixed inputs, including unapproved selections, every historical acceptance’s candidate artifacts and reviewed inputs, plus each delivery baseline’s original inputs, reviewed inputs, and outputs and each accepted delivery’s outputs. Roots remain after head changes, successor decisions, or removal of ordinary page references. Owning project/task visibility and exact revision grants filter the returned roots. Data Tree retention planning never deletes source bytes; [Space trash expiry and explicit purge](../space/README.md#known-limitations-and-deferred-work) retain their separate policies.

## Further Exploration

- [Workspace subsystem](../../../docs/subsystems/workspace.md)
- [Data Tree](../data-tree/README.md)

## Model Experience

Indirectly, through `@moonweaveai/cantilune-cantilune-tools` bounded data tools.

#### KV Cache effect

None directly. This plugin does not assemble model requests.

## Known Limitations and Deferred Work

- Session history is read-only. A Session prefix cannot be restored as a mutable document. External or purged page bytes report unavailable rather than falling back to newer content. Source snapshots report observed or verified consistency; they do not claim a transaction across Sessions and page storage.

### Dev Note

Test source authorization, exact byte windows, stale metadata rejection, hidden-message filtering, and pagination while the underlying Session appends.

After `build:artifacts`, run `node --import tsx/esm packages/workspace/data-sources/tests/space.perf.ts` for a threshold-free diagnostic. A fresh plain-Node child uses private SQLite storage to measure exact reads of a synthetic 1 MiB page, 20 revisions, metadata/query pairs, and four concurrent scoped readers. JSON reports latency samples, heap/RSS, and failures; browser, network, model, native Session lifecycle, multiple Hosts, remote stores, constrained heaps, and crash recovery are excluded.
