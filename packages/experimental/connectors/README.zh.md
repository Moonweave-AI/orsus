---
description: "邮件与日历连接器：Gmail 与 Google Calendar、Microsoft Graph、IMAP/SMTP 与 CalDAV，将提供方推送转为职责事件，并提供搜索、读取、起草以及需批准的发送和日历变更。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-connectors

[English](README.md) | 中文

## 概述

常驻智能体无需持有账户，也能跟进一个人的邮件和日历。每个已连接的账户把提供方的变更转为不可信的职责事件，并给模型提供搜索、读取和起草工具。发送邮件、创建事件和回复邀请都要等待有人批准其确切内容。每个连接器在配置之前都处于禁用状态。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

### 何时选择

当常驻智能体需要对新邮件或日历变更作出反应并准备回复，或当模型需要在邮箱或日历中查找内容时，请选择此包。它从不自行发送或回复：每次发送、创建事件和回复邀请都由人批准。

### 最小配置

根插件拥有 `connector_cursor` 存储域、`connectors` 服务、工具和可选的推送监听器。每个提供方是单独的插件。它们都按名称从 `ctx.credentials` 读取 OAuth 令牌和应用密码。

```yaml
- name: '@moonweaveai/cantilune-experimental-connectors'
  config:
    listener: true
    listenPort: 8788
- name: '@moonweaveai/cantilune-experimental-connectors/google'
  config:
    enabled: true
    instance: work-google
    accessTokenCredential: GOOGLE_ACCESS_TOKEN
    emailAddress: me@example.com
    pubsubTopic: projects/demo/topics/gmail
    pubsubAudience: https://push.example.com/connectors/work-google
    pubsubServiceAccount: push@demo.iam.gserviceaccount.com
    calendarAddress: https://push.example.com/connectors/work-google
    calendarTokenCredential: GOOGLE_CHANNEL_TOKEN
```

| 根插件字段 | 默认值 | 含义 |
|---|---|---|
| `listener` | `false` | 绑定推送监听器。没有它时，需要推送的账户只在启动和续订时追赶。 |
| `listenHost`, `listenPort` | `127.0.0.1`, `0` | 绑定地址和端口；监听器提供 `POST /connectors/<instance>`。 |
| `maxPushBodyBytes`, `pushTimeoutMs` | `1048576`, `10000` | 推送正文的上限，超出则回答 413，以及读取期限。 |
| `residents` | 空 | 接收每个连接器事件的常驻智能体；为空时由职责触发器决定路由。 |
| `proposalTtlSeconds`, `maxProposals` | `3600`, `50` | 事件提案等待 `connector_create_event` 的时长和数量。 |
| `maxBodyChars`, `maxSearchResults` | `20000`, `25` | 返回给模型的文本和结果上限。 |
| `httpTimeoutMs`, `maxResponseBytes` | `15000`, `4194304` | 单次提供方调用的期限和大小上限。 |
| `maxDataBytes` | `65536` | 职责准入接受的序列化事件数据上限。 |

每个提供方插件都接受 `enabled`（默认 `false`）、`instance`、`renewBeforeSeconds`、`retrySeconds`、`resyncLimit` 和 `maxPagesPerSync`。已启用但配置错误的提供方会在配置加载时失败，并且不注册任何内容。

### 提供方

| 模块 | 入站变更 | 续订与恢复 |
|---|---|---|
| `google` | Gmail `users.watch` 推送到 Pub/Sub；Calendar 通道。 | 从已存储的 history id 同步 Gmail 历史；404 表示该 id 已过期，运行有界重新同步。Calendar 同步令牌遇到 410 时同样恢复。监听在到期前续订。 |
| `microsoft` | Graph 的邮件与日历变更通知。 | 验证令牌握手、`clientState` 检查、订阅续订、delta 链接，以及遇到 410 时的有界重新同步。 |
| `imap-caldav` | IMAP IDLE 与带同步令牌的 CalDAV 轮询。 | 每个 `UIDVALIDITY` 一套 UID 游标；有效性变化或同步令牌失效时运行有界重新同步。IDLE 在服务器断开之前重启。 |

IMAP、SMTP 和 CalDAV 协议位于带类型的 `ImapCaldavTransports` 接口之后，以 `ctx.imapCaldavTransports` 提供。`@moonweaveai/cantilune-experimental-connectors/imap-caldav-provider` 子路径附带基于 `imapflow`、`nodemailer` 和 `tsdav` 的纯 JavaScript 提供方实现；自定义部署也可以挂载其他提供方。

