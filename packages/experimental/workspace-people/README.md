---
description: "People kinds of the workspace domain: person, team, role, and space entities with the lab's member, agent, team, role, assignment, and space actions."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-workspace-people

English | [中文](README.zh.md)

## Summary

This package registers the people entity kinds with the workspace domain: `person` (members and agents), `team`, `role`, and `space`. It also registers the actions that change them, with the names the design lab uses: `createAgent`, `renameAgent`, `updateAgent`, `setAccess`, `setAutonomy`, `setDefaultAutonomy`, `retireAgent`, `restoreAgent`, `inviteMember`, `removeMember`, `updateMember`, `acceptInvite`, `setMemberRole`, `createTeam`, `renameTeam`, `deleteTeam`, `restoreTeam`, `setTeamOwner`, `createRole`, `updateRole`, `deleteRole`, `restoreRole`, `assignRole`, `createSpace`, `renameSpace`, `deleteSpace`, and `restoreSpace`. Every action changes its entity through the service that owns it, so a member and an agent get the same rules, activity rows, undo, and change stream as every other kind.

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

Mount the package after `workspace-domain` with `ctx.storageDomain`, `ctx.spaceRegistry`, `ctx.org`, `ctx.residents`, and `ctx.agentManagement`. The organization profile mounts it.

```yaml
- name: '@moonweaveai/dsh-experimental-workspace-people'
  config:
    defaultAgentModel: ''
    defaultAutonomy: ask
```

`defaultAgentModel` is the model route (`provider/model`) of an agent that `createAgent` creates without one. Empty means every creation must name a model, and a creation without one is `invalid` with `agent.model-required`.

`defaultAutonomy` (`ask` or `full`, default `ask`) is the autonomy of agents without an override until `setDefaultAutonomy` stores another choice in the `setting` table. A choice stands for a charter vector of the resident package: `ask` is `ask-for-sensitive` (workforce changes at L2) and `full` is `full` (workforce at L3, which workspace authority counts as Full). `setAutonomy` writes the vector into the agent's charter with the acting member's approval and records the override in the `profile` table; `null` removes the override. `setDefaultAutonomy` writes the vector into every active agent without an override. `createAgent` applies the override it is given or else the default. Both actions are `invalid` with `settings.agent-change` for an agent actor, and `createAgent` by an agent with `autonomy` is `invalid` with `access.exceed-creator`.

| Kind | Owner it reads | Entity fields |
|---|---|---|
| `person` | Space members and residents | `kind` (`human` or `agent`), `name`, `status`, `role` and `admin` for a member, `model`, `perms`, `paused`, `frozen` for an agent, `roleId` |
| `team` | organization circles | `name`, `purpose`, `owner` (the holder of the coordinator role), `coordinatorRole`, `parent` |
| `role` | organization roles | `name`, `team`, `desc`, `holder`; the coordinator role of a team is not served |
| `space` | Space registry | `name`, `status` (`active` or `trashed`), `archived`, `members` |
| `allowance` | autonomy allowance store | `agent`, `capability`, `scope`, `by`, `createdAt`, `expiresAt`, `status` (`active`, `revoked`, `expired`, `ended`), `uses`, `session`; `revokeAllowance` is member-only and has no undo |
| `theme` | member preferences | `name`, `base`, `accent` (1 to 8), `density`, `builtin`, `active`; scoped to the acting member, with the built-in `light` and `dark` |

