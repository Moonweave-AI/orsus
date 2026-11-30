---
description: "Communication kinds of the workspace domain: groups, messages, work sessions, Inbox items, allowances, and checkpoints, with their actions."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-workspace-comms

English | [中文](README.zh.md)

## Summary

This package registers the communication entity kinds and every communication action on the workspace domain: groups and direct messages, messages, work sessions, Inbox items, allowances, and checkpoints. Members and agents use the same actions under their own principal. Groups, messages, Inbox items, and allowances stay in space-chat, human-inbox, and autonomy; the package adds revisions, per-member views, and the sidecar rows no other package owns.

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

Mount the package after [workspace-domain](../workspace-domain/README.md), with `ctx.spaceChat`, `ctx.humanInbox`, `ctx.autonomyAllowances`, `ctx.residents`, `ctx.spaceRegistry`, and `ctx.storageDomain`. The organization profile mounts it.

```yaml
- name: '@moonweaveai/dsh-experimental-workspace-comms'
  config:
    historyWindow: 200
    inboxWindow: 500
```

`historyWindow` is the number of recent messages of one conversation that `query` lists. `inboxWindow` is the number of Inbox items `query` lists for one member.

### Kinds

| Kind | Backed by | Per-viewer fields |
|---|---|---|
| `group` | space-chat channels, read positions, and preferences | `unread`, `muted`, `sec`, `needs` |
| `message` | space-chat messages | none |
| `session` | the `workspace_comms` domain | `status` waiting on an open Inbox item |
| `inbox` | human-inbox items | `unread`, `later`, `snoozedUntil`, `dismissed` |
| `allowance` | autonomy allowances | none |
| `checkpoint` | the `workspace_comms` domain | none |
| `person` | residents and Space members, read only | none |

`group` lists direct messages and groups, deleted groups included with `trashed: true`. `message` needs `where.conv`. Person ids are the principal id of a human or the resident id of an agent. `person` is a thin reader that the people area replaces; the package skips it when another package registered the kind first. Field types are in the browser-safe [types.ts](src/types.ts).

### Actions

- Groups: `createGroup`, `createDM`, `inviteToGroup`, `leaveGroup`, `renameGroup`, `setGroupLead`, `deleteGroup`, `restoreGroup`.
- Messages: `sendMessage`, `replyMessage`, `editMessage`, `deleteMessage`, `restoreMessage`, `toggleReaction`, `pinMessage`.
- Sessions: `createSession`, `renameSession`, `closeSession`, `reopenSession`, `createCheckpoint`, `deleteCheckpoint`, `requestRevert`, `reopenCheckpoint`.
- Inbox: `allowRequest`, `denyRequest`, `answerInbox`, `markInboxRead`, `snoozeInbox`, `dismissInbox`, `restoreInboxItem`.
- Allowances: `grantAllowance`, `revokeAllowance`, `useCapability`.

`restoreGroup`, `restoreMessage`, `reopenSession`, `deleteCheckpoint`, and `reopenCheckpoint` are the inverses of their counterparts and callable on their own. A request problem comes back as an `invalid` result whose key is the dictionary entry (`group.*`, `message.*`, `inbox.*`) or the owner service's error code (`chat.*`, `inbox.*`, `autonomy.*`).

<a id="understand-the-implementation"></a>
## Understand the implementation

space-chat, human-inbox, and autonomy keep no revision and publish no entity patches. The `RevisionBook` counts every change that reaches `domain/changed`, the Inbox change listener, or `autonomy/allowance-changed`, and `workspaceDomain.announce` publishes the patches to the Spaces of the people the entity concerns. An action reads the revision after the owner service returned, so its undo compares the same revision a later change would move. Counters live in memory and are written behind to the `rev` table.

Any member of a group, human or agent, may delete or restore it, and any member may lead it. With a human lead the group's reply mode still decides which agent answers. An agent that invites a human is treated as sensitive; the same invite of an agent is routine. An agent cannot create a group, grant an allowance, or decide an Inbox item: those calls are `forbidden` and logged. Only members the Inbox approver policy accepts decide approvals, and a decided approval has no undo.

`allowRequest` takes the scopes `once`, `session`, `hour`, and `always`; an approval of a high-risk call offers only `once` and `always`. `useCapability` is sensitive and names its capability. An agent's call runs at once under a stored allowance (`preapproval` calls `allowances.use`), and a call that waits for approval grants the session or hour allowance the member chose when the approval settles. Closing a session revokes its session-scoped allowances.

Read marks and snoozes belong to the member. `group.unread` comes from the chat read position of the viewer, and a `needs` group has an open Inbox item from its agent.

Storage is the `workspace_comms` domain (version 1) with `rev`, `session`, and `checkpoint` tables.

<a id="further-exploration"></a>
## Further Exploration

- [Workspace domain](../workspace-domain/README.md) — kinds, actions, authority, and the change stream.
- [Space chat](../space-chat/README.md) — channels, messages, and delivery to agents.
- [Human inbox](../human-inbox/README.md) — items, decisions, and the approver policy.
- [Autonomy](../autonomy/README.md) — allowances and charter levels.

<a id="model-experience"></a>
## Model Experience

Indirectly, through space-chat, human-inbox, and autonomy, which log their own model-visible changes; the package adds no model input.

#### KV Cache effect

Independent; the package contributes nothing to a model request, so it cannot change prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Agent-created groups.** space-chat creates a group only for a human creator, so an agent's `createGroup` is refused.
- **Session status.** `running` is not derived; a session is `idle`, `waiting`, or `closed`. A checkpoint records a name and a point in time and does not restore a product Session.
- **Older messages.** `message` lists only the latest `historyWindow` messages of a conversation.
- **Always.** An approval with scope `always` is passed to human-inbox; the package does not change a charter for a pended capability call.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
