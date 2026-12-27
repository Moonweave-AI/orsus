---
description: "Communication kinds of the workspace domain: groups, messages, work sessions, Inbox items, allowances, and checkpoints, with their actions."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-workspace-comms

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

Messages resolve person, file and work session IDs in the sender’s Space. Opening the Sessions tab calls `listSessionReferences`. It combines open work records and visible Home or Chat conversations from the Session controller, listing each once without returning dialogue. Only the starter of a product Session can share its dialogue. When no starter is recorded, only its Space owner can share. `previewSessionReference` returns the selected excerpt and current recipients. The preview alone reports the number of earlier events outside the history window and whether the text limit omitted dialogue. Event counts include non-message events. The Host records role positions as it assembles the dialogue, counting any title and blank lines. Quoted role names stay in the message body. Sending recomputes the positions and checks them against the preview along with the sender, conversation, membership and excerpt. Only viewers who can read the excerpt receive those positions. Excerpts include recent user and assistant text, excluding tools and reasoning. `sessionExcerptChars` limits the combined text per linked Session to 8192 characters by default. Clearing history records a per-member display cutoff and advances the read position.

For bound work sessions, the Space timeline records turn and step timing, visible session titles, tool names and outcome states. Tool arguments, results and private reasoning stay out of these records. A Session that an agent starts by itself gets a Space record under that agent’s name, so the work list shows it with its real author.

A member can include `goal` in `bindSessionAgent`. Only that member sees the goal link on the open Session while the original agent remains assigned.

Mount the package after [workspace-domain](../workspace-domain/README.md), with `ctx.spaceChat`, `ctx.humanInbox`, `ctx.autonomyAllowances`, `ctx.residents`, `ctx.spaceRegistry`, and `ctx.storageDomain`. The organization profile mounts it.

```yaml
- name: '@moonweaveai/orsus-experimental-workspace-comms'
  config:
    historyWindow: 200
    inboxWindow: 500
```

`historyWindow` is the number of recent messages of one conversation that `query` lists. `inboxWindow` is the number of Inbox items `query` lists for one member. `agentsAtOnce` (3) is the number of Agents of one conversation that work at the same time. `turnSilenceMs` (180000) is how long a turn may log and stream nothing, while it waits for nobody, before it is cancelled and marked failed; `toolSilenceMs` (1800000) is the same limit while one of its tool calls runs.

Before a Session's first turn (a fork's first turn included, a subagent excluded) the package saves the workspace files as an automatic checkpoint; a tool call waits for the save. `startCheckpointTimeoutMs` (30000), `startCheckpointMaxFiles` (100000), and `startCheckpointMaxBytes` (1 GiB) bound one save, and a save over a limit, outside a Git work tree, without a folder, or in an isolated environment records the reason on the checkpoint instead. Automatic checkpoints are removed with their refs beyond the newest `startCheckpointKeep` (200) or older than `startCheckpointKeepDays` (30); checkpoints that a member saved and reverted ones are kept.

### Kinds

| Kind | Backed by | Per-viewer fields |
|---|---|---|
| `group` | space-chat channels, read positions, and preferences | `unread`, `muted`, `sec`, `needs` |
| `message` | space-chat messages | none |
| `session` | the `workspace_comms` domain | `status` waiting on an open Inbox item |
| `inbox` | human-inbox items | `unread`, `later`, `snoozedUntil`, `dismissed` |
| `allowance` | autonomy allowances | none |
| `checkpoint` | the `workspace_comms` domain | none |

`group` lists direct messages and groups, deleted groups included with `trashed: true`. `message` needs `where.conv`. Person ids are the principal id of a human or the resident id of an agent. Field types are in the browser-safe [types.ts](src/types.ts).

### Rounds

`sendMessage` and `replyMessage` store the message and answer; they never wait for an Agent, memory, or a model. The Agents the message is for form the conversation's round, and a background job of that round delivers to each of them. Both actions take `requestId`, an id the caller makes for one send and repeats on a retry, so one send stores one message.

The `group` entity carries the round as `floorQueue`: `agents` in the order they were named, each with a `phase` (`queued`, `starting`, `running`, `waiting-approval`, `done`, `failed`, `stopped`, `interrupted`), the time the phase began, its Session, and for an early end a `reason`; `waiting` (the queued ones) and `round` (the id of the round). Its `rev` rises with every change. Up to `agentsAtOnce` Agents work at the same time. An Agent waiting for an approval of its own turn takes none of these places; an approval of another Session does not count. A message a person writes during a round adds to it and removes nothing.

