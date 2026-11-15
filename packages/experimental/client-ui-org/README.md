---
description: "Show organization circles with members, roles, heartbeat, and autonomy, and run the Workforce page: requisitions, probation, scorecards, offboarding, and rehire."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-org

English | [中文](README.zh.md)

## Summary

This package adds the Organization page and the Workforce page. Each is a Web main panel with a sidebar entry and a Host controller: `orgChart` and `workforcePage`. The Organization page lists circles as two-line rows, shows the selected circle as one filled surface of members, roles, heartbeat, and autonomy, and opens a resident profile when a member who is a resident is clicked. The Workforce page drafts and decides requisitions, shows probation results, scorecards, and improvement targets, walks an offboarding, and lists archived residents for rehire.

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

Mount the Host half on a Host that loads [`org`](../org/README.md), [`resident`](../resident/README.md), [`duty`](../duty/README.md), [`workforce`](../workforce/README.md), [`human-inbox`](../human-inbox/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md); a missing service fails at load. Enable the package as a Web Client plugin to add the Organization and Workforce entries to the sidebar. The browser half waits for `remote.orgChart` and `remote.workforcePage`, so the pages stay idle until both controllers are mounted.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-org'
  config:
    orgChart:
      ledgerReadLimit: 1000
      budgetNearPercent: 90
    workforce:
      inboxScanLimit: 500
      requisitionLimit: 200
      maxTextLength: 2000
      maxListItems: 50
