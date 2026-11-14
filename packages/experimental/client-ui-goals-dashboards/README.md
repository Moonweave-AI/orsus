---
description: "Read dashboard pages and the metric, chart, staffing, signal, and agent-summary cards stored with them."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-goals-dashboards

English | [中文](README.zh.md)

## Summary

Dashboards read cards stored with an ordinary Space content page. Each read checks the caller's current access. A metric, chart, task, burndown, workload, workforce, signal, agent-summary, or embedded-page card omits anything the caller cannot see. The page can create an empty dashboard. Card edits and routine rewrites stay on the Host.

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

Mount the Host plugin beside Space, space-peer-auth, objectives, signals, workforce, and residents. Mount its `/client` entry in a Web composition with slots, locale, layout, renderer, and sidebar. There is no Space id in config: every page belongs to the caller's Space. `maxCards` defaults to 24, `maxTitleLength` to 80, `maxSummaryLength` to 4000, `maxSources` to 16, `taskSampleLimit` to 200, and `storySampleLimit` to 20. Raise a limit in cordis.yml when a deployment needs a larger document or sample.

The page lists dashboards the caller can read, opens the first one, and reloads on Refresh or when the selection changes. Create stores an empty card document. A failed reload keeps the previous page. Authentication or authorization failure withdraws it. Unmounting or replacing the port aborts the previous request.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The `dashboardPage` Remote namespace is separate from objectives, signals, and workforce. `list`, `get`, and `create` are the browser methods. `save` and `rewriteSummary` are Host methods for a later editor and for a routine duty. `rewriteSummary` stamps the authenticated member and the current time onto one agent-summary card. A caller who cannot read a page receives the same not-found result as a missing page. Tasks, embeds, and summary sources that the caller cannot read are omitted or marked denied without their titles. Objective, signal, and workforce failures become an unavailable card. An aborted read still rejects the whole request.

Cards live in the revision text of a content page whose media type is `application/vnd.cantilune.dashboard+json`. This package does not add a page kind. The saved database view kind `dashboard` is unchanged and still stores no config. The Host parser is a copy of the Space parser so this package does not take a runtime dependency on the ledger. A contract test compares them. Principals of kind `local-user`, `account`, or `agent` may call. `automation` may not. A routine that rewrites a summary must present a verified member peer.

The sidebar entry is `dashboards`, order 14. Goals and signals from the sibling work belong in this same plugin under their own files; this branch registers only dashboards. Native controls keep keyboard access. The card grid collapses to one column at 390px. The macOS inset adds frame clearance to the page's 28px top padding. Hover styles apply only when the device supports hover.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Space](../../workspace/space/README.md) stores the content page and its revision text.
- [Space peer authentication](../space-peer-auth/README.md) owns the exact unary proof allowlist.
- [Objectives](../objectives/README.md), [signals](../signals/README.md), and [workforce](../workforce/README.md) own the records a card summarizes.
- [Experimental packages](../README.md) explains incubation status.

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The browser page creates an empty dashboard and reads cards. It does not edit individual cards. `save` and `rewriteSummary` are Host methods.
- Burndown and workload use the tasks the caller can read now. They are not a historical series.
- Signal stories have no per-story access check. Reading the dashboard page is the check. Embeddings and proposal state are omitted.
- A task sample stops at `taskSampleLimit`, and a signal card stops at `storySampleLimit`. The card says the sample is capped.
- Workforce rows count only residents whose persona page is in the caller's Space and readable now.
- Card ids, titles, authors, and source ids share `maxTitleLength`. A deployment with longer ids raises that limit.
- Goals and signals merge into this plugin from sibling branches. This branch's entry mounts dashboards only.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Host and browser entries have separate compiler configurations. The controller reads Space through the injected registry and matches ledger errors by name. It does not import the ledger implementation. Do not add a `dashboard` page kind to the domain schema; old readers would reject the record. The flat saved-view kind `dashboard` stays a view with no config.

</details>
