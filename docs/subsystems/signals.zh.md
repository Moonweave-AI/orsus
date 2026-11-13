# 信号管道

[English](signals.md) | 中文

`ctx.signals` 把信息流条目、消息观察、webhook 投递、Space 事件和 A2A 任务归一成信号，并聚成故事。相关度达到阈值的故事，对每个匹配的关注职责只投递一次，内容是一份加框的简报。[包契约](../../packages/experimental/signals/README.zh.md)记录配置、评分和限制。信号存在领域 `signal`，故事存在领域 `signal_story`。

## 适配器

每个适配器写入一条草稿，包含 `source`、可选 `url`、`title`、`body`、`publishedAt`、`trust`、`dedupeKey`、`entities`，以及本地词元向量。信息流的信任取调用方给出的值，缺省为 `untrusted`。消息、webhook 和 A2A 的信任是 `untrusted`。Space 的信任是 `internal`。只有非归档常驻成员的范围授权 id 等于账号 id 或会话 id 时，消息才会被存储。`read` 和 `write` 都允许。

扁平化先去掉控制字符和 HTML 标签，再解码一小部分 HTML 实体，因此编码后的 `<` 仍是文本。`frameUntrusted` 把剩余的每个 `<` 换成全角小于号，使来源文本无法闭合 `<untrusted-source>` 框。导语在框外；故事信任为 `untrusted` 时，导语会标明这些文字不受信任。

## 故事

一条信号并入现有故事中最合适的一个：加入后发布时间跨度仍在 `storyWindowHours` 以内，并且锚点重合度不低于 `entityOverlapMin`，或质心余弦不低于 `embeddingSimilarityMin`。锚点是第一条信号的实体，之后不再增长。并列时优先更高的重合度，其次更高的余弦，然后是更小的故事 id。故事已有 `maxSignalsPerStory` 条信号时，只增加 `overflow`，不再存储。已经存在的两个故事不会合并。

## 评分与投递

`relevance = cosine * credibility * novelty`。余弦是与调用方提供的描述文本的最大余弦；描述为空时余弦为 0。可信度是故事各来源在 `sourceCredibility` 中的最大权重，没有对应行时用 `defaultCredibility`。新颖度是 `1` 减去与另一故事的最大余弦，该故事的 `lastSeen` 须落在流水线时钟的 `noveltyWindowDays` 以内。存储的分数保留每一个分量。

关注职责用种类为 `signal` 的触发订阅，配置为 `{ entities?: string[], objectives?: string[] }`。未知键或非字符串列表会被记入日志，该触发被跳过。相关度达到 `relevanceThreshold` 的故事，对每个匹配职责只投递一次。职责键先写入 `routedDuties`，然后调用 `duties.deliver`。被拒绝的投递不会重试。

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
 * Attach every stored signal that no story lists.
 * A story write can fail after the signal write because the two domains
 * commit separately. This call scores those signals with no descriptions.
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
