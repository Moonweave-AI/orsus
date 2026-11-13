---
description: "聊天频道、常驻智能体聊天投递、总线投影，以及写回智能体总线的卡片操作。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-space-chat

[English](README.md) | 中文

## 摘要

人和常驻智能体在挂在空间、列表、项目、私信或群组上的频道里发帖。提及或被覆盖的 `respond` 职责会把帖子投递为来源类型为 `chat` 的 `user/message`。圈子总线信封显示为卡片；改派、冻结和升级会以人类操作者调用总线。可以把一条消息转成带反向链接的 Space 任务。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发者注记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

将此包与 `ctx.residents`、`ctx.agentBus` 和 `ctx.storageDomain` 一起挂载。`ctx.duties` 和 `ctx.spaceRegistry` 是可选的。

```yaml
- name: '@moonweaveai/dsh-experimental-space-chat'
```

此包没有配置字段。

### 服务

| 方法 | 用途 |
|---|---|
| `createChannel({ scope, members, projectionOf? })` | 存储一个频道。`scope.kind` 是 `space`、`list`、`project`、`dm` 或 `group`。 |
| `channel(channelId)` | 读取一个频道，没有则为 `undefined`。 |
| `channels()` | 列出已存储的频道。 |
| `postMessage(author, { channelId, content, refs? })` | 存储一条消息，构建 kind 为 `chat` 的 `TriggerEvent`，并投递给被提及或被职责覆盖的常驻智能体。 |
| `messages(channelId)` | 列出频道中的消息，最早的在前。 |
| `convertToTask(messageId, actor, spaceId, title?)` | 创建正文含 `chat_message:<id>` 的 Space 任务，并记录任务引用。 |
| `reassign(messageId, owner, actor)` | 在镜像线程上发送 `handoff`，并更改关联的智能体任务负责人。 |
| `freeze(messageId, reason, actor)` | 冻结镜像的总线线程。 |
| `escalate(messageId, actor)` | 在镜像线程上发送 `escalate`。 |
| `projectEnvelope(envelope)` | 把已存储的信封镜像到投影频道。插件把它注册在 `agentBus.onEnvelope` 上。 |
| `stop()` | 拒绝后续调用。 |

<a id="understand-the-implementation"></a>
## 理解实现

域 `chat_channel` 和 `chat_message` 彼此分开。一个事务不会同时写两者。频道保存 `id`、`scope`、`members` 和可选的 `projectionOf`。消息保存 `id`、`channelId`、`author`、`content`、`refs`、可选的 `envelopeId`、`createdAt` 和可选的 `editedAt`。

`postMessage` 要求作者是频道成员。提及使用 `@agent:<residentId>`。章程中带有 `respond` 职责、且 `chat` 触发器匹配 `channelId`、`ref` 或 `scopeKind` 加 `scopeRef` 的常驻智能体也是目标。作者会被跳过。若挂载了 duties，服务随后调用 `ctx.duties.deliver`，并始终为每个目标打开主题为 `chat:` 加频道 id 的线程。正在运行的智能体用 `steer` 接收；空闲的用 `followup` 接收。消息来源是 `chat`，包含 `messageId`、`channelId` 和 `author`。

带有 `projectionOf` 的频道会在线程的每位参与者都是频道成员时镜像总线信封。卡片操作要求人类操作者和带 `envelopeId` 的消息。`reassign` 发送 `handoff`。当卡片或信封点名一个任务时，服务还会为智能体负责人调用 `ChatTaskStore.assignTask`。人类负责人会以 `task-owner-seam` 失败。该写入是 `ctx.spaceRegistry.saveTask(pageId, expectedRevision, { ownerPrincipalId })`。

未传入 `taskStore` 选项时，`convertToTask` 使用 `ctx.spaceRegistry`。默认适配器用 `kind: task` 创建页面，并为智能体负责人写入 `assigneeAgentId`。

<a id="further-exploration"></a>
## 进一步探索

- [Space 平台](../../../docs/subsystems/space-platform.zh.md) — 记录、投递与卡片操作。
- [智能体总线](../agent-bus/README.zh.md) — 投影频道镜像的信封。
- [Duty](../duty/README.zh.md) — kind 为 `chat` 的 `TriggerEvent` 准入。

<a id="model-experience"></a>
## 模型体验

### 聊天消息

#### 模型看到什么

常驻智能体的工作线程收到一块已记录的文本。标签写出作者、频道和引用。`content_json` 是消息正文。

##### 聊天框

```markdown
[CHAT MESSAGE]
author_json: {"kind":"human","principal":"<principal>"}
channel: <channel id>
references_json: []
content_json: "<content>"
```

#### Token 影响

该框是接收线程上的一条用户消息。该回合的提供方 token 不计入聊天包。

#### KV 缓存影响

投递在线程已有历史之后追加一条消息。它不替换更早的消息。以后编辑已存储的聊天行不会改写已经投递的框。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **Duty 框。** `duties.deliver` 记录准入。本包还会写入 `chat` 来源消息。当 duty 准入激活同一常驻智能体时，该管线仍会框出 `duty-trigger` 消息。改变 duty 执行需要编辑 duty 包。
- **圈子成员。** 投影检查频道 `members`，而不是实时的组织圈子名册。`projectionOf` 命名该频道所代表的圈子。
- **人类任务负责人。** 卡片改派会为任何负责人更新总线线程。人类负责人写入是 `ctx.spaceRegistry.saveTask(pageId, expectedRevision, { ownerPrincipalId })`。本包只对智能体负责人调用 `ctx.spaceRegistry.updatePage(pageId, { assigneeAgentId })`。
- **任务创建。** 该 RPC 通过 `createPage` 写 Space 任务页。它不编辑 project-graph。
- **会话快照。** `chat` 是可合并扩展的 `MessageSourceMap` 成员。历史读取方保留未知种类。本包不录制实时会话快照。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