Authority follows the lab. `inviteMember`, `removeMember`, `setAccess`, `retireAgent`, `restoreAgent`, and `deleteSpace` are sensitive: a member runs them at once and an agent that is not Full asks for approval. The other actions are routine. A member must be the Space owner or an admin; an agent's standing is checked by the lifecycle service. `retireAgent` and `removeMember` take `reassignTo`, the person who receives the departing person's objectives (an agent's archive otherwise gives them to the deciding member, and `removeMember` gives them to the actor). Both end the person's role assignments and the team ownership, and an agent's archive pauses its schedules and automations and ends its allowances. They stop as `in-use` with one binding per role, owned team, objective, allowance, and enabled automation, and run with `force`. `retireAgent` and `removeMember` take `reassignTo`, the person who receives the departing person's objectives (an agent's archive otherwise gives them to the deciding member, and `removeMember` gives them to the actor). Both end the person's role assignments and the team ownership, and an agent's archive pauses its schedules and automations and ends its allowances. They stop as `in-use` with one binding per role, owned team, objective, allowance, and enabled automation, and run with `force`. Member actions that need a Space principal (`inviteMember`, `removeMember`, `setMemberRole`, `createSpace`) refuse an agent actor with `people.human-only`.

`about`, `avatar`, `title`, `duties`, and (for a member) `email` are stored by this package in the `profile` table of its domain, one row per person, and a person entity carries them. `createAgent` and `updateAgent` take the first four, `updateMember` takes all five, and an empty string or list clears a field. Strings are single-language, and `duties` keeps the lab's rows (`id`, `text`, `cadence`, `on`) without running them. The person fields no service stores yet (`roleId` and `paused` of `updateAgent`, `roleId` of `updateMember`, and an explicit `id` of `createAgent` and `inviteMember`) are rejected with `person.field-unsupported` and the names of the fields. They are never dropped silently.

<a id="understand-the-implementation"></a>
## Understand the implementation

| File | Role |
|---|---|
| [`src/people.ts`](src/people.ts) | `person` kind, agent and member actions |
| [`src/teams.ts`](src/teams.ts) | `team` and `role` kinds, team, role, and assignment actions |
| [`src/spaces.ts`](src/spaces.ts) | `space` kind and space actions |
| [`src/allowances.ts`](src/allowances.ts) | `allowance` kind and `revokeAllowance` |
| [`src/themes.ts`](src/themes.ts) | member-scoped `theme` kind, `saveTheme`, `useTheme`, `deleteTheme`, and the `restoreAppearance` inverse |
| [`src/support.ts`](src/support.ts) | revision counters, failure translation, manager gate, patch helpers |
| [`src/schema.ts`](src/schema.ts) | the `workspace_people` storage domain |

Agent actions call `ctx.agentManagement` for a member and `ctx.agentLifecycle` for an agent, so creation, archive, and restore keep the journal, fence, and approval rules of the resident profile controller. Team and role actions call the organization registry; space actions call the Space registry.

The change stream carries a revision per entity and a client keeps only higher revisions. Owners that keep no revision (`person` members, `role`) get a counter in the `workspace_people` domain, version 1, table `rev`, keyed `<kind>:<id>`. The table `invitation`, keyed by principal id, holds the email, state (`invited` or `accepted`), inviter, and times of a member invited through `inviteMember`. The `person` revision of an agent adds the charter revision, and the `team` revision adds the circle revision, so a change another surface makes still raises it. Changes the owning services make outside these actions do not raise a counter, so an undo cannot detect them for a member or a role.

A team is deleted by archiving its circle, and the entity leaves the kind with a `drop` patch; `restoreTeam` is the inverse. `deleteTeam` of a team with roles other than the coordinator role is `invalid` with `team.has-roles` unless `mergeInto` names another active team; the roles then move to it with their holders, and `restoreTeam` with `roles` moves them back. `deleteRole` ends the holder's assignment and tombstones the role in the organization registry (role domain version 2); `restoreRole` is its inverse, and `createRole` is undone by `deleteRole`. `updateRole` with `team` moves a role.

<a id="further-exploration"></a>
## Further Exploration

- [Workspace domain](../workspace-domain/README.md) — the registries, authority, activity, and undo this package registers with.
- [Resident profile controller](../resident-profile-controller/README.md) — agent lifecycle for members and agents.
- [Org](../org/README.md) — circles, roles, and assignments.
- [Space](../../workspace/space/README.md) — members, roles, and Spaces.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the services that own each kind, which log their own model-visible changes; this package adds no model input.

#### KV Cache effect

Independent; the package contributes nothing to a model request, so it cannot change prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Kinds and actions not registered.** `plugin`, `skill`, and `credential`, and the actions `purge`, `installPlugin`, `removePlugin`, `setPluginEnabled`, `expireConnectorAuth`, `reauthConnector`, `createSkill`, `updateSkill`, `assignSkill`, `deleteSkill`, `restoreSkill`, `createCredential`, `rotateCredential`, `deleteCredential`, and `grantAllowance` (the autonomy allowance store grants only from an approval decision) wait for their owners.
- **Departure cascade.** `removeMember` and `retireAgent` hand over organization roles and objectives and, for an agent, rely on the archive cascade of the resident profile controller. Tasks, projects, and goals that other areas own are not reassigned until those areas contribute a step.
- **Invitation.** `inviteMember` creates the member in the Space registry at once with a temporary password that only a human inviter receives in the result; this package records the `invitation` row, so the person reads `invited` until `acceptInvite`. Sign-in does not accept the invitation by itself, and no mail is sent.
- **Agent actors.** An agent cannot invite or remove members or create Spaces, because the Space registry authorizes those by a member principal.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
