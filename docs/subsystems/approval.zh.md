# 用户审批

[English](approval.md) | 中文

[orsus-user-approval](../../packages/interaction/user-approval) 的用户审批 seam 回答一个问题：这个具体操作是否可以继续？它拥有共享的请求/结果词汇、`ctx.approval` 分发服务、`approval/request` 应答者 waterfall（瀑布式事件）、仅记录日志的审计事件对，以及按会话的 `ask`/`never` 策略。UI 通道可以提供人类应答者；[ACP（Agent Client Protocol）自动化桥接层](../../packages/acp/acp)为其拥有的 agent（智能体）提供一次性机器决策。调用方如 [orsus-tools](../../packages/core/tools) 和 [orsus-tool-bash](../../packages/shell/tool-bash) 消费闭合的结果，除非结果为 `allowed-once`，否则一律拒绝。

源码：[`packages/interaction/user-approval/src/index.ts`](../../packages/interaction/user-approval/src/index.ts)

## 标识与结果

每个请求都会获得一个全新的 `ApprovalRequestId`。该品牌类型将 `approval/asked` 与 `approval/decided` 审计事件配对，同时不会让审批 id 与工具调用 id 或 agent/会话 id 互换。

```ts type-equiv
/**
 * Pairs one `approval/asked` audit event with its `approval/decided`.
 * Service-issued (one fresh id per {@link ApprovalService.request} call).
 */
type ApprovalRequestId = Branded<'ApprovalRequestId'>
```

`ApprovalOutcome` 是闭合的，且失败时拒绝。`allowed-once` 仅授权所询问的那一个操作；调用方对 `rejected`、`cancelled` 和 `unavailable` 均执行拒绝。缺失、不负责该请求、抛异常或不合规的应答者会产生 `unavailable`，而非放行。

```ts type-equiv
/**
 * Closed approval outcomes: a one-shot grant, explicit rejection, withdrawn
 * request, or unavailable answerer. Callers fail closed on `unavailable`.
 */
type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
```

## 按会话策略

`ApprovalPolicy` 决定在交互式应答者运行之前发生什么。`ask` 委托给组合的应答者链，链的无应答默认值为 `unavailable`；`never` 确定性地返回 `rejected`，不分发任何应答者。生效值为会话日志中最后一条 `approval/policy` 事件，回退到服务配置。消费方通过 `ctx.approval.effectivePolicy(session)` 读取；`setApprovalPolicy(session, policy)` 是唯一的写入路径，因此回放能重建覆盖值。

```ts type-equiv
/**
 * A session's approval policy — what happens to an {@link ApprovalService}
 * ask BEFORE any interactive answerer sees it:
 *
 * - `'ask'` (the default) — delegate to the composed answerers; with none
 *   composed the chain falls through to the fail-closed `'unavailable'`.
 * - `'auto'` — smart auto-approval mode: low-risk actions may be approved by
 *   policy gates before reaching this service, while escalated requests still
 *   delegate to the composed answerers (fail-closed without one).
 * - `'never'` — never prompt anyone: every ask resolves `'rejected'`
 *   deterministically. The strict headless stance (CI, unattended runs) and
 *   the policy whose outcome is knowable without asking.
 */
type ApprovalPolicy = 'ask' | 'auto' | 'never'
```

两种策略都会将各自完整的当前含义贡献给缓存安全的运行时上下文快照。带来源的 `user/message` 是持久化且模型可见的输入；审批状态变化时，会在保留的历史后追加一份新的完整快照，而不触碰承载渲染后系统提示词的 `system/message` 节点。

## 审批请求

`ApprovalRequest` 以足够精确的方式标识 agent 和工具操作，以便路由和审计该问题。它有意省略工具参数：应答者通过 `callId` 将提示附加到已流式输出的工具调用上，而非渲染另一份可能漂移的副本。可选的 `displayReason` 向界面传递请求方提供的本地化字符串；`reason` 仍是审计文本。

