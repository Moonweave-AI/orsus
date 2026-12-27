---
description: "Host controller for agent management, the member roster, resident profiles, and memory corrections, authorized by Space peer bindings."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-resident-profile-controller

English | [中文](README.zh.md)

## Summary

Host controller exposing remote RPC endpoints under the `residentProfile` namespace. It authenticates human callers through Space member peer bindings, verifies persona page grants, returns resident profiles and current facts, and enables human-attributed fact corrections. The organization owner also creates, configures, archives, and restores agents through it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount it in a Host profile that includes Space registry, resident runtime, memory store, and Space peer authentication.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-resident-profile-controller'
```

Call the endpoints through Typert Remote RPC using a client connection bound to an active Space member peer.

### Manage agents

| Method | Request | Result |
| --- | --- | --- |
| `pluginCatalog` | none | `presetId`, grantable `plugins` with the permission levels each offers, `unavailable` plugins with a reason, and `presets`; module entries carry the package display `title` and `blurb` when its local metadata declares them, every plugin carries `risky` (it has a tool that changes something) and `dataDestinations` |
| `listRoster` | none | `humans` and `agents`, each with zero or more `roles`, and `canManage` |
| `createAgent` | `requestId`, `name`, `roleId?`, `model`, `systemPrompt`, `pluginPermissions` | `residentId`, `personaPageId`, `revision` |
| `updateAgent` | `residentId`, `expectedRevision`, and at least one of `name`, `model`, `systemPrompt`, `pluginPermissions` | `residentId`, `revision` |
| `archiveAgent` | `residentId` | `residentId`, `status: 'archived'`, `revoked` |
| `restoreAgent` | `residentId` | `residentId`, `status: 'active'`, `revision`, `regrant` |
| `agentActivity` | none | one `{ residentId, state, task? }` per readable agent; `state` is `working`, `idle`, `paused`, `refused`, or `archived`, and `task` names the open run's task |
| `getAssignment` | `residentId` | `residentId`, `revision`, `pluginPermissions` |
| `setAssignment` | `residentId`, `expectedRevision`, `pluginPermissions` | `residentId`, `revision` |

`pluginPermissions` maps the plugin ids of `pluginCatalog` to `read`, `ask`, or `write`. A plugin that is not listed is unavailable to the agent, and an update replaces the whole map. A plugin that only reads offers `read`; a plugin that only writes offers `ask` and `write`. An update can keep or lower a level the agent already holds even when the catalog no longer offers that plugin.

`createAgent`, `updateAgent`, `archiveAgent`, `restoreAgent`, and `setAssignment` require the Space owner who also matches the bound local organization owner, or an admin of the organization's Space; that is the authority charter approvals accept. Agents never decide an approval. Assigning `roleId` also requires the organization owner. No request carries a budget or an autonomy level; new agents take both from the deployment configuration, capped by the creator when an agent creates them.

A failed call can have stored part of its work, and the agent stays refused until the work finishes. Repeat `createAgent` with the same `requestId` and identical fields, or repeat `archiveAgent` or `restoreAgent`. An unfinished archive also resumes when the Host starts. `listRoster` reports `creating`, `archiving`, and `restoring`; a creation that failed before the agent was stored does not appear there.

| Error code | Meaning |
| --- | --- |
| `gateway/bad-request` | A field is missing, unknown, or out of bounds |
| `resident-profile/unauthenticated`, `resident-profile/forbidden`, `resident-profile/not-found` | The caller or the target is not accepted |
| `resident-profile/agent-unavailable` | A required service (`capability`) is not mounted |
| `resident-profile/invalid-agent` | `field`, and `pluginId` where it applies, was refused before anything was written |
| `resident-profile/request-conflict` | `requestId` already identifies a different creation |
| `resident-profile/role-unavailable` | The role is `not-found` or `occupied`; `residentId` names a stored, still refused agent |
| `resident-profile/lifecycle-conflict` | `reason` is `creation-incomplete`, `archive-incomplete`, `restore-incomplete`, `archived`, `offboarding`, or `workforce-refused` |
| `resident-profile/agent-limit` | The deployment already has `limit` unarchived agents |
| `resident-profile/revision-conflict` | The charter changed after the editor read `expectedRevision` |

Archiving requires the Human Inbox and Workforce's revocation service; restoring also requires agent messaging and Duty. Restore returns no credential grant, scope, or role, and its `regrant` lists what must be granted again or resumed. The archive's `revoked` lists each consequence with its count: duties paused, credential grants and scopes revoked, budget closed, roles ended, objectives handed to the deciding human, follow-ups and automation rules paused, chat work stopped (the bus revocation then keeps the membership readable and silent), and allowances. A step whose owning service is not mounted reports `unavailable` and changes nothing. Workforce still refuses an agent whose probation failed or whose enrollment ended.

An agent caller uses `ctx.agentLifecycle`, which the `agent_create`, `agent_configure`, `agent_retire`, and `agent_restore` tools of [tool-resident](../tool-resident/README.md) wrap. The tools are classified `workforce`: at L2 a member approves the call, and at L3 the call runs and is reported. The service keeps every result inside the caller's own grants, so nobody grants more than they hold: it refuses a plugin or level the caller does not hold, caps each autonomy class of a new agent at the creator's level, caps its daily cost limit at what remains of the creator's after the agents the creator already created, refuses a creation beyond `maxAgentsPerCreator` unarchived agents with `resident-profile/creator-limit`, a change to an agent that holds more than the caller, and the caller archiving itself. The charter approval is a brief the Inbox keeps, from the agent to the accountable owner, and the resolver accepts it only while the agent's charter still grants workforce L2 or more. A request carries no role, autonomy, or budget. `createForOwner(spaceId, request)` creates an agent from a model tool call; the request names a catalog permission preset (`careful`, `balanced`, or `hands-off`) instead of plugin permissions. The controller registers it as the Space agent directory's `create`, so `canti_team_apply create` reaches it. The calling Session decides the authority through `ctx.agents.currentInitiator()`. A resident's Session creates as that agent, on the path above with its ceilings and its Full or Ask autonomy rule. A member's own Session creates for the accountable owner but never decides its own approval: the call posts an Inbox draft and refuses with `resident-profile/approval-required` until the owner decides it, and repeating the call with the same `requestId` then completes the creation. A call with no Session is refused.

A member who manages agents uses `ctx.agentManagement`, the same operations as the `createAgent`, `updateAgent`, `archiveAgent`, and `restoreAgent` Remotes with the member named by the caller instead of read from the Peer. The workspace actions of [workspace-people](../workspace-people/README.md) call it. It checks the member's standing at every step like the Remotes.

`presets` holds one permission per plugin for each of `careful` (read only), `balanced` (read, and ask before writing), and `hands-off` (write where the plugin offers it); a plugin with no fitting permission is left out.

Agents are also the Space [agent directory](../../workspace/space/README.md), so a task can be assigned to one. A finished, unarchived agent without a pause freeze or paused duties is assignable in the Space of its persona page. An archived agent keeps the tasks it holds and accepts no new one. Assignment grants the agent no page access, tool permission, or approval authority.

The directory also supplies the Space run host, so a person can start a run for an assigned agent. Each run opens its own resident thread with topic `space-run:<runId>`; the agent's model, system prompt, plugin permissions, budget, sandbox, and admission checks apply there unchanged, and a refused thread fails the run. With the resident tool policy mounted, the host admits exactly the page tool definitions Space registers, with their declared effects, only in that Session and only while the run reports itself open. The [autonomy rules](../autonomy/README.md) still govern those calls: the host's `canWork` is false while the charter or persistent cap holds reading or domain writing below L2, and the grant reports the current refusal for each tool before a commit. Other threads of the agent gain nothing.

`getWorksAlone` and `setWorksAlone` read and store whether an agent works on its own, with its instructions, interval and daily limit; `tryWorksAlone` runs one look now. Changes in a Space start at most one look per agent every `worksAlone.eventGapMinutes` (default 10). The stream `followAgentStates` is the one pushed source of live work: each frame carries a revision, the state and task activity of every agent the member may read, and the running Sessions with their step and tool. A plain Session, and the newest text of any Session (at most `agentStates.shownTextChars` characters, default 200), reaches only the person who started it, or the person at this computer when no starter is recorded. `agentStates.quietRunLimitMs` (default 30 minutes) bounds a run without activity, and `agentStates.failedShownMs` (default 15 minutes) is how long a failure stays shown.

### Agent defaults

Every field of `agentDefaults` is optional.

| Field | Default | Meaning |
| --- | --- | --- |
| `presetId` | `resident` | Preset of new agents and of the plugin catalog |
| `autonomy` | 4 for `read`, `write-domain`, and `task`; 2 for `message-agent`, `message-human`, `external-send`, and `merge-deploy`; 0 for `spend` and `workforce` | Autonomy of new agents: a complete matrix, or the vector name `ask-for-sensitive` or `full`, within the resident package's per-class caps. Settings edits it without a restart |
| `dailyCostLimitUsd` | `5` | Daily model cost limit of new agents; an agent creator's remaining limit caps it |
| `maxAgentsPerCreator` | `5` | Most unarchived agents one agent may have created; a creation beyond it is refused |
| `monthlyDays` | `30` | Monthly ledger limit as a multiple of the daily limit |
| `breakerDailyFraction` | `0.5` | Breaker window limit as a fraction of the daily limit |
| `supportPlugins` | `['@moonweaveai/orsus-skill-filesystem']` | Preset modules every selection mounts without offering them |

<a id="understand-the-implementation"></a>
## Understand the implementation

The Host bundle reads the JavaScript emitted by TypeScript so Node can load the Remote decorators during profile startup.

<details>
<summary>Implementation internals</summary>

Each agent that `createAgent` makes has a persona page that holds its access grants. The controller keeps those pages out of Space snapshot navigation, so the Space tree and overview do not list them; the pages stay stored and readable.

The [controller](src/index.ts) verifies caller identity using `verifiedSpaceMember(invocation.peer)` from `@moonweaveai/orsus-experimental-space-peer-auth`; on a Host that accepts only loopback authorities that call answers with the Space's single human owner member, and a remote Host requires the explicit Space sign-in. Each method accepts an exact set of request fields; any other field, including `actor` or `principal` equal to the caller, is rejected with `gateway/bad-request` after authentication and before the resident lookup. An unknown resident and a resident whose persona page is in another Space return the same `resident-profile/not-found` error. `listFacts` takes `limit` from 1 to 100 (default 20) and rejects other values; `reason` must be non-empty and at most 500 characters. The controller verifies that the resident's persona page belongs to the caller's Space, that the caller is an active human Space member, and that the member holds the required page action (`'read'` for profile and facts; `'write'` for fact correction).

`getProfile` reports the resident’s recorded payer account charges for today and the last 30 calendar days. The daily series identifies the Host time zone and uses zero on days with no recorded charge. Spend is absent without an account. Recent task activity covers the same period and lists up to 100 executions whose task and resident thread Session are visible to the caller.

Memory corrections enforce resident ownership and active intervals in SQLite, rejecting foreign or invalid facts with a uniform `resident-profile/fact-not-found` error. No endpoint drafts or applies charter proposals. `updateAgent` is the only change to capabilities, and it requires the organization owner.

The controller verifies charter references against live Space pages, human memberships, available Agent presets, and registered skills. It accepts only the approvals it records for its own agent operations; a Workforce request resolves no charter approval.

</details>

`getProfile` also reports the agent's lifecycle `status`, its `roles`, `canManage`, and, for an agent with stored capabilities, `config`. A viewer other than the organization owner sees roles only of circles in which that viewer holds a role.

[Agent lifecycle](src/agent-lifecycle.ts) fences a new resident in the transaction that stores it, and releases the fence after its budget account and role exist. Archive takes a fence first, then drains work, pauses duties, revokes access through `ctx.residentRevocation`, closes the budget account, ends role assignments, and archives the resident. The [journal](src/agent-journal.ts), storage domain `resident_agent_journal`, records progress. Each operation records a Human Inbox approval from the calling human to that human. The [resolver](src/charter-access.ts) accepts it only while the journal shows that operation unfinished, or, for an update, while the charter is at the approved revision. The resolver accepts only a decision of the organization owner, and it resolves no proposal-level charter approval. When a stored Workforce record is `offboarding`, archive takes its fence under that record’s human approval; without one it refuses with `offboarding`. Disposal waits for admitted operations before it removes the resolvers or closes the journal.

The [plugin catalog](src/plugin-catalog.ts) reads the tools visible to the configured preset and groups them by the plugin id their provider attests, which is the id resident tool policy checks. It leaves out intrinsic tools, which need no selection.

When Duty is mounted, `getProfile` includes the effective pause. `setPaused` requires an active human Space owner and a readable, unarchived resident in the same Space. Resuming clears the resident pause and reports any deployment-wide pause that remains.

<a id="further-exploration"></a>
## Further Exploration

- [Space peer auth](../space-peer-auth/README.md) for Space-authenticated peer bindings.
- [Resident](../resident/README.md) for resident provisioning, charter management, and thread state.
- [Memory](../memory/README.md) for memory fact queries and invalidation.

<a id="model-experience"></a>
## Model Experience

None, as the controller serves human profile requests over Remote RPC and registers no model tools or prompts.

#### KV Cache effect

The model request prefix stays unchanged until a resident turn recalls a corrected fact or reads an updated charter.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The `write` permission of a plugin runs without a prompt only where the agent's autonomy limit for the tool's action class allows it. External sends and merges are capped at level 2, so they still ask.
- Saving plugin permissions clears the agent's stored skill list. Selecting the skill tool plugin admits every skill.
- A role assigned through the organization appears in the agent's model identity only if a package registers role titles.
- Restoring an agent clears its duty pause, including a pause set before the archive. If its persona page is in the trash, archive and restore cannot record an approval.
- A direct archive leaves an existing Workforce enrollment record unchanged.
- Start run is not available for a task assigned to one of these agents. A Space run binds the session to task pages through a Space agent record, and connecting that to an agent's own threads would give them page access beyond the agent's scopes. The task also offers no manual start or submit actions while the agent holds it; reassign it to a person to move it forward.
- Fact correction is currently limited to marking facts invalid; superseding fact creation is handled by subsequent resident memory turns.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

None.

</details>
