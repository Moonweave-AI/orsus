---
description: "Envelopes, threads, and delivery limits between resident agents, circles, and humans."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-agent-bus

English | [中文](README.zh.md)

## Summary

`ctx.agentBus` carries envelopes between residents, circles, and humans. Each envelope belongs to a thread. The service assigns `hop` and `causedBy`. A resident receives the envelope as a `user/message` with source kind `bus_envelope`. A human receives an inbox item.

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

Mount this package with `ctx.residents`, `ctx.humanInbox`, and `ctx.storageDomain`. Circle membership and coordinator lookup come from a registered directory. When `ctx.org` is mounted, the plugin registers one that expands circle roles and open assignments; it names no coordinator or owner.

```yaml
- name: '@moonweaveai/orsus-experimental-agent-bus'
  config:
    maxHop: 6
    perThreadTokenBudget: 200000
    perPairMessagesPerHour: 30
```

| Field | Default | Meaning |
|---|---|---|
| `maxHop` | `6` | A reply whose hop is greater than this is escalated instead of delivered. |
| `perThreadTokenBudget` | `200000` | Provider tokens from turns caused by envelopes in the thread. Crossing it freezes the thread. |
| `perPairMessagesPerHour` | `30` | Messages one sender may address to one recipient in the last hour. |

A non-integer or non-positive value fails when the loader validates the config. The generated [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-experimental-agent-bus) lists the fields.

### Service

| Method | Purpose |
|---|---|
| `openThread(sender, { topic, participants, budgetRef, requestKey? })` | Stores an open thread. Circles expand to current members. The sender is included. Trusted Host callers can retry a keyed request without creating another thread. |
| `send(sender, draft, origin?)` | Delivers one envelope. `from`, `hop`, and `causedBy` on the draft are rejected. |
| `freeze(threadId, reason, actor)` | Freezes an open thread. A human, the starter, or the starter's coordinator may call it. |
| `unfreeze(threadId, actor)` | Opens a frozen thread. The same actors may call it. |
| `hopLimit()` | Returns the configured hop limit, past which a send is escalated. |
| `isResidentRevoked(resident)` | Reads whether offboarding still bars new Bus work for this resident. |
| `thread(threadId)` | Reads one thread, or `undefined`. |
| `threads(participant)` | Lists that member's threads, newest first. |
| `read(threadId, reader)` | Reads the thread and its envelopes for a participant. |
| `activity(threadIds)` | Reads the latest delivery metadata and configured hop limit for selected threads. Host consumers authorize each thread and endpoint before disclosure. |
| `triggering(sessionId, sender)` | The envelope that session may reply to, if the sender was a delivered recipient. |
| `onEnvelope(listener)` | Called after delivery records are stored. |
| `registerHopLimit(source)` | Adds a function from a thread to a chosen hop limit or `undefined`. A thread's limit is the highest of `maxHop` and every answer, so only the threads a source answers for are extended; space-chat registers one for groups that chose their own limit. |
| `registerTrustSource(source)` | Adds a function from a sending Session id to `internal`, `untrusted`, or undefined. `send` with an `origin` Session stamps the first answer on the stored envelope as `trust`; the taint package registers one. |
| `registerDirectory(directory)` | Supplies `members`, `coordinatorOf`, and `owner`. |
| `observe(session, event)` | The plugin registers this on `session/event` to charge tokens. |

<a id="understand-the-implementation"></a>
## Understand the implementation

`revokeResident` durably denies resident sends and delivery and removes thread subscriptions; `restoreResident` permits new work without restoring old subscriptions. Host-only `handoff` stores a notification under a durable operation key and rejects conflicting reuse. It honors thread and pair limits. A failed delivery retries the retained envelope; an interrupted delivery receipt can cause repeated delivery.

Domains `bus_thread` and `bus_envelope` are separate. A transaction never writes both. `bus_thread` stores `id`, `topic`, `participants`, `starter`, `budgetRef`, `state` (`open`, `frozen`, or `closed`), `tokensUsed`, `createdAt`, and the freeze reason when the thread is frozen. `bus_envelope` stores the envelope, its optional `trust` stamp, delivery receipts, and token charges.

