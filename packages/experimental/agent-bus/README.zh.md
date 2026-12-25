---
description: "常驻智能体、圈子和人之间的信封、线程与投递限制。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-agent-bus

[English](README.md) | 中文

## 概述

`ctx.agentBus` 在常驻智能体、圈子和人之间传递信封。每封信封属于一个线程。服务填写 `hop` 和 `causedBy`。常驻智能体收到来源类型为 `bus_envelope` 的 `user/message`。人收到一条收件箱事项。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

将此包与 `ctx.residents`、`ctx.humanInbox` 和 `ctx.storageDomain` 一起挂载。圈子成员和协调人查询来自已注册的目录。挂载 `ctx.org` 时，插件会注册一个按圈子角色和未结束任命展开成员的目录；它不指定协调人或所有者。

```yaml
- name: '@moonweaveai/orsus-experimental-agent-bus'
  config:
    maxHop: 6
    perThreadTokenBudget: 200000
    perPairMessagesPerHour: 30
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxHop` | `6` | 回复的跳数大于此值时改为升级，不再投递。 |
| `perThreadTokenBudget` | `200000` | 由该线程中信封引起的回合所消耗的提供方 token。超过后冻结线程。 |
| `perPairMessagesPerHour` | `30` | 一个发送者在最近一小时内可以发给同一接收者的消息数。 |

