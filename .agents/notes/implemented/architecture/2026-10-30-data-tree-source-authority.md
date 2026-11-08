# Agent Note: Data Tree preserves source authority

Status: implemented

English | [中文](2026-10-30-data-tree-source-authority.zh.md)

## Problem

Agents and Teams need exact source identities and recoverable mutations across page storage, mounted files, and Session logs. Treating paths as identity or digests as retained content breaks evidence after moves, edits, and restarts.

## Decision

Cantilune Data Tree coordinates logical object identities, exact content versions, bounded snapshots, named references, and durable change receipts. The space ledger owns page and Team facts; mounted directories own live file bytes; Sessions own their append-only logs. Adapters expose those sources without requiring a Git repository or replacing their storage.

## Decisions and references

[Git's object model](https://git-scm.com/docs/gitdatamodel) distinguishes immutable objects from mutable references. Data Tree adopts that separation, while keeping stable logical object IDs independent of content hashes and paths. Page body revisions and current metadata state revisions remain separate because a rename need not change the body. Snapshot metadata records the observed hierarchy; a pinned body reference alone does not freeze a title or location.

[VS Code virtual workspaces](https://code.visualstudio.com/api/extension-guides/virtual-workspaces) make filesystem capability differences explicit. Each Data Tree adapter declares its actual capabilities and rejects unsupported operations. The file adapter uses system-managed identities for known changes and marks external identity observations rather than inferring a rename solely from matching bytes.

[SQLite atomic commit](https://www.sqlite.org/atomiccommit.html) concerns a database transaction, not arbitrary filesystem and Session mutations. Change receipts therefore retain per-operation outcomes and unknown results across restart; replay of an uncertain write requires reconciliation. Snapshot verification rereads source observations and reports coverage, consistency, and recoverability independently. It cannot promise a transaction across providers.

[S3 conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html) illustrate a source-provided condition on replacement. The local file adapter does not claim equivalent external compare-and-swap semantics. It checks observed identity and bytes, uses atomic replacement where available, and reports conflicts; another process can still race a portable filesystem operation.

[Node filesystem documentation](https://nodejs.org/api/fs.html#caveats) records platform and inode limitations in file observation. Directory listings reconcile bounded source state. Watch notifications are invalidations, not sufficient evidence that an object was deleted or its history retained.

[Local-first research](https://www.inkandswitch.com/local-first-software/), [Merkle-CRDTs](https://research.protocol.ai/publications/merkle-crdts-merkle-dags-meet-crdts/psaras2020.pdf), and [Yrs](https://docs.rs/yrs/latest/yrs/) distinguish replication/convergence from permissions, retention, and application transactions. Data Tree does not claim collaborative convergence from content hashes alone. Remote replication or collaborative editors can supply additional adapters and explicit consistency capabilities without changing the source-neutral caller interface.

## Verification

Tests exercise stale metadata rejection, retained versus metadata-only versions, exact byte windows, stable system moves, source conflicts, current authorization after revocation, durable retries without duplicate writes, partial snapshots, retained binary content, hidden Session filtering, fixed-prefix pagination, and owner disposal. Production-profile replay verifies that real native Agent Sessions discover authorized roots, resolve exact revisions, and persist bounded data-tool observations before Team artifact submission. File-workbench tests pair editor bytes with their selected version and preserve unsaved drafts on conflicts.

The current retention planner protects source-owned content, retained bytes, named references, snapshots, fixed backlinks, and authorized task/evidence roots. It only proposes obsolete observed metadata; it does not purge source content. A data reference named accepted is a pointer and cannot make a Team task accepted.

## Alternatives considered

A single replacement store would require migrating existing authorities and inventing cross-source transaction guarantees. Keeping the sources and registering adapters preserves their actual guarantees. Requiring Git for each mounted project would exclude arbitrary directories and would not describe page or Session permissions. Hash-only history would reduce storage but cannot support exact reads or restoration after source bytes change.

## Consequences

Source-specific write and retention capabilities remain visible to callers, which must handle partial and unknown results. The shared service centralizes navigation, authorization intersections, references, and receipts, while adapters retain their own source semantics. Metadata-only observations reduce indexing costs without promising recovery.
