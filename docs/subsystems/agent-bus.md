# Agent bus

English | [中文](agent-bus.zh.md)

The agent bus delivers envelopes between residents, circles, and humans. `ctx.agentBus` is the service. The [package reference](../../packages/experimental/agent-bus/README.md) records configuration, the A2A field mapping, and limits. Threads and envelopes are stored in separate domains, `bus_thread` and `bus_envelope`.

## Identities

`ThreadId`, `EnvelopeId`, and `CircleId` are string [brands](core.md#branded-ids). A `BusTarget` is a resident, a human, or a circle. Circle members are resolved by a directory registered with `registerDirectory`.

## Threads

`openThread(sender, { topic, participants, budgetRef })` stores an open thread. Circles in `participants` expand to the members returned at that moment. The starter is included. `state` is `open`, `frozen`, or `closed`. The service does not close a thread. A stored `closed` thread rejects send, freeze, and unfreeze.

`freeze` and `unfreeze` accept a human, the starter, or the starter's coordinator. `threads(participant)` lists that member's threads, newest first. `read` returns the thread and its envelopes, oldest first, and rejects a reader who is not a participant.

## Envelopes

`send(sender, draft, origin?)` rejects a draft that includes `from`, `hop`, or `causedBy`. The sender is the `sender` argument. When `origin` names a session whose latest bus message was delivered to that sender, and that message's act is not `escalate`, the send is a reply: `hop` is the cause's hop plus one and `causedBy` is that envelope. Otherwise `hop` is 0 and the caller supplies `threadId`.

A reply to `inform` or `accept` is rejected. A directed pair with `perPairMessagesPerHour` messages in the last hour is rejected. A causal chain that already contains the same sender and recipient freezes the thread. A hop greater than `maxHop` is not delivered to `draft.to`. The service sends an `escalate` envelope to the starter's coordinator, then the directory owner, then a human starter.

<a id="envelope-message"></a>
## Envelope message

For each resident recipient the service calls `ctx.residents.openThread(recipient, topicKey)` with topic key `bus:` plus the thread id. A running agent receives the message with `steer`. An idle agent receives it with `followup`. The message source is `bus_envelope` with `envelopeId`, `threadId`, `act`, and `sender`. The text frame names the sender, act, thread, and references. A human recipient gets an inbox item through `ctx.humanInbox`: `mention` for an ordinary act and `alert` for `escalate`.

## Token budget

`observe` is registered on `session/event`. An assistant step is charged to the thread when that turn's user message source is `bus_envelope`. The charge prefers `totalTokens` and otherwise adds input, output, and cache tokens. `tokensUsed` above `perThreadTokenBudget` freezes an open thread.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxa2apeers--a2apeerclient"></a>

### `ctx.a2aPeers` — `A2aPeerClient`

Service of calls to configured external A2A agents. Every call passes the authorizer first; a denied call sends no request and throws `peer-denied`. The plugin's authorizer denies calls of a resident under an autonomy cap (`ctx.autonomyCaps`).

```ts cordis-catalog
/**
 * Send one message to a peer.
 * @param peer - name of a configured peer.
 * @param message - text and optional continuation.
 * @param options - calling resident.
 * @returns the task the peer returned.
 * @throws A2aError `peer-denied`, `peer-unknown`, `peer-credential-missing`, `peer-unreachable`, `peer-rejected`,
 *   or `peer-response-invalid`.
 */
sendMessage(peer: string, message: PeerMessage, options?: PeerCallOptions): Promise<PeerTaskResult>

/**
 * Read one task from a peer.
 * @param peer - name of a configured peer.
 * @param taskId - task id the peer returned.
 * @param options - calling resident.
 * @returns the task.
 * @throws A2aError as {@link A2aPeerClient.sendMessage} does.
 */
getTask(peer: string, taskId: string, options?: PeerCallOptions): Promise<PeerTaskResult>

/**
 * Ask a peer to cancel one task.
 * @param peer - name of a configured peer.
 * @param taskId - task id the peer returned.
 * @param options - calling resident.
 * @returns the task after the request.
 * @throws A2aError as {@link A2aPeerClient.sendMessage} does.
 */
cancelTask(peer: string, taskId: string, options?: PeerCallOptions): Promise<PeerTaskResult>
```

Source: [`packages/experimental/a2a/src/client.ts`](../../packages/experimental/a2a/src/client.ts)

<a id="ctxagentbus--agentbusservice"></a>

### `ctx.agentBus` — `AgentBusService`

Agent bus Service Definition. The provider stores threads and envelopes and delivers them; tools and hosts call it on behalf of a member.

```ts cordis-catalog
/**
 * Read whether a resident is barred from new Bus work.
 * @param resident - resident whose current Bus authorization is checked.
 * @returns true when offboarding revoked the resident's access and fresh approval has not restored it.
 */
isResidentRevoked(resident: import('@moonweaveai/dsh-experimental-resident/types').ResidentId): boolean

/**
 * Durably deny sends and delivery for a departing resident and remove thread subscriptions.
 * @param resident - identity whose access to revoke; repeating the call is harmless.
 */
revokeResident(resident: import('@moonweaveai/dsh-experimental-resident/types').ResidentId): Promise<void>

/**
 * Allow newly approved bus work; historical thread subscriptions stay removed.
 * @param resident - identity covered by a new approval verified by the caller.
 */
restoreResident(resident: import('@moonweaveai/dsh-experimental-resident/types').ResidentId): Promise<void>

/**
 * Persist one handoff envelope under a durable operation key before ownership changes.
 * Retry preserves its envelope identity; delivery may repeat after an interrupted receipt write.
 * @param key - durable notification identity.
 * @param sender - trusted coordinator initiating the handoff.
 * @param draft - handoff content on an existing thread.
 * @returns committed notification; conflicting reuse rejects without replacing it.
 */
handoff(key: string, sender: MemberRef, draft: BusDraft): Promise<BusEnvelope>

/**
 * Open a thread. Circles in `participants` expand to their current members.
 * @param sender - member opening the thread. Stored as the starter and included in `participants`.
 * @param request - topic, participants, and budget account.
 * @returns the stored thread. Reusing a key returns the same id and rejects a different request.
 * @throws BusError `topic-invalid` when the topic is blank.
 * @throws BusError `budget-invalid` when `budgetRef` is blank.
 * @throws BusError `directory-required` when a circle is named and no directory is registered.
 * @throws BusError `circle-empty` when a circle has no current members.
 * @throws BusError `stopped` when the service has stopped.
 */
openThread(sender: MemberRef, request: OpenThreadRequest): Promise<BusThread>

/**
 * Validate and deliver one envelope. Hop and `causedBy` come from the
 * causing envelope on `origin`, never from `draft`.
 * @param sender - member the envelope is from.
 * @param draft - target, act, and content. `from`, `hop`, and `causedBy` are rejected.
 * @param origin - session whose current bus envelope caused this send, when it is a reply.
 * @returns the delivered envelope, or the escalation envelope when hop exceeds the limit.
 * @throws BusError when the send is rejected or delivery fails. A loop or an exhausted token budget freezes the thread first.
 */
send(sender: MemberRef, draft: BusDraft, origin?: SessionId): Promise<SendReceipt>

/**
 * Freeze an open thread. A human, the starter, or the starter's coordinator may freeze it.
 * @param threadId - thread to freeze.
 * @param reason - non-empty explanation stored on the thread.
 * @param actor - who is freezing it.
 * @returns the frozen thread.
 * @throws BusError `freeze-forbidden` when `actor` may not freeze it.
 * @throws BusError `thread-frozen` or `thread-closed` when the thread is not open.
 * @throws BusError `thread-not-found` when the id is unknown.
 */
freeze(threadId: ThreadId, reason: string, actor: MemberRef): Promise<BusThread>

/**
 * Open a frozen thread again.
 * @param threadId - thread to open.
 * @param actor - who is unfreezing it. The same members who may freeze may unfreeze.
 * @returns the open thread.
 * @throws BusError `not-frozen` when the thread is open.
 * @throws BusError `thread-closed` when the thread is closed.
 */
unfreeze(threadId: ThreadId, actor: MemberRef): Promise<BusThread>

/**
 * Read one thread.
 * @param threadId - thread to read.
 * @returns the thread, or `undefined` when none has that id.
 */
thread(threadId: ThreadId): BusThread | undefined

/**
 * List threads that include a member, newest first.
 * @param participant - member whose threads to list.
 * @returns matching threads.
 */
threads(participant: MemberRef): readonly BusThread[]

/**
 * Read a thread and its envelopes for a participant.
 * @param threadId - thread to read.
 * @param reader - member who must be a participant.
 * @returns the thread and its envelopes, oldest first.
 * @throws BusError `not-participant` when `reader` is not on the thread.
 * @throws BusError `thread-not-found` when the id is unknown.
 */
read(threadId: ThreadId, reader: MemberRef): BusThreadTranscript

/**
 * Read the most recent envelope metadata on each requested thread. A Host caller serving a user must
 * authorize the thread and every endpoint before disclosure. Results omit message text and delivery errors.
 * @param threadIds - authorized candidate thread ids.
 * @returns the latest recorded activity for threads with envelopes.
 */
activity(threadIds: ReadonlySet<ThreadId>): ReadonlyMap<ThreadId, BusThreadActivity>

/**
 * The envelope a session may reply to.
 * An `escalate` envelope is not a reply cause. A session that is not a delivered recipient gets `undefined`.
 * @param sessionId - session that received a bus envelope.
 * @param sender - member who would reply.
 * @returns the cause, or `undefined` when this session should start a new chain.
 */
triggering(sessionId: SessionId, sender: MemberRef): BusTrigger | undefined

/**
 * Observe envelopes after delivery records are stored.
 * @param listener - called with the stored envelope. It must not mutate the record.
 * @returns a disposer that removes the listener.
 */
onEnvelope(listener: BusEnvelopeListener): () => void

/**
 * Register circle membership and escalation targets.
 * @param directory - directory the organization package supplies.
 * @returns a disposer that restores the previous directory.
 */
registerDirectory(directory: BusDirectory): () => void

/**
 * Record one committed session event. The plugin registers this on `session/event`.
 * Token charges apply when the turn's user message source is `bus_envelope`.
 * AgentLoop runtime-context snapshots preserve the reply cause and paying envelope.
 * An envelope observed while no turn is open, or while the open turn already has a charged envelope,
 * is charged from the next `turn/start`. Turns whose user message is not a bus envelope are not charged.
 * @param session - session that appended the event.
 * @param event - the appended event.
 */
observe(session: BusSessionRef, event: SessionEvent): Promise<void>
```

Types: [MemberRef](resident.md) · [ResidentId](resident.md) · [SessionEvent](session.md) · [SessionId](core.md)

Source: [`packages/experimental/agent-bus/src/types.ts`](../../packages/experimental/agent-bus/src/types.ts)
<!-- END GENERATED cordis-surface -->
