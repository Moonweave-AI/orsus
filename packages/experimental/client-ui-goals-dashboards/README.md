---
description: "Read dashboard pages and see this week's signal stories with their relevance, routed residents, and proposal state."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-goals-dashboards

English | [中文](README.zh.md)

## Summary

Dashboards read cards stored with an ordinary Space content page, and each read checks the caller's current access. The Signal radar is a second Web main panel in the same plugin: a table of story, relevance with its components, the residents each story was routed to, and the state of the proposal addressed to the viewer. The Host serves them under `dashboardPage` and `signalsPage`.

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

Mount the Host plugin beside Space, space-peer-auth, objectives, signals, human-inbox, workforce, and residents. A missing service fails at load. Mount its `/client` entry in a Web composition with slots, locale, layout, renderer, and sidebar to add the Dashboards and Signal radar sidebar entries. Each browser page waits for its Remote namespace, `dashboardPage` or `signalsPage`, and stays idle until the Host controller is mounted.

### Dashboards

Dashboard pages need no Space id: every page belongs to the caller's Space. `maxCards` defaults to 24, `maxTitleLength` to 80, `maxSummaryLength` to 4000, `maxSources` to 16, `taskSampleLimit` to 200, and `storySampleLimit` to 20. Raise a limit in cordis.yml when a deployment needs a larger document or sample.

The page lists dashboards the caller can read, opens the first one, and reloads on Refresh or when the selection changes. Create stores an empty card document. A failed reload keeps the previous page. Authentication or authorization failure withdraws it. Unmounting or replacing the port aborts the previous request.

### Signal radar

The radar needs [`signals`](../signals/README.md), [`human-inbox`](../human-inbox/README.md), [`resident`](../resident/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md) on the Host.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-goals-dashboards'
  config:
    signals:
      spaceId: space-1
      windowDays: 7
      storyLimit: 100
```

Every call needs an active human member of the configured Space who signed in through `space-peer-auth`. `space-peer-auth` lists `signalsPage/listStories` on its exact unary allowlist. The page tells any other caller to sign in or that the Space cannot read the signals.

#### Configuration

Only `signals.spaceId` is required; the radar tunables live under `signals`.

| Field | Default | Meaning |
|---|---|---|
| `spaceId` | required | Space whose active human members may read this Host's stories. The signal store has no per-record Space identity, so the deployment binds the whole store to one Space. |
| `windowDays` | 7 | Days counted back from now by a story's last activity. |
| `storyLimit` | 100 | Most stories returned by one call. |
| `signalPreviewLimit` | 3 | Most signals listed under one story. |
| `inboxScanLimit` | 500 | Most inbox items scanned for proposals that cite stories. |

#### What the page shows

| Column | Content |
|---|---|
| Story | Title, signal count, latest activity, an unverified-source notice for `untrusted` stories, and a disclosure with the three relevance components, matched goal ids, sources, and the latest signals. |
| Relevance | A bar and percent for `cosine * credibility * novelty` as stored at the last scoring. |
| Routed to | Residents whose watch duties received the story. A resident the viewer cannot read is left out. |
| Proposal | Pending, accepted, declined, expired, or none, for the newest proposal inbox item addressed to the viewer whose basis trigger is `signal:<storyId>`. |

The minimum-relevance filter sends the floor to the Host. Stories derived from messages, or whose signals can no longer be read, are not shown; the page states how many were withheld.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The `dashboardPage` Remote namespace is separate from objectives, signals, and workforce. `list`, `get`, and `create` are the browser methods. `save` and `rewriteSummary` are Host methods for a later editor and for a routine duty. `rewriteSummary` stamps the authenticated member and the current time onto one agent-summary card. A caller who cannot read a page receives the same not-found result as a missing page. Tasks, embeds, and summary sources that the caller cannot read are omitted or marked denied without their titles. Objective, signal, and workforce failures become an unavailable card. An aborted read still rejects the whole request.

Cards live in the revision text of a content page whose media type is `application/vnd.cantilune.dashboard+json`. This package does not add a page kind. The saved database view kind `dashboard` is unchanged and still stores no config. The Host parser is a copy of the Space parser so this package does not take a runtime dependency on the ledger. A contract test compares them. Principals of kind `local-user`, `account`, or `agent` may call. `automation` may not. A routine that rewrites a summary must present a verified member peer.

The sidebar entry is `dashboards`, order 14. The radar's entry is `signals`, order 12. Native controls keep keyboard access. The card grid collapses to one column at 390px. The macOS inset adds frame clearance to the page's 28px top padding. Hover styles apply only when the device supports hover.

The Host entry `apply` mounts `SignalsController` on the `signalsPage` namespace. `listStories` verifies the member, reads `ctx.signals.stories()`, resolves each story's signals, and reads the viewer's proposal items from `ctx.humanInbox`. It changes no state and adds no storage. Story and signal titles come from feeds, webhooks, and external agents; the page renders them as text and never as links or markup.

Message-derived stories are withheld because a story title is a copy of its first signal and a message signal is readable only by residents whose charter grants its account or conversation. Persona-page permission decides which routed residents the viewer sees, so the radar does not reveal which residents exist.

The proposal link is a convention: a proposal item names its story as `signal:<storyId>` in `basis.trigger`. The re-plan proposal service that posts such items is a separate work package.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host entry: merged configuration and both controllers |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: both page registrations |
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

- [Space](../../workspace/space/README.md) stores the content page and its revision text.
- [Space peer authentication](../space-peer-auth/README.md) owns the exact unary proof allowlist and verified member identity.
- [Objectives](../objectives/README.md), [signals](../signals/README.md), and [workforce](../workforce/README.md) own the records a dashboard card summarizes; signals also owns stories, scoring, and routing.
- [Human inbox](../human-inbox/README.md) holds the proposal items.
- [Experimental packages](../README.md) explains incubation status.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The browser page creates an empty dashboard and reads cards. It does not edit individual cards. `save` and `rewriteSummary` are Host methods.
- Burndown and workload use the tasks the caller can read now. They are not a historical series.
- Signal cards use the radar’s configured-Space and active-human checks, withhold message-derived or missing-signal stories, and omit residents whose persona pages the viewer cannot read. Embeddings and proposal state are omitted.
- A task sample stops at `taskSampleLimit`, and a signal card stops at `storySampleLimit`. The card says the sample is capped.
- Workforce rows count only residents whose persona page is in the caller's Space and readable now.
- Card ids, titles, authors, and source ids share `maxTitleLength`. A deployment with longer ids raises that limit.

Signal radar:

- **Read only** — the page loads on open, on Refresh, and when the filter changes; it does not follow new stories.
- **One Space** — the store has no record-level Space, so one Space owns every story of the Host.
- **No message stories** — stories with message-derived signals are counted but never shown.
- **Proposal link** — proposal state appears only for inbox items that carry the `signal:<storyId>` trigger.
- **Host window** — the window follows the Host clock.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Host and browser entries have separate compiler configurations. The controller reads Space through the injected registry and matches ledger errors by name. It does not import the ledger implementation. Do not add a `dashboard` page kind to the domain schema; old readers would reject the record. The flat saved-view kind `dashboard` stays a view with no config. This package shares its directory with the pages of the same capability, each in its own `src/<page>` folder.

</details>
