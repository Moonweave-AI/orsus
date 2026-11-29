---
description: "Create and configure agents in the browser: model, system prompt, and plugin permissions, with role bindings, work sessions, archive, and restore, and a Cordis service that opens these drawers from other pages."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-resident

English | [中文](README.zh.md)

## Summary

This package renders one agent's profile and the three-step dialog that creates an agent. An agent is configured by exactly three things: a model, a system prompt, and plugin permissions. The organization owner creates, configures, pauses, archives, and restores agents through the Host controller `residentProfile`; other members see a read-only profile. Other pages open these views through the `uiResidentAgents` service.

## Table of Contents

- [Use this package](#use-this-package)
- [Reuse from another page](#reuse-from-another-page)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Enable the package as a Web Client plugin on a Host that mounts [`resident-profile-controller`](../resident-profile-controller/README.md); the Host export is inert and the package has no configuration fields. The Client entry mounts the controller's generated `residentProfile` Remote contribution, then waits for the `remote.residentProfile` service, so nothing is registered on a Host without the controller.

### Profile

The header has the agent's name and roles, Pause or Resume when the Host allows it, Open work session, and a menu with Show in organization chart (when the owning page supplies it) and Archive. Archive asks for confirmation and states what it revokes. A single column shows the avatar with a state ring, the status, and the model, followed by two tabs. Models carry the names of the Host model catalog. Plugins carry the package display titles the plugin pages show; a module without a title is shown without its package scope and `dsh-` prefix, an MCP server by its name, and a tool without a plugin by its tool name.

| Tab | Content |
|---|---|
| Prompt & plugin permissions | The stored model, prompt, and plugin permissions as text, and a Configure button that opens the settings dialog with two tabs, Model and prompt and Plugin permissions. Model from the Host model catalog, system prompt with an optional local template while the prompt is blank, and one row per plugin. A selected plugin takes Read, Ask before writing, or Write, limited to what the Host offers. A stored permission the Host no longer offers can be lowered or removed. Unavailable catalog entries show their reason and cannot be granted. |
| Roles & work sessions | Held roles with Unbind, assignment of a vacant role when the organization chart Remote is mounted, and the agent's threads. An agent can hold no role or several. |

An agent whose creation, archive, or restore did not finish shows that state. The owner finishes an archive or restore by repeating it. A member without management rights (`canManage` false) sees the configuration as text, with no editing or lifecycle controls.

### Edit and save

The Save button sits in the footer of the configure dialog and the permission presets Careful, Balanced, and Hands-off cap every selected plugin at Read, Ask, or Write. Save sends only the changed parts with the revision the editor read; the permission map is sent whole. An agent stored without a configuration saves model, prompt, and permissions together. Unsaved edits survive tab changes, closing the drawer, navigation, and failed saves for as long as the page is loaded. On a revision conflict the draft stays: Keep my draft rereads the agent and moves unedited parts to the new revision, and Discard my draft and load latest drops it.

### Create an agent

The form takes a name, an optional vacant role, and the three configuration parts; the Host default model is preselected and no plugin is. While Create is disabled, the form says whether a name or a model is missing. When the catalog offers no model, the editor says so, offers Reload models, and, when the settings shell is mounted, Open model settings; the form keeps its fields while the settings page is open. After an outcome that may have stored part of the agent, the fields lock and Retry repeats the same request id and fields, which resumes the creation. A refusal that stored nothing unlocks the form. Start over abandons the pending request and may leave an agent with an incomplete creation, which can be archived from its profile.

Every error code of the controller has a localized message that names the next action. A call without an answer is reported as an unknown outcome and the page rereads the agent.

-----

<a id="reuse-from-another-page"></a>
## Reuse from another page

When the frame provides `sidePeek`, `layout`, `breadcrumbs`, and `uiSpaceMemberAccess`, the package provides the `uiResidentAgents` service. A consumer injects it and imports only the `ResidentAgents` type from `./client`.

| Method | Behavior |
|---|---|
| `open(residentId)` | Shows the profile in the side peek. Returns false when the right side or an unsaved sheet refuses. |
| `create({ roleId? })` | Opens the creation dialog over the current page, preselecting a vacant role, and returns true. Step 1 takes the name and an optional vacant role (its team comes with it), step 2 the model and system prompt, step 3 the plugin permissions. An unfinished creation keeps its own fields. |
| `subscribe(listener)` | Calls the listener after agent creation, configuration, pause, archive, restore, or role changes made through these views, including calls with an unknown outcome. Returns the disposer. |

A consumer waits for the service with `ctx.inject(['uiResidentAgents'], …)` and registers the disposer that `subscribe` returns through `ctx.effect`, so unloading the consumer removes its listener.

The package registers the side-peek kind `resident`, its `shell.peek` body, the creation dialog in `shell.overlay`, and the `resident-agent` main panel that the peek's expand command opens. These views show a sign-in message without Space access and remount when access changes. The `resident.profile` and `resident.profile.directory` slots render the same profile inside a page that owns its own access gate; both take `residentId`, and optionally `goBack`, `openSession`, `showInOrganization`, and `extraActions`. Their other owner props are ignored, and `resident.charter.creator` has no occupant.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

One draft owner per plugin registration holds unsaved edits and the pending creation, so views can unmount without losing them. A newer read rebases a draft per part: unedited parts take the stored value. Reads are cancelled when a view unmounts or Space access ends; a failed reread keeps the shown value unless the Host refuses access or no longer finds the agent. Role calls go to the `orgChart` Remote, declared structurally in [`port.ts`](src/client/port.ts). The model list comes from the Session Remote's model catalog.

| File | Role |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | Dictionary, slot occupants, and shared services |
| [`src/client/surfaces.tsx`](src/client/surfaces.tsx) | Side peek, full page, creation dialog host, headings, and the service |
| [`src/client/seam.ts`](src/client/seam.ts) | `uiResidentAgents` service type |
| [`src/agent/drafts.ts`](src/agent/drafts.ts) | Unsaved edits and the resumable creation |
| [`src/agent/values.ts`](src/agent/values.ts) | Rebase, changed-field, and permission-choice rules |
| [`src/agent/AgentConfigEditor.tsx`](src/agent/AgentConfigEditor.tsx) | Configuration editor and read-only summary |
| [`src/agent/names.ts`](src/agent/names.ts) | Model and plugin display names |
| [`src/agent/AgentCreateDialog.tsx`](src/agent/AgentCreateDialog.tsx) | Three-step creation dialog |
| [`src/profile/ResidentProfile.tsx`](src/profile/ResidentProfile.tsx) | Profile, lifecycle actions, and tabs |
| [`src/profile/RolesAndSessions.tsx`](src/profile/RolesAndSessions.tsx) | Role bindings and work sessions |
| [`src/profile/model.ts`](src/profile/model.ts) | Failure messages |
| [`src/index.ts`](src/index.ts) | Inert Host entry |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Resident profile controller](../resident-profile-controller/README.md) — the Host endpoints, authorization, and error codes.
- [Resident](../resident/README.md) — agent records and threads.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input. The system prompt saved here reaches the agent through the Host controller.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Page reload** — unsaved edits and a pending creation request are held in memory. After a reload, an incomplete creation can only be archived from its profile.
- **Role assignment** — assigning ends the role's open assignment. The form offers vacant roles and rereads the chart before writing, so a concurrent assignment between those two calls is still replaced.
- **Direct messages** — the profile has no Message action, and the form has no create-and-message action, because no seam opens a specific direct channel.
- **Memory** — the profile shows no memory facts. The controller's `listFacts` and `correctFact` have no browser caller.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
