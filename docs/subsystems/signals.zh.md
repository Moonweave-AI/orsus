# 信号管道

[English](signals.md) | 中文

`ctx.signals` 把信息流条目、消息观察、webhook 投递、Space 事件和 A2A 任务归一成信号，并聚成故事。相关度达到阈值的故事，对每个匹配的关注职责只投递一次，内容是一份加框的简报。[包契约](../../packages/experimental/signals/README.zh.md)记录配置、评分和限制。信号存在领域 `signal`，故事存在领域 `signal_story`。

## 适配器

每个适配器产生来源文本、正文提取的实体标签、本地嵌入、时间戳与去重键。消息还保留含 `accountId` 与 `conversationId` 的 `messageScope`；投递要求接收者当前拥有读写授权。缺少该范围的旧消息记录不能路由。信息流、消息、webhook 与 A2A 文本不受信任；Space 文本为内部来源。

扁平化先去掉控制字符和 HTML 标签，再解码一小部分 HTML 实体，因此编码后的 `<` 仍是文本。`frameUntrusted` 把剩余的每个 `<` 换成全角小于号，使来源文本无法闭合 `<untrusted-source>` 框。导语在框外；故事信任为 `untrusted` 时，导语会标明这些文字不受信任。

## 故事

故事成员条件同时要求至少两个共同正文标签、达到配置阈值的锚点重叠与质心余弦，以及受限的发布时间跨度。私有范围保持分离。[包参考](../../packages/experimental/signals/README.zh.md#understand-the-implementation)定义并列处理、来源上限、时间戳夹取和保留策略。

## 评分与投递

`relevance = cosine * credibility * novelty`。可信度属于简报正文所属的首个来源；后续来源不能提高其权重。已存分数保留各分量和匹配的描述 id。

关注职责用 `signal` 及 `{ entities?: string[], objectives?: string[] }` 订阅。无效订阅会被报告并跳过。事件指定一个常驻成员与 `targetDutyId`。同一职责的多条匹配订阅仅尝试一次。`routedDuties` 保存准入前提交的预留；明确拒绝或延期释放预留，异常则保留预留以抑制结果未知的重试。Signals 管理静默时段定时器；启动恢复用已存分数重试未预留路由。参见[投递保证](../../packages/experimental/signals/README.zh.md#known-limitations-and-deferred-work)。

## 重新规划提案

`ctx.replans` 来自独立的 `signals-replans` 插件，把常驻成员提出的项目图修改提案存入领域 `replan_proposal`。提案引用故事的信号并声明其影响。只有当它不影响任何关键结果和里程碑、日程偏移不超过 `lowImpactMaxScheduleDeltaDays`、修改数不超过 `lowImpactMaxChanges` 且证据受信任时，才留给圈子协调人；否则作为种类为 `proposal` 的条目投递到负责人的收件箱。作为智能体的协调人需要 `task` 自治级别 3，且不能决定自己的提案。应用时用提案 id 和批准人调用已注册的应用方；抛出异常或被中断的应用存为结果未知的 `failed`，不会重试。`metrics()` 报告门禁 G5 使用的采纳率和信号到提案的延迟。[包参考](../../packages/experimental/signals/README.zh.md#re-plan-proposals)列出配置与限制。

## 失败

`SignalsError` 带有 `code`。`invalid` 拒绝流水线不会存储的字段。`payload-too-large` 拒绝超过 `maxSignalChars` 的文本。`not-permitted` 拒绝没有任何章程允许的消息。`not-found` 表示故事不存在。`attach-failed` 表示信号行已存储而故事写入没有完成；`recover()` 会挂上这些信号。`closed` 拒绝关闭之后的调用。提案抛出 `ReplanError`，它带有自己的 `code`，例如 `invalid`、`not-permitted`、`expired` 与 `applier-missing`。`invalid`、`payload-too-large` 和 `not-permitted` 不会写入新的信号行或故事行。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxreplans--replanservice"></a>

### `ctx.replans` — `ReplanService`

Re-plan proposals provided at `ctx.replans`.

```ts cordis-catalog
/**
 * Capture a deep-frozen copy before queuing validation and storage, then route it.
 * Owner-route proposals post an inbox item of kind `proposal`.
 * @param input - author, circle, impact, changes, and evidence.
 * @returns the stored proposal, with `inboxItemId` set on the owner route.
 * @throws ReplanInvalid when a field violates the rules.
 * @throws ReplanNotPermitted when the author is archived, unknown, or below autonomy level 1 for `task`.
 * @throws ReplanLimitExceeded when `maxOpenProposals` proposals already wait.
 * @throws ReplanInboxUndelivered when the owner item was not posted. The proposal stays stored; `recover()` retries.
 * @throws ReplanClosed when the service is shutting down.
 */
submit(input: NewReplanProposal): Promise<ReplanProposal>

/**
 * Apply a coordinator-route proposal. The actor must currently fill the circle's coordinator role.
 * Owner-route proposals are applied through {@link ReplanService.settle} after the owner approves.
 * @param id - proposal to apply.
 * @param actor - member requesting the apply.
 * @returns the proposal in state `applied`, or `failed` when the applier threw.
 * @throws ReplanNotFound when no proposal has that id.
 * @throws ReplanNotProposed when the state is not `proposed`.
 * @throws ReplanExpired when the proposal passed `expiresAt`; it is stored as `expired`.
 * @throws ReplanNotPermitted when the route is `owner`, the actor is not the coordinator, is the author,
 *   or is an agent below autonomy level 3 for `task`.
 * @throws ReplanApplierMissing when no applier is registered. The proposal stays `proposed`.
 * @throws ReplanClosed when the service is shutting down.
 */
apply(id: ProposalId, actor: MemberRef): Promise<ReplanProposal>

/**
 * Reject a coordinator-route proposal. Same permission rules as {@link ReplanService.apply}.
 * @param id - proposal to reject.
 * @param actor - member rejecting it.
 * @returns the proposal in state `rejected`.
 * @throws ReplanNotFound, ReplanNotProposed, ReplanExpired, ReplanNotPermitted, or ReplanClosed as for `apply`.
 */
reject(id: ProposalId, actor: MemberRef): Promise<ReplanProposal>

/**
 * Follow the owner's inbox decision on an owner-route proposal: approved applies it, rejected or expired
 * records that. An item still open changes nothing.
 * @param id - proposal whose inbox item to read.
 * @returns the proposal after the settlement.
 * @throws ReplanNotFound when no proposal has that id.
 * @throws ReplanNotProposed when the state is not `proposed`.
 * @throws ReplanNotPermitted when the route is `coordinator`, or the inbox has no item for it.
 * @throws ReplanApplierMissing when the owner approved and no applier is registered. The proposal stays `proposed`.
 * @throws ReplanClosed when the service is shutting down.
 */
settle(id: ProposalId): Promise<ReplanProposal>

/**
 * Read one proposal.
 * @param id - proposal id.
 * @returns an isolated, deep-frozen proposal, or `undefined` when none has that id.
 */
proposal(id: ProposalId): ReplanProposal | undefined

/**
 * Read every proposal.
 * @returns isolated, deep-frozen proposals ordered by `createdAt`, then id.
 */
proposals(): readonly ReplanProposal[]

/**
 * Compute acceptance and latency over stored proposals.
 * @returns the metrics recorded for gate G5.
 */
metrics(): ReplanMetrics

/**
 * Register the writer of project-graph changes and queue recovery of pending owner approvals.
 * @param applier - the explicit writer. One is allowed at a time and takes precedence over the default adapter.
 * @returns disposer that removes it and restores the default adapter, if available.
 * @throws ReplanInvalid when an explicit applier is already registered.
 */
registerApplier(applier: ReplanApplier): () => void

/**
 * Expire proposals past their deadline, mark interrupted applies `failed`, retry unposted owner items, and settle owner decisions.
 * @returns how many proposals changed.
 */
recover(): Promise<number>

/**
 * Reject later calls. The caller closes the domain after this resolves.
 * @returns when queued work has finished.
 */
close(): Promise<void>
```

Types: [MemberRef](resident.zh.md)

Source: [`packages/experimental/signals/src/proposals-types.ts`](../../packages/experimental/signals/src/proposals-types.ts)

<a id="ctxsignals--signalsservice"></a>

### `ctx.signals` — `SignalsService`

Signal pipeline provided at `ctx.signals`. Feed, message, webhook, Space, and A2A inputs are normalized, clustered, scored, and optionally delivered as one `signal` trigger per matching watch duty.

```ts cordis-catalog
/**
 * Normalize and store one feed item, or return the row for its dedupe key.
 * @param input - a fetched feed item.
 * @param context - descriptions for the relevance cosine. Omission uses an empty set.
 * @returns the signal and the story it belongs to.
 */
ingestFeed(input: FeedSignalInput, context?: ScoreContext): Promise<IngestResult>

/**
 * Normalize and store one message observation when a charter grant allows it.
 * @param input - a read-only message observation.
 * @param context - descriptions for the relevance cosine.
 * @returns the signal and the story it belongs to.
 */
ingestMessage(input: MessageSignalInput, context?: ScoreContext): Promise<IngestResult>

/**
 * Normalize and store one webhook delivery.
 * @param input - an authenticated delivery.
 * @param context - descriptions for the relevance cosine.
 * @returns the signal and the story it belongs to.
 */
ingestWebhook(input: WebhookSignalInput, context?: ScoreContext): Promise<IngestResult>

/**
 * Normalize and store one Space event as an internal signal.
 * @param input - a Space change reduced to text.
 * @param context - descriptions for the relevance cosine.
 * @returns the signal and the story it belongs to.
 */
ingestSpace(input: SpaceSignalInput, context?: ScoreContext): Promise<IngestResult>

/**
 * Normalize and store one A2A task as an untrusted signal.
 * @param input - an external task reduced to text.
 * @param context - descriptions for the relevance cosine.
 * @returns the signal and the story it belongs to.
 */
ingestA2a(input: A2aSignalInput, context?: ScoreContext): Promise<IngestResult>

/**
 * Read one stored signal.
 * @param id - signal id.
 * @returns the signal, or `undefined` when none has that id.
 */
signal(id: SignalId): SignalRecord | undefined

/**
 * Read every stored signal.
 * @returns signals ordered by `publishedAt`, then id.
 */
signals(): readonly SignalRecord[]

/**
 * Read one story.
 * @param id - story id.
 * @returns the story, or `undefined` when none has that id.
 */
story(id: StoryId): SignalStory | undefined

/**
 * Read every story.
 * @returns stories ordered by `firstSeen`, then id.
 */
stories(): readonly SignalStory[]

/**
 * Rescore a story and deliver a `signal` trigger to each matching watch duty
 * that has not yet received one for this story.
 * @param id - story to route.
 * @param descriptions - description texts. Omission uses an empty set and a cosine of 0.
 * @returns the stored score and the deliveries attempted on this call.
 */
route(id: StoryId, descriptions?: readonly ScoreDescription[]): Promise<RouteResult>

/**
 * Prune expired records, attach orphan signals, and retry unfinished duty routes.
 * Signal and story writes commit separately. Orphans are scored with no descriptions;
 * existing stories keep their stored scores during routing recovery. Reserved duties are never retried.
 * @returns how many signals were attached.
 */
recover(): Promise<number>

/**
 * Reject later calls. The caller closes the domains after this resolves.
 * @returns when queued work has finished.
 */
close(): Promise<void>
```

Source: [`packages/experimental/signals/src/types.ts`](../../packages/experimental/signals/src/types.ts)
<!-- END GENERATED cordis-surface -->