A group entity carries `nextRecipients`, the Agents that a message mentioning and naming nobody reaches. The group's reply rule decides: `all` reaches every Agent, `mention` none, and `lead` the Agent a person addressed alone last, else the one that spoke last, else the lead. A reply to an Agent's message reaches that Agent under every rule. A conversation entity carries `agentSessions`, the Session in which each Agent answers there, so a client can show the right Agent beside that Session.

An Agent that mentions teammates in a reply hands work to them. They start after its turn ends, and when all of them are finished the same Agent gets one more turn with how each one ended. A named teammate that is already working on an earlier message receives the new one in its running turn; one working on the same message beside the author does not, so a remark between them asks for nothing.

`stopChannelAgents` stops the round, or with `resident` one Agent of it. When it answers, nothing of what it stopped is queued, deliveries under way are aborted, and every live turn has its stop signal. `continueRound` `{ conv, round, resident? }` starts the interrupted, failed, and stopped turns again, and an Agent that handed work to one of them gets the results once more when they are all finished; it answers `round.superseded` when a newer round exists and `round.nothing-to-continue` when no turn ended early. Rounds are stored, and after a restart every unfinished turn shows `interrupted` until someone continues it.

### Actions

- Groups: `createGroup`, `createDM`, `inviteToGroup`, `leaveGroup`, `renameGroup`, `updateGroup` (name, goal, who replies, handoff limit; `{ id, name }` renames as it did when the name was an alias of `renameGroup`), `setGroupLead`, `deleteGroup`, `restoreGroup`, `stopChannelAgents`, `continueRound`. `allowHandoffs` lets a person continue a capped handoff thread and refuses agents without asking for approval; it has no undo. Undoing `updateGroup` writes back only the settings that change wrote. `forwardMessage` posts a copy that quotes the original: it follows edits while its author can read the original, keeps its stored text once they cannot, and shows as deleted, with no stored text readable, while the original is deleted. Activity rows about a deleted message, or one the viewer cannot read, carry no excerpt; restoring the message brings it back. Rows recorded before a sent message's id was stored name no message, cannot be matched to one, and keep their excerpt. An agent may change a group's name and goal through `updateGroup`; `maxHops` and `replyMode` are refused. Undoing the removal of a lead makes that agent the lead again. The sender must still be a member of every target of `forwardMessage`, and when one copy fails the copies already posted are withdrawn; agents that already received one keep it in their Session.
- Messages: `sendMessage`, `replyMessage`, `editMessage`, `deleteMessage`, `restoreMessage`, `toggleReaction`, `pinMessage`, `readAttachment`. `readAttachment` takes a message id and an attachment id and returns that one file's name, media type, and base64 data. It takes the same access as reading the message, refuses a deleted message or a copy whose original is deleted, writes no activity row, and also serves a member who may only read the Space.
- Sessions: `createSession`, `renameSession`, `closeSession`, `reopenSession`, `createCheckpoint`, `deleteCheckpoint`, `requestRevert`, `reopenCheckpoint`.
- Inbox: `allowRequest`, `denyRequest`, `answerInbox`, `markInboxRead`, `snoozeInbox`, `dismissInbox`, `restoreInboxItem`. `answerInbox` takes `text` or `choice` for one question, and `answers` with one entry per question for several.
- Allowances: `grantAllowance`, `revokeAllowance`, `useCapability`.
- Agent cluster reads (members only, nothing is written): `querySwarmWork`, `querySwarmTrace`, `searchSwarmWork`.

The work set holds the Sessions, tasks and runs of the Space from the last `swarmWorkDays` days (14), at most `swarmWorkSessions` of them (500), and active goals, projects and automations that have no work yet. One read loads at most `swarmWorkReadBatch` stored Session logs (40) that it has not seen, newest first, opens no further one after `swarmWorkReadMs` milliseconds (400), and marks the answer `pending` so the page asks again. A page re-reads when the pushed live state changes; `swarmWorkRefreshMs` (4000) is how often it re-reads while running or waiting work has no push, such as an automation run. `searchSwarmWork` reads every log in the window and returns `swarmSearchLimit` matches (50) per step.

`createCheckpoint` saves the workspace files of the bound product Session through `ctx.sessionSnapshots` and keeps the snapshot id in the record's `snapshot` field; `branch: true` only records where a branch starts. `requestRevert` restores those files and keeps the replaced ones as a backup checkpoint; `reopenCheckpoint` restores the backup, and when files changed after the revert it keeps them as another checkpoint. It reopens only checkpoints of the same Session that a revert discarded, and removes only the backup made by the revert it undoes, whatever other ids a call names. Checkpoint actions refuse Sessions belonging to another Space with `session.not-found`, and refuse unspaced Sessions for non-managers with `checkpoint.managers-only`. `deleteCheckpoint` of a record with saved files takes the same right as a restore, and an agent needs to be running in that Session; undoing a creation is always open to its creator. An owner's revert first cancels the Session's running turn and keeps its queued input; an agent's call is refused while the turn runs. When another live Session shares the same workspace folder, a restore is refused with `checkpoint.folder-busy` unless that shared folder is idle and the caller opts in. A refusal or a failed restore writes no record and answers with a `checkpoint.*` key. After either restore, the Session's agent and every other live Session sharing that workspace folder receive a `checkpoint-restored` notice in their log unless they made the call themselves; the notice starts no turn. A checkpoint that kept replaced files carries `replacedBy`, and its `title` names the checkpoint restored; for the automatic start checkpoint, `ofStart` is set instead.

