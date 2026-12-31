---
description: "Show a member's Home column and Planner. Home reads tasks, the latest brief, and resident status. Planner places tasks on a day or week by writing two date properties."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-home-inbox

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
- name: '@moonweaveai/orsus-experimental-client-ui-home-inbox'
  config:
    home:
      dueTaskLimit: 20
    planner:
      blockStartPropertyId: prop_start
      blockEndPropertyId: prop_end
```

Every browser call needs a verified Space member. The exact unary allowlist in `space-peer-auth` provides the member from an explicit sign-in or the local Host’s owner binding. For other callers the page says that the Space is not open and offers a retry. A signed-in viewer (`guest`) reads Home and the Inbox and marks items read: capture, task, briefing, layout, snooze, dismiss and decision controls are off or absent.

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

Home reads one `home` workspace entity per member, served by `HomeDomain`. The page shows a greeting with the date and how many requests need the member and how many tasks run, a one-line capture field, Waiting on you, and Today. The sidebar Getting started checklist reads the same entity.

Waiting on you lists the Priority requests of the Inbox, newest first, up to `home.awaitingLimit`: open, unsnoozed items that need more than an acknowledgement, runtime approvals and questions included. Updates, mentions, and agent lifecycle requests are left out. Each row shows who asked, the kind and age, and a risk badge above low, and opens the item on the Inbox page. A request that is not an approval has a Remind me later button that snoozes it for six hours; Undo wakes it. The greeting, the section badge, the Inbox header, and the sidebar badge count the same list.

Today lists the member's calendar blocks of the day and the tasks that are overdue, due today, or run by an agent, with a Running mark and the owner. A calendar block shows Running or done only when its recorded state says so; the time of day changes neither. Later, collapsed, lists open tasks due after today. Both read the Space tasks and the planner blocks; Home writes neither.

Enter and the send arrow open a Work Session and send the prompt to the chosen agent or default assistant. Give work selects the agent and restores this mode. Home continues the same available session for each project and agent during the member's access lease. Save task and the capture shortcut switch to task entry, where the due date appears.

Quick capture files a task with an optional project, owner (the member, another member, or an agent), and due date: today, tomorrow, next Monday, or none. It warns once about an open task with the same title. A capture confirmation offers Undo while the task is unchanged: the Host moves it to the trash only when the page revision still matches the one the capture returned. While Home is the open page, `Cmd/Ctrl+Shift+Comma` moves to the capture field; the command (`home.capture`) is listed with the other shortcuts, can be rebound there, and the Capture button's tooltip names its keys.

Since you left lists the runs that finished or failed after the member's last visit, read from the member preferences `home` field; Mark as seen stores the visit. Customize Home reorders or hides Waiting on you, Today, and Since you left per member. Hiding deletes nothing, and every layout change offers Undo. Below it, each agent that works on its own and found something in the last day has one line with Open, or Needs you, which opens its work session.

Home refreshes when a stored run, task, block, or Inbox item changes and when a running Session starts or ends. While it is shown it also reads again every five minutes and on returning to the window, for what no push announces: the day turning over and what a connected app or an agent working on its own left without a task or run. The page reports the member's presence only when it changes, and repeats an unchanged active state every 90 seconds.

The sidebar starts with a compact Getting started button. Open it to see the checklist, then choose Start guided tour for the Space welcome and walkthrough. The checklist hides while the tour is open. The Host's model catalog marks ready models complete, including models configured through the environment. The tour shows model setup instructions only when the catalog confirms there are no models and the checklist has no completed model step. Checklist dismissal is saved per Space member. A Guided tour button remains available after dismissal. Home refreshes every 20 seconds and when the Inbox announces a change, because tasks, blocks, and runs change outside the workspace domain. A refused dismissal or a refused Undo of it shows the reason.

### Where Home decisions go

Home opens every request on the Inbox page. This package also owns that page (`comms-inbox`), its sidebar badge, its notification overlay for Task, Project, Goal, and Calendar items, and `uiCommsOpenInboxItem`. Done items count as read. The page has four lists: Priority (requests to decide), Other (updates and mentions to acknowledge), Snoozed, and Done. An approval shows the shared approval card with the complete tool call, a question takes a written answer, several questions take one answer each, a decision or review is accepted or refused, and each item shows its recorded history. A button or the More menu opens the Work Session or channel that raised an item. The address `#/inbox/<item id>` opens that item. Keys: J and K move, X selects, U toggles the read mark on open items, H snoozes until the next daytime reminder, E marks an update done, and / searches. The rules that place an item in a list are in [`priority.ts`](src/inbox/priority.ts), shared by the Host counts and the page. Host notices and tool approvals are written in the reader's language, and a snoozed item that returns at its time announces itself. An approval shows why the policy asked and any allowance it created, with Revoke. The "Recently opened" section, hidden by default, lists pages opened in this browser; the command palette's "Clear recent" empties it, with Undo. A task an agent created for someone else names that agent on its Today row. A wave's request for a person is written in the reader's language. An approval card offers only the lasting choices the Host accepts for the request. A closed request that a stored allowance approved reads "Allowed by an allowance from" its grantor, and one whose chosen allowance was not stored says so.

An approval of a workspace action an agent asked for is written from its stored keys in the reader's language, on the Inbox page and on Home; a key without words reads as one general sentence, and the card does not repeat the raw call. An approval card of a tool call shows the call that Allow runs: a short argument text is a row of the card, and longer arguments follow the rows.

When the call carries `similar`, or is repeatable, the card shows Allow similar from now on beside Allow once, keeps the session and one-hour choices in the menu, and says under the buttons what `similar` covers. A call with `similar` offers no one-hour choice. Settings › Notifications & permissions lists the answers that apply from now on and takes each one back.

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

An action a person starts takes the earlier notice and its Undo away before the Host answers. Enter and Escape that only confirm or cancel an input method candidate do nothing.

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
| [`src/home/OnboardingPill.tsx`](src/home/OnboardingPill.tsx) | Sidebar Getting started entry and checklist |
| [`src/home/model.ts`](src/home/model.ts) | Greeting, relative times, and due instants |
| [`src/home/locales.ts`](src/home/locales.ts) | English and Chinese copy |
| [`src/client/paths.ts`](src/client/paths.ts) | Header paths and side-peek kinds |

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
- **Failed runs and reminders** — an alert for a failed automation or schedule run offers Retry, which runs the rule again at its current revision and marks the alert done. Reminders set over RPC must name the signed-in member as `from` and Space members as recipients.
- **Slow writes** — Quick capture clears only the draft it filed, and the reading pane moves to the next item after a write only while the reader is still in the list they acted from.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
