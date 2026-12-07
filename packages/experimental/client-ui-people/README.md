---
description: "Browser client of the Org & agents page: chart, graph, roles, roster, and activity over the workspace store."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-client-ui-people

English | [中文](README.zh.md)

## Summary

The Org & agents page shows the people, agents, teams, and roles of a Space and runs organization commands from one panel. It reads and writes through the workspace store. The Host half of this package registers nothing.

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

Mount the Client entry with the workspace store, slots, locale, layout, breadcrumbs, and side peek. It registers the main panel `org-chart`, a side peek for people, agents, and vacant roles, a sidebar entry, and breadcrumbs. The panel reads the person, team, role, and allowance kinds of the workspace store.

The panel has five views. Chart shows the owners, an escalation row of agents that wait on an Inbox answer, team columns, and an Unassigned column that includes invited members. Graph draws the reporting links. Roles lists role definitions and vacancies. Roster lists every member and agent. Activity lists recent organization changes. Selecting a person, agent, or vacant role opens the side peek, and an agent also opens its profile and configuration.

Dialogs create an agent, a role, or a team, and invite people. The invite dialog shows each one-time temporary password once. Retire, Restore, and Delete permanently confirm before they run.

Each command runs as a workspace action: `assignRole`, `createAgent`, `createRole`, `createTeam`, `inviteMember`, `retireAgent`, `restoreAgent`, `purge`, `setAutonomy`, `setAccess`, `updateAgent`, and `revokeAllowance`. The Host may answer `pending`, which sends the request to the Inbox for approval. The page then shows the request as pending and keeps the current state.

An agent shows Waiting on you when the Host's `waiting` field of its person is non-empty, and Idle otherwise.

To load demo data, run `pnpm tsx scripts/seed-people-demo.ts --home <isolated dir>`, start the Host, then run the script again with `--host <tokenized url>`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client/index.ts` declares `PANEL_ID` and registers each slot as an effect. `controller.ts` maps workspace-store entities to view models and sends commands. The Graph layout is a pure function of those view models.

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Panel, peek, sidebar, and breadcrumb registration |
| [`src/client/controller.ts`](src/client/controller.ts) | View models and workspace actions |
| [`src/client/Org.tsx`](src/client/Org.tsx) | Chart, Roles, and Roster views |
| [`src/client/Graph.tsx`](src/client/Graph.tsx) | Graph view, with [`graph-layout.ts`](src/client/graph-layout.ts) |
| [`src/client/Activity.tsx`](src/client/Activity.tsx) | Activity view |
| [`src/client/Dialogs.tsx`](src/client/Dialogs.tsx) | Creation, invite, and lifecycle dialogs |
| [`src/client/Peek.tsx`](src/client/Peek.tsx) | Side peek |
| [`src/client/Profile.tsx`](src/client/Profile.tsx) | Agent profile and configuration |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Workspace store](../client-workspace-store/README.md) supplies the entities and actions.
- [Workspace domain](../workspace-domain/README.md) defines the entity kinds and command results.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package is a browser client and registers no model inputs or tools.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Waiting state** — The `waiting` field is read when the person list loads. The Host does not push changes, so an agent can show Idle until the list reloads.
- **Team order** — Teams follow the Host's listing order, not creation order.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