`restoreGroup`, `restoreMessage`, `reopenSession`, `deleteCheckpoint`, and `reopenCheckpoint` are the inverses of their counterparts and callable on their own. A request problem comes back as an `invalid` result whose key is the dictionary entry (`group.*`, `message.*`, `inbox.*`) or the owner service's error code (`chat.*`, `inbox.*`, `autonomy.*`).

<a id="understand-the-implementation"></a>
## Understand the implementation

space-chat, human-inbox, and autonomy keep no revision and publish no entity patches. The `RevisionBook` counts every change that reaches `domain/changed`, the Inbox change listener, or `autonomy/allowance-changed`, and `workspaceDomain.announce` publishes the patches to the Spaces of the people the entity concerns. An action reads the revision after the owner service returned, so its undo compares the same revision a later change would move. Each entity has one rising counter, whichever Space announces the change; rows that earlier versions stored per Space count toward it. Counters live in memory and are written behind to the `rev` table.

Any member of a group, human or agent, may delete or restore it, and any member may lead it. With a human lead the group's reply mode still decides which agent answers. An agent that invites a human is treated as sensitive; the same invite of an agent is routine. An agent cannot create a group, grant an allowance, or decide an Inbox item: those calls are `forbidden` and logged. Only members the Inbox approver policy accepts decide approvals, and a decided approval has no undo.

`allowRequest` takes the scopes `once`, `session`, `hour`, and `always`; a high-risk call and a draft no agent wrote take only `once`, and a draft that names no Session takes no `session`. The entity reports these as `onceOnly` and `sessionless`, and a decision given by a stored allowance as `storedAllowance`. When a `session` approval of a requested action finds no open Session of the agent, the action runs, no allowance is stored, and the entity carries `allowanceNotStored`. `useCapability` is sensitive and names its capability. An agent's call runs at once under a stored allowance (`preapproval` calls `allowances.use`), and a call that waits for approval grants the session or hour allowance the member chose when the approval settles. Closing a session revokes its session-scoped allowances.

The entity's `toolCall.similar` carries the phrase that says what a standing answer also allows; it is absent on a call that takes only `once`.

Read marks and snoozes belong to the member. Closed Inbox items count as read for every recipient. `group.unread` comes from the chat read position of the viewer, and a `needs` group has an open Inbox item from its agent. An approval for a connected app or a code review takes its title and explanation from the text those packages write; every other tool approval keeps the title that names the tool, because its text can hold words of the agent.

Storage is the `workspace_comms` domain (version 1) with `rev`, `session`, `checkpoint`, `allowance_unstored`, and `round` tables.

<a id="further-exploration"></a>
## Further Exploration

- [Workspace domain](../workspace-domain/README.md) — kinds, actions, authority, and the change stream.
- [Space chat](../space-chat/README.md) — channels, messages, and delivery to agents.
- [Human inbox](../human-inbox/README.md) — items, decisions, and the approver policy.
- [Autonomy](../autonomy/README.md) — allowances and charter levels.

<a id="model-experience"></a>
## Model Experience

Indirectly, through space-chat, human-inbox, and autonomy, which log their own model-visible changes. The round decides what space-chat writes into `<floor_control>`: the Agent's place in the round, who works at the same time, who gets its result, and, for the Agent that handed work over, how each teammate ended. The package itself adds only the notice after a checkpoint restore.

#### KV Cache effect

Only the notice after a checkpoint restore enters a model request. It is appended at the end of the conversation, so the cached prefix stays valid.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Agent-created groups.** space-chat creates a group only for a human creator, so an agent's `createGroup` is refused.
- **Checkpoint content.** A revert restores workspace files only, not the conversation of the product Session, and needs the Session workbench and a Git work tree. Records without a saved state cannot be reverted to.
- **Older messages.** `message` lists only the latest `historyWindow` messages of a conversation.
- **Pre-`messageId` approval excerpts.** Approval items recorded before `messageId` was stored retain their stored excerpt after the referenced message is deleted.
- **Always.** An approval with scope `always` is passed to human-inbox; the package does not change a charter for a pended capability call.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
