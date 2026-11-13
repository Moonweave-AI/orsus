# Space 平台

[English](space-platform.md) | 中文

Space 聊天为人和常驻智能体存储频道与消息。`ctx.spaceChat` 是该服务。[包参考](../../packages/experimental/space-chat/README.zh.md)记录方法与限制。频道和消息分别存在域 `chat_channel` 和 `chat_message` 中。

## 身份

`ChannelId` 和 `ChatMessageId` 是字符串[品牌](core.zh.md#branded-ids)。频道 `scope` 的 `kind` 是 `space`、`list`、`project`、`dm` 或 `group`，并带有 `ref`。成员是 [resident](resident.zh.md) 包中的 `MemberRef`。可选的 `projectionOf` 是 [CircleId](agent-bus.zh.md)。

## 频道与消息

`createChannel` 存储至少一个成员的频道。`postMessage` 在该频道中存储一条消息。`refs` 指向 `task`、`page`、`signal` 或 `message`。可选的 `envelopeId` 标记镜像总线信封的行。把消息转为任务并加上任务引用时会设置可选的 `editedAt`。

<a id="chat-message"></a>
## 聊天消息

提及 `@agent:<residentId>`，或 `chat` 触发器匹配该频道的 `respond` 职责，会成为 kind 为 `chat` 的 `TriggerEvent`。若挂载了 duties，服务调用 `ctx.duties.deliver`。它还会打开主题为 `chat:` 加频道 id 的线程，并排队一条框好的 `user/message`，来源类型为 `chat`，包含 `messageId`、`channelId` 和 `author`。正在运行的智能体用 `steer` 接收。空闲的用 `followup` 接收。历史读取方会保留未知的来源类型。

## 总线投影与卡片操作

设置了 `projectionOf` 的频道会在线程的每位参与者都属于该频道时镜像信封。镜像行保存 `envelopeId`。`reassign` 以人类操作者在该线程上发送 `handoff`，并在存在任务引用时更改智能体负责人。`freeze` 和 `escalate` 调用对应的总线操作。人类任务负责人写入是 `ctx.spaceRegistry.saveTask(pageId, expectedRevision, { ownerPrincipalId })`。本包不调用它。

## 转为任务

`convertToTask` 创建正文含 `chat_message:` 加消息 id 的 Space 任务页。默认存储是 `kind: task` 的 `ctx.spaceRegistry.createPage`。它不写 project-graph 记录。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxspacechat--spacechatservice"></a>

### `ctx.spaceChat` — `SpaceChatService`

Space-chat Service Definition.

```ts cordis-catalog
/**
 * Store a channel.
 * @param request - scope, members, and optional circle projection.
 * @returns the stored channel.
 * @throws SpaceChatError `scope-invalid` when `scope.ref` is blank.
 * @throws SpaceChatError `members-invalid` when `members` is empty.
 * @throws SpaceChatError `stopped` when the service has stopped.
 */
createChannel(request: CreateChannelRequest): Promise<ChatChannel>

/**
 * Read one channel.
 * @param channelId - channel to read.
 * @returns the channel, or `undefined` when none has that id.
 */
channel(channelId: ChannelId): ChatChannel | undefined

/**
 * List stored channels, newest id last.
 * @returns every channel.
 */
channels(): readonly ChatChannel[]

/**
 * Store a message, deliver TriggerEvent kind `chat` to mentioned residents and
 * residents whose `respond` duty covers the channel, and return the event.
 * @param author - member who posted.
 * @param request - channel, content, and optional refs.
 * @returns the stored message, the TriggerEvent, and resident deliveries.
 * @throws SpaceChatError `channel-not-found` when the channel is unknown.
 * @throws SpaceChatError `not-member` when the author is not in the channel.
 * @throws SpaceChatError `content-invalid` when content is blank.
 * @throws SpaceChatError `refs-invalid` when a reference id is blank.
 */
postMessage(author: MemberRef, request: PostMessageRequest): Promise<PostedChat>

/**
 * List messages in a channel, oldest first.
 * @param channelId - channel to read.
 * @returns stored messages.
 */
messages(channelId: ChannelId): readonly ChatMessage[]

/**
 * Create a task with a backlink to the message. This is the RPC entry.
 * @param messageId - message to convert.
 * @param actor - human who commanded the conversion.
 * @param spaceId - Space that owns the new task page.
 * @param title - task title; defaults to a prefix of the message content.
 * @returns the task and the message with a task ref.
 * @throws SpaceChatError `actor-not-human` when `actor` is not a human.
 * @throws SpaceChatError `task-store-required` when no task store is mounted.
 * @throws SpaceChatError `space-invalid` when `spaceId` is blank.
 * @throws SpaceChatError `message-not-found` when the message is unknown.
 */
convertToTask(messageId: ChatMessageId, actor: MemberRef, spaceId: string, title?: string): Promise<ConvertToTaskResult>

/**
 * Reassign from a projected envelope card: send `handoff` on the bus as the
 * human actor and change the linked task owner.
 * @param messageId - projected chat message with `envelopeId`.
 * @param owner - new owner.
 * @param actor - human actor passed to the bus.
 * @returns the bus send receipt, thread, and task id when a task ref exists.
 * @throws SpaceChatError `actor-not-human` when `actor` is not a human.
 * @throws SpaceChatError `not-projection` when the message has no envelope.
 * @throws SpaceChatError `task-store-required` when a task ref exists and no store is mounted.
 * @throws SpaceChatError `task-owner-seam` when the new owner is a human principal.
 */
reassign(messageId: ChatMessageId, owner: MemberRef, actor: MemberRef): Promise<ReassignResult>

/**
 * Freeze the bus thread of a projected envelope card.
 * @param messageId - projected chat message with `envelopeId`.
 * @param reason - freeze reason stored on the thread.
 * @param actor - human actor passed to the bus.
 * @returns the frozen thread.
 */
freeze(messageId: ChatMessageId, reason: string, actor: MemberRef): Promise<BusThread>

/**
 * Send an `escalate` envelope on the bus thread of a projected envelope card.
 * @param messageId - projected chat message with `envelopeId`.
 * @param actor - human actor passed to the bus.
 * @returns the bus send receipt.
 */
escalate(messageId: ChatMessageId, actor: MemberRef): Promise<SendReceipt>

/**
 * Mirror a stored bus envelope into projecting channels.
 * The plugin registers this on `agentBus.onEnvelope`.
 * @param envelope - stored envelope after delivery records are written.
 */
projectEnvelope(envelope: BusEnvelope): Promise<void>

/**
 * Stop accepting calls.
 */
stop(): void
```

Types: [BusEnvelope](agent-bus.zh.md) · [BusThread](agent-bus.zh.md) · [MemberRef](resident.zh.md) · [SendReceipt](agent-bus.zh.md)

Source: [`packages/experimental/space-chat/src/types.ts`](../../packages/experimental/space-chat/src/types.ts)
<!-- END GENERATED cordis-surface -->
