---
description: "People kinds of the workspace domain: person, team, role, and space entities with the lab's member, agent, team, role, assignment, and space actions."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-workspace-people

English | [中文](README.zh.md)

## Summary

An MCP inventory shares one set of profile-owned entry IDs across connectors. Removal checks the current entry again before writing.

This package registers the people entity kinds with the workspace domain (`person`, `team`, `role`, `space`, `theme`, `plugin`, `skill`, and `credential`) and the actions that change them, with the names the design lab uses. Every action changes its entity through the service that owns it, so a member and an agent get the same rules, activity rows, undo, and change stream as every other kind.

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

Mount the package after `workspace-domain` with `ctx.storageDomain`, `ctx.spaceRegistry`, `ctx.org`, `ctx.residents`, `ctx.agentManagement`, and `ctx.humanInbox`. The organization profile mounts it.

```yaml
- name: '@moonweaveai/orsus-experimental-workspace-people'
  config:
    defaultAgentModel: ''
    defaultAutonomy: ask
```

`defaultAgentModel` is the model route (`provider/model`) of an agent that `createAgent` creates without one. Empty means every creation must name a model, and a creation without one is `invalid` with `agent.model-required`.

`defaultAutonomy` (`ask` or `full`, default `ask`) is the autonomy of agents without an override until `setDefaultAutonomy` stores another choice in the `setting` table. A choice stands for a charter vector of the resident package: `ask` is `ask-for-sensitive` (workforce changes at L2) and `full` is `full` (workforce at L3, which workspace authority counts as Full). `setAutonomy` writes the vector into the agent's charter with the acting member's approval and records the override in the `profile` table; `null` removes the override. `setDefaultAutonomy` writes the vector into every active agent without an override. `createAgent` applies the override it is given or else the default. Both actions, and `setMemberRole`, return `forbidden` with `settings.agent-change` for an agent actor, and `createAgent` by an agent with `autonomy` returns `forbidden` with `access.exceed-creator`; the domain logs each as a refused row.

The actions are `createAgent`, `renameAgent`, `updateAgent`, `setAccess`, `setAutonomy`, `setDefaultAutonomy`, `retireAgent`, `restoreAgent`, `inviteMember`, `removeMember`, `updateMember`, `acceptInvite`, `setMemberRole`, `createTeam`, `renameTeam`, `deleteTeam`, `restoreTeam`, `setTeamOwner`, `createRole`, `updateRole`, `deleteRole`, `restoreRole`, `assignRole`, `createSpace`, `renameSpace`, `deleteSpace`, `restoreSpace`, `installPlugin`, `removePlugin`, `setPluginEnabled`, `expireConnectorAuth`, `reauthConnector`, `createSkill`, `updateSkill`, `assignSkill`, `deleteSkill`, `restoreSkill`, `createCredential`, `rotateCredential`, `deleteCredential`, and `purge`.

| Kind | Owner it reads | Entity fields |
|---|---|---|
| `person` | Space members and residents | `kind` (`human` or `agent`), `name`, `status`, `role` and `admin` for a member, `model`, `perms`, `paused`, `frozen` for an agent, `roleId`, `grantedSessions` on a signed-in viewer's own record |
| `team` | organization circles | `name`, `purpose`, `owner` (the holder of the coordinator role), `coordinatorRole`, `parent`, `isDefault` from the Space's default-team record, optional `nameKey` for localizing the default label when the stored name is a provisioning name |
| `role` | organization roles | `name`, `team`, `desc`, `holder`; the coordinator role of a team is not served |
| `space` | Space registry | `name`, `status` (`active` or `trashed`), `archived`, `members` |
| `plugin` | plugin manager bundles and MCP servers | `kind` (`plugin` or `connector`), `name`, `desc`, `tier` (`core`, `official`, `workspace`), `installed`, `on`, `version`, `agents` (active agents holding a grant); a connector has id `mcp:<server>`, `conn` (`ok`, `signin`, `error`), `connNote`, `oauth` |
| `skill` | the `skill` table of this package | `name` and `desc` (`[zh, en]`), `body`, `scope` (`space`, `personal`, `plugin`), `from`, `on`, `draft`, `agents`, `trashed`, `updatedAt`, `by` |
| `credential` | the `credential` table of this package | `name`, `provider`, `usedBy` (plugin ids), `rotatedAt`, `by`; never a value |
| `theme` | member preferences | `name`, `base`, `accent` (1 to 8), `density`, `builtin`, `active`; scoped to the acting member, with the built-in `light` and `dark` |