```

Every call needs a Space member who signed in through `space-peer-auth`. The Host rejects any other caller, and the page tells the member to sign in. `space-peer-auth` lists `orgChart/getChart` and every `workforcePage/*` method on its exact unary allowlist, so the signed-in member's proof reaches the controllers. The Workforce controller also requires an active human principal in the member's Space.

### Configuration

All fields are optional. The Organization page reads `orgChart`; the Workforce page reads `workforce`.

| Field | Default | Meaning |
|---|---|---|
| `orgChart.ledgerReadLimit` | 1000 | Most duty ledger records read per resident for today's cost. |
| `orgChart.budgetNearPercent` | 90 | Percent of the daily cost limit at which a resident shows the near-budget warning. |
| `workforce.inboxScanLimit` | 500 | Most inbox items scanned per call to find pending offboarding and rehire requests. |
| `workforce.requisitionLimit` | 200 | Most requisitions returned by one list call. |
| `workforce.maxTextLength` | 2000 | Longest accepted text field of a requisition or request, in UTF-16 code units. |
| `workforce.maxListItems` | 50 | Most entries accepted in one list field of a requisition. |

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

The circle picker is a roving-tabindex list: the selected circle is the only tab stop, and Up, Down, Home, and End select and focus the neighbor. Lists carry accessible names, truncated circle names keep the full text as a `title`, and Escape in a resident profile returns to the chart. Rows, icon buttons, and Workforce fields show a `:focus-visible` ring. Below 520px both pages use a 20px gutter and wrapping rows, so they have no horizontal scroll at 375px. Workforce closes its requisition form, decision view, and offboarding wizard with Escape and returns focus to the opener. Escape is ignored during a request, during input-method composition, and in a native select. A surface with typed input asks for a second Escape before discarding it. In a resident profile, Escape from an input or from the fact editor does not leave the profile. and a Workforce tab above `longListThreshold` rows (a positive-integer prop, default 100; invalid values throw `OrgConfigError`) uses `content-visibility: auto`. Real-browser verification is not recorded; jsdom tests cover roles, labels, and keys.

### What the Workforce page shows

The page has three tabs. A requisition is visible to its human drafter and to the recipients of its approval request in the inbox. A resident appears only when the member may read that resident's persona page, as on the Organization page.

| Part | Source and behavior |
|---|---|
| Requisitions | `ctx.workforce.requisitions()`, newest first. A row opens a decision view with purpose, justification, access, tools, budget, revision, and the inbox item id that carries the same request. Approve and Reject call `decide` under the member and the revision shown; the workforce service settles the inbox item. A new requisition is drafted from a form (role, circle, purpose, justification, standing or temporary with days, accountabilities, skills, tools, access as `kind:id:access` lines, daily cost limit). |
| Residents | Records that are not archived, with state, probation result, scorecard, and improvement targets. The scorecard lists review periods from the record history and warns after two consecutive periods below targets. |
| Offboarding | A wizard for active, improving, and dormant residents. Step one previews the handoff target (the circle coordinator), the knowledge export (a draft page from the charter), and the revocations (access, duties, budget). Step two sends the request to the owner's inbox. Nothing changes until the owner approves; approval executes the offboarding. A resident left in offboarding after an approved request offers Resume. |
| Archived | Archived residents with the archive date. A rehire reason sends a request to the owner; a pending request is approved or declined in place, and approval reassembles the resident. |

A decision made here is recorded in the inbox under the member, so it appears in Inbox like any other decision; a decision already made in Inbox is adopted.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Approval checks the current record before closing the inbox item. A stale pending proposal can be dismissed even if its inbox item is already approved; an executed offboarding that has not finished offers Resume.

The Host entry `apply` mounts `OrgChartController` on the `orgChart` namespace and `WorkforceController` on `workforcePage`; the latter cannot be named `workforce` because that is the workforce service's own name. `getChart` reads the verified member from `ctx.verifiedSpaceMember`, then assembles circles from `ctx.org`, names from the Space registry, heartbeat from the duty ledger, `ctx.duties.isPaused`, and the live Agent registry, and autonomy from each resident charter. It changes no state. `WorkforceController` adapts `ctx.workforce` and `ctx.humanInbox` to the signed-in member: it reads pending offboarding and rehire requests from the member's inbox, since the workforce service has no listing of them, and reports service refusals as `workforce/refused` with the service's error code. The browser half renders the returned view and maps every failed call to a localized notice with a Retry button.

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
| [`src/workforce/controller.ts`](src/workforce/controller.ts) | Workforce controller and its configuration |
| [`src/workforce/types.ts`](src/workforce/types.ts) | Wire types and the `workforce/*` error codes |
| [`src/workforce/port.ts`](src/workforce/port.ts) | Typed view of the `workforcePage` Remote namespace |
| [`src/workforce/mount.ts`](src/workforce/mount.ts) | Dictionary, main panel, and sidebar registration |
| [`src/workforce/Workforce.tsx`](src/workforce/Workforce.tsx) | Page shell, loading, and tabs |
| [`src/workforce/RequisitionsTab.tsx`](src/workforce/RequisitionsTab.tsx) | Requisition list, form, and decision view |
| [`src/workforce/ResidentsTab.tsx`](src/workforce/ResidentsTab.tsx) | Lifecycle details and scorecard |
| [`src/workforce/OffboardingWizard.tsx`](src/workforce/OffboardingWizard.tsx) | Offboarding preview and request |
| [`src/workforce/ArchivedTab.tsx`](src/workforce/ArchivedTab.tsx) | Archive, rehire, and request decisions |
| [`src/workforce/model.ts`](src/workforce/model.ts) | Failure messages and form parsers |
| [`src/workforce/locales.ts`](src/workforce/locales.ts) | English and Chinese copy |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Organization registry](../org/README.md) — circles, roles, and assignments.
- [Resident profile](../client-ui-resident/README.md) — the profile page opened from a member row.
- [Duty](../duty/README.md) — the admission ledger and pauses.
- [Workforce](../workforce/README.md) — requisitions, lifecycle states, and approval guards.
- [Human inbox](../human-inbox/README.md) — where approval requests are decided.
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
- **Scorecards from review history** — the page shows the review periods recorded on each workforce record. Biweekly metric cards (acceptance rate, cost per accepted task, deadline adherence) have no reader yet.
- **Offboarding preview from the charter** — the preview derives export and revocations from the resident's charter. Open task and commitment counts, bus subscriptions, and the handoff of a named successor need readers the workforce service does not expose yet; the handoff target is the circle coordinator.
- **Inbox item id only** — a requisition shows its inbox item id; the page does not navigate to Inbox.
- **Not on the resident profile** — scorecards appear on the Workforce page; the `resident.profile` slot is owned by another package.
- **Pending requests via the inbox** — offboarding and rehire requests are found by scanning up to `workforce.inboxScanLimit` of the member's inbox items, without pagination. Non-recipients and recipients whose older requests fall beyond that limit cannot see or execute those requests here.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
