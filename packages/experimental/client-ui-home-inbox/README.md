---
description: "Show a member's Home column, Inbox, and Planner. Home reads tasks, the latest brief, and resident status. Inbox settles items through the human inbox. Planner places tasks on a day or week by writing two date properties."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-home-inbox

English | [中文](README.zh.md)

## Summary

This package adds the Home, Inbox, and Planner pages. Each is a Web main panel with a sidebar entry and a Host controller. Home, under `home`, is one reading column: due tasks and waiting decisions, the newest brief, and resident budget. Inbox, under `inbox`, settles items. Planner, under `planner`, shows a day or week; dragging a task onto an hour writes that hour as two date properties.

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

Mount the Host half on a Host that loads [`resident`](../resident/README.md), [`duty`](../duty/README.md), [`human-inbox`](../human-inbox/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md); a missing service fails at load. Enable the package as a Web Client plugin to add the Home, Inbox, and Planner entries to the sidebar. The browser plugin mounts the generated `remote.home`, `remote.inbox`, and `remote.planner` methods before registering the pages and withdraws them when it unloads. Mount the Host controllers to serve those requests. Each page loads data while the current Space member lease is active. Changes to member access clear the page state and cancel its previous requests.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-home-inbox'
  config:
    home:
      dueWindowHours: 24
    planner:
      blockStartPropertyId: prop_start
      blockEndPropertyId: prop_end
