---
description: "View shared objectives, target-specific key result progress, owners, and value history in Goals."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-goals-dashboards

English | [中文](README.zh.md)

## Summary

Goals shows the north star, an expandable objective tree, and key results with progress bars and history sparklines. Read current measurements without triggering binding refreshes or changing records. Owner avatars show identity initials with the full identity beside them. Access requires a verified member of the explicitly configured Space.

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

Mount the Host plugin beside `objectives` and `space-peer-auth`, and mount its `/client` entry in a Web composition with slots, locale, layout, renderer, and sidebar. The Host configuration requires `spaceId`: a nonempty Space identity without whitespace. There is no default because the objectives service has no per-record Space identity; the deployment must explicitly assign this Host's shared objective collection to one Space.

The page reads on opening and on Refresh. Numeric and currency targets show current and goal values, boolean targets show completion, and task rates show percentages. Objective progress is the Host's weighted mean of its own key results; child objectives do not contribute to their parent's progress. Missing sources retain the last value with a visible warning; no-data results display an explicit notice. Open a history disclosure to read every retained sample, including its local date, value, and measurement state.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The `goalsPage` Remote namespace is separate from `ctx.objectives`. Every read rechecks verified membership and the configured Space before accessing the north star or tree. Responses omit binding definitions, history actors, and north star authors. These shared objectives are visible to all verified members of the configured Space; the service has no record-level access policy. Failed queries show localized retry notices, and ordinary reload failures retain the previous tree. Authentication or Space denial withdraws the previous tree. Unmounting or replacing the port aborts the previous request and ignores its late result.

Sparklines plot persisted values against their sample times, break at missing-source or no-data samples, and render single samples as dots. History is value history per key result, not reconstructed historical objective progress. Native disclosures retain keyboard access and narrow layouts wrap identity and title text. The macOS inset adds frame clearance to the page's 28px top padding.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Objectives](../objectives/README.md) owns measurements, target arithmetic, history retention, and refresh policy.
- [Space peer authentication](../space-peer-auth/README.md) owns the exact unary proof allowlist and live member verification.
- [Experimental packages](../README.md) explains incubation status.

<a id="model-experience"></a>
## Model Experience

None, as this plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Objectives have no Space field or record-level permissions. Configure one Space for the Host's entire shared collection; do not mix private goals into it.
- The objectives API exposes owner identities but no owner names or avatar images. The page uses identity initials and labels instead of fetching unrelated resident or circle records.
- The page is read-only and refreshes only on opening or explicit reload. Resolver failures are not persisted by the objectives service and cannot be shown here beyond the recorded measurement state.
- Historical objective progress is unavailable; each key result displays its retained value history.
- Dashboards are a separate feature; this package registers only Goals.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Host and browser entries have separate compiler configurations. The controller adapts existing objective data and owns no persistence or refresh timer.

</details>
