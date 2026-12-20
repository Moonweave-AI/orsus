---
description: "驻留智能体的外部聊天渠道：带签名的 Telegram、电子邮件、企业微信（微信）、微信公众号、微信客服、QQ、Slack 与 Discord 消息成为不可信的职责事件，出站文本遵循所有者与审批规则。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-channels

[English](README.md) | 中文

## 概述

提供 `ctx.channels`，即把驻留智能体连接到外部聊天平台的适配器注册表。适配器验证平台签名，将发送者映射为已存储的主体（`owner`、`member`、`contact` 或 `unknown`），并把消息作为 `channel` 来源类型的不可信 CloudEvent 交给职责准入。发给已验证所有者的回复属于例行操作；其他任何文本只有在其确切文字获得一次性批准后才会发送。本包附带八个适配器，未配置时均关闭：Telegram Bot API webhook、电子邮件轮询器，以及企业微信（微信）、微信公众号、微信客服、QQ 机器人、Slack 与 Discord 的带签名 webhook。个人微信保持 `PLATFORM_RESTRICTED`，绝不模拟或替代。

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

当驻留智能体需要通过 Telegram、电子邮件、企业微信（微信）、QQ、Slack 或 Discord 接收工作区之外人员的消息并回复他们时，选择本包。它需要 `storageDomain`、`duties`、`approval` 与 `credentials` 服务，每个 webhook 路由另需 `webServer` 服务。请先挂载 `@moonweaveai/orsus-experimental-duty` 与 `@moonweaveai/orsus-host-webserver`。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-channels'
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
| `adapters.wecomWechat.enabled` | `false` | 启动企业微信（微信）适配器及其回调路由。 |
| `adapters.wecomWechat.path` | 启用时必填 | 回调路由的精确绝对路径；每个启用的 webhook 适配器都需要自己的路径。 |
| `adapters.wecomWechat.corpIdCredential`、`agentIdCredential`、`secretCredential`、`tokenCredential`、`encodingAesKeyCredential` | 启用时必填 | 企业 id、数字形式的应用 agent id、应用 secret、回调 Token 与回调 EncodingAESKey 的凭据引用。 |
| `adapters.wecomWechat.principals` | 无 | 角色为 `owner` 或 `member` 的企业微信用户 id。只有列出的成员被准入，其他发送者一律丢弃。 |
| `adapters.wechatOfficialAccount.enabled` | `false` | 启动微信公众号适配器及其回调路由（`GET` SHA-1 校验、`POST` XML 默认要求 `encrypt_type=aes` 并拒绝 DTD/ENTITY）。 |
| `adapters.wechatOfficialAccount.path`、`appIdCredential`、`appSecretCredential`、`tokenCredential`、`encodingAesKeyCredential` | 启用时必填（`requireEncrypted` 为 `true` 时须填 `encodingAesKeyCredential`） | 回调路径与凭据引用；`requireEncrypted` 默认为 `true`。 |
| `adapters.wechatOfficialAccount.principals` | 无 | `{ externalId, role }` 条目，`externalId` 为公众号 OpenID。 |
| `adapters.wechatCustomerService.enabled` | `false` | 启动微信客服（Kf）适配器及其带持久化 `sync_msg` 游标的 `kf_msg_or_event` 回调路由。 |
| `adapters.wechatCustomerService.path`、`corpIdCredential`、`secretCredential`、`tokenCredential`、`encodingAesKeyCredential` | 启用时必填 | 回调路径与凭据引用；可选 `openKfid`、`syncPageLimit`（`100`）与 `maxSyncPages`（`20`）。 |
| `adapters.wechatCustomerService.principals` | 无 | `{ externalId, role }` 条目，`externalId` 为客户 `external_userid`。 |
| `adapters.qq.enabled` | `false` | 启动 QQ 机器人适配器及其回调路由。 |
| `adapters.qq.path`、`appIdCredential`、`appSecretCredential` | 启用时必填 | 回调路径，以及机器人 app id 与机器人 secret（用于派生签名密钥）的凭据引用。 |
| `adapters.qq.principals` | 无 | `{ externalId, role }` 条目，`externalId` 为 QQ 用户 openid。 |
| `adapters.qq.tokenUrl` | `https://bots.qq.com/app/getAppAccessToken` | 签发访问令牌的 URL。 |
| `adapters.slack.enabled` | `false` | 启动 Slack 适配器及其事件路由。 |
| `adapters.slack.path`、`botTokenCredential`、`signingSecretCredential` | 启用时必填 | 事件路径，以及 bot 令牌与签名密钥的凭据引用。 |
| `adapters.slack.principals` | 无 | `{ externalId, role }` 条目，`externalId` 为 Slack 成员 id。 |
| `adapters.discord.enabled` | `false` | 启动 Discord 适配器及其交互路由。 |
| `adapters.discord.path`、`botTokenCredential`、`publicKeyCredential` | 启用时必填 | 交互路径，以及 bot 令牌与应用公钥（64 个十六进制字符）的凭据引用。 |
| `adapters.discord.principals` | 无 | `{ externalId, role }` 条目，`externalId` 为 Discord 用户 id。 |
| `adapters.discord.acknowledgementText` | `Received.` | 交互应答向运行命令的用户显示的私密回复。 |
| `adapters.<platform>.apiBaseUrl` | `https://qyapi.weixin.qq.com`、`https://api.sgroup.qq.com`、`https://slack.com`、`https://discord.com/api/v10` | `wecomWechat`、`qq`、`slack` 与 `discord` 的平台 API 基础 URL：`https`，或回环主机上的 `http`。 |
| `adapters.<platform>.maxBodyBytes`、`requestTimeoutMs` | `262144`、`15000` | 接受的最大回调请求体，以及平台 API 请求被中止前的毫秒数。 |
| `adapters.<platform>.replayWindowSeconds` | `300` | 已签名时间戳与时钟之间允许的最大秒数差。 |
| `adapters.email.enabled` | `false` | 启动电子邮件适配器及其轮询循环。 |
| `adapters.email.address` | 启用时必填 | 邮箱地址；回复从它发出。 |
| `adapters.email.imap`、`adapters.email.smtp` | 启用时必填 | `{ host, port, secure, user, passwordCredential }`；`secure` 默认为 `true`，`passwordCredential` 是凭据引用。 |
| `adapters.email.principals` | 无 | 与 Telegram 相同，`externalId` 为小写邮件地址。 |
| `adapters.email.pollSeconds` | `60` | 两次轮询之间的秒数。 |
| `adapters.email.fetchLimit` | `20` | 每次轮询的最大消息数。 |
| `adapters.email.requireDkim` | `true` | 拒绝没有通过 DKIM 结果的消息。 |