```ts type-equiv
/**
 * Readonly same-process permission question. `callId` links to an already
 * presented tool call, so arguments are not duplicated here.
 */
interface ApprovalRequest extends ApprovalRequestEvent {
  /**
   * The agent on whose behalf the question is asked. Routes the question (a
   * UI answerer only answers for agents it owns) and receives the audit
   * events on its session log.
   */
  readonly agent: Agent
  /** The tool the question is about (presentation and audit). */
  readonly toolName: string
  /**
   * The exact tool call being decided, when the asker has one — lets a UI
   * attach the prompt to the tool call it already streamed.
   */
  readonly callId?: ToolCallId
  /** The asker's human-readable explanation of WHY it is asking. */
  readonly reason?: string
  /**
   * Aborting withdraws the question: the request settles `'cancelled'`
   * immediately and a late answer from a still-pending answerer is discarded.
   */
  readonly signal?: AbortSignal
}
```

## 分发与审计

`ctx.approval.request(req)` 要求发起请求的会话处于一个尚未结束的轮次内。它追加 `approval/asked`，获取一个结果，追加对应的 `approval/decided`，然后以该结果完成。`never` 策略在服务内部、waterfall 分发之前强制执行，因此即使后来以 `prepend` 注册的应答者也无法绕过它。应答者在负责处理该请求时返回结果，否则调用 `next()` 委托；第一个应答占据唯一的决策槽位。

审计事件仅写入日志，不进入模型 transcript（文本记录）。模型可见的行为是调用方派生的工具结果与当前运行时上下文快照。服务 dispose（资源释放）时会移除其上下文贡献；应答者监听器独立地通过 effect 绑定到其所属插件。

## 常驻 Agent 审批

实验性的[人类收件箱](../../packages/experimental/human-inbox/README.zh.md)负责处理已有持久化常驻绑定的 Session 发出的请求。它将请求交给人类收件人，并在返回批准结果前再次检查常驻绑定与状态。Session 审计事件仍由审批服务负责。其他包可注册 `InboxRecipientRouter`，为尚未处理的决策条目添加收件人；成为收件人并不授予决定权。

无人值守的激活无法等待该决定。实现了 `suspendToolCall` 与 `consumeContinuation` 的提供方改为保存该调用：条目存入延续（激活 id 与调用参数文本的 SHA-256），激活结束其轮次。批准条目后，完全相同的重复调用被放行一次。`consumeContinuation` 在读取条目的存储事务内将其标记为已使用，因此第二次放行失败，Host 重启后同样如此；批准后未在收件箱的 `continuationGrantMinutes` 内使用的条目会关闭。`expireOrphanedToolApprovals` 不处理仍打开的延续条目，因为没有随旧进程结束的等待调用。`continuationStateOf` 返回 `pending`、`ready`、`consumed` 或 `closed`。`ToolSuspension` 与 `ContinuationQuery` 承载这两个调用的输入。前台批准从不创建这种条目。

