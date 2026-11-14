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

## 失败

`SignalsError` 带有 `code`。`invalid` 拒绝流水线不会存储的字段。`payload-too-large` 拒绝超过 `maxSignalChars` 的文本。`not-permitted` 拒绝没有任何章程允许的消息。`not-found` 表示故事不存在。`attach-failed` 表示信号行已存储而故事写入没有完成；`recover()` 会挂上这些信号。`closed` 拒绝关闭之后的调用。`invalid`、`payload-too-large` 和 `not-permitted` 不会写入新的信号行或故事行。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
