# 外部聊天渠道

[English](channels.md) | 中文

渠道子系统（`ctx.channels`，由 [`@moonweaveai/dsh-experimental-channels`](../../packages/experimental/channels/README.zh.md) 提供）把驻留智能体连接到外部聊天平台。`ChannelAdapter` 是一个会话渠道的平台侧：它验证平台签名，向服务交出与平台无关的 `InboundChannelMessage`，并发送服务已批准的文本。服务把每个发送者映射为主体，把消息转为 [duty](duty.zh.md) 触发事件，并决定出站文本是例行回复还是需要审批。本包附带 Telegram 适配器与电子邮件适配器；每个适配器除非配置启用，否则关闭。

<a id="records-and-storage-domains"></a>
## 记录与存储域

两个存储域保存状态，均为版本 1。

| 存储域 | 表 | 键 | 用途 |
|---|---|---|---|
| `channel_identity` | `identities` | `ExternalPrincipalId` | `ChannelIdentityRecord`：适配器名、平台发送者 id、显示名、角色以及创建与更新时间。 |
| `channel_thread` | `threads` | `ChannelThreadId` | `ChannelThreadRecord`：适配器名、平台会话 id、对方 `principal`、主题、最近入站消息 id 与活动时间。 |
| `channel_thread` | `cursors` | 适配器名 | `ChannelCursorRecord`：电子邮件传输最近返回的不透明位置，使重启后从最后获取的消息之后继续。 |