For each resident recipient the service calls `ctx.residents.openThread(recipient, topicKey)` with topic key `bus:` plus the thread id, then queues the framed message. A running agent receives it with `steer`. An idle agent receives it with `followup`, which wakes a resumed session. A human recipient gets an inbox item from `ctx.humanInbox`: its title is the first line of the message, and its body adds the rest, the deadline, and the references. `hop` starts at 0. A reply uses the causing envelope's hop plus one and sets `causedBy` from that envelope. AgentLoop runtime-context snapshots preserve the reply cause and token attribution.

The service rejects a reply whose causing act is `inform` or `accept`, a directed pair over `perPairMessagesPerHour`, and a draft that includes `from`, `hop`, or `causedBy`. A causal chain that repeats a directed pair freezes the thread. A hop above `maxHop` is not delivered; the service sends an `escalate` envelope to the starter's coordinator, the directory owner, or a human starter. Token totals come from assistant steps of turns whose user message source is `bus_envelope`. Crossing `perThreadTokenBudget` freezes the thread.

### A2A field mapping

This table is the field mapping for a later A2A adapter. The bus does not speak A2A.

| Envelope | A2A Message or Task |
|---|---|
| `id` | `Message.messageId` |
| `threadId` | `Message.contextId` and `Task.contextId` |
| `from` | `Message.role` `agent` or `user`, and `Message.metadata.sender` |
| `to` | `Message.metadata.to` |
| `act` | `Message.metadata.act`. `request`, `cfp`, `bid`, and `meeting` map to task state `working`. `accept`, `award`, and `handoff` map to `completed`. `reject` maps to `rejected`. `inform` is a message without a new task state. `escalate` maps to `input-required`. |
| `content` | one text part |
| `refs` of kind `task` | `Message.referenceTaskIds` |
| other `refs` | `Message.metadata.refs` |
| `deadline`, `priority`, `hop`, `causedBy`, `budgetRef` | `Message.metadata` of the same names. `causedBy` is the causing `messageId`. |
| thread `open` | task state `working` |
| thread `frozen` | task state `input-required` |
| thread `closed` | task state `completed` |

<a id="further-exploration"></a>
## Further Exploration

- [Agent bus subsystem](../../../docs/subsystems/agent-bus.md) — records, delivery, and limits.
- [tool-agent-bus](../tool-agent-bus/README.md) — the model tools.
- [Human inbox](../human-inbox/README.md) — items created for human recipients.

<a id="model-experience"></a>
## Model Experience

### Bus envelope

#### What the model sees

A resident's work thread receives one logged text block. The labels name the sender, the act, the thread, and the references. `content_json` is the message text. `hop` is assigned by the service.

##### Envelope frame

```markdown
[BUS ENVELOPE]
sender_json: {"kind":"agent","resident":"<resident id>"}
act: <act>
thread: <thread id>
references_json: []
deadline_json: null
priority_json: null
hop: <number>
content_json: "<content>"
```

#### Token effect

The frame is one user message on the recipient thread. Provider tokens from that turn are added to the bus thread. The first envelope observed in an open turn pays for that whole turn; an envelope that arrives while a turn is open and already paid for, or between turns, pays from the next turn. Crossing the thread budget freezes later sends.

#### KV Cache effect

Delivery appends one message after the thread's existing history. It does not replace earlier messages. A freeze changes whether a later send is accepted. It does not rewrite the log.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Directory.** Circle expansion and coordinator lookup use `registerDirectory`. Without it, a circle target fails and hop escalation uses a human starter or fails.
- **Resident open.** `openThread` on the resident service takes the resident and the topic key `bus:` plus the thread id. The envelope is the delivered message.
- **Token total.** The charge uses `totalTokens` when the provider reported it, otherwise input, output, and cache tokens. The next charge for that thread recomputes the sum from stored charges.
- **Loops.** A repeated directed pair in one causal chain freezes the thread. Similarity of unrelated wording is left to the watchdog.
- **Closed threads.** The service does not close a thread. A stored `closed` thread rejects send, freeze, and unfreeze.
- **Escalation.** An `escalate` envelope is not a reply cause. The next send from that session starts a new thread.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
