---
description: "Browse, version, retain, and restore authorized mounted project files without adopting them as pages."
kind: "package-reference"
---

# @moonweaveai/cantilune-data-files

English | [中文](README.zh.md)

## Summary

Browse mounted project directories, retain exact file checkpoints, and restore those bytes after later edits. Files stay in their linked directories. System moves preserve object identities, including observed descendants; unpaired external moves create new observed identities. Retained versions consume the configured storage budget.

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

Mount this plugin alongside Data Tree, Space, Workspace, and domain storage. Its source is `files`; each mount is a source scope and its root object is `root`. Every query rechecks the current space administrator role, trusted caller authorization, and optional working set. Writes also require the current host to own the active mount writer. Trusted callers supply current Agent, work-set, and sandbox authorization through `DataAccess.authorize`.

File reads return bounded UTF-8 text or exact base64 bytes; byte windows that split a UTF-8 character remain base64. History distinguishes current source bytes, retained exact bytes, and metadata-only observations. Checkpoint retention refuses oversized files or exhausted storage budgets. Directory creation uses `objectKind: container`; file creation and edits carry complete UTF-8 or base64 content. Changes require the current object version. Delete moves the source into a reserved same-mount trash location; restore returns it to its original unoccupied location. Restoring retained file content creates a new current version. Edits, creation, moves, renames, and deletion reject Git metadata (`.git` and the spellings filesystems treat as it) with `forbidden`; reads are unaffected.

Directory queries inspect a bounded direct entry list and reconcile missing entries even without filesystem events. A changed pagination revision requires restarting the listing. The generated [configuration catalog](../../../docs/config-catalog.md) owns accepted fields; the plugin config bounds directory scans, response entries, full-file reads, retained bytes, identities, versions, and receipts.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The `data_files` domain stores identities, immutable observations, optional exact base64 bytes, and mutation intents. An intent reaches persistent storage before source publication. Completed receipts retain their original result version. Restart reconciliation verifies the expected destination digest or moved filesystem identity and never replays an uncertain source operation. A mismatched destination remains `unknown_outcome` for inspection. One domain publication updates all known descendant locations together.

Path validation rejects traversal and reserved trash names. Child symlinks are represented as links and are never opened for content or traversed as directories. Reads use the same no-follow file handle for metadata and bytes; directory identities are checked before publication and after I/O. File replacement stages a private exclusive sibling and renames it atomically. These checks detect observable source races; they do not implement a native conditional write.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Data Tree](../data-tree/README.md) — source-neutral references and snapshots.
- [Space](../space/README.md) — live mount authorization.
- [Workspace](../workspace/README.md) — linked host directories.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `@moonweaveai/cantilune-data-tree` consumers.

#### KV Cache effect

None directly. This plugin does not assemble model requests.

## Known Limitations and Deferred Work

- `conditionalWrite` and `watch` are false. Queries reconcile bounded directory observations; no background watcher promises continuous synchronization.
- Portable Node has no directory-relative rename primitive. Parent identity checks narrow the resolve-to-syscall race, with the same residual limitation documented by [filesystem sandboxing](../../fs/fs-sandbox/README.md). An external process can change a parent between a check and a syscall; this provider does not promise a kernel-enforced filesystem boundary.
- File replacement and source metadata commits are separate publications. Crash durability depends on the configured storage backend and host filesystem; unknown outcomes require reconciliation.
- Historical observations without retained bytes cannot be restored. Bounded source reads buffer complete files; `streaming` is false.
- Index limits stop further growth rather than deleting evidence. This package does not perform automatic history or trash collection.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The adapter drains admitted operations before closing its domain. The reserved `.cantilune-data-trash-` namespace belongs to reversible file deletion and is excluded from ordinary listings.

After building workspace artifacts, run the owner-local diagnostic from the repository root. Three fresh plain-Node processes each enumerate 1,000 small files across 111 directories, read an 8 MiB binary file, and reconcile 20 external rename/rewrite cycles. Generated temporary directories are removed after each process. JSON output includes raw latency samples, forced-GC heap endpoints, sampled RSS, catch-up latency, and failure counts. The empty-index scan may use a warm filesystem cache; this diagnostic excludes concurrent sessions, long pages, UI, and model/network work and defines no performance threshold.

```sh
cd packages/workspace/data-files
../../../node_modules/.bin/esbuild tests/filesystem.perf.ts --bundle --platform=node --format=esm --packages=external '--external:@moonweaveai/*' --outfile=.dsh-build/filesystem.perf.mjs
node --expose-gc .dsh-build/filesystem.perf.mjs
```

</details>
