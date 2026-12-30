---
description: "面向成员与智能体的已连接应用：经过审核的目录、机密保存在凭据库中的账户、按操作设置的规则、确切内容的批准、回执、选定范围与窗口选择，以及变更事件。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-integrations

[English](README.md) | 中文

## 概述

成员把一个外部产品的账户连接一次，智能体就能通过两个工具使用它，而且始终看不到机密。读取直接运行；除非成员另有选择，每个更改都带着确切内容询问一个人，并留下回执。应用由其他插件注册。显示名无法标识 OAuth 授权时，应用返回 `renewal: 'separate'`，创建拥有独立规则的新连接。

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

当成员及其智能体需要在自托管或使用自有账户的产品（如代码托管、聊天服务器或文件共享）中工作时，请选择此包。再加一个调用 `ctx.integrations.registerApp` 的应用插件；没有应用插件时，本包只提供目录。

### 最小配置

插件需要 `storageDomain`、`credentials`、`spaceRegistry`、`tools` 和 `agents`。批准、设置、Web 服务器、工作区领域、污点、自主级别、职责和调度分发器在存在时使用。

```yaml
- name: '@moonweaveai/orsus-experimental-integrations'
  config:
    freeOnly: true
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `freeOnly` | `true` | 拒绝调用可能产生账单的应用。成员可在应用设置中更改。 |
| `pollSeconds` | `300` | 两次询问变更之间的秒数；也是成员设置。 |
| `receiptDays`、`receiptCount` | `90`、`5000` | 回执的保存天数与数量上限；天数是成员设置。 |
| `requestTimeoutMs`、`maxBodyBytes` | `30000`、`5000000` | 对服务器一次请求的时限与最大响应。 |
| `maxRetries`、`maxWaitMs` | `2`、`20000` | 服务器要求放慢时，读取的重试次数与最长等待。 |
| `maxItems` | `100` | 一个列表操作最多返回的条数。 |
| `deliveryDays`、`deliveryCount` | `14`、`5000` | 用于去重的变更记忆。 |
| `maxDeliveryBytes`、`deliveryAttempts` | `1000000`、`8` | 最大投递与向失败监听者的最多投递次数。 |
| `retrySeconds`、`maxBackoffSeconds`、`startDelayMs` | `30`、`3600`、`2000` | 失败后的停顿，以及启动后首次投递前的停顿。 |
| `signInTtlMs`、`refreshBeforeMs` | `600000`、`60000` | 已开始的登录的有效期与令牌提前续期时间。 |
| `findOperations`、`resultChars`、`approvalChars` | `12`、`20000`、`20000` | 工具回答与请人批准内容的上限。 |

### 谁可以使用什么

访问范围为 `member` 的连接服务其所有者以及为所有者工作的智能体；`space` 服务所在空间的成员和智能体。访客既不能使用也不能连接。所有者和空间管理者可以更改连接；只有所有者可以共享它或更换账户。智能体代表启动其会话的成员；没有这一记录的常驻智能体代表空间唯一的所有者；无法确定时不提供任何账户。

当应用的 `presentation.scope` 给出可选部分时，成员可以把连接限制到选定部分，例如某些仓库。能引导某个会话或智能体的成员还可以选择该窗口使用哪些连接。两者限制智能体和自动化，不限制成员在自己页面上的操作。

选定部分后，在应用的范围输入中指明某个选定部分的调用，会得到该部分内的内容；标明属于其他部分的行仍会移除。未指明部分的读取只保留标明属于选定部分的行，未指明部分的更改会被拒绝。名称按原样精确比较。由调用方编写查询或地址的操作（`unscoped`）会被拒绝；输入无法确定记录所在位置的操作会先向服务器查询（`locate`）。

在操作上设置 `requireApproval: true`，每次调用都要确认该次的完整输入。已保存的 `allow` 按 `ask` 执行，`block` 仍然禁止调用。尝试允许该操作的规则更新会整批失败，不保存任何更改。页面自动读取不能代为批准。

连接视图报告 `lastUsedAt` 和使用过它的代理。

<a id="understand-the-implementation"></a>
## 理解实现

流 `integrations/changes` 在打开时给出目录修订号，并在连接、已注册应用或设置每次变化后再给出一次，因此客户端可以一直保留 `directory` 的结果，直到修订号改变。

HTTP 403 响应带有 `X-RateLimit-Remaining: 0` 或有效的 `Retry-After` 时报告限流，其他 403 响应报告拒绝访问。HTTP 客户端不会自动重试 403。

主机与 `/errors` 和 `/http` 导出共用同一个 `IntegrationError` 构造函数。打包时该模块单独保留，以便主机识别应用错误的状态及操作结果。

**状态。** 存储域 `integration` 保存连接、回执、变更游标、投递和窗口选择。任何行都不含机密。机密是 `ctx.credentials` 中的授权记录 `integrations/<connection>`，本地提供方按登录账户分开保存。

**机密与常驻智能体。** 本包先检查上述访问规则，再以主机身份读取机密，不经过常驻智能体的凭据授权。机密只进入请求；结果、错误、预览和回执中的登录值会被移除。

**调用。** `prepare` 校验输入，返回预览和覆盖连接、操作与输入的摘要。`call` 拒绝被禁止的操作、不同的摘要，以及没有批准的“询问”规则。更改在请求发出前写入 `running` 回执，结束时为 `done`、`failed` 或 `unknown`。重复的幂等键不会发送任何内容。启动时所有 `running` 回执变为 `unknown`。

**变更。** 连接被关注时，调度分发器向应用询问变更；服务器也可以向 `/api/integrations/events/<connection>` 发送签名投递。变更在监听者运行前先保存，因此接受后一定会投递，重启后也是如此。一次询问返回的变更会全部接收；连接没有余量时，游标保持不动，下次询问会再次取回。`maxEventsPerDelivery` 只限制发来的单次投递。OAuth 登录返回到 `/api/integrations/oauth-callback`。

登录方式可通过 `watchOnConnect` 将用户选择的监听设置随新连接一起保存。重新检查或续期时保留原有设置。应用可通过 `events.observe` 在两次定时轮询之间请求提前读取。每个被关注的连接共享一个监听器。读取期间收到的变更合并为一次后续读取。停止关注、断开连接、切换账号或卸载应用时释放监听器。监听失败时继续定时轮询。

**Remote 与页面。** `integrations` 命名空间为插件页面服务，工作区领域的实体类型 `connection` 向页面通知变化。

<a id="model-experience"></a>
## 模型体验

### 查找工具

#### 模型看到的内容

`connector_find` 接受可选的 `query` 和 `app`。它返回会话可用的账户及其状态和选定部分，以及至多 `findOperations` 个匹配操作，包含输入结构和是否需要批准。没有账户时，它指出成员连接账户的页面。

#### 令牌影响

两个工具描述每次请求开销固定，且不列出任何应用。一次回答受 `resultChars` 限制。

#### KV 缓存影响

未改变的工具描述保持请求前缀。结果追加在更早的历史之后。

### 调用工具

#### 模型看到的内容

`connector_call` 接受 `connection`、`operation` 和 `input`，返回应用的数据；更改还带回执编号。规则为“询问”，或读过不可信内容的会话要做更改时，会等待一个人查看预览和确切输入。拒绝信息会说明下一步。两个工具的结果都标记为不可信。

#### 令牌影响

每次调用追加其参数和一个受 `resultChars` 限制的结果。

#### KV 缓存影响

未改变的工具描述保持请求前缀。结果追加在更早的历史之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **选定范围与直接上下文** — `open` 给出的请求无法限制到选定部分，因此在有选定部分时拒绝智能体调用者。
- **跨账户读取** — 有选定部分时，未指明部分的读取仅在每一行都能说明所属部分时才返回。
- **可达地址** — 投递和 OAuth 登录要求主机的 Web 地址能被相应的服务器或浏览器访问。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

None.

</details>
