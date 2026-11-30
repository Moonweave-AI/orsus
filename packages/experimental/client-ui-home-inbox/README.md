---
description: "Show a member's Home column and Planner. Home reads tasks, the latest brief, and resident status. Planner places tasks on a day or week by writing two date properties."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-home-inbox

English | [中文](README.zh.md)

## Summary

This package adds Home and an embeddable Planner calendar. Home is a Web main panel with a sidebar entry and a Host controller. Home shows what needs the member now and today's items, and records new tasks. The calendar shows month, week, and day views of due dates, project milestones, tasks, and personal time blocks inside Projects and tasks. Tasks and milestones open in the shell side peek, and each page registers its header path.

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

Mount the Host half on a Host that loads [`resident`](../resident/README.md), [`duty`](../duty/README.md), [`human-inbox`](../human-inbox/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md); a missing service fails at load. Enable the package as a Web Client plugin to add the Home and Planner entries to the sidebar. The browser plugin mounts the generated `remote.home` and `remote.planner` methods before registering the pages and withdraws them when it unloads. Mount the Host controllers to serve those requests. Each page loads data while the current Space member lease is active. Access changes cancel previous requests and clear the page state. Home keeps an already rendered local-owner view read-only during a transport interruption. A replacement generation or rejected authorization withdraws it. The next view loads using newly verified access.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-home-inbox'
  config:
    home:
      dueTaskLimit: 20
    planner:
      blockStartPropertyId: prop_start
      blockEndPropertyId: prop_end
