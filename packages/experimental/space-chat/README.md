---
description: "Chat channels, resident chat delivery, bus projection, and card actions that write back to the agent bus."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-space-chat

English | [中文](README.zh.md)

## Summary

People and residents post in channels on a space, list, project, DM, or group. Mentions and covered `respond` duties target residents for delivery; duty admission controls delivery when mounted. Circle bus envelopes appear as cards; reassign, freeze, and escalate call the bus with the human actor. Convert a message into a Space task that keeps a backlink.

Channels can carry a topic. Messages keep the resident and native Session identities of successful deliveries. Transcript access still requires permission for the selected Session.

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
| `channel(channelId, actor)` | Reads one channel, or `undefined` when it is unknown or `actor` is not a member. |
| `channels(actor)` | Lists the channels `actor` belongs to. |
| `postMessage(author, { channelId, content, refs? })` | Stores a message, then delivers to mentioned or duty-covered residents. Returns one delivery result per resident and never throws after the message is stored. |
| `messages(channelId, actor)` | Lists messages in a channel, oldest first. `actor` must be a member. |
| `unreadCounts(actor)` | Counts other authors’ messages after the verified member’s saved read position. |
| `markRead(channelId, through, actor)` | Advances only the verified member’s position to a message in that channel and returns the remaining count. |
| `convertToTask(messageId, actor, spaceId, title?)` | Creates a Space task whose body includes `chat_message:<id>` and records a task ref. `actor` must be a channel member and `spaceId` the channel's space. A message that already has a task returns it. |
| `handoffRun(messageId, resident, actor)` | Queues the original request through a matching duty for another channel resident. A successful delivery adds the recipient’s Session to the original message. |
| `reassign(messageId, owner, actor)` | Sends `handoff` on the mirrored thread and changes the linked agent task owner. Reports `taskWrite: 'failed'` when the send succeeded but the task write did not. |
| `freeze(messageId, reason, actor)` | Freezes the mirrored bus thread. |
| `escalate(messageId, actor)` | Sends `escalate` on the mirrored thread. |
| `projectEnvelope(envelope)` | Mirrors a stored envelope into projecting channels. The plugin registers this on `agentBus.onEnvelope`. |
| `stop()` | Rejects later calls. |

<a id="understand-the-implementation"></a>
## Understand the implementation

Domains `chat_channel` and `chat_message` are separate. A transaction never writes both. A channel stores `id`, `scope`, `members`, and optional `projectionOf`. A message stores `id`, `channelId`, `author`, `content`, `refs`, optional `envelopeId`, `createdAt`, and optional `editedAt`.

The independent `chat_read` domain stores one message position per human principal and channel. Before a position is saved, other authors’ messages are unread. Positions advance in timeline order by creation time and message ID. Repeated or older acknowledgments keep the saved position.

Files selected in Chat are stored atomically with the message that carries them. The Chat controller limits each post to six files and 1 MiB of decoded bytes in total. A file read requires current membership in the channel that contains the message. Canonical content references use the source’s current access rules.

`postMessage` requires the author to be a channel member, and that verified `author` is the only identity stored: nothing in the request can set it. A `task` ref in the request is rejected; only `convertToTask` writes one. A `signal` ref in the request is also rejected: no package creates signal records, and stored messages and bus threads that hold one stay readable. Mentions use `@agent:<residentId>` and target channel members. A channel member whose charter has a `respond` duty with a `chat` trigger matching `channelId`, `ref`, or `scopeKind` plus `scopeRef` is also a target. The author is skipped. Each target gets exactly one delivery path. With `ctx.duties` mounted, each target goes through duty admission as its own `chat` event, and the resident receives the message only when admission is `activated` or `coalesced`; the duty pipeline writes that delivery. A `dropped` (paused, capped, no route) or `deferred` target is skipped. Mentions with `no-route` are also skipped. Without `ctx.duties`, direct mentions are delivered, while residents targeted only by a respond duty are skipped with `duties-unavailable` because admission cannot run. Duty and direct deliveries use topic `chat:` plus the channel id. A direct delivery opens that topic; a running agent receives `steer`, an idle agent `followup`, with source `chat` and `messageId`, `channelId`, and `author`. The result lists one entry per target: `delivered`, `skipped` with a reason, or `failed` with a typed `SpaceChatError` preserving its cause, its phase and whether the outcome is `not-delivered` or `unknown` (a retry can duplicate). Failures are also logged; a logging failure cannot prevent returning the structured result. Target discovery runs before storage, so its failure leaves no message.

A channel with `projectionOf` mirrors a bus envelope when every thread participant is a channel member. Projection is best-effort: it runs after the envelope is stored, a failure is logged and does not undo the envelope, and the chat row id is derived from the channel and envelope so a repeat cannot duplicate it. Reads and card actions require the actor to be a channel member, and card actions also require a human actor and a message with `envelopeId`. `reassign` checks the task store and owner, then sends `handoff`. When the card or envelope names a task, the service then calls `ChatTaskStore.assignTask` for an agent owner. A failed task write cannot undo the sent handoff, so the result reports `taskWrite: 'failed'` with a typed `taskError` (`task-write-failed`) preserving the cause. The task owner write may have taken effect before failing; inspect the task before retrying. A human owner fails with `task-owner-seam` before anything is sent. The write is `ctx.spaceRegistry.saveTask(pageId, expectedRevision, { ownerPrincipalId })`.

`convertToTask` uses `ctx.spaceRegistry` when no `taskStore` option is passed. It requires a channel with scope `space` whose `ref` equals `spaceId` (`space-mismatch` otherwise), so other scope kinds cannot convert. Concurrent calls for one message share one task; later calls return its existing task reference. If the task is created but the backlink write fails, the result has `backlink: 'failed'` and the task id. That result is retained for later calls during this service lifetime to prevent duplicate tasks; after restart, a missing backlink requires reconciliation before retrying. The default adapter creates a `kind: task` page and writes `assigneeAgentId` for an agent owner.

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

- **Duty framing.** With `ctx.duties` mounted, an admitted resident receives the duty pipeline's `duty-trigger` message with the raw chat text, not the `chat` frame or source. Only direct mentions without duties use the `chat` frame.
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
