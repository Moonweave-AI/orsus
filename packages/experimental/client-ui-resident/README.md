---
description: "Show a resident agent's charter, duties, autonomy matrix with caps, threads, and current memory facts, and send fact corrections and charter drafts through the resident profile controller."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-resident

English | [中文](README.zh.md)

## Summary

This package renders one resident agent's profile and memory in the Org chart and in Members & Agents. The page shows the applied charter, the standing duties, the autonomy matrix next to the cap of each action category, the current threads, and the paged current memory facts. A member with write access can mark a flawed fact wrong or submit a charter draft through the Host controller `residentProfile`. The Host supplies the acting member and the time.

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

The Org chart owns `resident.profile`, and Members & Agents owns `resident.profile.directory`. Both slots take a resident id. The page that opens the profile can also supply its circle label and a return action.

| Part | Behavior |
|---|---|
| Overview | Agent avatar, lifecycle state, model, role, budget use, and recent authorized task executions when the Host provides them. |
| Charter | Role, purpose, and accountabilities of the applied revision. |
| Agent config | Model, system prompt, skills, MCP servers, and plugins. |
| Standing duties | Each duty with its kind, output, daily limit, and autonomy level. |
| Autonomy matrix | A horizontally scrollable table with one row per action category with the level the charter grants and the cap for that category. A row at its cap is marked. The caps (external send, merge and deploy, and spend L2; workforce L1) are policy constants, not settings. |
| Current threads | Topic key, kind, state, and last activity of each thread. |
| Current facts | Facts in recall order, 20 per page, with validity start, trust, and entities. Load more continues after the last loaded fact. A failed page shows its error with a Retry button that repeats the same request, on the first page too. |

When the host page supplies session navigation, the Message button opens the resident’s main Session. The Host opens it on first contact when the caller can edit the persona page. When the Host mounts Duty, the Space owner can pause or resume duty admission for an unarchived resident from the profile actions menu or the Runtime and permissions section. The profile shows applied charter, agent config, duties, autonomy, memory, and threads in separate tabs. Agent config shows the active charter override and the current Host default from the model catalog. Runtime shows the applied Agent preset, duty admission, quiet hours and per-action permissions. From resident actions, show a visible role assignment in the chart or open a native offboarding draft for an eligible resident. If a saved probation pass is still awaiting runtime activation, the profile shows the pending state and authorized owners can retry the same evaluation. Use Edit runtime preset to stage a compatible registered preset. Filter loaded memory facts by their text or entities. Each fact shows the source Session and event number.

### Mark a fact wrong

Mark as wrong opens a form that needs a reason of 1 to 500 characters. Confirming calls `correctFact`. The Host sets the invalidation time to its current time and records the member as the actor, so the fact stops being current at once: the page removes it, and a fresh read no longer lists it. Focus moves to the reason field when the form opens, and to the next fact (or the notice, for the last one) after a confirmation; Escape or Cancel returns focus to the fact's button. A fact that is already inactive is removed with a notice. A member without write access sees the refusal in place and the fact stays.

### Submit a charter draft

Choose Edit charter to open the side sheet. Edit purpose, accountabilities, autonomy levels, daily budget, and Agent capability configuration. The capability editor reads models, skills, MCP servers, and plugins from the Host and preserves line breaks in the system prompt. Submit stages the changed fields against the current charter revision. The editor compares the changed fields in the saved proposal with the active revision. Draft with DSH opens a native Conversation with the same draft and approval controls. The profile can recover a pending proposal after restarting the Client. With Human Inbox available, an authorized editor can approve and apply the saved proposal. The Host refuses a stale revision and reports the current revision.


### Accessibility and responsive behavior

The profile tabs support arrow-key navigation. Sections are labelled regions, and the autonomy matrix is a focusable scroll group. On narrow screens the tab strip scrolls and the summary reflows into two columns.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Client export registers its dictionary and one profile occupant per slot through Cordis effects. The occupant reads and writes resident data through the `residentProfile` Remote namespace. The charter editor reads the Host model catalog and the selected preset's plugin inventory separately, so a catalog failure leaves other available choices visible and offers a retry. Reads are cancelled when the page unmounts or shows another resident. A submitted correction or draft runs to completion.

The action categories and caps copy `ACTION_CLASSES` and `AUTONOMY_CAPS` from [`resident`](../resident/README.md), because a value import from another plugin cannot enter the browser bundle. A test fails when either copy drifts.

| File | Role |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | Dictionary and slot registration |
| [`src/client/slots.ts`](src/client/slots.ts) | Profile slot declarations |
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

- **Remote namespace** — `remote.residentProfile` is served by the controller package's generated `./remote` contribution. The Client entry mounts it before registering the slot occupant; the typed view in `src/client/port.ts` is declared here by hand.
- **Draft review** — closing the editor after saving reloads the proposal linked to Human Inbox. Reopen the editor to review and apply that proposal.
- **Draft fields** — use the editor to change the Agent capability configuration, charter purpose, accountabilities, autonomy levels, and daily budget limits.
- **Corrections only invalidate** — the page marks a fact wrong but does not write a replacement fact.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
