---
description: "Show organization circles with members, roles, heartbeat, and autonomy, and open a resident profile from a member row."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-org

English | [中文](README.zh.md)

## Summary

This package adds the Organization page. It is a Web main panel with a sidebar entry and a Host controller under `orgChart`. The page lists circles as two-line rows, shows the selected circle as one filled surface of members, roles, heartbeat, and autonomy, and opens a resident profile when a member who is a resident is clicked.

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

Mount the Host half on a Host that loads [`org`](../org/README.md), [`resident`](../resident/README.md), [`duty`](../duty/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md); a missing service fails at load. Enable the package as a Web Client plugin to add the Organization entry to the sidebar. The browser half waits for `remote.orgChart`, so the page stays idle until the controller is mounted.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-org'
  config:
    orgChart:
      ledgerReadLimit: 1000
      budgetNearPercent: 90
```

Every call needs a Space member who signed in through `space-peer-auth`. The Host rejects any other caller, and the page tells the member to sign in. `space-peer-auth` lists `orgChart/getChart` on its exact unary allowlist, so the signed-in member's proof reaches the controller.

### Configuration

All fields are optional and live under `orgChart`.

| Field | Default | Meaning |
|---|---|---|
| `ledgerReadLimit` | 1000 | Most duty ledger records read per resident for today's cost. |
| `budgetNearPercent` | 90 | Percent of the daily cost limit at which a resident shows the near-budget warning. |

### What the page shows

The page sits in the Space shell and does not add a second application header. Its title is Organization. Circles are one list of two-line rows. The selected circle is the only filled surface: purpose, domains, roles, heartbeat, autonomy, and members. A resident member row is a control that opens [`resident.profile`](../client-ui-resident/README.md). A human member is not a control.

| Part | Source and behavior |
|---|---|
| Circles | Every circle in `ctx.org`, in registry insertion order. The parent name is shown when the parent circle exists. |
| Roles | Roles of the selected circle. An unfilled role stays in the role list and has no member row. |
| Members | Open assignments. A human is named from the Space principal when that name exists. A resident is listed only when the member may read that resident's persona page and the resident is not archived and belongs to the member's Space. |
| Heartbeat | Running when a thread has a live running Agent. Needs attention when duty admissions are paused or today's recorded cost reached, or reached `budgetNearPercent` of, the daily cost limit. Idle otherwise. The circle uses the worst of its visible resident members. |
| Autonomy | The highest charter autonomy level across action categories. The circle uses the highest among visible resident members. |
| Profile | Clicking a resident opens `resident.profile` with that resident id. Back returns to the chart. Without the resident profile plugin the page shows that the profile is unavailable. |

"Today" starts at midnight in the Host's time zone.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host entry `apply` mounts `OrgChartController` on the `orgChart` namespace. `getChart` reads the verified member from `ctx.verifiedSpaceMember`, then assembles circles from `ctx.org`, names from the Space registry, heartbeat from the duty ledger, `ctx.duties.isPaused`, and the live Agent registry, and autonomy from each resident charter. It changes no state. The browser half renders the returned view and maps every failed call to a localized notice with a Retry button.

The package keeps the Host and Client compiler faces apart. The wire types in `src/chart/types.ts` have no value imports and are shared; `src/chart/controller.ts` is Host-only.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host entry: configuration and controller mounting |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: page registration |
| [`src/chart/controller.ts`](src/chart/controller.ts) | Organization-chart controller and its configuration |
| [`src/chart/types.ts`](src/chart/types.ts) | Wire types and the `org-chart/unauthenticated` error code |
| [`src/chart/status.ts`](src/chart/status.ts) | Heartbeat rank and autonomy peak |
| [`src/chart/mount.ts`](src/chart/mount.ts) | Dictionary, main panel, and sidebar registration |
| [`src/chart/port.ts`](src/chart/port.ts) | Typed view of the `orgChart` Remote namespace |
| [`src/chart/OrgChart.tsx`](src/chart/OrgChart.tsx) | Page component |
| [`src/chart/model.ts`](src/chart/model.ts) | Short times and failure messages |
| [`src/chart/locales.ts`](src/chart/locales.ts) | English and Chinese copy |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Organization registry](../org/README.md) — circles, roles, and assignments.
- [Resident profile](../client-ui-resident/README.md) — the profile page opened from a member row.
- [Duty](../duty/README.md) — the admission ledger and pauses.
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

- **No live updates** — the page loads on open and on Refresh; it does not follow org or resident changes.
- **Recorded cost only** — the duty ledger has a cost field, but admission does not write it yet, so today's cost reads zero until a cost source exists.
- **Scan limit** — a resident with more than `ledgerReadLimit` ledger records today can miss a cost that would trip the warning.
- **Host day** — "today" follows the Host clock and its time zone, not the browser's.
- **Human members** — a human row has no heartbeat, autonomy, or profile. Opening a profile needs the resident profile plugin.
- **Workforce UI** — requisition, probation, scorecards, and offboarding arrive in a later phase on this package.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
