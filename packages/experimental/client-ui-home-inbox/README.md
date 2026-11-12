---
description: "Show a member's Home column and Inbox. Home reads tasks, the latest brief, and resident status. Inbox lists items in four sections and settles them through the human inbox, which writes the audit log."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-home-inbox

English | [中文](README.zh.md)

## Summary

This package adds the Home and Inbox pages. Each is a Web main panel with a sidebar entry and a Host controller. Home is served under the `home` Remote namespace. It is one reading column for the signed-in Space member: overdue and soon due tasks and inbox items that wait for a decision share one list, the newest brief is prose, and resident agents are a compact list with a heartbeat state and a daily budget bar. Home only reads. Inbox is served under the `inbox` namespace and is the page that settles an item.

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

Mount the Host half on a Host that loads [`resident`](../resident/README.md), [`duty`](../duty/README.md), [`human-inbox`](../human-inbox/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md); a missing service fails at load. Enable the package as a Web Client plugin to add the Home and Inbox entries to the sidebar. The browser half waits for `remote.home` and `remote.inbox`, so a page stays idle until its controller is mounted.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-home-inbox'
  config:
    home:
      dueWindowHours: 24
```

Every call needs a Space member who signed in through `space-peer-auth`. The Host rejects any other caller, and the page tells the member to sign in. `space-peer-auth` lists `home/getToday` on its exact unary allowlist, so the signed-in member's proof reaches the Home controller. Inbox calls `inbox/list` and `inbox/decide`. Those routes are not on the allowlist. Until they are added beside `home/getToday`, a signed-in member's proof does not reach the Inbox controller.

### Configuration

All fields are optional and live under `home`.

| Field | Default | Meaning |
|---|---|---|
| `dueWindowHours` | 24 | Tasks due within this many hours, and overdue tasks, count as due. |
| `dueTaskLimit` | 20 | Most due tasks listed. |
| `awaitingLimit` | 10 | Most waiting items listed; the total still counts all of them. |
| `inboxScanLimit` | 500 | Most inbox items read per scan, newest first. Older items are not considered. |
| `ledgerReadLimit` | 1000 | Most duty ledger records read per resident for today's counts and cost. |
| `budgetNearPercent` | 90 | Percent of the daily cost limit at which a resident shows the near-budget warning. |

### What Home shows

The page sits in the Space shell and does not add a second application header. Its title is the calendar day. Due tasks come first in the same list as items waiting for a decision; each row has a quiet kind and a time, and an overdue time uses the error color. The brief is one block of prose, with a dot while it is still open. Residents are one list of name, role, heartbeat, and a budget bar.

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

Inbox is one reading column in the same measure as Home, not a card grid. The four sections are Important (重要), Other (其他), Later (稍后), and Cleared (已清除). Each scanned item is placed once. Important is an open item whose kind is approval, draft, requisition, or proposal, unless its stored section is `later`. Other is every remaining open item. Later is an open item whose stored section is exactly `later`. Cleared is every item whose state is not `open`, including approved, rejected, done, and expired. The human inbox stores `section` as a free string and has no method that changes it, and it has no snooze method, so the page does not offer a control that would write Later.

A row shows a checkbox, an avatar, the title, the body clamped to two lines, and the time. The focused item opens under the list in the same column: the body, a basis panel for the trigger, triage, facts, and diff when they were recorded, and the actions that kind accepts. An open approval, draft, requisition, or proposal offers Approve and Reject. Any other open kind offers Done. A cleared item offers no action. `j` and `k` move the focus, `a` approves, `r` rejects, and `e` marks done. Each key acts on the focused item, and only when that item accepts the decision. Checked rows enable Approve selected, Reject selected, and Done selected for the checked rows that accept that decision. The batch buttons do not send the note. A note typed on the focused item is passed to `decide` and stored on that item's audit row.

`list` reads at most `home.inboxScanLimit` items, newest first, and the page says when older items were left out. `decide` calls `ctx.humanInbox.decide` once per id. That service writes the audit row in the same transaction as the new state. This page does not keep a second audit store. A refusal stays on that id and the batch continues. An empty, duplicate, or unknown decision is rejected before the inbox is called.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host entry `apply` mounts one controller per page. The Home controller owns the `home` namespace and `getToday`. The Inbox controller owns the `inbox` namespace and `list` and `decide`. Both read the verified member from `ctx.verifiedSpaceMember`, provided by the Space peer adapter. `getToday` assembles the view from the Space registry snapshot filtered to that member, `ctx.humanInbox.list`, `ctx.residents`, the duty ledger, `ctx.duties.isPaused`, and the live Agent registry, and it changes no state. `decide` calls `ctx.humanInbox.decide` for each id; that service appends the audit row. The browser half renders the returned view and maps every failed call to a localized notice with a Retry button.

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
- **Inbox allowlist** — `inbox/list` and `inbox/decide` are not on the Space peer unary allowlist. Until they are added beside `home/getToday`, a signed-in member's proof does not reach the Inbox controller, the page asks the member to sign in, and no decision is written.
- **No move to Later** — the inbox stores `section` as a free string and has no method that changes it, and it has no snooze method. Later only lists open items already stored with section `later`.
- **Inbox scan** — Inbox reads at most `home.inboxScanLimit` items, newest first. Older items are omitted.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
