---
description: "Show organization circles with members, roles, heartbeat, and autonomy, and run the Workforce page: requisitions, probation, scorecards, offboarding, and rehire."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-org

English | [中文](README.zh.md)

## Summary

Search organization circles, roles, and members in a chart or list. Open a role to see current assignments, or open a resident’s profile. Use Workforce to draft and decide requisitions, review probation and scorecards, handle offboarding, and find archived residents for rehire. Organization pages require access to the bound Space.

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

The expanded Space tree adds an **Agents** entry and, with the chat plugin registered, a **Channels** entry. They open the authorized Members & Agents directory and Chat page. An empty Space shows no sample members or channels.

The Web Host needs [`org`](../org/README.md), [`resident`](../resident/README.md), [`duty`](../duty/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md). The Workforce page also needs [`workforce`](../workforce/README.md) and [`human-inbox`](../human-inbox/README.md). Enabling this package adds Org chart, Members & Agents, and Workforce to the Organization group of the sidebar navigation ([`ui-sidebar`](../../client/ui-sidebar/README.md) owns the grouping). Members & Agents combines active Space members and visible residents. Filter by kind, circle, state, or name, then open a person’s Space role and visible organization assignments, or open a resident profile. The browser plugin mounts the generated `remote.orgChart` and `remote.workforcePage` methods before registering the pages and withdraws them when it unloads.

With the [Agent Bus](../agent-bus/README.md) enabled, the organization owner can filter recent handoffs by circle, dispatch an objective to an available resident, and freeze or resume future sends on a thread. Sentinel & governance shows open [watchdog](../watchdog/README.md) alerts delivered to the owner about residents in the selected view.

Organization owners can export a BotMRR v2 Markdown roster or a single resident’s name and role from **Team templates** in Org chart or Members & Agents. Review the imported roster, map members to local roles, and create draft Workforce requisitions for the selected circle. Assembly leaves the default duties inactive.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-org'
  config:
    spaceId: space-1
    orgChart:
      ledgerReadLimit: 1000
      budgetNearPercent: 90
    workforce:
      inboxScanLimit: 500
      requisitionLimit: 200
      maxTextLength: 2000
      maxListItems: 50