### 工具

| 工具 | 批准 | 用途 |
|---|---|---|
| `connector_search` | 无 | 搜索邮件或事件。 |
| `connector_read` | 无 | 读取一封邮件或一个事件。 |
| `connector_draft` | 无 | 在提供方存储草稿，不发送。 |
| `connector_propose_event` | 无 | 保留事件提案但不创建。 |
| `connector_send` | `external-send`，展示确切内容 | 发送已存储的草稿。 |
| `connector_create_event` | `external-send`，展示确切内容 | 创建提案对应的事件并邀请其参与者。 |
| `connector_respond_event` | `calendar-accept`，展示确切内容 | 接受、拒绝或暂时接受邀请。 |

<a id="understand-the-implementation"></a>
## 理解实现

**事件。** 账户调用 `host.emit`，它用 `createCloudEventParser(...).connector` 构造 CloudEvents 1.0 信封，并通过 `ctx.duties.deliver` 交付。来源是 `cantilune:connector/<instance>`，信任级别为不可信。交付失败时已存储的游标保持不变，所以下一次推送会重复该变更。

**推送认证。** Google 邮件推送携带 OIDC 令牌，账户用 Google 的签名密钥验证它：RS256 签名、签发者、受众、推送服务账户已验证的邮箱和有效期。Calendar 推送携带注册时选定的通道 id 和令牌。Microsoft 通知必须携带为该账户存储的订阅 id 和 `clientState`。其他任何推送都以 401 拒绝，并且不抓取任何内容。

**批准。** `tools/pre-execute` 关卡读取草稿、提案或事件，展示其确切的收件人、主题和正文，或标题、时间和参与者，并为该调用记录摘要。工具主体会再次读取内容，摘要不同或没有记录批准时拒绝执行。没有批准服务时，关卡拒绝。

**游标。** `connector_cursor` 为每个账户和范围存储一条记录：提供方游标、监听 id 和到期时间，以及有界重新同步的次数、时间和原因。记录在重启后保留；账户启动时从中追赶。

**密钥。** 凭据按调用读取，从不存入记录、事件、审计文本或错误。错误文本只写明提供方操作和状态。

<a id="model-experience"></a>
## 模型体验

### 搜索与读取工具

#### 模型看到什么

`connector_search` 接收 `account`、`kind`（`mail` 或 `event`）、`query` 和可选的 `limit`，每条结果返回一行，含 id、标题、详情和时间。`connector_read` 接收一个 id，返回发件人或组织者、时间、收件人、地点，以及受 `maxBodyChars` 限制的正文。两者的结果开头都有标注，说明内容是不可信的提供方数据。

#### Token 影响

插件挂载期间，工具描述每次请求有固定开销。一次搜索最多增加 `maxSearchResults` 行短文本，一次读取增加一段有界正文，它会保留在历史中直到压缩。

#### KV 缓存影响

工具描述不变时请求前缀保持不变。结果追加在已有历史之后。

### 起草与提案工具

#### 模型看到什么

`connector_draft` 返回已存储的 `draftId`、收件人和主题，并注明未发送。`connector_propose_event` 返回 `proposalId`、标题与时间以及提案过期时间，并注明未创建。两者都不会询问用户。

#### Token 影响

挂载期间有固定的描述开销；每次调用追加其参数和一条简短结果。

#### KV 缓存影响

工具描述不变时请求前缀保持不变。结果追加在已有历史之后。

### 需批准的工具

#### 模型看到什么

`connector_send`、`connector_create_event` 和 `connector_respond_event` 只有在人批准所展示的内容之后才会运行。人看到的是收件人、主题和正文，或标题、时间和参与者，或对事件的邀请回复。批准后的结果是一行确认。拒绝、批准之后草稿或事件发生变化，或没有批准服务，都会作为工具错误到达模型，并且不发送任何内容。

#### Token 影响

挂载期间有固定的描述开销；每次调用追加其参数和一条简短结果或错误。

#### KV 缓存影响

工具描述不变时请求前缀保持不变。结果追加在已有历史之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **使用预先签发的凭据** — OAuth 访问令牌从 `ctx.credentials` 读取；此包不运行 OAuth 流程，也不刷新令牌。
- **公共推送端点属于部署工作** — Gmail 和 Graph 推送需要通往监听器的公共 HTTPS 路由，Gmail 还需要 Pub/Sub 主题和订阅。
- **仅纯文本草稿** — 草稿只携带文本；不读取也不发送附件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
