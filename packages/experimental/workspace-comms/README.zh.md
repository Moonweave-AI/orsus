---
description: "工作区领域的通信类型：群组、消息、工作会话、收件箱条目、许可和检查点，以及它们的动作。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-workspace-comms

[English](README.md) | 中文

## 概述

本包在工作区领域上注册通信实体类型和全部通信动作：群组与私信、消息、工作会话、收件箱条目、许可和检查点。成员和智能体以各自的身份使用相同的动作。群组、消息、收件箱条目和许可仍留在 space-chat、human-inbox 和 autonomy 中；本包补充修订号、按成员的视图，以及没有其他包拥有的附属行。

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

在 [workspace-domain](../workspace-domain/README.zh.md) 之后挂载本包，并提供 `ctx.spaceChat`、`ctx.humanInbox`、`ctx.autonomyAllowances`、`ctx.residents`、`ctx.spaceRegistry` 和 `ctx.storageDomain`。组织配置文件会挂载它。

```yaml
- name: '@moonweaveai/dsh-experimental-workspace-comms'
  config:
    historyWindow: 200
    inboxWindow: 500
```

`historyWindow` 是 `query` 列出的单个会话的最近消息数。`inboxWindow` 是 `query` 为单个成员列出的收件箱条目数。

### 类型

| 类型 | 后端 | 按查看者的字段 |
|---|---|---|
| `group` | space-chat 的频道、已读位置和偏好 | `unread`、`muted`、`sec`、`needs` |
| `message` | space-chat 的消息 | 无 |
| `session` | `workspace_comms` 域 | `status` 等待未处理的收件箱条目 |
| `inbox` | human-inbox 的条目 | `unread`、`later`、`snoozedUntil`、`dismissed` |
| `allowance` | autonomy 的许可 | 无 |
| `checkpoint` | `workspace_comms` 域 | 无 |
| `person` | 常驻智能体和空间成员，只读 | 无 |

`group` 列出私信和群组，已删除的群组带 `trashed: true` 一并列出。`message` 需要 `where.conv`。人员 id 是人类的主体 id 或智能体的常驻智能体 id。`person` 是由人员领域取代的精简读取器；其他包先注册该类型时，本包会跳过它。字段类型见浏览器安全的 [types.ts](src/types.ts)。

### 动作

- 群组：`createGroup`、`createDM`、`inviteToGroup`、`leaveGroup`、`renameGroup`、`setGroupLead`、`deleteGroup`、`restoreGroup`。
- 消息：`sendMessage`、`replyMessage`、`editMessage`、`deleteMessage`、`restoreMessage`、`toggleReaction`、`pinMessage`。
- 会话：`createSession`、`renameSession`、`closeSession`、`reopenSession`、`createCheckpoint`、`deleteCheckpoint`、`requestRevert`、`reopenCheckpoint`。
- 收件箱：`allowRequest`、`denyRequest`、`answerInbox`、`markInboxRead`、`snoozeInbox`、`dismissInbox`、`restoreInboxItem`。
- 许可：`grantAllowance`、`revokeAllowance`、`useCapability`。

`restoreGroup`、`restoreMessage`、`reopenSession`、`deleteCheckpoint` 和 `reopenCheckpoint` 是对应动作的逆操作，也可单独调用。请求问题以 `invalid` 结果返回，其键为字典条目（`group.*`、`message.*`、`inbox.*`）或所属服务的错误码（`chat.*`、`inbox.*`、`autonomy.*`）。

<a id="understand-the-implementation"></a>
## 理解实现

space-chat、human-inbox 和 autonomy 不保存修订号，也不发布实体补丁。`RevisionBook` 统计到达 `domain/changed`、收件箱变更监听器或 `autonomy/allowance-changed` 的每次变更，`workspaceDomain.announce` 把补丁发布到实体所涉人员所在的空间。动作在所属服务返回后读取修订号，因此其撤销比较的正是之后的变更会改动的那个修订号。计数器保存在内存中，并延后写入 `rev` 表。

群组的任何成员（人类或智能体）都可以删除或恢复它，任何成员都可以担任组长。有人类组长时，仍由群组的回复模式决定哪个智能体回答。邀请人类的智能体按 sensitive 处理；邀请智能体则是 routine。智能体不能创建群组、授予许可或决定收件箱条目：这些调用为 `forbidden` 并被记录。只有收件箱审批者策略接受的成员才能决定审批，已决定的审批不能撤销。

`allowRequest` 接受范围 `once`、`session`、`hour` 和 `always`；高风险调用的审批只提供 `once` 和 `always`。`useCapability` 是 sensitive 的并指明其能力。智能体的调用在已存许可下立即执行（`preapproval` 调用 `allowances.use`）；等待审批的调用在审批结清时授予成员所选的会话或一小时许可。结束会话会撤销其会话范围的许可。

已读标记和稍后处理属于成员。`group.unread` 来自查看者的聊天已读位置，`needs` 群组有来自其智能体的未处理收件箱条目。

存储是 `workspace_comms` 存储域（版本 1），含 `rev`、`session` 和 `checkpoint` 表。

<a id="further-exploration"></a>
## 进一步探索

- [工作区领域](../workspace-domain/README.zh.md) — 类型、动作、权限和变更流。
- [Space 聊天](../space-chat/README.zh.md) — 频道、消息和投递给智能体。
- [人类收件箱](../human-inbox/README.zh.md) — 条目、决定和审批者策略。
- [自主级别](../autonomy/README.zh.md) — 许可和章程级别。

<a id="model-experience"></a>
## 模型体验

间接通过 space-chat、human-inbox 和 autonomy，它们记录自己对模型可见的变更；本包不增加任何模型输入。

#### KV 缓存影响

独立；本包不向模型请求贡献内容，因此不会改变前缀复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **智能体创建群组。** space-chat 只为人类创建者创建群组，因此智能体的 `createGroup` 会被拒绝。
- **会话状态。** 不推导 `running`；会话为 `idle`、`waiting` 或 `closed`。检查点只记录名称和时间点，不恢复产品会话。
- **较早的消息。** `message` 只列出会话最近的 `historyWindow` 条消息。
- **Always。** 范围为 `always` 的审批交给 human-inbox；本包不会为挂起的能力调用修改章程。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