审批条目的每次请求、决定、过期和延续放行，也会在改变该条目的事务内，向收件箱的只追加审计流存储一条记录。记录写明条目、分区、工具和范围，不含调用参数。见[审计流](../../packages/experimental/human-inbox/README.zh.md#audit-stream)。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxapproval--approvalservice"></a>

### `ctx.approval` — `ApprovalService`

Approval service that applies session policy before answerers and logs every ask/outcome pair to the requesting session. It exposes deterministic policy changes to the model through the runtime-context snapshot and switch notices.

```ts cordis-catalog
/**
 * Switch one live agent's policy and queue the transition for its next model
 * step. Mode switches apply to the next new action only and never batch-approve
 * pending requests. Session initialization uses {@link setApprovalPolicy}
 * directly because there is no previously visible policy to change.
 * @param agent - the live agent whose policy is changing.
 * @param policy - the new effective policy.
 */
setPolicy(agent: Agent, policy: ApprovalPolicy): void

/**
 * Mark one pending tool call as requiring a fresh human decision of that call alone, even when the approval
 * request is routed through the tool runtime without passing `freshApproval` directly.
 * @param sessionId - Session owning the tool call.
 * @param callId - exact tool call id.
 * @returns idempotent disposer that clears this mark.
 */
requireFreshApproval(sessionId: SessionId, callId: ToolCallId): () => void

/**
 * List active in-flight approval requests, optionally filtered to one Session or its descendants.
 * @param sessionId - when supplied, returns requests belonging to this Session or rooted at it.
 * @returns detached snapshots of matching pending requests.
 */
listPending(sessionId?: SessionId): PendingApprovalSnapshot[]

/**
 * Settle one in-flight approval request by id with single-consumption semantics.
 * When `expected` supplies `targetFingerprint` or `policyRevision` and the pending request no longer matches,
 * the request is invalidated (`'cancelled'` with source `'policy'`) and `false` is returned.
 * @param requestId - identifier of the pending request.
 * @param decision - decision outcome or structured reply with optional grant scope (`'once' | 'session' | 'always'`).
 * @param origin - optional decision origin recorded on `approval/decided`.
 * @param scope - optional grant scope overriding the default `'once'` when `decision` is a plain outcome string.
 * @param expected - optional payload fingerprint and policy revision guard preventing stale approvals.
 * @returns true when a matching in-flight request was settled; false when absent, already settled, or invalidated.
 */
resolvePending( requestId: ApprovalRequestId, decision: ApprovalOutcome | ApprovalDecisionReply, origin?: ApprovalDecisionOrigin, scope?: ApprovalDecisionScope, expected?: { readonly targetFingerprint?: string; readonly policyRevision?: number }, ): boolean

/**
 * Re-dispatch every in-flight approval for a Session (or its child Sessions) across the `approval/request`
 * waterfall with `replayed: true` so a re-attached Client UI immediately renders the live approval card.
 * @param sessionId - Session (or root Session) whose pending approvals should replay.
 * @returns number of in-flight approvals re-dispatched.
 */
replayPending(sessionId: SessionId): number

/**
 * Ask the composed answerers to decide one readonly same-process request.
 * The service borrows the request, agent, session, and live signal directly.
 * The request requires an open turn because the audit pair must be enclosed
 * by the durable log's commit/replay boundary; an idle ask rejects before
 * appending anything. The answerer phase always produces an outcome: an
 * aborted signal yields `'cancelled'`, a missing or throwing answerer yields
 * `'unavailable'` (fail closed), and a rogue non-vocabulary return value is
 * normalized to `'unavailable'`. A failure that prevents either audit append
 * from committing still rejects because returning an unlogged decision would
 * violate the pair. Session contains post-commit observer failures, so an
 * authoritative append cannot reject the request or suppress its matching
 * audit event.
 * @param req - the pending decision (agent, tool identity, reason, signal).
 * @returns the closed outcome; `'allowed-once'` is the only grant.
 * @throws when no turn is open or either audit event fails before the session
 *   append commit point.
 */
async request(req: ApprovalRequest): Promise<ApprovalOutcome>

/**
 * Ask the composed answerers to decide one request and return both the closed outcome and any
 * interactive grant scope (`'once' | 'session' | 'always'`, defaulting to `'once'`).
 * @param req - the pending decision request.
 * @returns the closed outcome paired with the resolved grant scope.
 */
async requestWithDecision( req: ApprovalRequest, ): Promise<{ readonly outcome: ApprovalOutcome; readonly scope: ApprovalDecisionScope }>

/**
 * Read the interactive grant scope recorded when `req` settled, if any.
 * @param req - the request object passed to {@link request} or received by an answerer.
 * @returns `'once'`, `'session'`, or `'always'`, or `undefined` when no scope was reported.
 */
decisionScopeOf(req: ApprovalRequestEvent): ApprovalDecisionScope | undefined

/**
 * Read who or what an answerer reported as deciding `req`, for a caller that stores a lasting choice made on it.
 * @param req - the request object passed to {@link request} or received by an answerer.
 * @returns the reported origin, or `undefined` when no answerer reported one.
 */
originOf(req: ApprovalRequestEvent): ApprovalDecisionOrigin | undefined

/**
 * Report which person answers a pending request in the conversation. The Host calls this when it admits the answer,
 * because only the connection knows who is calling; the answer itself settles the request afterwards.
 * @param requestId - identifier of the pending request.
 * @param by - principal id of the answering person.
 * @returns false when no such request is pending.
 */
noteAnsweringPerson(requestId: ApprovalRequestId, by: string): boolean

/**
 * Report who or what decided a pending request. An answerer calls this with the request it received, before it
 * returns the outcome; `request` then logs the origin on `approval/decided`. A request that no answerer annotated
 * logs no origin, except that the `never` policy logs `source: 'policy'`.
 * @param req - the request object the answerer received.
 * @param origin - the deciding principal, when known, and the source of the decision.
 */
noteDecision(req: ApprovalRequestEvent, origin: ApprovalDecisionOrigin): void

/**
 * Log an approval that a trusted caller resolved without asking an answerer, such as a stored allowance.
 * Appends the `approval/asked` and `approval/decided` pair with outcome `allowed-once`. The caller itself
 * applies the grant to the action.
 * @param agent - the agent whose session logs the pair.
 * @param decision - the tool, optional call id and reason, and the origin of the decision.
 * @throws when no turn is open or either audit event fails before the session append commit point.
 */
record( agent: Agent, decision: { readonly toolName: string readonly callId?: ToolCallId | undefined readonly reason?: string | undefined readonly origin: ApprovalDecisionOrigin }, ): void

/**
 * The session's effective policy: its own `approval/policy` fold, else the
 * configured default (the schema already defaulted an omitted policy to
 * `'ask'`; the `??` only narrows the optional-input TYPE).
 * @param session - the exact accepted session whose policy applies.
 * @returns the policy every ask for this session resolves under right now.
 */
effectivePolicy(session: Session): ApprovalPolicy

/**
 * Read the session override without applying the configured default.
 * @param session - session whose log supplies the override.
 * @returns the last logged policy, or `undefined` without one.
 */
overrideOf(session: Session): ApprovalPolicy | undefined
```

Types: [Agent](core.zh.md) · [Session](session.zh.md) · [SessionId](core.zh.md) · [ToolCallId](core.zh.md)

Source: [`packages/interaction/user-approval/src/index.ts`](../../packages/interaction/user-approval/src/index.ts)

<a id="ctxhumaninbox--humaninboxservice"></a>

### `ctx.humanInbox` — `HumanInboxService`

Human inbox Service Definition. Providers store items and the audit log; consumers post items on behalf of agents and read or decide them on behalf of humans.

```ts cordis-catalog
/**
 * Expire every open decision authored by a departing resident and retain its audit.
 * Repetition is harmless; settlement wakes approval waiters as rejected.
 * @param resident - author whose pending approval, draft, requisition and proposal to revoke.
 */
revokeResident(resident: import('@moonweaveai/orsus-experimental-resident/types').ResidentId): Promise<void>

/**
 * Expire every open decision whose trigger belongs to a request process that no longer runs, and retain its audit.
 * Repetition is harmless; settlement wakes approval waiters as rejected. Items of other kinds are untouched.
 * @param triggerPrefix - non-empty prefix of `basis.trigger` that identifies the process's requests.
 * @param reason - audit note that says why the requests were closed.
 * @throws InboxItemInvalid when the prefix is empty.
 */
expireRetiredRequests(triggerPrefix: string, reason: string): Promise<void>

/**
 * Describe a tool call before its policy asks for approval, so the approval item carries the whole call.
 * @param detail - identity and arguments of the call about to ask.
 * @returns the claim that reports whether a human approved the item of this call.
 * @throws InboxItemInvalid when the same Session and call id is already described.
 */
describeToolApproval(detail: ToolApprovalDetail): ToolApprovalClaim

/**
 * Hold a tool call of an unattended activation for a human decision without waiting for it. The activation ends
 * its wait; approving the item lets the identical call run once, also after a Host restart. A second call for the
 * same Session, tool, and arguments while its item is open returns that item. Providers without durable
 * continuations omit this method.
 * @param suspension - the approval item, activation, and complete call.
 * @returns the open item, which carries the continuation.
 * @throws InboxItemInvalid when the call has no arguments text.
 */
suspendToolCall?(suspension: ToolSuspension): Promise<HumanInboxItem>

/**
 * Admit one call through an approved continuation. At most one admission succeeds per approval, including
 * across Host restarts, because the single use is stored with the item. Providers without durable continuations omit this method.
 * @param query - Session, tool, and arguments hash of the call that asks to run.
 * @returns the consumed item, or undefined when no approved, unspent, unexpired continuation matches.
 */
consumeContinuation?(query: ContinuationQuery): Promise<HumanInboxItem | undefined>

/**
 * Queue an item for its recipients and append a `posted` audit entry in the same transaction.
 * @param item - the item to queue.
 * @param admit - records what the poster needs to judge a decision on this item. It runs with the item before
 * anyone can read or decide it; when it fails, nothing is posted. A later storage failure leaves its record behind.
 * It must not call an inbox method that changes items.
 * @returns the stored open item.
 * @throws InboxItemInvalid when the fields violate the stored item schema, the title is blank, or `expiresAt` is not in the future.
 * @throws InboxUrgencyRejected when an `approval` item's title or body contains a configured urgency phrase.
 */
post(item: NewInboxItem, admit?: (posting: HumanInboxItem) => Promise<void>): Promise<HumanInboxItem>

/**
 * Add recipients to open decision items. The router applies to each decision posted afterwards, to the stored open
 * decisions right after registration, and again whenever the provider reroutes after an ownership change.
 * @param router - names the additional recipients of one open decision item.
 * @returns disposer that removes the router; recipients already added remain.
 */
registerRecipientRouter(router: InboxRecipientRouter): () => void

/**
 * Queue the alert of a system service once per incident. The item is an `alert` addressed to the given humans,
 * attributed to `source`, and its `posted` audit entry names that source. A repeated call for the same
 * `source` and `incidentId` returns the stored item without a second item, audit entry, or change notification,
 * so a caller can retry after an unknown outcome.
 * @param alert - the alert and its incident identity.
 * @returns the stored item and whether this call created it.
 * @throws InboxItemInvalid when `source` or `incidentId` is malformed, a recipient is empty, or the title is blank.
 * @throws InboxClosed when the inbox is shutting down.
 */
postSystemAlert(alert: NewSystemAlert): Promise<SystemAlertReceipt>

/**
 * Settle an open item and append its audit entry in the same transaction.
 * Agents can never decide; the actor must be a human the item is addressed to.
 * @param id - item to settle.
 * @param decision - `approved` or `rejected` for decision kinds, `done` for the others.
 * @param actor - the deciding member.
 * @param note - optional explanation recorded in the audit entry.
 * @param authorize - optional synchronous check of the actor's current authority at transaction admission.
 * @param scope - reach of an approval; `once` when absent. Only an `approved` verdict on an `approval` item takes one.
 * The verdict and scope are stored as {@link HumanInboxItem.decision}. A non-empty note on an agent-authored item is also
 * delivered to that agent through a logged `agent.inject()`; a delivery failure is logged and does not undo the decision.
 * @returns the settled item.
 * @throws InboxItemNotFound when no item has that id.
 * @throws InboxDecisionForbidden when the authority check fails, the actor is not a human recipient, or the actor is
 * not an approver of an `approval` item (the org owner or an admin, the deciding Space's owners, or a human the charter names).
 * @throws InboxDecisionInvalid when the decision does not apply to the item kind, the item mirrors a Session request or
 * is a `question`, or the scope does not apply to the verdict.
 * @throws InboxItemNotOpen when the item is already final, including by expiry. A decided approval is final: it has no undo.
 */
decide( id: InboxItemId, decision: InboxDecision, actor: MemberRef, note?: string, authorize?: () => boolean, scope?: InboxDecisionScope, ): Promise<HumanInboxItem>

/**
 * Deliver the answer of a question item in process instead of through the Host's Session bridge: for a question
 * no Session call waits on, such as an MCP task input or the question of an agent that works on its own.
 * @param id - the question item the delivery answers.
 * @param deliver - receives the validated answer; returns false when nothing waits for it any more.
 * @returns disposer that detaches the delivery.
 */
bindQuestionContinuation(id: InboxItemId, deliver: (answer: AskUserQuestionAnswer) => boolean): () => void

/**
 * Close an open question without an answer, at a recipient's choice, and mark it read for them. Only a question that
 * no Session call waits on can be closed this way: not a mirrored one and not one of a tool call.
 * @param id - the question item.
 * @param actor - human recipient.
 * @returns the closed item.
 * @throws InboxDecisionInvalid when the item is not such a question.
 */
closeQuestion(id: InboxItemId, actor: MemberRef): Promise<HumanInboxItem>

/**
 * Answer an open `question` item through the Host's bridge to `userQuestions.answer`, then settle it as `done`.
 * The bridge accepts only a question the Session continued after its wait ended; an answer for a live wait is given
 * by the Session's own answer UI, and the mirror settles the item when that wait ends. A question that the provider bound to an
 * in-process continuation (an MCP task's mid-task input) delivers the answer there and ignores `bridge`.
 * @param id - the question item.
 * @param answer - one answer per question of the item.
 * @param actor - human recipient.
 * @param bridge - delivers the answer to the asking Session; returns false when no continued question matches.
 * @param authorize - current recipient authority check at transaction admission.
 * @returns the answered item.
 * @throws InboxDecisionInvalid when the item is not an answerable question.
 * @throws InboxItemNotOpen when the question has settled or reached its expiry time.
 * @throws InboxItemInvalid when the answer does not name each question of the item exactly once.
 * @throws InboxQuestionClosed when the bridge reports no continued question.
 */
answerQuestion( id: InboxItemId, answer: AskUserQuestionAnswer, actor: MemberRef, bridge: (call: { readonly sessionId: SessionId; readonly callId: ToolCallId }, answer: AskUserQuestionAnswer) => boolean, authorize?: () => boolean, ): Promise<HumanInboxItem>

/**
 * Run one action of an open `alert` item (a retry or a re-authentication) and audit it. The item stays open.
 * @param id - the alert.
 * @param index - position of the action in the item's `actions`.
 * @param actor - human recipient.
 * @param perform - the Host's execution of the action, for example `schedule.runNow`; a rejection is recorded and rethrown.
 * @param authorize - current recipient authority check at transaction admission.
 * @returns the item after the audit entry.
 * @throws InboxDecisionInvalid when the item is not an open alert.
 * @throws InboxItemInvalid when the item has no such action.
 */
performAction( id: InboxItemId, index: number, actor: MemberRef, perform: (action: InboxAction) => Promise<void>, authorize?: () => boolean, ): Promise<HumanInboxItem>

/**
 * Set only the actor's read flag on an open item without writing an audit entry. Closed items remain read.
 * @param id - existing inbox item.
 * @param read - whether the actor has read it.
 * @param actor - human recipient.
 * @param authorize - current recipient authority check at transaction admission.
 * @returns the item after the change.
 */
setRead(id: InboxItemId, read: boolean, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem>

/**
 * Mark every unread item of one human's listing as read in one transaction.
 * @param principal - verified recipient identity.
 * @param section - section to mark, or `undefined` for all.
 * @returns the number of items newly marked.
 */
markAllRead(principal: PrincipalId, section?: string): Promise<number>

/**
 * Add a check that every `approval` decision must pass. A decider who is not an approver is refused with
 * `InboxDecisionForbidden`. Without a policy any recipient may decide.
 * @param policy - returns whether the principal may decide the item.
 * @returns disposer that removes the policy.
 */
registerApproverPolicy(policy: InboxApproverPolicy): () => void

/**
 * Add a source that names the one person who may approve an item. That person decides the item like an approver.
 * Everybody else, approvers included, may only reject it and is refused with `InboxDecisionForbidden` otherwise.
 * @param owner - returns the person, or undefined when the item is not its own.
 * @returns disposer that removes the source.
 */
registerApprovalOwner(owner: InboxApprovalOwner): () => void

/**
 * Move an open item into or out of one human recipient's Later queue.
 * Repeated requests do not append another entry. The shared decision state and expiry stay intact.
 * @param id - existing inbox item.
 * @param later - whether the actor wants the item in Later.
 * @param actor - human recipient.
 * @param authorize - current recipient authority check at transaction admission.
 * @returns the item after the change.
 */
setLater(id: InboxItemId, later: boolean, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem>

/**
 * Place an open item in a human recipient's Later queue until a future host time.
 * Repeating the same deadline adds no audit entry. An item's expiry still applies.
 * @param id - existing inbox item.
 * @param until - epoch milliseconds when the item returns to its ordinary section.
 * @param actor - human recipient.
 * @param authorize - current recipient authority check at transaction admission.
 * @returns the item after the change.
 * @throws InboxItemInvalid when the deadline is out of range or has passed at admission.
 */
snooze(id: InboxItemId, until: number, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem>

/**
 * Reopen an unexpired personal acknowledgement, appending a restore audit entry.
 * @param id - existing inbox item.
 * @param completion - acknowledgement sequence observed by the caller.
 * @param actor - the sole human recipient who acknowledged the item.
 * @param authorize - current recipient authority check at transaction admission.
 * @returns the reopened item.
 * @throws InboxReopenInvalid when the acknowledgement is final, stale, or has passed its expiry.
 */
reopen(id: InboxItemId, completion: number, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem>

/**
 * Deliver a reply to the original human sender and link it to the original item.
 * The actor must be a recipient. The caller verifies both humans belong to the same active Space.
 * @param id - existing inbox item.
 * @param body - reply text.
 * @param actor - replying human recipient.
 * @param authorize - current actor and sender authority check at transaction admission.
 * @returns the new mention addressed to the sender.
 */
reply(id: InboxItemId, body: string, actor: MemberRef, authorize: (sender: PrincipalId) => boolean): Promise<HumanInboxItem>

/**
 * Read one item for trusted Host code. A caller serving a human must verify they are a recipient before disclosure.
 * @param id - item to read.
 * @returns the item, or `undefined` when none has that id.
 */
get(id: InboxItemId): HumanInboxItem | undefined

/**
 * List the items addressed to a human, newest first.
 * @param principal - verified recipient identity when serving a human.
 * @param section - section to list, or `undefined` for all sections.
 * @param page - paging and state selection.
 * @returns the requested page and the unpaged total.
 */
list(principal: PrincipalId, section: string | undefined, page: InboxPage): InboxPageResult

/**
 * Read the audit entries of one item in append order for trusted Host code. Verify recipient access before disclosure.
 * @param id - item whose entries to read.
 * @returns every entry for the item; empty when it has none.
 */
audit(id: InboxItemId): readonly InboxAuditEntry[]

/**
 * Observe committed posts, decisions, reopens, and expirations. Verify recipient access before forwarding a change.
 * A listener that throws is logged and skipped.
 * @param listener - receives each change after it is stored.
 * @returns disposer that removes the listener.
 */
onChange(listener: InboxChangeListener): () => void
```

Types: [AskUserQuestionAnswer](user-questions.zh.md) · [MemberRef](resident.zh.md) · [PrincipalId](resident.zh.md) · [ResidentId](resident.zh.md) · [SessionId](core.zh.md) · [ToolCallId](core.zh.md)

Source: [`packages/experimental/human-inbox/src/types.ts`](../../packages/experimental/human-inbox/src/types.ts)

<a id="approval-events"></a>

### `approval/*` events

<a id="approvalrequest--waterfall"></a>

#### `approval/request` — waterfall

Ask composed answerers for one decision. Return an outcome to claim the request or call `next()` to delegate. Scope-filtered dispatch (`@moonweaveai/orsus-scope`): agent-scoped listeners receive only that agent.

```ts cordis-catalog
/**
 * Ask composed answerers for one decision. Return an outcome to claim the
 * request or call `next()` to delegate. Scope-filtered dispatch
 * (`@moonweaveai/orsus-scope`): agent-scoped listeners receive only that agent.
 * @param req - pending approval request.
 * @mode waterfall
 */
'approval/request'( this: Scoped<Agent>, req: ApprovalRequestEvent, next: () => Promise<ApprovalOutcome>, ): Promise<ApprovalOutcome>
```

Types: [Agent](core.zh.md) · [Scoped](scope.zh.md)

Source: [`packages/interaction/user-approval/src/types.ts`](../../packages/interaction/user-approval/src/types.ts)
<!-- END GENERATED cordis-surface -->
