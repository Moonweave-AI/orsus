---
description: "Chat channels, resident chat delivery, bus projection, and card actions that write back to the agent bus."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-space-chat

English | [中文](README.zh.md)

## Summary

People and residents post in channels on a space, list, project, DM, or group. A mention or a covered `respond` duty delivers the post as a `user/message` with source kind `chat`. Circle bus envelopes appear as cards; reassign, freeze, and escalate call the bus with the human actor. Convert a message into a Space task that keeps a backlink.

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

Mount this package with `ctx.residents`, `ctx.agentBus`, and `ctx.storageDomain`. `ctx.duties` and `ctx.spaceRegistry` are optional.

```yaml
- name: '@moonweaveai/dsh-experimental-space-chat'
```

The package has no config fields.

### Service

| Method | Purpose |
|---|---|
| `createChannel({ scope, members, projectionOf? })` | Stores a channel. `scope.kind` is `space`, `list`, `project`, `dm`, or `group`. |
| `channel(channelId)` | Reads one channel, or `undefined`. |
| `channels()` | Lists stored channels. |
| `postMessage(author, { channelId, content, refs? })` | Stores a message, builds a `TriggerEvent` of kind `chat`, and delivers mentioned or duty-covered residents. |
| `messages(channelId)` | Lists messages in a channel, oldest first. |
| `convertToTask(messageId, actor, spaceId, title?)` | Creates a Space task whose body includes `chat_message:<id>` and records a task ref. |
| `reassign(messageId, owner, actor)` | Sends `handoff` on the mirrored thread and changes the linked agent task owner. |
| `freeze(messageId, reason, actor)` | Freezes the mirrored bus thread. |
| `escalate(messageId, actor)` | Sends `escalate` on the mirrored thread. |
| `projectEnvelope(envelope)` | Mirrors a stored envelope into projecting channels. The plugin registers this on `agentBus.onEnvelope`. |
| `stop()` | Rejects later calls. |

<a id="understand-the-implementation"></a>
## Understand the implementation

Domains `chat_channel` and `chat_message` are separate. A transaction never writes both. A channel stores `id`, `scope`, `members`, and optional `projectionOf`. A message stores `id`, `channelId`, `author`, `content`, `refs`, optional `envelopeId`, `createdAt`, and optional `editedAt`.

`postMessage` requires the author to be a channel member. Mentions use `@agent:<residentId>`. A resident whose charter has a `respond` duty with a `chat` trigger matching `channelId`, `ref`, or `scopeKind` plus `scopeRef` is also a target. The author is skipped. The service then calls `ctx.duties.deliver` when duties are mounted, and always opens topic `chat:` plus the channel id for each target. A running agent receives `steer`; an idle agent receives `followup`. The message source is `chat` with `messageId`, `channelId`, and `author`.

A channel with `projectionOf` mirrors a bus envelope when every thread participant is a channel member. Card actions require a human actor and a message with `envelopeId`. `reassign` sends `handoff`. When the card or envelope names a task, the service also calls `ChatTaskStore.assignTask` for an agent owner. A human owner fails with `task-owner-seam`. The write is `ctx.spaceRegistry.saveTask(pageId, expectedRevision, { ownerPrincipalId })`.

`convertToTask` uses `ctx.spaceRegistry` when no `taskStore` option is passed. The default adapter creates a `kind: task` page and writes `assigneeAgentId` for an agent owner.

<a id="further-exploration"></a>
## Further Exploration

- [Space platform](../../../docs/subsystems/space-platform.md) — records, delivery, and card actions.
- [Agent bus](../agent-bus/README.md) — envelopes that projecting channels mirror.
- [Duty](../duty/README.md) — admission of `TriggerEvent` kind `chat`.

<a id="model-experience"></a>
## Model Experience

### Chat message

#### What the model sees

A resident's work thread receives one logged text block. The labels name the author, the channel, and the references. `content_json` is the message text.

##### Chat frame

```markdown
[CHAT MESSAGE]
author_json: {"kind":"human","principal":"<principal>"}
channel: <channel id>
references_json: []
content_json: "<content>"
```

#### Token effect

The frame is one user message on the recipient thread. Provider tokens from that turn are not charged to the chat package.

#### KV Cache effect

Delivery appends one message after the thread's existing history. It does not replace earlier messages. A later edit of the stored chat row does not rewrite the already delivered frame.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Duty framing.** `duties.deliver` records admission. This package also writes the `chat` source message. When duty admission activates the same resident, that pipeline still frames a `duty-trigger` message. Changing duty execution requires editing the duty package.
- **Circle membership.** Projection tests channel `members`, not a live org circle roster. `projectionOf` names the circle the channel represents.
- **Human task owner.** Card reassignment updates the bus thread for any owner. A human owner is `ctx.spaceRegistry.saveTask(pageId, expectedRevision, { ownerPrincipalId })`. This package calls `ctx.spaceRegistry.updatePage(pageId, { assigneeAgentId })` for agent owners only.
- **Task create.** The RPC writes a Space task page through `createPage`. It does not edit project-graph.
- **Session snapshot.** `chat` is a merge-extensible `MessageSourceMap` member. Historical readers keep unknown kinds. This package does not record a live session snapshot.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