Authority follows the lab. `inviteMember`, `removeMember`, `setAccess`, `retireAgent`, `restoreAgent`, and `deleteSpace` are sensitive: a member runs them at once and an agent that is not Full asks for approval. The other actions are routine. A member must be the Space owner or an admin; an agent's standing is checked by the lifecycle service. `retireAgent` and `removeMember` take `reassignTo`, the person who receives the departing person's objectives (an agent's archive otherwise gives them to the deciding member, and `removeMember` gives them to the actor). Both end the person's role assignments and the team ownership, and an agent's archive pauses its schedules and automations and ends its allowances. They stop as `in-use` with one binding per role, owned team, objective, allowance, and enabled automation, and run with `force`. Member actions that need a Space principal (`inviteMember`, `removeMember`, `setMemberRole`, `createSpace`) refuse an agent actor with `people.human-only`.

`about`, `avatar`, `title`, and (for a member) `email` are stored by this package in the `profile` table of its domain, one row per person, and a person entity carries them. `createAgent` and `updateAgent` take the first three, `updateMember` takes all four, and an empty string clears a field. Strings are single-language. A `duties` list stored by an earlier release is read without error and is neither shown nor changed. The person fields no service stores yet (`roleId` and `paused` of `updateAgent`, `roleId` of `updateMember`, and an explicit `id` of `createAgent` and `inviteMember`) are rejected with `person.field-unsupported` and the names of the fields. They are never dropped silently. The profile actions accept avatar references up to 256 characters, including the current avatar picker references.

The `plugin` kind reads the plugin manager (`ctx.pluginManager`, optional) and the MCP resource runtime (`ctx.mcpResources`, optional); without them it serves no rows. Bundle rows come from a snapshot taken at start-up and after every plugin action, so a bundle another surface installs shows after the next plugin action or restart. `installPlugin` inspects the spec and installs it with `approvedBuilds` when given; pending build scripts come back `invalid` with `plugin.builds-pending` and the package names. It is sensitive, and so is `removePlugin`, which strips the plugin's grant from every active agent that holds it (the approval consequence counts them) before removing the bundle; its undo installs from the recorded spec. A bundle the installation ships or the manager protects is `invalid` with `plugin.protected` for `removePlugin` and switches with `setPluginEnabled`. `expireConnectorAuth` records the expiry in the `connector` table and posts one inbox alert to the Space's owners and admins, answering the alert id. `reauthConnector` is member-only (`forbidden` with `approve.own` for an agent): it begins the server's OAuth sign-in and answers `{status: 'redirect', authorizationUrl}` while the member must finish at the authorization server, or reconnects and clears the expiry, settling the alert, and answers `{status: 'authorized'}`. Both are `invalid` for a row that is not a connector.

The shared catalog reads bundled instructions from the matching registry provider. It omits local and project instructions and leaves the body empty when the provider cannot load it.

A skill is stored in the `skill` table, scoped to the Space of its author. One that is on, not a draft, and not in the trash is registered with the skill registry (`ctx.skills`, optional) under the kebab-case form of its English name, with the English description and the body as instructions, so an agent can load it; the registration follows every skill action and is made again at start-up. `createSkill` refuses an empty name (`skill.name-empty`) or an English name another untrashed skill has (`skill.name-taken`), and its undo moves the skill to the trash. `assignSkill` records the agent on the skill row; it does not write the agent's charter. `deleteSkill` and `restoreSkill` move a skill to the trash and back.

For a local `SKILL.md` import, the preview and default installation directory use the valid frontmatter `name`. If the name is missing or invalid, they use a slug derived from the parent directory. The import recognizes the filename regardless of case.

The `credential` kind is an inventory: `createCredential` records a name, a provider, and the plugins that rely on the secret, and an optional `secret` value goes to the credential store (`ctx.credentials`), never to workspace storage. In an agent's request that waits for approval, secret values, header and environment values, secrets passed as command arguments, and address passwords are hidden ([`src/secret-input.ts`](src/secret-input.ts)). Connector rows hide the same secrets in their description, command, arguments, address and failure note; installing, testing or importing a configuration that still contains the hidden placeholder is refused. `rotateCredential` stamps `rotatedAt` and has no undo, since a rotated secret cannot be put back. `deleteCredential` is sensitive and stops as `in-use` with one `plugin` binding per plugin in `usedBy`; with `force` it switches those bundles off through the plugin manager and drops the row. It also removes the stored secret. Undo restores the row without the secret.

`purge` is registered once, for `person`: it takes a retired agent out of the person kind with a `drop` patch and keeps its journal with the resident, and `restoreAgent` brings it back. It is sensitive, has no undo, and refuses an agent that is not retired (`purge.not-retired`), a member (a Space keeps its member records), and the lab's other kinds (`purge.kind-unsupported`).

A bundle row that failed to load carries the refusal code in `error` and, when the plugin manager reported one, the text in `errorDetail`. Only an owner or admin of the Space who reads the row receives `errorDetail`, with credentials hidden and the home directory written as `~`; members, guests, agents and announced patches receive the code alone, so a page that applies a patch shows the text again after its next read.

Bundled skill rows carry the registering loader module in `providerModule` while the plugin is loaded. The catalog refreshes on registry changes. Local instructions remain private.

`readSkillFile` returns one file of a skill by `id` and `path`.

<a id="understand-the-implementation"></a>
## Understand the implementation

| File | Role |
|---|---|
| [`src/people.ts`](src/people.ts) | `person` kind, agent and member actions |
| [`src/teams.ts`](src/teams.ts) | `team` and `role` kinds, team, role, and assignment actions |
| [`src/spaces.ts`](src/spaces.ts) | `space` kind and space actions |
| [`src/plugins.ts`](src/plugins.ts) | `plugin` kind (bundles and connectors), install, remove, enable, and connector authorization actions |
| [`src/skills.ts`](src/skills.ts) | `skill` kind, the skill actions, and registration with the skill registry |
| [`src/credentials.ts`](src/credentials.ts) | `credential` inventory kind and its actions |
| [`src/purge.ts`](src/purge.ts) | `purge` of a retired agent |
| [`src/themes.ts`](src/themes.ts) | member-scoped `theme` kind, `saveTheme`, `useTheme`, `deleteTheme`, and the `restoreAppearance` inverse |
| [`src/support.ts`](src/support.ts) | revision counters, failure translation, manager gate, patch helpers |
| [`src/schema.ts`](src/schema.ts) | the `workspace_people` storage domain |

Agent actions call `ctx.agentManagement` for a member and `ctx.agentLifecycle` for an agent, so creation, archive, and restore keep the journal, fence, and approval rules of the resident profile controller. Team and role actions call the organization registry; space actions call the Space registry. An agent row's `waiting` is what the organization page counts as waiting: every open approval the agent asked for, snoozed ones included. Updates and mentions do not count.

The change stream carries a revision per entity and a client keeps only higher revisions. Owners that keep no revision (`person` members, `role`) get a counter in the `workspace_people` domain, version 1, table `rev`, keyed `<kind>:<id>`. The tables `skill` and `credential`, keyed by id, hold those kinds, `purged` marks the retired agents `purge` removed, and the table `connector`, keyed by server name, holds the expiry note, time, and inbox alert of a connector whose authorization expired. The table `invitation`, keyed by principal id, holds the email, state (`invited` or `accepted`), inviter, and times of a member invited through `inviteMember`. The `person` revision of an agent adds the charter revision, and the `team` revision adds the circle revision, so a change another surface makes still raises it. Changes the owning services make outside these actions do not raise a counter, so an undo cannot detect them for a member or a role.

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

- **Kinds and actions not registered.** The action `grantAllowance` (the autonomy allowance store grants only from an approval decision) waits for its owner. `purge` handles `person` only; the other kinds the lab purges belong to other areas, and the action name is registered once. The `plugin` kind has no per-tool permissions (`tools`) yet and shows names and descriptions in English. `assignSkill` records the assignment on the skill row without writing the agent's charter, which the agent lifecycle cannot amend for a skill list yet. The `credential` inventory never reads the secret.
- **Departure cascade.** `removeMember` and `retireAgent` hand over organization roles and objectives and, for an agent, rely on the archive cascade of the resident profile controller. Tasks, projects, and goals that other areas own are not reassigned until those areas contribute a step.
- **Invitation.** `inviteMember` creates the member in the Space registry at once with a temporary password that only a human inviter receives in the result; this package records the `invitation` row, so the person reads `invited` until `acceptInvite`. The first sign-in, which replaces the temporary password, runs that action as the member; a manager can run it earlier. No mail is sent.
- **Agent actors.** An agent cannot invite or remove members or create Spaces, because the Space registry authorizes those by a member principal.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
