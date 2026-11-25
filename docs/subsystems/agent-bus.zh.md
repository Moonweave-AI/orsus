# 智能体总线

[English](agent-bus.md) | 中文

智能体总线在常驻智能体、圈子和人之间投递信封。`ctx.agentBus` 是该服务。[包参考](../../packages/experimental/agent-bus/README.zh.md)记录配置、A2A 字段映射和限制。线程和信封分别存在域 `bus_thread` 和 `bus_envelope` 中。

## 身份

`ThreadId`、`EnvelopeId` 和 `CircleId` 是字符串[品牌](core.zh.md#branded-ids)。`BusTarget` 是常驻智能体、人或圈子。圈子成员由 `registerDirectory` 注册的目录解析。

## 线程

`openThread(sender, { topic, participants, budgetRef })` 保存一个打开的线程。`participants` 中的圈子展开为当时返回的成员。发起者包含在内。`state` 是 `open`、`frozen` 或 `closed`。服务不会关闭线程。已保存的 `closed` 线程会拒绝发送、冻结和解冻。

`freeze` 和 `unfreeze` 接受人、发起者或发起者的协调人。`threads(participant)` 列出该成员的线程，最新的在前。`read` 返回线程及其信封，最早的在前，并拒绝不是参与者的读者。

## 信封

`send(sender, draft, origin?)` 拒绝包含 `from`、`hop` 或 `causedBy` 的草稿。发送者是 `sender` 参数。当 `origin` 指向的会话最近一条总线消息已投递给该发送者，且该消息的动作不是 `escalate` 时，这次发送是回复：`hop` 是原因的 hop 加一，`causedBy` 是那封信封。否则 `hop` 为 0，由调用者提供 `threadId`。

对 `inform` 或 `accept` 的回复会被拒绝。最近一小时内达到 `perPairMessagesPerHour` 的有向对会被拒绝。因果链中已经出现同一发送者和接收者时，线程被冻结。跳数大于 `maxHop` 的信封不会投递给 `draft.to`。服务依次向发起者的协调人、目录所有者、人类发起者发送一封 `escalate` 信封。

<a id="envelope-message"></a>
## 信封消息

对每个常驻接收者，服务以主题键 `bus:` 加线程 id 调用 `ctx.residents.openThread(recipient, topicKey)`。正在运行的 Agent 用 `steer` 接收消息。空闲的 Agent 用 `followup` 接收。消息来源是 `bus_envelope`，包含 `envelopeId`、`threadId`、`act` 和 `sender`。文本框写出发送者、动作、线程和引用。人类接收者通过 `ctx.humanInbox` 得到一条收件箱事项：普通动作是 `mention`，`escalate` 是 `alert`。

## Token 预算

`observe` 注册在 `session/event` 上。当回合的用户消息来源是 `bus_envelope` 时，该助手步骤计入线程。记账优先使用 `totalTokens`，否则把输入、输出和缓存 token 相加。`tokensUsed` 超过 `perThreadTokenBudget` 会冻结打开的线程。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [MemberRef](resident.zh.md) · [ResidentId](resident.zh.md) · [SessionEvent](session.zh.md) · [SessionId](core.zh.md)

Source: [`packages/experimental/agent-bus/src/types.ts`](../../packages/experimental/agent-bus/src/types.ts)
<!-- END GENERATED cordis-surface -->
