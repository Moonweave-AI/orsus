---
description: "Show a resident agent's charter, duties, autonomy matrix with caps, threads, and current memory facts, and send fact corrections and charter drafts through the resident profile controller."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-resident

English | [中文](README.zh.md)

## Summary

This package declares the slot `resident.profile` and occupies it with the profile and memory page of one resident agent. The page shows the applied charter, the standing duties, the autonomy matrix next to the cap of each action category, the current threads, and the paged current memory facts. A member with write access marks a flawed fact wrong or submits a charter draft; both go through the Host controller `residentProfile`, and the Host supplies the acting member and the time.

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

Enable the package as a Web Client plugin on a Host that mounts [`resident-profile-controller`](../resident-profile-controller/README.md); the Host export is inert and the package has no configuration fields. The Client entry mounts the controller's generated `residentProfile` Remote contribution, then waits for the `remote.residentProfile` service, so the slot stays unoccupied on a Host without the controller.

### Show a profile

A page that knows a member is a resident renders `resident.profile` with the owner props `{ residentId }`. Without an occupant the slot renders nothing.

| Part | Behavior |
|---|---|
| Header | Rounded-square avatar (agents are rounded squares, people are circles), name, lifecycle state, and the applied charter revision. |
| Charter | Role, purpose, and accountabilities of the applied revision. |
| Standing duties | Each duty with its kind, output, daily limit, and autonomy level. |
| Autonomy matrix | A horizontally scrollable table with one row per action category with the level the charter grants and the cap for that category. A row at its cap is marked. The caps (external send, merge and deploy, and spend L2; workforce L1) are policy constants, not settings. |
| Current threads | Topic key, kind, state, and last activity of each thread. |
| Current facts | Facts in recall order, 20 per page, with validity start, trust, and entities. Load more continues after the last loaded fact. A failed page shows its error with a Retry button that repeats the same request, on the first page too. |

When the host page supplies session navigation, the Message button opens the resident’s existing main session. The profile header is followed by last thread activity, daily budget limits, highest autonomy and open-thread count. Filter loaded memory facts by their text or entities. Each fact shows the source session and event number.

### Mark a fact wrong

Mark as wrong opens a form that needs a reason of 1 to 500 characters. Confirming calls `correctFact`. The Host sets the invalidation time to its current time and records the member as the actor, so the fact stops being current at once: the page removes it, and a fresh read no longer lists it. Focus moves to the reason field when the form opens, and to the next fact (or the notice, for the last one) after a confirmation; Escape or Cancel returns focus to the fact's button. A fact that is already inactive is removed with a notice. A member without write access sees the refusal in place and the fact stays.

### Submit a charter draft

Choose Edit charter to open the draft form. The editable fields are purpose, accountabilities, autonomy per category, and daily cost and token limits. Each category offers only levels up to its cap. Submit sends only the changed fields with the applied revision as the base revision. The controller stores the draft; the applied charter stays in effect and the page says "Draft saved" with the draft id and "awaiting approval". Submit stays disabled until a charter field changes again, so the same edit is not stored twice. Routing drafts to the human inbox arrives in a later phase. A draft against an outdated base revision is refused with the current revision.


### Accessibility and responsive behavior

Sections are labelled regions, the autonomy matrix is a focusable scroll group, and the resident name keeps its full text as a `title` when truncated. Buttons and fields show a `:focus-visible` ring. Below 520px the profile uses a 12px gutter and stacks failure and action rows. Real-browser verification is not recorded; jsdom tests cover roles, labels, and CSS rules.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Client export registers its dictionary and one occupant of `resident.profile` through Cordis effects. The occupant receives the `residentProfile` Remote namespace as `port` and the page reads and writes only through it. Every Remote call resolves to a result; failures map to localized messages by controller error code. Reads are cancelled when the page unmounts or shows another resident; a correction or draft already sent is not cancelled. The page never draws the previous resident's profile under a new resident id.

The action categories and caps copy `ACTION_CLASSES` and `AUTONOMY_CAPS` from [`resident`](../resident/README.md), because a value import from another plugin cannot enter the browser bundle. A test fails when either copy drifts.

| File | Role |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | Dictionary and slot registration |
| [`src/client/slots.ts`](src/client/slots.ts) | `resident.profile` slot declaration |
| [`src/client/port.ts`](src/client/port.ts) | Typed view of the `residentProfile` Remote namespace |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese copy |
| [`src/profile/ResidentProfile.tsx`](src/profile/ResidentProfile.tsx) | Profile loading, charter, duties, autonomy matrix, and threads |
| [`src/profile/Facts.tsx`](src/profile/Facts.tsx) | Paged current facts and fact corrections |
| [`src/profile/CharterDraft.tsx`](src/profile/CharterDraft.tsx) | Charter draft form |
| [`src/profile/model.ts`](src/profile/model.ts) | Pure caps, draft patch, reason check, and failure messages |
| [`src/index.ts`](src/index.ts) | Inert Host entry |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Resident profile controller](../resident-profile-controller/README.md) — the Host endpoints, authorization, and error codes.
- [Resident](../resident/README.md) — charters, autonomy caps, and threads.
- [Memory](../memory/README.md) — valid-time facts and corrections.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No page mounts the slot yet** — a Space page that knows which members are residents must render `resident.profile`; until then the plugin has no visible surface.
- **Remote namespace** — `remote.residentProfile` is served by the controller package's generated `./remote` contribution. The Client entry mounts it before registering the slot occupant; the typed view in `src/client/port.ts` is declared here by hand.
- **Drafts stay inert** — the draft is stored without approval routing until the human inbox exists, and the page shows no list of pending drafts.
- **Draft fields** — the form edits purpose, accountabilities, autonomy levels and daily budget limits.
- **Corrections only invalidate** — the page marks a fact wrong but does not write a replacement fact.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