```

Every browser call needs a verified Space member. The exact unary allowlist in `space-peer-auth` provides the member from an explicit sign-in or the local Host’s owner binding. The page prompts other callers to sign in.

### Configuration

All fields are optional. Home fields live under `home`. Planner fields live under `planner`. With both Planner property IDs empty, task placements use the signed-in member’s calendar.

| Field | Default | Meaning |
|---|---|---|
| `dueTaskLimit` | 20 | Most open tasks Home reads for Today and Later. |
| `awaitingLimit` | 10 | Most requests listed under Waiting on you; the count still includes all of them. |
| `inboxScanLimit` | 500 | Room Inbox leaves for rows other than open decisions, and the most inbox items Home scans. Open decisions are never cut. |
| `ledgerReadLimit` | 1000 | Most duty ledger records used per resident across the seven-day activity view. |
| `urgentWithinMinutes` | 60 | A new agent request that expires within this many minutes counts as urgent for the banner. |
| `planner.blockStartPropertyId` | empty | Id of the date property that stores the time block's start, an ISO-8601 instant. |
| `planner.blockEndPropertyId` | empty | Id of the date property that stores the time block's end, an ISO-8601 instant. |

### What Home shows

Home reads one `home` workspace entity per member, served by `HomeDomain`. The page shows a greeting with the date and how many requests need the member and how many tasks run, a one-line capture field, Waiting on you, and Today. The sidebar Getting started pill reads the same entity.

Waiting on you lists the open inbox requests of the member that are not plain updates, newest first, up to `home.awaitingLimit`. Each row shows who asked, the kind and age, and a risk badge above low. A request that is not an approval has a Remind me later button that snoozes it for six hours; Undo wakes it. A link opens the full Inbox, and Needs you counts every open request, snoozed ones included. Mention and assignment notices stay in the Inbox.

Today lists the member's calendar blocks of the day and the tasks that are overdue, due today, or run by an agent, with a Running mark and the owner. Later, collapsed, lists open tasks due after today. Both read the Space tasks and the planner blocks; Home writes neither.

Quick capture files a task with an optional project, owner (the member, another member, or an agent), and due date: today, tomorrow, next Monday, or none. It warns once about an open task with the same title. A capture confirmation offers Undo while the task is unchanged: the Host moves it to the trash only when the page revision still matches the one the capture returned.

Since you left lists the runs that finished or failed after the member's last visit, read from the member preferences `home` field; Mark as seen stores the visit. Customize Home reorders or hides Waiting on you, Today, and Since you left per member. Hiding deletes nothing, and every layout change offers Undo.

The Getting started pill lists the steps still open: agent, task, invitation, project, and folder, each read from the Space. A step with a destination opens it. Dismissal is saved per Space member. Home refreshes every 20 seconds and when the Inbox announces a change, because tasks, blocks, and runs change outside the workspace domain.

### Where Home decisions go

Home lists the open `approval`, `draft`, `requisition`, and `proposal` items of the workspace `inbox` kind and settles them through `workspaceDecider`, which sends `allowRequest` (scope `once`) or `denyRequest` to the workspace store. The Inbox page, its badge, and its notifications belong to [`client-ui-comms`](../client-ui-comms/README.md); this package keeps no inbox page, controller, or `inbox` Remote.

### What the calendar shows

The calendar offers month, week, and day views and has no sidebar entry. The Projects and tasks page renders it with `ctx.uiPlannerCalendar`, a component that takes `initialMode` (`month`, `week`, or `day`) and draws no page title, padding, or page scroll, so the host page supplies the heading and the height. It loads under the current Space access, follows the product locale and week-start setting, and opens task and milestone previews in the side peek. The `Planner` component and its `embedded` and `initialMode` props are also exported from the `./client` entry. It opens the week on desktop and the day view on narrower screens. All three show scheduled blocks, task due dates, and project milestones. A project plan stores no milestone due date, so an accepted milestone appears on its acceptance date and an open one on the latest due date among its linked tasks; a milestone with neither is not shown. A deadline chosen as a date is stored as midnight UTC and keeps that date in every time zone. A month cell lists three entries and links to the day view for the rest. Tasks and milestones open in the side peek, and a block editor links to its task. General settings controls whether the week starts on Monday or Sunday. Suggestions and unscheduled tasks sit beside the calendar. A suggestion shows its linked task when that task is in the loaded Planner view and its title differs from the suggestion. The toolbar moves between periods and returns to today. The calendar footer controls full-day visibility. Tasks can be dragged from the tray or selected and placed with the keyboard. Activating a task with the keyboard moves focus to the first slot of the selected day. Escape cancels placement and returns focus to the task. Move and resize use 15-minute increments, and an unscheduled task starts at one hour. In the month view, dropping or using the arrow keys changes only the day (a week for Up and Down), and an unscheduled task takes the first free working hour from 09:00. A move is drawn at once. When a write does not complete normally, the page reloads before saying what is stored: the previous time, the requested time, something else, such as only a new start, or that it could not confirm either. A step with Up or Down is 15 elapsed minutes, including across a daylight-saving change. Existing overlaps offer a move to the next free slot. With both date properties configured, task placements write their start and end as ISO-8601 instants. With both fields empty, placements persist as personal Planner blocks linked to the task. With both fields empty, a task whose standard Start property holds an instant earlier than its due date is also drawn from that Start to the due date, and the standard Estimate appears beside the title in the tray as points; the Estimate is never read as a time.

In the same grid, members can add an event or focus block, edit it, move it in 15-minute steps, resize it, or delete it. The edit control appears on hover or keyboard focus and stays visible on touch screens. Touch grids use taller rows for short blocks. An overlapping block can stay or move to the next free time. Members can accept or ignore stored proposals. Calendar blocks persist with the Host and are isolated by Space and principal. Each stored block has a revision, and `updateBlock` requires the revision the caller read. If the block changed since then, nothing is written and `planner/block-conflict` returns the stored block: the editor keeps the typed fields and offers to save them or use the latest values, and a move or resize reports that it was not saved. An Agent with a native Space work set can call `planner_propose_block` for a task the work set permits it to write. The proposal appears in its human authorizer’s Planner.

The tray includes active tasks assigned to the signed-in member and unassigned tasks they created in the Space's reserved Inbox project. Drafts are listed like other active tasks. Completed, cancelled, and verification tasks stay out of the tray. The calendar shows every readable task with a due date, drafts included, except cancelled and verification tasks. A task with both properties holding instants, and an end later than the start, is drawn across its stored range. Overlapping blocks share the available column width. The tray is titled To schedule. A task leaves it once it has a block or a due date: a task with a due date in the visible day or week is offered under a Due group with no time reserved, so it can still be given a block, and an undated task stays under Unscheduled. The month view lists only Unscheduled. Any other pair stays in the Unscheduled list. Agent lanes list each resident of the member's Space whose persona page the member may read. A lane shows the charter's daily cost and token limits, today's recorded cost, the open work-thread count, and the duty plugin's `maxConcurrentThreads` when that plugin is mounted with a positive integer.

| Part | Source and behavior |
|---|---|
| Time block | A member-owned calendar block when both IDs are empty, or the configured start and end date properties. Moving preserves block length. Resizing updates the end instant. |
| Unscheduled | Eligible tasks with no personal placement, no valid configured dates, and no due date. |
| Agent capacity | Charter `dailyCostLimitUsd` and `dailyTokenLimit`, duty-ledger cost since the Host's local midnight, open work threads, and `maxConcurrentThreads`. |

Personal task placements are private to the active Space member. A competing placement with stale dates is refused. If only one property ID is defined, either property is missing or the wrong type, or both IDs match, a configured drag fails before either write. When the registry requests confirmation, it returns without storing. When the configured end write fails, the start may already be stored.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host entry `apply` mounts `HomeDomain`, which serves the `home` workspace kind, and the `planner` Remote controller. Planner reads `ctx.verifiedSpaceMember` from the Space peer adapter and rechecks member access before updating a task’s date properties. Home reads the member’s Space snapshot, Inbox, planner blocks, and runs through read-only adapters. The Home dismissal and Planner calendar rows use the same storage domain. The domain serializes writes, which recheck member or Agent authority before changing a row. Browser calls surface failures in the relevant page.

The package keeps the Host and Client compiler faces apart. The wire types in `src/home/types.ts` have no value imports and are shared; `src/home/config.ts`, `src/home/domain.ts`, and `src/home/entity.ts` are Host-side, and `entity.ts` is browser-safe. Package-level files (`src/index.ts`, `src/client/index.ts`, `package.json`, the tsconfig files) are shared by every page of the package; a page adds its own files under its own `src/<page>*` path and one registration call in each entry.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host entry: configuration and controller mounting |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: page registrations |
| [`src/home/domain.ts`](src/home/domain.ts) | `home` workspace kind and its actions |
| [`src/home/config.ts`](src/home/config.ts) | Home tunables |
| [`src/home/entity.ts`](src/home/entity.ts) | Browser-safe `home` entity and action inputs |
| [`src/home/types.ts`](src/home/types.ts) | Capture command types and Remote error codes |
| [`src/home/mount.ts`](src/home/mount.ts) | Dictionary, main panel, and sidebar registration |
| [`src/home/outcome.ts`](src/home/outcome.ts) | Store results and cache views as the page reads them |
| [`src/home/Home.tsx`](src/home/Home.tsx) | Page component, with `Capture`, `Rows`, and `CustomizeHome` |
| [`src/home/OnboardingPill.tsx`](src/home/OnboardingPill.tsx) | Sidebar Getting started pill |
| [`src/home/model.ts`](src/home/model.ts) | Greeting, relative times, and due instants |
| [`src/home/locales.ts`](src/home/locales.ts) | English and Chinese copy |
| [`src/client/paths.ts`](src/client/paths.ts) | Header paths and side-peek kinds |
| [`src/planner/outcome.ts`](src/planner/outcome.ts) | What a reload shows after an interrupted write |
| [`src/planner/MonthGrid.tsx`](src/planner/MonthGrid.tsx) | Month view |
| [`src/planner/PlannerPeek.tsx`](src/planner/PlannerPeek.tsx) | Task and milestone side-peek bodies |
| [`src/inbox/types.ts`](src/inbox/types.ts) | Wire types and the Inbox error codes |
| [`src/inbox/port.ts`](src/inbox/port.ts) | Home decision port, implemented by `workspaceDecider` |
| [`src/inbox/sections.ts`](src/inbox/sections.ts) | Section placement and which decision a kind accepts |
| [`src/inbox/model.ts`](src/inbox/model.ts) | Authority refusal dictionary key |
| [`src/planner/controller.ts`](src/planner/controller.ts) | Planner controller: `getView`, `getTask`, and `place` |
| [`src/planner/types.ts`](src/planner/types.ts) | Wire types and the Planner error codes |
| [`src/planner/schedule.ts`](src/planner/schedule.ts) | Instant parsing and local week arithmetic |
| [`src/planner/mount.ts`](src/planner/mount.ts) | Dictionary, side peeks, and the `uiPlannerCalendar` component |
| [`src/planner/port.ts`](src/planner/port.ts) | Typed view of the `planner` Remote namespace |
| [`src/planner/Planner.tsx`](src/planner/Planner.tsx) | Page component |
| [`src/planner/model.ts`](src/planner/model.ts) | Titles, hour placement, and failure messages |
| [`src/planner/locales.ts`](src/planner/locales.ts) | English and Chinese copy |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Human inbox](../human-inbox/README.md) — items, kinds, and decisions.
- [Duty](../duty/README.md) — the admission ledger and pauses.
- [Resident](../resident/README.md) — charters, budgets, and threads.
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

- **Recorded cost only** — Planner capacity uses the duty ledger, whose admission records normally omit costs. The daily token limit is shown as text.
- **No meetings** — no meeting source exists.
- **Scan limits** — a brief older than the newest `inboxScanLimit` items is not found. Home reads all open items on each load.
- **Host day** — Planner budgets follow the Host's day. Due tasks and calendar days follow the browser's.
- **Decision history** — Home decides through the workspace store; the workspace log records the decision.
- **Later and replies.** Deferral applies to one recipient and ends at the wake time, on manual restore, or when the item settles. Only the original active human sender in the same Space receives a reply.
- **Pending approvals and drafts** — both live in the browser page. Closing it despite the warning, or quitting the desktop app, drops an unsent approval without deciding anything, and unloading the plugin logs how many were dropped.
- **Milestone dates and notices** — milestone dates are derived as described above. Space notices record no author. Assignment writes that identify no actor also notify a member who assigned the task to themselves.
- **Planner time zone and refresh** — calendar days use the browser’s time zone. Refresh reloads the task schedule and resident capacity.
- **Properties and capacity** — configured scheduling requires existing date properties. The duty concurrency limit is absent when the duty plugin is not mounted. The token limit is shown as text. Rituals are not on this page.
- **Deferred v7 rows** — automation-run retry, a server search beyond the scan limit, derived agent-run items on the calendar, scheduled runs on Home, the away summary from server data, and server-derived onboarding steps are not built yet. Alerts list the schedule retry this Host can run and the sign-in prompt. A retry runs only a schedule whose Session the member's Space holds, or an ordinary Session when the member owns the Space. Reminders set over RPC must name the signed-in member as `from` and Space members as recipients.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
