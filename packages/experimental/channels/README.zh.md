---
description: "驻留智能体的外部聊天渠道：带签名的 Telegram 与电子邮件消息成为不可信的职责事件，出站文本遵循所有者与审批规则。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-channels

[English](README.md) | 中文

## 概述

提供 `ctx.channels`，即把驻留智能体连接到外部聊天平台的渠道适配器注册表。适配器验证平台签名，将发送者映射为已存储的主体（`owner`、`member`、`contact` 或 `unknown`），并把消息作为 `channel` 来源类型的 CloudEvent 交给职责准入，职责始终将其视为不可信。发给已验证所有者的出站文本作为例行回复发出；其他任何文本都经审批服务并展示确切文本，只在一次性授权后发送。本包附带两个适配器：Telegram Bot API webhook，以及基于类型化邮件传输的电子邮件轮询器。二者在未配置时均关闭。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当驻留智能体需要通过 Telegram 或电子邮件接收工作区之外人员的消息并回复他们时，选择本包。它需要 `storageDomain`、`duties`、`approval` 与 `credentials` 服务，Telegram 路由另需 `webServer` 服务。请先挂载 `@moonweaveai/dsh-experimental-duty` 与 `@moonweaveai/dsh-host-webserver`。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-channels'
  config:
    adapters:
      telegram:
        enabled: true
        path: /channels/telegram
        botTokenCredential: telegram-bot-token
        secretTokenCredential: telegram-webhook-secret
        principals:
          - { externalId: '123456789', role: owner }
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxMessageBytes` | `65536` | 序列化事件数据的最大 UTF-8 字节数；更大的入站消息以 `CHANNEL_MESSAGE_REJECTED` 拒绝。它也是电子邮件回复的最大长度。 |
| `adapters.telegram.enabled` | `false` | 启动 Telegram 适配器及其 webhook 路由。 |
| `adapters.telegram.path` | 启用时必填 | webhook 路由在 Web 服务器上的精确绝对路径。 |
| `adapters.telegram.botTokenCredential` | 启用时必填 | 保存 bot 令牌的凭据引用。令牌每次调用时读取，从不存入配置。 |
| `adapters.telegram.secretTokenCredential` | 启用时必填 | 保存 webhook 密钥令牌的凭据引用，Telegram 会在 `X-Telegram-Bot-Api-Secret-Token` 头中回传它。 |
| `adapters.telegram.principals` | 无 | 地位高于 `unknown` 的发送者：`{ externalId, role }` 列表，`externalId` 为数字形式的 Telegram 用户 id。除非在此列出，否则没有人是所有者。 |
| `adapters.telegram.apiBaseUrl` | `https://api.telegram.org` | Bot API 基础 URL：`https`，或回环主机上的 `http`。 |
| `adapters.telegram.maxBodyBytes` | `262144` | 接受的最大 webhook 请求体。 |
| `adapters.telegram.requestTimeoutMs` | `15000` | Bot API 请求被中止前的毫秒数。 |
| `adapters.email.enabled` | `false` | 启动电子邮件适配器及其轮询循环。 |
| `adapters.email.address` | 启用时必填 | 邮箱地址；回复从它发出。 |
| `adapters.email.imap`、`adapters.email.smtp` | 启用时必填 | `{ host, port, secure, user, passwordCredential }`；`secure` 默认为 `true`，`passwordCredential` 是凭据引用。 |
| `adapters.email.principals` | 无 | 与 Telegram 相同，`externalId` 为小写邮件地址。 |
| `adapters.email.pollSeconds` | `60` | 两次轮询之间的秒数。 |
| `adapters.email.fetchLimit` | `20` | 每次轮询的最大消息数。 |
| `adapters.email.requireDkim` | `true` | 拒绝没有通过 DKIM 结果的消息。 |

默认值只由 `resolveChannelsConfig` 应用。未知键、已启用适配器缺少必填字段、格式错误的凭据引用或路径、非数字的 Telegram 所有者 id、非小写的邮件所有者、重复主体，以及既非 `https` 也非回环 `http` 的 `apiBaseUrl`，都会在加载时失败。启用电子邮件却没有邮件传输同样在加载时失败。

### 提供邮件传输

电子邮件适配器通过类型化的 `MailTransport`（`fetchNew` 与 `send`）与邮件服务器通信，宿主经 `createChannelsPlugin({ clock, httpClient, mailTransport })` 提供它。本包不附带 IMAP 或 SMTP 客户端；传输会收到已解析的账户，其中包含该次调用从 `ctx.credentials` 读取的密码，且不得记录它。

```ts
import type { MailTransport } from '@moonweaveai/dsh-experimental-channels'

declare const transport: MailTransport
```

### 从工具或控制器发送

```ts
import type { Agent } from '@moonweaveai/dsh-agent'
import type { Context } from '@moonweaveai/cordis'
import type { ChannelThreadId } from '@moonweaveai/dsh-experimental-channels'

declare const ctx: Context
declare const agent: Agent, threadId: ChannelThreadId

const result = await ctx.channels.send({ threadId, text: 'Done: the report is attached.', agent })
// result.status is 'sent' (route 'routine' or 'approved') or 'denied' with the approval outcome.
```

