---
description: "Show a member's tasks due today, decisions waiting for them, the latest brief, and every resident agent's heartbeat state and daily budget, read from live Host services through the Home controller."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-home-inbox

English | [中文](README.zh.md)

## Summary

This package adds the Home page: a Web main panel with a sidebar entry and a Host controller that serves it under the `home` Remote namespace. Home is one reading column for the signed-in Space member: overdue and soon due tasks and inbox items that wait for a decision share one list, the newest brief is prose, and resident agents are a compact list with a heartbeat state and a daily budget bar. The page only reads; deciding an inbox item is not part of Home.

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

Mount the Host half on a Host that loads [`resident`](../resident/README.md), [`duty`](../duty/README.md), [`human-inbox`](../human-inbox/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md); a missing service fails at load. Enable the package as a Web Client plugin to add the Home entry to the sidebar. The browser half waits for `remote.home`, so it stays idle on a Host without the controller.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-home-inbox'
  config:
    home:
      dueWindowHours: 24
```

Every call needs a Space member who signed in through `space-peer-auth`. The Host rejects any other caller with `home/unauthenticated`, and the page tells the member to sign in. `space-peer-auth` lists `home/getToday` on its exact unary allowlist, so the signed-in member's proof reaches this controller.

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

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host entry `apply` mounts one controller per page; the Home controller owns the `home` namespace and its single method `getToday`. The method reads the verified member from `ctx.verifiedSpaceMember`, provided by the Space peer adapter, and assembles the view from the Space registry snapshot filtered to that member, `ctx.humanInbox.list`, `ctx.residents`, the duty ledger, `ctx.duties.isPaused`, and the live Agent registry. It reads and changes no state. The browser half renders the returned view and maps every failed call to a localized notice with a Retry button.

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
- **Read only** — Home links to no decision or detail view; decisions are made through the human inbox.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
