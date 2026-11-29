---
description: "One organization page with a force graph, role list, and roster of teams, roles, agents, and Space members, including member administration."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-org

English | [中文](README.zh.md)

## Summary

See teams, roles, agents, and Space members on one page at `#/org`. Switch between an org chart, a force graph, a role list, and a roster that share one control row: search, team and kind filters, the view switch, and one **New** menu (agent, role, team, invite). **New agent** opens the three-step creation dialog. Create and edit teams and roles, assign holders, invite and manage Space members, and open or create agents without leaving the page. Organization pages require access to the bound Space.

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

The Web Host needs [`org`](../org/README.md), [`resident`](../resident/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md). Agent drawers and **New agent** need [`client-ui-resident`](../client-ui-resident/README.md). Agent status and daily spend come from the [resident profile controller](../resident-profile-controller/README.md). Without either, the page keeps the rest working and says what is unavailable. Enabling this package adds **Org and agents** to the Organization group of the sidebar ([`ui-sidebar`](../../client/ui-sidebar/README.md) owns the grouping).

With the [Agent Bus](../agent-bus/README.md) enabled, **Safety controls** shows recent handoffs by team: the organization owner can dispatch an objective to an available resident and freeze or resume future sends on a thread. Open [watchdog](../watchdog/README.md) alerts delivered to the owner appear in the same section. The page keeps both the daily spend against the budget and the Safety controls; it displays the budget and never changes it.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-org'
  config:
    spaceId: space-1
```

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `spaceId` | unbound | Space eligible to read this Host organization. A local profile may supply the binding. Without either, the Host refuses organization requests. |

### What the page shows

| View | Content |
|---|---|
| Chart | Teams as columns with their roles and holders, and people without a role in their own column; a narrow page shows the same tree as one indented list. An owner whose teams hold an agent that is paused, refused, or not active shows an escalation strip with a Review action. Agent avatars carry a state ring. Arrow keys move between cards. |
| Graph | The Space, teams, roles, vacant roles, agents, unassigned agents, members, and unassigned members. Drag the background to pan, scroll or use the buttons to zoom, reset the view, and drag a node to place it. Labels can be hidden, and nodes accept keyboard focus. The legend lists only the node kinds currently shown. |
| Roles | Each role with its team, holder, status, and the holder's spend today, with assign and manage actions. Archived teams are listed below. |
| Roster | Space members and agents with their organization roles, status, and spend today. |

The search field, team filter, and kind filter apply across the views; kinds that a view cannot show are disabled.

Before any Space exists, the page says so and offers Create or choose a Space, which opens the Space home. The header offers Sign in while the viewer holds no member access. A signed-in viewer sees Switch member only in an explicit member sign-in or when another person in the Space has a sign-in.

A team has a name, a responsibility, and an optional parent. A role has a name, a responsibility, a team, and an optional holder. Agents and members exist without a role, and a role can stay vacant. A team's coordinator is the holder of its coordinator role, which the owner sets in the team drawer and which is created the first time a coordinator is chosen. A human's status is the Space role or a pending invitation, because the Host has no live presence source. Selecting an item opens one right-side drawer; the expand command shows it in the main region. Agents open in the agent drawer of `client-ui-resident`.

### Access

Any verified, active human member of the bound Space reads the `orgChart` Remote, and only the organization owner changes it: every write, the assignment candidate list, and the coordinator change refuse other members with `org-chart/forbidden`. A holder is named only when the viewer may read that member; other filled roles show that the holder is not visible. A member who is not the owner sees the structure read-only with a notice, a View action instead of Manage, disabled drawer fields, and no New team or New role. The page withdraws loaded content when member access changes.

Member invitation, Space role changes, role descriptions, renames, password resets, and removal use the Space member service of [`ui-space`](../../client/ui-space/README.md) (`uiSpaceMembers`), which offers each action only to members the Space registry permits. While this page is mounted, links to the Space member view open the roster.

With agent drawers loaded, the plugin provides the Client service `uiHireAgent` for commands that create an agent.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host mounts the structure controller on `orgChart` and the safety controller on `orgGovernance`. The responsibility of a team or role is stored in the organization registry's `purpose` field.

The package keeps the Host and Client compiler faces apart. The wire types in `src/chart/types.ts` have no value imports and are shared; the controllers are Host-only. The page declares the `org.governance` slot that the safety controls fill.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host entry: controller mounting |
| [`src/chart/controller.ts`](src/chart/controller.ts) | Teams, roles, and assignments, with the access checks |
| [`src/chart/types.ts`](src/chart/types.ts) | Wire types and `org-chart/*` error codes |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: Remote mounting and page registration |
| [`src/page/mount.ts`](src/page/mount.ts) | Panels, drawers, breadcrumbs, sidebar entry, and member view takeover |
| [`src/page/org-data.ts`](src/page/org-data.ts) | Shared reads and access-bound writes |
| [`src/page/graph-model.ts`](src/page/graph-model.ts) | Graph nodes and links |
| [`src/page/graph-layout.ts`](src/page/graph-layout.ts) | d3-force layout that keeps positions and pinned nodes |
| [`src/page/OrgPage.tsx`](src/page/OrgPage.tsx) | Header, control row, New menu, and views |
| [`src/page/drawers/`](src/page/drawers/OrgDrawer.tsx) | Team, role, member, and invitation drawers |
| [`src/page/locales.ts`](src/page/locales.ts) | English and Chinese copy |
| [`src/governance/`](src/governance/controller.ts) | Bus handoffs and watchdog alerts |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Organization registry](../org/README.md) — teams (circles), roles, and assignments.
- [Resident profile](../client-ui-resident/README.md) — the agent drawer and agent creation.
- [Space](../../client/ui-space/README.md) — member sign-in and the member service.
- [Space peer authentication](../space-peer-auth/README.md) — verified member identity.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Owner-only edits** — members who are not the organization owner read teams and roles but cannot change them; there is no admin edit right.
- **No live presence** — human status comes from Space membership; online presence waits for a shared activity projection.
- **No live organization updates** — the page loads on open, on Refresh, after its own writes, and after agent drawer changes.
- **Recorded cost only** — spend is absent for an agent without a recorded budget or spend.
- **Stored fields without controls** — team domains, role accountabilities, and team revision history stay stored; the page neither shows nor restores them.
- **No lifecycle controls** — the page has no requisition, probation, offboarding, or rehire controls. The [Workforce](../workforce/README.md) service keeps its records and admission checks.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