所有者线程立即发送，不需要 `agent`。其他每个线程都需要处于打开轮次中的 `agent`；缺少它，或审批不可用时，`send` 抛出 `CHANNEL_APPROVAL_REQUIRED` 且不发送任何内容。

<a id="understand-the-implementation"></a>
## 理解实现

**存储。** 两个存储域保存状态。`channel_identity`（`identities`）为每个适配器与发送者存储一条记录，含其角色、显示名以及首次与最近出现时间。`channel_thread`（`threads`、`cursors`）为每个会话存储一条记录，含其对方、最近入站消息 id 与电子邮件轮询游标。id 为带品牌的 `ExternalPrincipalId` 与 `ChannelThreadId`。

**主体。** 配置在启动时播种角色。`owner` 只来自配置；`assignRole` 在 `member`、`contact` 与 `unknown` 之间调整发送者，并以 `CHANNEL_ROLE_FORBIDDEN` 拒绝更改现有所有者。未列出的发送者记录为 `unknown`。

**入站。** `ingest` 记录发送者与线程，通过职责解析器的 `channel` 方法构造事件数据中带角色的 CloudEvent，并调用 `ctx.duties.deliver`。职责准入把每个 `channel` 事件标为不可信，包括来自所有者的事件；所有者角色只是事件数据中的标签，不会给触发器附加 `principal`。

**出站。** `send` 把对已验证所有者的回复作为 `routine` 发出。对其他每个对方，它以能力 `external-send`、线程与确切文本调用 `ctx.approval.request`，并且只在 `allowed-once` 之后调用适配器。被拒绝、被取消或不可用的结果返回 `denied` 或抛出 `CHANNEL_APPROVAL_REQUIRED`，且不联系平台。空文本，或长度超过适配器 `maxTextLength`（Telegram 为 4096）的文本，会在请求审批之前以 `CHANNEL_MESSAGE_INVALID` 拒绝。

**Telegram。** webhook 路由在读取请求体之前，对 SHA-256 摘要以常量时间比较密钥令牌头与已存储的密钥，不匹配时以 401 拒绝。只有私聊、非 bot、文本、未编辑的消息被准入；其他更新返回 200 并被丢弃。准入拒绝的消息返回 200 并记录日志，因此 Telegram 不会重试；其他失败返回 503，Telegram 会重试。出站 `sendMessage` 经注入的 HTTP 客户端发出；bot 令牌位于请求 URL 中，因此传输错误会在到达日志或模型之前丢弃其原因。

**电子邮件。** 轮询循环在注入的时钟上运行，并在已持久化的游标之后最多获取 `fetchLimit` 条消息。设置 `requireDkim` 时，没有通过 DKIM 结果的消息被拒绝，游标仍会前进，因此不会再次获取同一消息。回复沿用线程主题与 `inReplyTo`。

**卸载。** 服务、轮询定时器、进行中的发送与 Telegram 路由都是插件的副作用。HMR 释放会注销适配器、中止进行中的工作并等待其结束、移除路由，并释放两个存储域。审计日志只记录适配器与线程，从不包含令牌或消息文本。

<a id="further-exploration"></a>
## 延伸阅读

- [渠道子系统](../../../docs/subsystems/channels.zh.md)：记录、错误码，以及信任与审批规则。
- [职责包](../duty/README.zh.md)：准入、`channel` 触发来源与信任标签。
- [审批子系统](../../../docs/subsystems/approval.zh.md)：本包发起的 `external-send` 请求。

<a id="model-experience"></a>
## 模型体验

### 入站渠道消息

#### 模型看到什么

本包不注册提示文本或工具模式。渠道消息经职责以来源为 `duty-trigger` 的不可信消息形式到达驻留智能体，携带适配器 id、发送者角色与文本；会话像记录任何职责消息一样将其记录为 `user/message`。

#### Token 影响

每条被准入的消息向驻留线程添加其自身文本与一个简短信封。被丢弃或被拒绝的消息不增加任何内容。

#### KV 缓存影响

消息追加到驻留线程末尾，因此既有提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **没有内置邮件客户端。** 电子邮件适配器使用宿主提供的 `MailTransport`；IMAP 与 SMTP 实现需要新增依赖，已延后。启用电子邮件却没有传输会在加载时失败。
- **所有者标签不会提升信任。** 职责把每个 `channel` 事件标为不可信。把所有者消息提升到不可信之上，需要职责的所有者验证以及 `duty` 的接口变更。
- **没有面向模型的发送工具。** `ctx.channels.send` 是服务方法；让驻留智能体起草回复的工具属于后续工作。
- **两个适配器。** 仅 Telegram 与电子邮件；其他平台通过 `registerAdapter` 注册。
- **仅私聊与纯文本。** 群聊、已编辑消息、附件与 HTML 邮件正文会被丢弃。
- **没有重试队列。** 失败的出站发送会报告给调用方，不会排队。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
