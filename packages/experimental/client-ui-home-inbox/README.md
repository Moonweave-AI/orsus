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
| `dueTaskLimit` | 20 | Most due tasks listed. |
| `awaitingLimit` | 10 | Most waiting items listed; the total still counts all of them. |
| `inboxScanLimit` | 500 | Room Inbox leaves for rows other than open decisions, and the most items Home reads to find the latest brief. Open decisions are never cut. |
| `ledgerReadLimit` | 1000 | Most duty ledger records used per resident across the seven-day activity view. |
| `budgetNearPercent` | 90 | Percent of the daily cost limit at which a resident shows the near-budget warning. |
| `urgentWithinMinutes` | 60 | A new agent request that expires within this many minutes counts as urgent for the banner. |
| `planner.blockStartPropertyId` | empty | Id of the date property that stores the time block's start, an ISO-8601 instant. |
| `planner.blockEndPropertyId` | empty | Id of the date property that stores the time block's end, an ISO-8601 instant. |

### What Home shows

Home shows the date, a one-line summary, Needs you, and Today. Needs you lists the open decisions addressed to the member, the member’s tasks that are ready to review, waiting for input, or failed, and a link to the Inbox for the rest. Every count comes from the same Inbox and Space reads as the lists beside it. Today lists time blocks and tasks due today (when the goals plugin is mounted, its `workMetrics.dueWindowHours` decides which tasks count, so Home and Goals list the same ones), and Open calendar opens the calendar when Projects and tasks is registered. When the capture Remote is available, submitting a title saves a task without leaving Home. With no project or assignee chosen, it goes to the current Space’s reserved Inbox project, which is created on the first capture. The project and assignee menus list the Space’s active projects, human members, and agents that may own tasks; the Space registry checks the member’s write access to the chosen project and the assignee’s eligibility. A retry of the same submission reuses its request identity. Command or Ctrl+J focuses the capture field. The first blank Session selected during startup opens Home, while a restored existing conversation or already selected panel keeps its place. When present, Planner supplies today’s time blocks and the command palette opens Space questions. Today’s tasks and time blocks open the task preview, and waiting items and the brief open the Inbox item preview.

The setup checklist reads active members, mounts, projects, residents, and tasks from the current Space. Its steps open the corresponding management page or focus quick capture. Dismissal is saved per Space member. Show setup checklist restores it.

After an absence of at least ten minutes, a Since you left card counts the decisions, the brief, and the runs that finished or failed after the member’s last visit, and lists the newest `home.awayRunLimit` runs. The Host stores the last visit in the member preferences `home` field, so every device shows the same card; the card hides when nothing arrived. Customize Home reorders or hides the four sections (Since you left, Setup, Needs you, Today) and stores the layout in the same field; Reset restores the default order. A task row in Today has a menu to reschedule (today, tomorrow, next Monday, no date), reassign, start, submit, accept, open, or delete, and a confirmation offers Undo for dates and deletion. Typing a title that matches an open task shows a possible-duplicate notice, and Add then asks once more before it creates the task. Home shows no charts, budget figures, or resident roster.

Open task in the capture confirmation previews the new task in the side peek. The preview reads the task under the member’s current access.

Until the Space has any activity, Home shows only the capture field and the checklist. The checklist is one collapsed row once a step is done, and it disappears when every step is done.

| Part | Source and behavior |
|---|---|
| Tasks due | Today’s due list holds the member's own human tasks that are overdue or due today, earliest first; it leaves out tasks assigned to someone else or to an agent and tasks with a run. Accepted and cancelled tasks are skipped. The browser places them in the member's time zone: a deadline chosen as a date keeps that date, shows no clock time, and is overdue after that day ends, as in the calendar. |
| Waiting for your decision | Open inbox items of kind approval, draft, requisition, or proposal addressed to the member, newest first, with the kind, the poster's name, and the time. The page shows how many more exist. |
| Tasks needing you | Tasks the member owns whose status is review, waiting, or failed. Each opens in the task preview. |
| Morning brief | The newest inbox item of kind brief addressed to the member, shown in the Since you left card when it arrived after the last visit. |

Quick capture also takes an optional due date, sent as a UTC date, and offers each agent with its charter role title. A capture confirmation offers Undo while the task is unchanged: the Host moves it to the trash only when the page revision still matches the one the capture returned, and otherwise the task stays and says it changed. Each waiting decision on Home shows the same risk badge as the Inbox.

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

The Host entry `apply` mounts the `home` and `planner` Remote controllers. Each reads `ctx.verifiedSpaceMember` from the Space peer adapter. Home reads the member’s Space snapshot, inbox items, and resident state. Planner rechecks member access before updating a task’s date properties. The Home dismissal and Planner calendar rows use the same storage domain. The domain serializes writes, which recheck member or Agent authority before changing a row. Browser calls surface failures in the relevant page.

The package keeps the Host and Client compiler faces apart. The wire types in `src/home/types.ts` have no value imports and are shared; `src/home/controller.ts` is Host-only. Package-level files (`src/index.ts`, `src/client/index.ts`, `package.json`, the tsconfig files) are shared by every page of the package; a page adds its own files under its own `src/<page>*` path and one registration call in each entry.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host entry: configuration and controller mounting |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: page registrations |
| [`src/home/controller.ts`](src/home/controller.ts) | Home controller and its configuration |
| [`src/home/types.ts`](src/home/types.ts) | Wire types and the `home/unauthenticated` error code |
| [`src/home/mount.ts`](src/home/mount.ts) | Dictionary, main panel, and sidebar registration |
| [`src/home/workspace-decider.ts`](src/home/workspace-decider.ts) | Settles Home decisions through the workspace store |
| [`src/home/port.ts`](src/home/port.ts) | Typed view of the `home` Remote namespace |
| [`src/home/Home.tsx`](src/home/Home.tsx) | Page component |
| [`src/home/model.ts`](src/home/model.ts) | Pure formatting, budget fill, and failure messages |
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