默认值只由 `resolveChannelsConfig` 应用。未知键、已启用适配器缺少必填字段、格式错误的凭据引用或路径、非数字的 Telegram 所有者 id、格式错误的企业微信、QQ、Slack 或 Discord 发送者 id、既非 owner 也非 member 的企业微信主体、非小写的邮件所有者、重复主体、两个适配器共用一条路径，以及既非 `https` 也非回环 `http` 的 API URL，都会在加载时失败。启用电子邮件却没有邮件传输同样在加载时失败。

### 提供邮件传输

电子邮件适配器通过类型化的 `MailTransport`（`fetchNew` 与 `send`）与邮件服务器通信，宿主经 `createChannelsPlugin({ clock, httpClient, mailTransport })` 提供它。本包不附带 IMAP 或 SMTP 客户端；传输会收到已解析的账户，其中包含该次调用从 `ctx.credentials` 读取的密码，且不得记录它。

```ts
import type { MailTransport } from '@moonweaveai/orsus-experimental-channels'

declare const transport: MailTransport
```

### 从工具或控制器发送

```ts
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Context } from '@moonweaveai/cordis'
import type { ChannelThreadId } from '@moonweaveai/orsus-experimental-channels'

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

**企业微信（微信）。** 一条路由承载自建应用回调。`GET` 是 URL 验证：它检查 `msg_signature`（对排序后的 Token、时间戳、nonce 与 `echostr` 做 SHA-1）和重放窗口，解密 `echostr`，检查接收方 id 等于企业 id，并以纯文本应答。`POST` 拒绝 DTD/ENTITY 声明（`400`），只读取 `Encrypt` 字段，先对其检查 `msg_signature`，再检查重放窗口，之后才解密（AES-256-CBC，密钥取自 EncodingAESKey，PKCS#7 填充到 32 字节）并检查接收方 id。来自已列出成员、发给已配置 agent 的文本消息被准入；其余一切（包括任何外部联系人）得到空的 200。回复使用应用消息 API：每次发送先用企业 id 与应用 secret 获取访问令牌，再向该成员发送文本（最多 682 个字符，可满足 2048 字节上限）。应用 secret 与访问令牌位于请求 URL 中，因此传输错误会丢弃其原因。

**微信公众号。** `GET` 校验 SHA-1 `signature`（`token`、`timestamp`、`nonce`）并回显 `echostr`。`POST` 拒绝 DTD/ENTITY 声明，校验 `signature` 与 `msg_signature` 并执行带 `receiveId === appId` 校验的 AES-256-CBC 解密（`requireEncrypted` 为 `true` 时拒绝明文），更新持久化 48h/5 条或 1m/3 条回复窗口，将文本消息入队至有界异步队列，并返回 HTTP `200` `'success'`。出站 `custom/send` 使用单飞访问令牌缓存，遇 `40001`/`40014`/`42001` 刷新一次，对 `429`/`45009`/`45011`/`-1` 执行退避重试，并拒绝过期或耗尽的窗口（含 `45015`/`45047`）。`buildWechatOaPassiveReplyXml` 构造可选加密被动回复 XML。

**微信客服（Kf）。** 在独立路由上调用企业微信客服 API，与自建应用严格隔离。`GET` 解密 `echostr`；`POST` 校验 `msg_signature`、重放窗口、`corpId` 并拒绝 DTD/ENTITY 后立即返回 HTTP `200`，同时触发按 `open_kfid` 合并串行的 `sync_msg` 循环，且仅在页消息入队成功后把 `next_cursor` 持久化到 `channel_thread.cursors`。出站 `send_msg` 强制检查 48h/5 条窗口并映射 `95001`/`95002`/`95010`/`95011`；`sendMsgOnEvent` 在配额外使用一次性 20s 欢迎码，`recallMsg` 强制 2 分钟撤回窗口且保留已消耗配额。

**QQ 机器人。** 官方 QQ 机器人 webhook。机器人 secret 重复到 32 字节即为 ed25519 种子。事件请求需要对时间戳头加原始请求体的有效 `X-Signature-Ed25519`，且时间戳位于重放窗口内。`op` 13 校验挑战以对 `event_ts` 与 `plain_token` 的签名应答；由于这是对调用方选定文本的签名，仅当 `plain_token` 为 URL 安全文本且 `event_ts` 为位于重放窗口内的十进制数时才接受挑战，因此该文本绝不可能是已签名的事件。`C2C_MESSAGE_CREATE` 私聊消息被准入。回复是被动的：每次发送先获取访问令牌，再以递增的 `msg_seq` 回复所收消息的 id。

**Slack。** Events API 路由。请求需要 `X-Slack-Signature` 等于 `v0=` 加上以签名密钥对 `v0:{timestamp}:{body}` 计算的 HMAC-SHA256，且时间戳位于重放窗口内；该检查在解析请求体之前运行。`url_verification` 返回其挑战。来自真人、无子类型且无 bot id 的私信（`im`）被准入。回复使用 `chat.postMessage`，以 bot 令牌作为 bearer 头。

**Discord。** 交互端点。请求需要对 `X-Signature-Timestamp` 加原始请求体的 ed25519 `X-Signature-Ed25519`，以应用公钥验证，且时间戳位于重放窗口内；失败时按 Discord 的要求返回 401。PING 返回 PONG。带字符串选项的斜杠命令调用被准入为调用用户的消息，并以私密回复确认。回复通过 bot REST API 与该用户打开私信频道并在其中发送，因此回复绝不会出现在共享频道中，且 `allowed_mentions` 为空。

**卸载。** 服务、轮询定时器、进行中的发送与 webhook 路由都是插件的副作用。HMR 释放会注销适配器、中止进行中的工作并等待其结束、移除路由，并释放两个存储域。审计日志只记录适配器与线程，从不包含令牌或消息文本。

### 企业微信实时回复测试

在个人微信中键入的回复是否到达应用回调，尚未在真实租户上测试。企业微信管理员可按下列流程运行该测试。离线套件以生成的密钥在回环服务器上覆盖四个聊天适配器的签名、解密、重放窗口、发送者映射、准入与审批，并含一次在本地扮演企业微信服务器的端到端运行；没有任何测试调用真实平台。

1. 在配置界面或 `.env` 中保存五个凭据，名称须与下方配置引用的名称完全一致：企业 id（`wecom-corp-id`）、数字形式的 agent id（`wecom-agent-id`）、应用 secret（`wecom-secret`）、回调 Token（`wecom-token`）与回调 EncodingAESKey（`wecom-encoding-aes-key`）。适配器只通过 `ctx.credentials` 读取它们。
2. 在 `cordis.yml` 中启用适配器；宿主随后在 `/channels/wecom` 提供回调，`principals` 列出可以向应用发消息的企业微信用户 id。

```yaml
- name: '@moonweaveai/orsus-experimental-channels'
  config:
    adapters:
      wecomWechat:
        enabled: true
        path: /channels/wecom
        corpIdCredential: wecom-corp-id
        agentIdCredential: wecom-agent-id
        secretCredential: wecom-secret
        tokenCredential: wecom-token
        encodingAesKeyCredential: wecom-encoding-aes-key
        principals:
          - { externalId: zhangsan, role: owner }