```

The chart requires a current signed-in Space member whose Space matches the deployment binding and whose principal matches [`org`](../org/README.md) `ownerPrincipal`. The Host refuses organization data requests when `spaceId` is absent. The browser withdraws loaded content when the member identity or access ends.

### Configuration

The Organization page reads `spaceId` and `orgChart`. The experimental Workforce implementation reads `workforce`.

| Field | Default | Meaning |
|---|---|---|
| `spaceId` | unbound | Space eligible to read this Host organization. |
| `orgChart.ledgerReadLimit` | 1000 | Most duty ledger records checked per resident for budget warnings when a payer account is unavailable. |
| `orgChart.budgetNearPercent` | 90 | Percent of the daily cost limit at which a resident shows the near-budget warning. |
| `workforce.inboxScanLimit` | 500 | Most inbox items scanned per call to find pending offboarding and rehire requests. |
| `workforce.requisitionLimit` | 200 | Most requisitions returned by one list call. |
| `workforce.maxTextLength` | 2000 | Longest accepted text field of a requisition or request, in UTF-16 code units. |
| `workforce.maxListItems` | 50 | Most entries accepted in one list field of a requisition. |

### What the page shows

The organization chart and list show roles and holders in the circle hierarchy. The chart summarizes the share of roles with a holder and labels the states shown on the canvas. Search matches a circle, role, or member. Drag the chart background or select a position on the overview map to pan. On a focused chart, use the arrow keys to pan, plus or minus to zoom, and zero to fit the view. The list can filter by vacancy or holder type. Select a circle or role to open its detail sheet. Select a resident in details to open their profile, or open the Autonomy menu to go directly to that resident’s action permissions. A vacant role opens a hiring conversation with its title, circle, purpose, and accountabilities carried into the requisition form. The organization owner manages circles, roles, and assignments, reviews recorded circle revisions, and restores saved circle fields or archived circles. Ending an assignment requires holding the confirmation button.

| Part | Source and behavior |
|---|---|
| Circles | Every circle in `ctx.org`, in registry insertion order. The parent name is shown when the parent circle exists. |
| Roles | Roles of the selected circle. An unfilled role stays in the role list and has no member row. |
| Members | Open assignments. A human is named from the Space principal when that name exists. A resident is listed only when the member may read that resident's persona page and the resident is not archived and belongs to the member's Space. |
| Heartbeat | Running when a thread has a live running Agent. Needs attention when duty admissions are paused or today's recorded cost reached, or reached `budgetNearPercent` of, the daily cost limit. Idle otherwise. The circle uses the worst of its visible resident members. |
| Autonomy | The highest charter autonomy level across action categories. The circle uses the highest among visible resident members. |
| Profile | Clicking a resident opens `resident.profile` with that resident id. Back returns to the chart. Without the resident profile plugin the page shows that the profile is unavailable. |

"Today" starts at midnight in the Host's time zone.

Circles use roving tabindex. Up, Down, Home and End move or select a circle. Role cards and disclosure actions have their own keyboard stops. Lists carry accessible names, truncated circle names keep the full text as a `title`, and Escape in a resident profile returns to the chart. Rows, icon buttons, and Workforce fields show a `:focus-visible` ring. Below 520px both pages use a 20px gutter and wrapping rows, so they have no horizontal scroll at 375px. Workforce closes its requisition form, decision view, and offboarding wizard with Escape and returns focus to the opener. Escape is ignored during a request, during input-method composition, and in a native select. A surface with typed input asks for a second Escape before discarding it. In a resident profile, Escape from an input or from the fact editor does not leave the profile. and a Workforce tab above `longListThreshold` rows (a positive-integer prop, default 100; invalid values throw `OrgConfigError`) uses `content-visibility: auto`. The native Web test verifies the owner chart and circle creation through the Loader.

### What the Workforce page shows

The Create menu and the hiring action on Workforce open a hiring Creator conversation with a draft prompt and a structured requisition form. Use **New agent** on the organization chart to open the structured form directly or continue in Conversation. The form pairs daily USD and token limits with optional cost presets. Submit it to send the request for approval. A requisition can open the same authorized native review Session from Workforce or its Inbox item. Offboarding opens a native Creator conversation where the member selects a resident and reviews the actual handoff and revocations before submitting. The Offboarding tab shows pending or interrupted work and links to completed offboarding receipts. Its detail shows the completed, failed, and pending stages in order. When the Host records an interruption, the detail names the stopping point above the timeline and keeps Resume in the sheet footer. The Archived tab also links to those receipts. The probation tab shows scheduled deadlines, recorded pass rates and task counts when available. Owners choose an extension, result, improvement plan, or probation end in the same review sheet, then confirm in its footer.

A hiring requisition can carry the selected Host model, a multi-line system prompt, skills, MCP servers, and plugins. A pending requisition can be revised. To hire, submit a requisition for a configured role such as Analyst, approve it as the organization owner, and select **Assemble resident** in the approved requisition. An interrupted assembly can be retried from the same requisition. The organization owner records probation results and starts improvement periods from the resident lifecycle view. Recipients can review a saved offboarding request in its Workspace conversation and record their decision in the same approval used by Human Inbox.

The page has Hiring, Probation, Offboarding, and Archived tabs. Hiring summarizes the pipeline and groups requisitions into awaiting decision, assembling, and decided columns. The funnel compares successive stages of the requisitions shown and gives a conversion rate when the previous stage has a count. A requisition is visible to its human drafter and to the recipients of its approval request in the inbox. The sidebar badge counts requisition and offboarding decisions available to the current member. A resident appears only when the member may read that resident's persona page, as on the Organization page.

| Part | Source and behavior |
|---|---|
| Requisitions | `ctx.workforce.requisitions()`, newest first. A row opens a decision view with purpose, justification, access, tools, budget, revision, and the inbox item id that carries the same request. Approve and Reject call `decide` under the member and the revision shown; the workforce service settles the inbox item. A new requisition is drafted from a form (role, circle, purpose, justification, standing or temporary with days, accountabilities, skills, tools, access as `kind:id:access` lines, daily cost limit). |
| Probation | Residents in probation or improvement, with recorded pass rates and safety verdicts, scorecards, and improvement targets. The scorecard lists review periods from the record history and warns after two consecutive periods below targets. |
| Offboarding | A wizard for active, improving, and dormant residents. The five steps collect the reason, preview the coordinator handoff, review revocations and knowledge export, and confirm by resident name. Submit sends the request to the owner's inbox. Nothing changes until the owner approves; approval executes the offboarding. If an approved request stops partway through, the bound review Session and the Offboarding tab offer Resume from the recorded progress and highlight the interrupted phase. |
| Archived | Archived residents with the archive date. A rehire reason sends a request to the owner; a pending request is approved or declined in place, and approval reassembles the resident. |

A decision made here is recorded in the inbox under the member, so it appears in Inbox like any other decision; a decision already made in Inbox is adopted.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Approval checks the current record before closing the inbox item. A stale pending proposal can be dismissed even if its inbox item is already approved; an executed offboarding that has not finished offers Resume.

The Host mounts the chart controller on `orgChart`. It reads the current member from `ctx.verifiedSpaceMember` and the organization owner from `ctx.org`. After duty-ledger reads, the controller filters member rows against current assignments and persona page access.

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
| [`src/workforce/mount.ts`](src/workforce/mount.ts) | Dictionary, Workforce and Residents main panels, and sidebar registration |
| [`src/workforce/ResidentsIcon.tsx`](src/workforce/ResidentsIcon.tsx) | Sidebar glyph of the Residents entry |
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

- **Organization owner access** — opening the chart to ordinary circle members requires withdrawing loaded content when a circle assignment ends.
- **No live updates** — the page loads on open and on Refresh; it does not follow org or resident changes.
- **Recorded cost only** — chart and directory report model spend from the resident’s payer account. Spend is absent without an account.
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