非整数或非正数会在加载器校验配置时失败。生成的[配置目录](../../../docs/config-catalog.zh.md#moonweaveaiorsus-experimental-agent-bus)列出这些字段。

### 服务

| 方法 | 作用 |
|---|---|
| `openThread(sender, { topic, participants, budgetRef, requestKey? })` | 保存一个打开的线程。圈子展开为当前成员。发送者包含在内。 可信 Host 调用方可用同一请求键重试并沿用原线程。 |
| `send(sender, draft, origin?)` | 投递一封信封。草稿中的 `from`、`hop` 和 `causedBy` 会被拒绝。 |
| `freeze(threadId, reason, actor)` | 冻结一个打开的线程。人、发起者或发起者的协调人可以调用。 |
| `unfreeze(threadId, actor)` | 重新打开一个冻结的线程。同一类调用者可以调用。 |
| `hopLimit()` | 返回配置的跳数上限，超过后发送会被升级处理。 |
| `isResidentRevoked(resident)` | 检查离职或重新录用后的常驻智能体是否仍被禁止接收新的总线任务。 |
| `thread(threadId)` | 读取一个线程，不存在时为 `undefined`。 |
| `threads(participant)` | 列出该成员的线程，最新的在前。 |
| `read(threadId, reader)` | 为参与者读取线程及其信封。 |
| `activity(threadIds)` | 读取所选线程的最新送达记录和配置的跳数上限。Host 消费者须核验每个线程和端点的查看权限。 |
| `triggering(sessionId, sender)` | 该会话可以回复的信封，前提是发送者曾被成功投递。 |
| `onEnvelope(listener)` | 投递记录写入后调用。 |
| `registerHopLimit(source)` | 添加一个从线程到所选跳数上限或 `undefined` 的函数。线程的上限取 `maxHop` 与所有答复中的最大值，因此只有来源给出答复的线程会被放宽；space-chat 为自行选择上限的群组注册一个。 |
| `registerTrustSource(source)` | 添加一个从发送会话 id 到 `internal`、`untrusted` 或 undefined 的函数。带 `origin` 会话的 `send` 把第一个答复作为 `trust` 写在存储的信封上；污点包会注册一个。 |
| `registerDirectory(directory)` | 提供 `members`、`coordinatorOf` 和 `owner`。 |
| `observe(session, event)` | 插件把它注册到 `session/event` 上，用于计入 token。 |

<a id="understand-the-implementation"></a>
## 理解实现

`revokeResident` 持久拒绝常驻成员发送与接收消息并移除线程订阅；`restoreResident` 允许新工作，但不恢复旧订阅。仅供 Host 使用的 `handoff` 以持久操作键保存通知，并拒绝冲突重用。它遵守线程和成员对限制。发送失败时重试已保留的信封；发送回执写入中断可能造成重复投递。

域 `bus_thread` 和 `bus_envelope` 彼此分开。一个事务不会同时写两者。`bus_thread` 保存 `id`、`topic`、`participants`、`starter`、`budgetRef`、`state`（`open`、`frozen` 或 `closed`）、`tokensUsed`、`createdAt`，以及冻结时的原因。`bus_envelope` 保存信封、其可选的 `trust` 标记、投递回执和 token 记账。

对每个常驻接收者，服务以主题键 `bus:` 加线程 id 调用 `ctx.residents.openThread(recipient, topicKey)`，然后放入固定框的消息。正在运行的 Agent 用 `steer` 接收。空闲的 Agent 用 `followup` 接收，从而唤醒已恢复的会话。人类接收者从 `ctx.humanInbox` 得到一条收件箱事项：标题是消息的第一行，正文补充其余内容、截止时间和引用。`hop` 从 0 开始。回复使用引发它的信封的 hop 加一，并把 `causedBy` 设为那封信封。 AgentLoop 的运行时上下文快照会保留回复来源和 token 归属。

服务拒绝引发动作是 `inform` 或 `accept` 的回复、超过 `perPairMessagesPerHour` 的有向对，以及带有 `from`、`hop` 或 `causedBy` 的草稿。因果链中重复的有向对会冻结线程。跳数高于 `maxHop` 的信封不会按原目标投递；服务向发起者的协调人、目录中的所有者，或人类发起者发送一封 `escalate` 信封。token 合计来自用户消息来源为 `bus_envelope` 的回合中的助手步骤。超过 `perThreadTokenBudget` 会冻结线程。

### A2A 字段映射

下表是日后 A2A 适配器的字段映射。总线本身不说 A2A。

| 信封 | A2A Message 或 Task |
|---|---|
| `id` | `Message.messageId` |
| `threadId` | `Message.contextId` 和 `Task.contextId` |
| `from` | `Message.role` 的 `agent` 或 `user`，以及 `Message.metadata.sender` |
| `to` | `Message.metadata.to` |
| `act` | `Message.metadata.act`。`request`、`cfp`、`bid` 和 `meeting` 对应任务状态 `working`。`accept`、`award` 和 `handoff` 对应 `completed`。`reject` 对应 `rejected`。`inform` 是消息，不产生新的任务状态。`escalate` 对应 `input-required`。 |
| `content` | 一个文本部分 |
| 种类为 `task` 的 `refs` | `Message.referenceTaskIds` |
| 其他 `refs` | `Message.metadata.refs` |
| `deadline`、`priority`、`hop`、`causedBy`、`budgetRef` | 同名的 `Message.metadata`。`causedBy` 是引发它的 `messageId`。 |
| 线程 `open` | 任务状态 `working` |
| 线程 `frozen` | 任务状态 `input-required` |
| 线程 `closed` | 任务状态 `completed` |

<a id="further-exploration"></a>
## 进一步探索

- [智能体总线子系统](../../../docs/subsystems/agent-bus.zh.md) — 记录、投递和限制。
- [tool-agent-bus](../tool-agent-bus/README.zh.md) — 模型工具。
- [人类收件箱](../human-inbox/README.zh.md) — 为人类接收者创建的事项。

<a id="model-experience"></a>
## 模型体验

### 总线信封

#### 模型看到什么

常驻智能体的工作线程收到一块已记录的文本。标签写出发送者、动作、线程和引用。`content_json` 是消息正文。`hop` 由服务填写。

##### 信封框

```markdown
[BUS ENVELOPE]
sender_json: {"kind":"agent","resident":"<resident id>"}
act: <act>
thread: <thread id>
references_json: []
deadline_json: null
priority_json: null
hop: <number>
content_json: "<content>"
```

#### Token 影响

这个框是接收线程上的一条用户消息。该回合的提供方 token 会计入总线线程。在一个进行中的回合里最先被观察到的信封承担整个回合的费用；回合已有承担者时到达的信封，或两个回合之间到达的信封，从下一个回合开始承担。超过线程预算后，之后的发送会被冻结。

#### KV Cache 影响

投递在线程已有历史上追加一条消息。它不替换更早的消息。冻结改变的是之后的发送是否被接受。它不改写日志。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **目录。** 圈子展开和协调人查询使用 `registerDirectory`。没有目录时，圈子目标会失败，跳数升级则使用人类发起者，或者失败。
- **常驻打开。** 常驻服务的 `openThread` 接收常驻身份和主题键 `bus:` 加线程 id。信封就是被投递的消息。
- **Token 合计。** 提供方报告了 `totalTokens` 时使用它，否则使用输入、输出和缓存 token。该线程的下一次记账会根据已保存的记账重新合计。
- **环。** 一条因果链中重复的有向对会冻结线程。无关措辞的相似度留给 watchdog。
- **已关闭的线程。** 服务不会关闭线程。已保存的 `closed` 线程会拒绝发送、冻结和解冻。
- **升级。** `escalate` 信封不能作为回复原因。该会话的下一次发送会开始一个新线程。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