```

3. 以解析后的适配器设置调用 `checkWecomReadiness(config, credentials)`。它报告缺失的凭据名称与格式错误（Token 为 3 到 32 个字母与数字，EncodingAESKey 为解码后得 32 字节的 43 个 base64 字符，agent id 为数字），且从不返回任何值。
4. 在企业微信管理后台创建自建应用，复制其企业 id、agent id 与 secret，并在其接收消息设置中填写回调 URL（`https://<公网主机>/channels/wecom`）、Token 与 EncodingAESKey。保存时企业微信发出验证请求；仅当 Token 与密钥匹配时适配器才会应答。
5. 使回调 URL 可从公网经 HTTPS 访问。对于回复，请检查应用是否要求为宿主的出站地址配置可信域名或可信 IP；管理员须在应用设置中确认。
6. 在企业微信租户的微信插件设置中，启用允许成员在微信插件中接收并回复聊天消息的选项，并确认所列成员在应用的可见范围内。
7. 从成员的微信向应用发送一条消息，检查驻留智能体是否收到不可信事件；让其回复并确认文本到达微信；最后在微信中键入回复，检查是否有回调到达。将结果（是否收到及日期）记录在本 README 的已知限制中。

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
- **企业微信只触达成员，且回复路径未经测试。** 经微信插件把在个人微信中键入的回复送达应用回调，尚未在真实租户上测试；上文的流程即测试它的步骤。只有列出的成员被准入，且不使用非官方微信协议。
- **平台范围。** Discord 准入斜杠命令文本而非自由私信，因为交互端点不携带消息事件。QQ 回复是被动的：它们回复所收消息的 id，并随之过期。Slack 只准入私信。其他平台通过 `registerAdapter` 注册。
- **企业微信/QQ 没有访问令牌缓存。** 企业微信与 QQ 每条消息都获取新的访问令牌；微信公众号与微信客服使用单飞令牌缓存。
- **仅私聊与纯文本。** 群聊、已编辑消息、附件与 HTML 邮件正文会被丢弃。
- **没有重试队列。** 失败的出站发送会报告给调用方，不会排队。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
