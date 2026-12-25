---
description: "Use and debug the experimental Web Agent Teams panel and the Agent cluster page."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-agent-team

English | [中文](README.zh.md)

## Summary

This package adds an Agent Teams panel to the Web conversation and the Agent cluster page. The command palette entry "Agent Team" opens the panel, as does the header button "Agent cluster" once the team has teammates or tasks. The panel reads the Lead Session's `agentTeam` projection from the shared Session store, where Host projection frames keep it current without a refresh control, and keeps child-history navigation on the addressed-subagent path. Choose it through the experimental Agent Teams bundle. It does not extend the stable API Proxy, store Team state, or register model-facing input.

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

Enable this package through [`@moonweaveai/orsus-experimental-agent-team-profile`](../agent-team-profile/README.md), which supplies the Team service, tools, and Web UI together. The Web Client loader mounts the `/client` export; the root Host export is inert, and the package has no user configuration fields.

### Inspect and navigate the roster

The panel shows one chat's team: requests that wait for an answer with their buttons, each member and what it does now, the team's tasks, and a button that opens the Agent cluster page for this chat. Task and roster updates appear while the panel stays open. The workspace records behind the requests are read only while the panel or the page is open. The panel shows a loading notice while the conversation or Session list is loading, and an unavailable notice when no Team value is present afterward.

The panel and the page use the workspace team display key to show the provisioning name of a Space's default team in the interface language.

The composer's Swarm chip is absent for a member whose Space role is guest, who cannot send.

Member rows show the durable name, the state, the present step or role, and the model from the shared `modelSelection` projection when available. The current conversation carries a Current chat tag and cannot be selected, and neither can a provisioning or failed member. Selecting the Lead from a teammate conversation opens the Lead Session directly. Selecting an active teammate opens its ordinary continuable child address. The Host validates the parent, child, and mode when history opens; later human prompts use the same addressed-subagent conversation.

### Watch the agent cluster

The Agent cluster page (`#/cluster`) shows what every agent is doing and lets a member act on it. Live draws one lane per agent with the recorded steps of its present work, `#/cluster/map` draws one mission as a map of its steps, and `#/cluster/queue` lists the waiting tasks of each agent. A mission is a team wave with tasks, else a project, else a task or run.

A member can answer a request, send the working Session a message, pause or resume an agent, stop its work, start a mission, add a step, and reorder a queue. A request with several questions, or one its Session still holds, opens in the Inbox or the Session instead. Tell and Stop reach the Session of the work that runs now. The detail panel also opens an agent's org profile, adds a team member without an org record to the org, and opens the project behind a mission. A failed action is shown on the page. The detail panel stays with the agent whose message or answer field is in use, and unsent texts are kept per agent while the page is open. A plan change on the map keeps one draft per mission, and a chosen recipient outside that mission is reported instead of being replaced by another agent. Without a mission on the map, the text goes to the chosen agent as a message. A field whose text is on the way stays locked, also when it is left and shown again. The team menu narrows the page to a team, and Details shows what ran, what was handed over, who may change what, and the tools and copies.

### Inspect the task board

From two tasks on, the panel draws the team's tasks as the same map as the Agent cluster page, with dependencies, folding, pan, and zoom. A single task is one line with its status, and a team without tasks says so.

Overlap warnings of declared write scopes are listed below the tasks. Team agents create and update tasks through their tools; the panel provides no task editing controls. When the projection reports a rejected persisted Team record, the panel shows that failure above the last valid members and tasks.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Client export registers its locale dictionaries, the header button and panel, the composer controls, the Agent cluster page, and its sidebar entry through Cordis effects, and mounts the resident profile Remote namespace. Disposing the plugin fiber removes them.

The panel renders outside the conversation container, fixed to the right side of the viewport. The palette entry opens it and moves focus into it. Outside clicks and Escape dismiss it and return focus to the control that opened it, and switching conversations closes it. Members and tasks come from the `useSessions`, `useSessionStatus`, and `useSession` seats: the Lead identity comes from the current Session's subagent address and the Team view from `projectionsBySession[lead].values.agentTeam`. Requests and their answers go through the Agent cluster page's store and actions.

| File | Role |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | Locale, navigation, and slot registrations |
| [`src/client/TeamPanel.tsx`](src/client/TeamPanel.tsx) | The chat's team panel: requests, members, map, and panel interaction state |
| [`src/client/SwarmPage.tsx`](src/client/SwarmPage.tsx) | The Agent cluster page |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese copy |
| [`src/index.ts`](src/index.ts) | Inert Host entry |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Agent Teams bundle](../agent-team-profile/README.md) — the published opt-in bundle that mounts this Client plugin.
- [Agent Teams service](../agent-team/README.md) — authoritative roster, task, and projection behavior.
- [Conversation UI](../../client/ui-conversation/README.md) — the stable header slot and addressed-subagent navigation surface.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser projection registers no model-facing input.

#### KV Cache effect

No direct effect; the Team tools and ordinary conversation submission own any later model-visible use.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No mailbox timeline** — the projection view carries roster and tasks only; peer messages are not shown.
- **Late plugin activation** — after enabling Agent Teams in an already-open conversation, reload the page to receive its Team projection.
- **Model availability** — a model appears only when the shared store has a durable selection or request for that member. Missing cold-cache values stay absent until normal Session loading or a live update supplies them.
- **Ordinary child continuation** — a human message sent after navigation uses the stable addressed-subagent prompt path, not the Team peer mailbox.
- **No lifecycle or workspace controls** — the panel cannot spawn, rename, delete, or interrupt teammates, and write scopes remain advisory metadata.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