`ExternalPrincipalId` 与 `ChannelThreadId` 是由适配器名与平台 id 派生的[品牌 id](core.zh.md#branded-ids)，因此同一个平台发送者在每个适配器下只有一个身份。

## 主体与信任

发送者有四种角色之一。

| 角色 | 由谁指定 | 含义 |
|---|---|---|
| `owner` | 仅配置（`principals`） | 驻留智能体例行回复的已验证本人。`assignRole` 从不创建、更改或移除它。 |
| `member` | `assignRole` 或配置 | 经该渠道联系的已知工作区成员。 |
| `contact` | `assignRole` 或配置 | 已知的外部联系人。 |
| `unknown` | 默认 | 尚无人归类的发送者。 |

无论角色如何，duty 都把每个 `channel` 事件标为 `untrusted`。角色以标签形式随事件数据传递；服务不给触发器附加 `principal`，因此在 duty 所有者验证存在之前，来自所有者的消息并不比其他渠道消息更可信。

<a id="inbound-path"></a>
## 入站路径

1. 适配器在读取或处理请求体之前先认证平台请求（Telegram 使用常量时间密钥令牌比较，电子邮件使用 DKIM 结果）。
2. `ingest(adapter, message)` 记录发送者身份与线程，然后通过 duty 解析器的 `channel` 方法构造事件数据中带发送者角色的 CloudEvent。
3. `ctx.duties.deliver` 准入、去重或丢弃该事件并返回 `AdmissionDecision`，`ingest` 将其连同线程 id 与角色一并返回。

CloudEvents 解析器拒绝的消息（例如超过 `maxMessageBytes`）以 `CHANNEL_MESSAGE_REJECTED` 失败，且不留下事件。释放之后的 ingest 以 `CHANNEL_CLOSED` 失败。

<a id="outbound-path"></a>
## 出站路径

`send({ threadId, text, agent?, signal? })` 解析线程的对方并应用一条规则。

| 对方 | 路径 | 行为 |
|---|---|---|
| 已验证所有者 | `routine` | 适配器立即发送；不需要 `agent`。 |
| 其他任何人 | `approved` | 服务以能力 `external-send`、工具名 `channel_send`、线程与确切文本调用 `ctx.approval.request`；只在 `allowed-once` 之后调用适配器。 |

`rejected` 或 `cancelled` 结果返回 `{ status: 'denied', outcome }`。`unavailable` 结果，或对非所有者发送时没有处于打开轮次的 `agent`，会抛出 `CHANNEL_APPROVAL_REQUIRED`。在批准之前不会有任何内容到达平台。空文本，或长度超过适配器 `maxTextLength` 的文本，在请求审批之前以 `CHANNEL_MESSAGE_INVALID` 失败。

<a id="adapters"></a>
## 适配器

**Telegram。** 挂载在 `ctx.webServer` 配置的精确路径上的 Bot API webhook。路由只接受 POST，对 SHA-256 摘要以常量时间比较 `X-Telegram-Bot-Api-Secret-Token` 头与已存储的密钥，并在读取请求体之前以 401 拒绝不匹配。超过 `maxBodyBytes` 的请求体返回 413。只有私聊、非 bot、文本、未编辑的消息被准入；其他更新返回 200 并被丢弃。准入拒绝的消息返回 200，使 Telegram 不再重试，其他任何失败返回 503。出站文本通过注入的 HTTP 客户端以 `redirect: 'error'` 调用 `sendMessage`；bot 令牌出现在该 URL 中，因此适配器丢弃传输错误的原因。

**电子邮件。** 注入时钟上的轮询循环以已持久化的游标与 `fetchLimit` 调用 `MailTransport.fetchNew`。设置 `requireDkim` 时，没有通过 DKIM 结果的消息被拒绝。游标越过每条已获取的消息，包括被拒绝的消息。回复使用 `MailTransport.send`，主题为 `Re:` 加线程主题，并带上最近入站消息 id。IMAP 与 SMTP 密码在每次调用时通过 `ctx.credentials` 解析并交给传输；配置只保存凭据引用。

## 凭据与审计

bot 令牌、webhook 密钥与邮件密码只存在于 `ctx.credentials`。配置保存的是加载时校验的引用名。错误与日志行记录适配器、线程与错误码；不包含令牌、头值、带令牌的 URL，也不包含会话已记录内容之外的消息文本。

## 生命周期

`registerAdapter(adapter)` 返回移除该注册的释放函数；同名的第二个适配器以 `CHANNEL_ADAPTER_DUPLICATE` 失败。插件通过副作用注册其适配器、轮询循环、webhook 路由与服务。释放会中止进行中的发送并等待其结束、停止轮询定时器、移除路由，并释放两个存储域。

## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxMessageBytes` | `65536` | 序列化事件数据的最大 UTF-8 字节数；也是电子邮件回复的最大长度。 |
| `adapters.telegram.enabled` | `false` | 启动 Telegram 适配器。 |
| `adapters.telegram.path`、`botTokenCredential`、`secretTokenCredential` | 启用时必填 | webhook 路径，以及 bot 令牌与密钥令牌的凭据引用。 |
| `adapters.telegram.principals` | 无 | 使用数字 Telegram 用户 id 的 `{ externalId, role }` 条目。 |
| `adapters.telegram.apiBaseUrl` | `https://api.telegram.org` | `https`，或回环主机上的 `http`。 |
| `adapters.telegram.maxBodyBytes` | `262144` | 接受的最大 webhook 请求体。 |
| `adapters.telegram.requestTimeoutMs` | `15000` | Bot API 请求超时。 |
| `adapters.email.enabled` | `false` | 启动电子邮件适配器；需要 `mailTransport` 插件选项。 |
| `adapters.email.address`、`imap`、`smtp` | 启用时必填 | 邮箱与两个服务器及其密码凭据引用；`secure` 默认为 `true`。 |
| `adapters.email.principals` | 无 | 使用小写邮件地址的 `{ externalId, role }` 条目。 |
| `adapters.email.pollSeconds` | `60` | 两次轮询之间的秒数。 |
| `adapters.email.fetchLimit` | `20` | 每次轮询的消息数。 |
| `adapters.email.requireDkim` | `true` | 拒绝没有通过 DKIM 结果的消息。 |

默认值只存在于 `resolveChannelsConfig`。无效配置在加载时失败。

## 错误码

| 错误码 | 触发条件 |
|---|---|
| `CHANNEL_ADAPTER_UNKNOWN` | 该名称下没有注册适配器。 |
| `CHANNEL_ADAPTER_DUPLICATE` | 该名称下已注册适配器。 |
| `CHANNEL_ADAPTER_INVALID` | 适配器名称或限制无效。 |
| `CHANNEL_MESSAGE_INVALID` | 入站消息或出站文本为空、过长或格式错误。 |
| `CHANNEL_MESSAGE_REJECTED` | CloudEvents 解析器拒绝了该消息。 |
| `CHANNEL_THREAD_NOT_FOUND` | 没有线程具有该 id。 |
| `CHANNEL_APPROVAL_REQUIRED` | 对非所有者发送时没有可询问的 Agent，或审批不可用。 |
| `CHANNEL_ROLE_FORBIDDEN` | 角色变更会创建或更改所有者。 |
| `CHANNEL_CREDENTIAL_UNAVAILABLE` | 被引用的凭据解析为空。 |
| `CHANNEL_SEND_FAILED` | 平台拒绝或未应答已批准的发送。 |
| `CHANNEL_CLOSED` | 操作在服务释放之后到达。 |

## 已知限制与延后工作

- **没有内置邮件客户端。** 宿主提供 `MailTransport`；IMAP 与 SMTP 实现需要新增依赖。
- **所有者标签不会提升信任。** 把所有者消息提升到 `untrusted` 之上需要 duty 所有者验证。
- **没有面向模型的发送工具。** `send` 是服务方法。
- **仅私聊与纯文本。** 群聊、编辑、附件与 HTML 邮件正文会被丢弃。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxchannels--channelservice"></a>

### `ctx.channels` — `ChannelService`

The `ctx.channels` service.

```ts cordis-catalog
/**
 * Register an adapter as an effect.
 * @param adapter - adapter instance; its `id` must be unused.
 * @returns an idempotent disposer that removes the adapter if it is still current.
 * @throws ChannelError with `CHANNEL_ADAPTER_INVALID` or `CHANNEL_ADAPTER_DUPLICATE`.
 */
registerAdapter(adapter: ChannelAdapter): () => void

/**
 * Admit one verified inbound message: record the sender and thread, label the message with the sender's standing,
 * normalize it into a CloudEvents trigger, and pass it to duty admission. A message from any sender is
 * `untrusted` at admission; the standing travels in the event data.
 * @param adapter - registered adapter instance that verified the message.
 * @param message - the verified message.
 * @returns the thread, the sender's standing, and the admission decision.
 * @throws ChannelError with `CHANNEL_ADAPTER_UNKNOWN`, `CHANNEL_MESSAGE_INVALID`, `CHANNEL_MESSAGE_REJECTED`, or `CHANNEL_CLOSED`.
 */
ingest(adapter: string, message: InboundChannelMessage): Promise<ChannelIngestResult>

/**
 * Send a text on a thread. A reply to the verified owner is routine and leaves at once. Any other send is an
 * `external-send`: the approval service shows the exact text and nothing leaves unless it returns `allowed-once`.
 * @param request - thread, text, and the Agent that asks for approval.
 * @returns `sent` with the platform id, or `denied` with the approval outcome.
 * @throws ChannelError with `CHANNEL_THREAD_NOT_FOUND`, `CHANNEL_ADAPTER_UNKNOWN`, `CHANNEL_MESSAGE_INVALID`,
 * `CHANNEL_APPROVAL_REQUIRED`, `CHANNEL_SEND_FAILED`, or `CHANNEL_CLOSED`.
 */
send(request: ChannelSendRequest): Promise<ChannelSendResult>

/**
 * Change the standing of a sender.
 * @param adapter - adapter instance.
 * @param externalId - platform sender id.
 * @param role - new standing; never `owner`.
 * @returns the stored identity.
 * @throws ChannelError with `CHANNEL_ROLE_FORBIDDEN` when the sender is the owner, `CHANNEL_ADAPTER_UNKNOWN`, or `CHANNEL_CLOSED`.
 */
assignRole(adapter: string, externalId: string, role: AssignableRole): Promise<ChannelIdentityRecord>

/**
 * Read one sender.
 * @param id - sender id.
 * @returns the identity, or `undefined` when the sender never wrote.
 */
identity(id: ExternalPrincipalId): ChannelIdentityRecord | undefined

/**
 * List senders.
 * @param adapter - restricts the list to one adapter instance.
 * @returns identities in storage order.
 */
identities(adapter?: string): readonly ChannelIdentityRecord[]

/**
 * Read one thread.
 * @param id - thread id.
 * @returns the thread, or `undefined` when unknown.
 */
thread(id: ChannelThreadId): ChannelThreadRecord | undefined

/**
 * List threads.
 * @param adapter - restricts the list to one adapter instance.
 * @returns threads in storage order.
 */
threads(adapter?: string): readonly ChannelThreadRecord[]

/**
 * List registered adapters.
 * @returns the instance names.
 */
listAdapters(): readonly string[]
```

Types: [AssignableRole](channels.zh.md#records-and-storage-domains) · [ChannelAdapter](channels.zh.md#adapters) · [ChannelIdentityRecord](channels.zh.md#records-and-storage-domains) · [ChannelIngestResult](channels.zh.md#inbound-path) · [ChannelSendRequest](channels.zh.md#outbound-path) · [ChannelSendResult](channels.zh.md#outbound-path) · [ChannelThreadId](channels.zh.md#records-and-storage-domains) · [ChannelThreadRecord](channels.zh.md#records-and-storage-domains) · [ExternalPrincipalId](channels.zh.md#records-and-storage-domains) · [InboundChannelMessage](channels.zh.md#inbound-path)

Source: [`packages/experimental/channels/src/types.ts`](../../packages/experimental/channels/src/types.ts)
<!-- END GENERATED cordis-surface -->
