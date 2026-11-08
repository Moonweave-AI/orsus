---
description: "The workspace group map: the persistent workspace entity family, durable directory records, and header-validated session membership, for users and maintainers navigating the group."
kind: "package-group"
---

# packages/workspace

English | [中文](README.zh.md)

## Summary

The workspace family keeps directory-backed projects and independent logical spaces. Users can browse directory projects and their sessions without deleting folders or history when a project is removed. Logical spaces organize pages, tasks, agents, and projects without requiring a directory. Authorized Agents use the Cantilune tool adapter to operate those same application services. Persistent directory grouping requires session storage and a persistence backend.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`workspace`](workspace/README.md) | Provides named, ordered projects with the sessions that ran in each directory | `ctx.workspaceRegistry` |
| [`space`](space/README.md) | Stores product-space pages, agents, and comments, and records which project files have been adopted | `ctx.spaceRegistry` |
| [`data-tree`](data-tree/README.md) | Coordinates stable identities, versions, references, bounded snapshots, and durable source changes | `ctx.dataTree` |
| [`data-sources`](data-sources/README.md) | Adapts authorized space pages and visible Session content to Data Tree | — |
| [`data-files`](data-files/README.md) | Adapts mounted files with stable system moves, retained versions, and recoverable writes | — |
| [`cantilune-tools`](cantilune-tools/README.md) | Exposes Agent-scoped semantic space, content, work, and native execution tools over trusted application operations | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [Workspace subsystem](../../docs/subsystems/workspace.md) — the authoritative feature contract for projects and their sessions.
- [domain KV storage Agent Note](../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md) — the storage design behind project records.
- [Workspace UI product-flow Agent Note](../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md) — how the first start builds projects from session history and how the GUI orders them.
- [historical Workspace registration deletion decision](../../.agents/notes/archived/feature/2026-07-27-workspace-registration-deletion.md) — why removing a project never deletes its folder or sessions.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
