---
description: "See this week's signal stories with relevance components, the residents they reached, and the state of the proposal that cites them."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-goals-dashboards

English | [中文](README.zh.md)

## Summary

This package adds the Signal radar page: a Web main panel with a sidebar entry and a Host controller under `signalsPage`. The page lists the signal stories of the current window as a table of story, relevance with its components, the residents each story was routed to, and the state of the proposal addressed to the viewer.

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

Mount the Host half on a Host that loads [`signals`](../signals/README.md), [`human-inbox`](../human-inbox/README.md), [`resident`](../resident/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md); a missing service fails at load. Enable the package as a Web Client plugin to add the Signal radar entry to the sidebar. The browser half waits for `remote.signalsPage`, so the page stays idle until the controller is mounted.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-goals-dashboards'
  config:
    signals:
      spaceId: space-1
      windowDays: 7
      storyLimit: 100
```

Every call needs an active human member of the configured Space who signed in through `space-peer-auth`. `space-peer-auth` lists `signalsPage/listStories` on its exact unary allowlist. The page tells any other caller to sign in or that the Space cannot read the signals.

### Configuration

Only `spaceId` is required; it lives under `signals`.

| Field | Default | Meaning |
|---|---|---|
| `spaceId` | required | Space whose active human members may read this Host's stories. The signal store has no per-record Space identity, so the deployment binds the whole store to one Space. |
| `windowDays` | 7 | Days counted back from now by a story's last activity. |
| `storyLimit` | 100 | Most stories returned by one call. |
| `signalPreviewLimit` | 3 | Most signals listed under one story. |
| `inboxScanLimit` | 500 | Most inbox items scanned for proposals that cite stories. |

### What the page shows

| Column | Content |
|---|---|
| Story | Title, signal count, latest activity, an unverified-source notice for `untrusted` stories, and a disclosure with the three relevance components, matched goal ids, sources, and the latest signals. |
| Relevance | A bar and percent for `cosine * credibility * novelty` as stored at the last scoring. |
| Routed to | Residents whose watch duties received the story. A resident the viewer cannot read is left out. |
| Proposal | Pending, accepted, declined, expired, or none, for the newest proposal inbox item addressed to the viewer whose basis trigger is `signal:<storyId>`. |

The minimum-relevance filter sends the floor to the Host. Stories derived from messages, or whose signals can no longer be read, are not shown; the page states how many were withheld.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host entry `apply` mounts `SignalsController` on the `signalsPage` namespace. `listStories` verifies the member, reads `ctx.signals.stories()`, resolves each story's signals, and reads the viewer's proposal items from `ctx.humanInbox`. It changes no state and adds no storage. Story and signal titles come from feeds, webhooks, and external agents; the page renders them as text and never as links or markup.

Message-derived stories are withheld because a story title is a copy of its first signal and a message signal is readable only by residents whose charter grants its account or conversation. Persona-page permission decides which routed residents the viewer sees, so the radar does not reveal which residents exist.

The proposal link is a convention: a proposal item names its story as `signal:<storyId>` in `basis.trigger`. The re-plan proposal service that posts such items is a separate work package.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host entry: configuration and controller mounting |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: page registration |
| [`src/signals/controller.ts`](src/signals/controller.ts) | Signal radar controller and its configuration |
| [`src/signals/types.ts`](src/signals/types.ts) | Wire types and the `signalsPage` error codes |
| [`src/signals/mount.ts`](src/signals/mount.ts) | Dictionary, main panel, and sidebar registration |
| [`src/signals/port.ts`](src/signals/port.ts) | Typed view of the `signalsPage` Remote namespace |
| [`src/signals/Signals.tsx`](src/signals/Signals.tsx) | Page component |
| [`src/signals/model.ts`](src/signals/model.ts) | Failure keys, filter choices, and number formatting |
| [`src/signals/locales.ts`](src/signals/locales.ts) | English and Chinese copy |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Signals](../signals/README.md) — stories, scoring, and routing.
- [Human inbox](../human-inbox/README.md) — the proposal items.
- [Space peer authentication](../space-peer-auth/README.md) — verified member identity and the unary allowlist.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Read only** — the page loads on open, on Refresh, and when the filter changes; it does not follow new stories.
- **One Space** — the store has no record-level Space, so one Space owns every story of the Host.
- **No message stories** — stories with message-derived signals are counted but never shown.
- **Proposal link** — proposal state appears only for inbox items that carry the `signal:<storyId>` trigger.
- **Host window** — the window follows the Host clock.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Host and browser faces have separate compiler configurations. This package shares its directory with other pages of the same capability, each in its own `src/<page>` folder.

</details>