```

Every call needs a Space member who signed in through `space-peer-auth`. The Host rejects any other caller, and the page tells the member to sign in. `space-peer-auth` lists `home/getToday`, `inbox/list`, `inbox/decide`, `planner/getView`, `planner/place`, `inbox/setLater`, and `inbox/reply` on its exact unary allowlist, so the signed-in member's proof reaches the Home, Inbox, and Planner controllers.

### Configuration

All fields are optional. Home fields live under `home`. Planner fields live under `planner`. An empty property id is valid configuration and fails the drag.

| Field | Default | Meaning |
|---|---|---|
| `dueWindowHours` | 24 | Tasks due within this many hours, and overdue tasks, count as due. |
| `dueTaskLimit` | 20 | Most due tasks listed. |
| `awaitingLimit` | 10 | Most waiting items listed; the total still counts all of them. |
| `inboxScanLimit` | 500 | Most inbox items read per scan, newest first. Older items are not considered. |
| `ledgerReadLimit` | 1000 | Most duty ledger records read per resident for today's counts and cost. |
| `budgetNearPercent` | 90 | Percent of the daily cost limit at which a resident shows the near-budget warning. |
| `planner.blockStartPropertyId` | empty | Id of the date property that stores the time block's start, an ISO-8601 instant. |
| `planner.blockEndPropertyId` | empty | Id of the date property that stores the time block's end, an ISO-8601 instant. |

### What Home shows

Today shows the date and activity summary above separate decision and due-task sections. New and quick capture create a task draft in the Space editor. Command or Ctrl+J focuses quick capture. When the Inbox port is mounted, the decision rows can approve or reject and then refresh the Home summary. A decision’s details action opens its selected record in Inbox. The overdue reminder opens Planner. Task names open readable pages through Space navigation. The latest brief and resident heartbeat and budget remain in the reading column.

| Part | Source and behavior |
|---|---|
| Tasks due | Human tasks of the member in the member's Space with a due time that is overdue or inside the due window, earliest first. Tasks that are done, cancelled, or drafts are skipped, as are tasks assigned to someone else or to an agent. |
| Waiting for your decision | Open inbox items of kind approval, draft, requisition, or proposal addressed to the member, newest first, with the kind, the poster's name, and the time. The page shows how many more exist. |
| Morning brief | The newest inbox item of kind brief addressed to the member, with an unread mark while it is open. |
| Agent status | Every resident of the member's Space that is not archived and whose persona page the member may read. The row shows the name, role, heartbeat, and daily budget. |

The view also carries lifecycle, last thread activity, and today's admitted activations; the page does not print them as separate figures. The heartbeat state is derived on the Host:

| State | When |
|---|---|
| Running | A thread of the resident has a live Agent that is running. |
| Needs attention | Duty admissions are paused for the resident, today's recorded cost reached the daily cost limit, or it reached `budgetNearPercent` of it. The reason is shown. |
| Idle | Otherwise. |

The budget bar fills with today's recorded cost over the charter's daily cost limit and turns to the error color when the limit is reached. A resident with only a daily token limit shows that limit in text, and a resident with no limit shows today's recorded cost. "Today" starts at midnight in the Host's time zone.

### What Inbox shows

Inbox shows a queue beside the selected item. A narrow panel shows one pane at a time and Back returns to the queue. Important lists open decision items and All includes open acknowledgements. Later lists open items the viewer deferred, plus open items posted directly to the `later` section. Cleared lists approved, rejected, done, and expired items. Later and Undo affect the viewer’s queue only. Final decisions remain final. Reply sends a new inbox item to the original human sender when that sender is active in the same Space.

A row shows a checkbox, an avatar, the title, the body clamped to two lines, and the time. The detail pane shows the focused item’s body, recorded basis, and available actions. An open approval, draft, requisition, or proposal offers Approve and Reject. Any other open kind offers Done. A cleared item offers no action. `j` and `k` move the focus, `a` approves, `r` rejects, and `e` marks done. Each key acts on the focused item, and only when that item accepts the decision. Checked rows enable Approve selected, Reject selected, and Done selected for the checked rows that accept that decision. The batch buttons do not send the note. A note typed on the focused item is passed to `decide` and stored on that item's audit row.

`list` reads at most `home.inboxScanLimit` items, newest first, and the page says when older items were left out. `decide` calls `ctx.humanInbox.decide` once per id. That service rechecks the member lease when the transaction starts and writes the audit row with the new state. This page does not keep a second audit store. A refusal stays on that id and the batch continues. Missing items and items addressed to other members both return `not-found`. An empty, duplicate, or unknown decision is rejected before the inbox is called.

The list is a roving-tabindex composite: one row and its checkbox are tab stops, and Up, Down, Home, and End move the focused row and the keyboard focus together. The section tabs use Left, Right, Home, and End with one tab stop. Command or Ctrl+A selects the visible rows. Escape clears the checked rows, and Escape in the note field returns focus to the page. Focus rings use `:focus-visible`. Long titles wrap and carry the full text as a `title`. Below 520px the column drops to a 20px gutter and every group wraps, so the page has no horizontal scroll at 375px. Above `longListThreshold` rows (a positive integer prop of `Inbox`, default 100; anything else throws `InboxConfigError`), rows set `content-visibility: auto`, so the browser skips layout of off-screen rows while they stay focusable and in the accessibility tree. Inbox rows have variable height, so this replaces script windowing. The Host already bounds the list with `home.inboxScanLimit`. Real-browser verification of these behaviors is not recorded; jsdom tests cover roles, labels, and keys. Planner placement is keyboard-operable without dragging: Move on a task selects it, every hour slot then offers a Place here button, and Escape cancels. Home and Planner rows show `:focus-visible` rings.

### What the Planner shows

Planner opens on Monday through Friday with a shared 08:00–20:00 time axis and a separate unscheduled task tray. The toolbar switches to one day or includes weekends. The calendar toolbar offers 24 hours, and off-hours tasks extend the visible range automatically. Each day header compares scheduled task hours to the seven-hour design reference. New opens a task draft in the workspace editor. Drag a task to move it in 15-minute steps while preserving its duration. New blocks start at one hour. Drag the block’s bottom edge to resize it, or focus its task button and press Shift+Up or Shift+Down. The Space registry’s authorized property writer saves both dates. The text is a canonical ISO-8601 instant. The two property ids come from `planner.blockStartPropertyId` and `planner.blockEndPropertyId`. The page does not create property definitions and does not change `dueAt`.

A task is listed when it belongs to the signed-in member, is an active task, and is not done, cancelled, draft, or a verification task. A task with both properties holding instants, and an end later than the start, is drawn across its stored range. Overlapping blocks share the available column width. Any other pair stays in the unscheduled list. Agent lanes list each resident of the member's Space whose persona page the member may read. A lane shows the charter's daily cost and token limits, today's recorded cost, the open work-thread count, and the duty plugin's `maxConcurrentThreads` when that plugin is mounted with a positive integer.

| Part | Source and behavior |
|---|---|
| Time block | The start and end date properties named in configuration. Moving preserves block length. Resizing updates the end instant. |
| Unscheduled | Tasks whose two properties are not a forward pair of instants. |
| Agent capacity | Charter `dailyCostLimitUsd` and `dailyTokenLimit`, duty-ledger cost since the Host's local midnight, open work threads, and `maxConcurrentThreads`. |

If a configured id is empty, missing on the task, or not type `date`, the drag fails before either write and the page shows the Space error. The same id for start and end is rejected before a write, and the page says the block could not be saved. A registry confirmation returns without storing, and the page says so. A refusal from the registry, including a stale displayed value, is shown as that error's message. When the end write fails, the start may already be stored.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host entry `apply` mounts one controller per page. The Home controller owns the `home` namespace and `getToday`. The Inbox controller owns the `inbox` namespace and `list` and `decide`. The Planner controller owns the `planner` namespace and `getView` and `place`. All three read the verified member from `ctx.verifiedSpaceMember`, provided by the Space peer adapter. `getToday` assembles the view from the Space registry snapshot filtered to that member, `ctx.humanInbox.list`, `ctx.residents`, the duty ledger, `ctx.duties.isPaused`, and the live Agent registry, and it changes no state. `decide` calls `ctx.humanInbox.decide` for each id; that service appends the audit row. `place` writes the start and then the end. Before accepting each property write, the registry rechecks the member lease, task ownership, and date property. Home and Planner recheck persona page access after reading the duty ledger. Planner then reads the current task snapshot. The browser half renders the returned view and maps every failed call to a localized notice with a Retry button. A Space refusal is shown with that error's message.

The package keeps the Host and Client compiler faces apart. The wire types in `src/home/types.ts` have no value imports and are shared; `src/home/controller.ts` is Host-only. Package-level files (`src/index.ts`, `src/client/index.ts`, `package.json`, the tsconfig files) are shared by every page of the package; a page adds its own files under its own `src/<page>*` path and one registration call in each entry.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host entry: configuration and controller mounting |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: page registrations |
| [`src/home/controller.ts`](src/home/controller.ts) | Home controller and its configuration |
| [`src/home/types.ts`](src/home/types.ts) | Wire types and the `home/unauthenticated` error code |
| [`src/home/mount.ts`](src/home/mount.ts) | Dictionary, main panel, and sidebar registration |
| [`src/home/port.ts`](src/home/port.ts) | Typed view of the `home` Remote namespace |
| [`src/home/Home.tsx`](src/home/Home.tsx) | Page component |
| [`src/home/model.ts`](src/home/model.ts) | Pure formatting, budget fill, and failure messages |
| [`src/home/locales.ts`](src/home/locales.ts) | English and Chinese copy |
| [`src/inbox/controller.ts`](src/inbox/controller.ts) | Inbox controller: `list` and `decide` |
| [`src/inbox/types.ts`](src/inbox/types.ts) | Wire types and the Inbox error codes |
| [`src/inbox/mount.ts`](src/inbox/mount.ts) | Dictionary, main panel, and sidebar registration |
| [`src/inbox/port.ts`](src/inbox/port.ts) | Typed view of the `inbox` Remote namespace |
| [`src/inbox/Inbox.tsx`](src/inbox/Inbox.tsx) | Page component |
| [`src/inbox/sections.ts`](src/inbox/sections.ts) | Section placement and which decision a kind accepts |
| [`src/inbox/model.ts`](src/inbox/model.ts) | Failure messages and the avatar letter |
| [`src/inbox/locales.ts`](src/inbox/locales.ts) | English and Chinese copy |
| [`src/planner/controller.ts`](src/planner/controller.ts) | Planner controller: `getView` and `place` |
| [`src/planner/types.ts`](src/planner/types.ts) | Wire types and the Planner error codes |
| [`src/planner/schedule.ts`](src/planner/schedule.ts) | Instant parsing and local week arithmetic |
| [`src/planner/mount.ts`](src/planner/mount.ts) | Dictionary, main panel, and sidebar registration |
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

- **Recorded cost only** — the duty ledger has a cost field, but admission does not write it yet, so today's cost reads zero until a cost source exists. No daily token usage is recorded, so a token limit has no bar.
- **No live updates** — the page loads on open and on Refresh; it does not follow inbox or resident changes.
- **No rituals or meetings** — rituals arrive with a later phase, and no meeting source exists.
- **Scan limits** — a brief or waiting item older than the newest `inboxScanLimit` items is not found, and a resident with more than `ledgerReadLimit` ledger records today undercounts.
- **Host day** — "today" and the due window follow the Host clock and its time zone, not the browser's.
- **Home does not decide** — Home links to no decision view. Inbox settles an item by calling `humanInbox.decide`, which writes the audit row.
- **Later and replies.** Later is personal and stays set until restored or settled. Undo restores an item moved to Later. Only the original active human sender in the same Space receives a reply.
- **Inbox scan** — Inbox reads at most `home.inboxScanLimit` items, newest first. Older items are omitted.
- **Planner time zone and refresh** — the week starts on Monday in the browser’s time zone. Refresh reloads the task schedule and resident capacity.
- **Property ids** — the page does not create date properties. An empty id, a missing property, or a property that is not type `date` fails that drag. The duty concurrency limit is absent when the duty plugin is not mounted. No token usage is recorded, so a token limit has no bar. Rituals are not on this page.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
