---
description: "工作区领域的通信类型：群组、消息、工作会话、收件箱条目、许可和检查点，以及它们的动作。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-workspace-comms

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

消息按发送者所在空间解析成员、文件和工作会话 ID。打开会话选项卡时，`listSessionReferences` 会合并未关闭的工作会话及会话控制器中可见的首页和聊天会话，去重后返回列表，不返回对话内容。仅发起人可分享产品会话的对话内容。未记录发起人时，仅空间所有者可分享。`previewSessionReference` 返回所选摘录和当前接收人。仅预览返回历史窗口之前的事件数以及是否因长度限制省略了对话正文。事件数包含非消息事件。主机在拼接对话时记录角色标记的位置，计入标题和空行。正文中引用的角色名仍属于正文。发送时会重新计算标记位置，并将位置、发送人、对话、成员和摘录与预览核对。只有能读取摘录的查看者才能获得这些位置。摘录仅包含最近的用户与助手文本，不包含工具和推理内容。`sessionExcerptChars` 默认将每个关联会话的文本总量限制为 8192 个字符。清空记录会为当前成员保存显示截止位置并推进已读位置。

对于已绑定的工作会话，空间时间线记录轮次和步骤的时间、可见的会话标题、工具名称与执行状态，不记录工具参数、返回内容或私有推理。智能体自行发起的会话会以该智能体的名义写入空间记录，因此工作列表会显示真正的发起者。

成员可在 `bindSessionAgent` 中指定 `goal`。仅该成员能在未关闭且仍绑定原智能体的会话上看到目标关联。

在 [workspace-domain](../workspace-domain/README.zh.md) 之后挂载本包，并提供 `ctx.spaceChat`、`ctx.humanInbox`、`ctx.autonomyAllowances`、`ctx.residents`、`ctx.spaceRegistry` 和 `ctx.storageDomain`。组织配置文件会挂载它。

```yaml
- name: '@moonweaveai/orsus-experimental-workspace-comms'
  config:
    historyWindow: 200
    inboxWindow: 500
```

`historyWindow` 是 `query` 列出的单个会话的最近消息数。`inboxWindow` 是 `query` 为单个成员列出的收件箱条目数。`agentsAtOnce`（3）是同一会话中同时工作的智能体数量。`turnSilenceMs`（180000）是一个回合在不等待任何人的情况下可以既不记录也不输出的时长，超过后该回合被取消并标记为失败；`toolSilenceMs`（1800000）是其某个工具调用正在运行时的同一上限。

在会话的第一个回合之前（分叉会话的第一个回合也算，子代理除外），本包把工作区文件保存为一个自动检查点；工具调用会等待保存完成。`startCheckpointTimeoutMs`（30000）、`startCheckpointMaxFiles`（100000）和 `startCheckpointMaxBytes`（1 GiB）限定一次保存；超过限制、不在 Git 工作目录中、没有文件夹或处于隔离环境时，检查点改为记录原因。超出最新 `startCheckpointKeep`（200）个或早于 `startCheckpointKeepDays`（30）天的自动检查点连同引用一起删除；成员保存的检查点和已回退的检查点会保留。

### 类型

| 类型 | 后端 | 按查看者的字段 |
|---|---|---|
| `group` | space-chat 的频道、已读位置和偏好 | `unread`、`muted`、`sec`、`needs` |
| `message` | space-chat 的消息 | 无 |
| `session` | `workspace_comms` 域 | `status` 等待未处理的收件箱条目 |
| `inbox` | human-inbox 的条目 | `unread`、`later`、`snoozedUntil`、`dismissed` |
| `allowance` | autonomy 的许可 | 无 |
| `checkpoint` | `workspace_comms` 域 | 无 |

`group` 列出私信和群组，已删除的群组带 `trashed: true` 一并列出。`message` 需要 `where.conv`。人员 id 是人类的主体 id 或智能体的常驻智能体 id。字段类型见浏览器安全的 [types.ts](src/types.ts)。

### 轮次

`sendMessage` 和 `replyMessage` 存下消息后立即回应，从不等待智能体、记忆或模型。消息所针对的智能体组成该会话的轮次，由轮次的后台任务逐个投递。两个动作都接受 `requestId`：调用方为一次发送生成该 id，重试时沿用，因此一次发送只存一条消息。

`group` 实体以 `floorQueue` 携带轮次：`agents` 按点名顺序排列，每项含 `phase`（`queued`、`starting`、`running`、`waiting-approval`、`done`、`failed`、`stopped`、`interrupted`）、该阶段开始时间、会话，提前结束时还有 `reason`；另有 `waiting`（排队者）和 `round`（轮次 id）。每次变化都会使 `rev` 增大。最多 `agentsAtOnce` 个智能体同时工作。正在等待自身回合审批的智能体不占名额；其他会话的审批不计。轮次进行中人又发的消息会加入本轮，不会移除任何人。

群组实体带有 `nextRecipients`，即不提及、不点名的消息会交给的智能体，由群组的回复规则决定：`all` 交给所有智能体，`mention` 不交给任何智能体，`lead` 交给人最近单独指向的智能体，其次是最近发言的智能体，再次是牵头。回复某个智能体的消息时，无论哪种规则都交给该智能体。会话实体带有 `agentSessions`，即每个智能体在该会话中作答所用的 Session，客户端可据此在该 Session 旁显示正确的智能体。

智能体在回复中提及队友即为交接。队友在它的回合结束后开始；全部结束后，该智能体再获得一个回合，并得知每位队友的结束情况。被点名的队友若正在处理更早的消息，新消息会进入它正在进行的回合；若它与发言者同时处理同一条消息，则不会，两者之间的一句评论不构成新的请求。

`stopChannelAgents` 停止整个轮次，带 `resident` 时只停止其中一个智能体。它回应时，被停止的内容已不在队列中，进行中的投递已中止，每个运行中的回合都已收到停止信号。`continueRound` `{ conv, round, resident? }` 重新启动被中断、失败和被停止的回合，把工作交给其中某个智能体的智能体会在全部完成后再收到一次结果；已有更新的轮次时返回 `round.superseded`，没有提前结束的回合时返回 `round.nothing-to-continue`。轮次会被持久保存，重启后所有未完成的回合显示为 `interrupted`，直到有人继续。

### 动作

- 群组：`createGroup`、`createDM`、`inviteToGroup`、`leaveGroup`、`renameGroup`、`setGroupLead`、`deleteGroup`、`restoreGroup`、`stopChannelAgents`、`continueRound`、`updateGroup`（名称、目标、谁来回复、交接上限；`{ id, name }` 仍按原别名的行为改名）。`forwardMessage` 发送引用原消息的副本：副本作者能读到原消息时随其编辑更新，读不到后保留转发时存下的文字；原消息删除期间副本显示为已删除，存下的文字也无法读取。`allowHandoffs` 让人继续一个到达上限的交接线程，智能体直接被拒绝而不进入审批；它没有撤销。撤销 `updateGroup` 只写回该次修改过的设置。关于已删除消息或查看者无权读取的消息的活动行不带摘录；恢复消息后摘录随之恢复。在记录所发消息的 id 之前写入的活动行不指向任何消息，无法对应，仍保留摘录。智能体可以用 `updateGroup` 修改群组名称和目标；`maxHops` 和 `replyMode` 会被拒绝。撤销移出牵头智能体后，该智能体重新担任牵头。 `forwardMessage` 要求发送者仍是每个目标对话的成员；任一副本失败时，已发出的副本会被撤回，已经收到副本的智能体仍在其会话中保留它。
- 消息：`sendMessage`、`replyMessage`、`editMessage`、`deleteMessage`、`restoreMessage`、`toggleReaction`、`pinMessage`、`readAttachment`。`readAttachment` 接收消息 id 和附件 id，返回这一个文件的名称、媒体类型和 base64 数据。它要求与读取该消息相同的访问权限，拒绝已删除的消息或原消息已删除的副本，不写活动记录，也服务于对空间只读的成员。
- 会话：`createSession`、`renameSession`、`closeSession`、`reopenSession`、`createCheckpoint`、`deleteCheckpoint`、`requestRevert`、`reopenCheckpoint`。
- 收件箱：`allowRequest`、`denyRequest`、`answerInbox`、`markInboxRead`、`snoozeInbox`、`dismissInbox`、`restoreInboxItem`。`answerInbox` 对单个问题接受 `text` 或 `choice`；对多个问题接受 `answers`，每个问题一项。
- 许可：`grantAllowance`、`revokeAllowance`、`useCapability`。
- 智能体集群读取（仅成员，不写入任何内容）：`querySwarmWork`、`querySwarmTrace`、`searchSwarmWork`。

工作集合包含本空间最近 `swarmWorkDays` 天（14）内的会话、任务和运行，最多 `swarmWorkSessions` 条（500），以及尚无工作记录的进行中目标、项目和自动化。一次读取最多载入 `swarmWorkReadBatch` 份（40）尚未读过的会话日志，从最新的开始，超过 `swarmWorkReadMs` 毫秒（400）后不再打开新的日志，并把答复标为 `pending`，页面随后再次读取。推送的实时状态变化时页面重新读取；只有当运行中或等待中的工作没有任何推送（例如自动化运行）时，才每隔 `swarmWorkRefreshMs` 毫秒（4000）重新读取。`searchSwarmWork` 读取时间范围内的全部日志，每步返回 `swarmSearchLimit` 条（50）匹配。

`createCheckpoint` 通过 `ctx.sessionSnapshots` 保存所绑定产品 Session 的工作区文件，并把快照标识存入记录的 `snapshot` 字段；`branch: true` 只记录分支的起点。`requestRevert` 恢复这些文件，并把被替换的文件保存为备份检查点；`reopenCheckpoint` 恢复备份，若回退之后文件又有改动，则把它们保存为另一个检查点。无论调用给出什么标识，它只重新打开同一 Session 中被回退丢弃的检查点，也只删除所撤销那次回退产生的备份。检查点动作对属于其他空间的 Session 返回 `session.not-found`，对非管理者操作未归属空间的 Session 返回 `checkpoint.managers-only`。对带有已保存文件的记录执行 `deleteCheckpoint` 需要与恢复相同的权限，智能体还必须正在该会话中运行；撤销创建操作始终对创建者开放。所有者回退时先取消该 Session 正在运行的轮次并保留其排队输入；轮次运行中智能体的调用会被拒绝。当同一工作区目录上还有其他存活 Session 时，除非共享目录处于空闲且调用方显式允许，否则恢复以 `checkpoint.folder-busy` 被拒绝。被拒绝或恢复失败时不写任何记录，并以 `checkpoint.*` 键应答。两种恢复之后，该 Session 的智能体以及共享同一工作区目录的其他存活 Session 都会在日志中收到一条 `checkpoint-restored` 通知，由它自己发起的调用除外；通知不会启动轮次。保存被替换文件的检查点带有 `replacedBy`，其 `title` 是所恢复检查点的名称；若恢复的是自动保存的起始检查点，则改为设置 `ofStart`。

`restoreGroup`、`restoreMessage`、`reopenSession`、`deleteCheckpoint` 和 `reopenCheckpoint` 是对应动作的逆操作，也可单独调用。请求问题以 `invalid` 结果返回，其键为字典条目（`group.*`、`message.*`、`inbox.*`）或所属服务的错误码（`chat.*`、`inbox.*`、`autonomy.*`）。

<a id="understand-the-implementation"></a>
## 理解实现

space-chat、human-inbox 和 autonomy 不保存修订号，也不发布实体补丁。`RevisionBook` 统计到达 `domain/changed`、收件箱变更监听器或 `autonomy/allowance-changed` 的每次变更，`workspaceDomain.announce` 把补丁发布到实体所涉人员所在的空间。动作在所属服务返回后读取修订号，因此其撤销比较的正是之后的变更会改动的那个修订号。每个实体只有一个递增的计数器，与由哪个空间发布无关；早期版本按空间存储的行也计入其中。计数器保存在内存中，并延后写入 `rev` 表。

群组的任何成员（人类或智能体）都可以删除或恢复它，任何成员都可以担任组长。有人类组长时，仍由群组的回复模式决定哪个智能体回答。邀请人类的智能体按 sensitive 处理；邀请智能体则是 routine。智能体不能创建群组、授予许可或决定收件箱条目：这些调用为 `forbidden` 并被记录。只有收件箱审批者策略接受的成员才能决定审批，已决定的审批不能撤销。

`allowRequest` 接受范围 `once`、`session`、`hour` 和 `always`；高风险调用和非智能体撰写的草稿只接受 `once`，未指明 Session 的草稿不接受 `session`。实体以 `onceOnly` 和 `sessionless` 报告这两点，以 `storedAllowance` 报告由已存许可给出的决定。当所请求操作的 `session` 审批找不到该智能体的打开会话时，操作照常执行，不存储许可，实体带有 `allowanceNotStored`。`useCapability` 是 sensitive 的并指明其能力。智能体的调用在已存许可下立即执行（`preapproval` 调用 `allowances.use`）；等待审批的调用在审批结清时授予成员所选的会话或一小时许可。结束会话会撤销其会话范围的许可。

实体的 `toolCall.similar` 携带说明长期允许还会放行什么的短语；只接受 `once` 的调用没有此字段。

已读标记和稍后处理属于成员。已处理的收件箱事项对所有收件人均显示为已读。`group.unread` 来自查看者的聊天已读位置，`needs` 群组有来自其智能体的未处理收件箱条目。连接应用和代码评审的批准请求使用这些包写出的文字作为标题和说明；其他工具的批准请求保留写明工具名称的标题，因为其文字可能包含智能体的话。

存储是 `workspace_comms` 存储域（版本 1），含 `rev`、`session`、`checkpoint`、`allowance_unstored` 和 `round` 表。

<a id="further-exploration"></a>
## 进一步探索

- [工作区领域](../workspace-domain/README.zh.md) — 类型、动作、权限和变更流。
- [Space 聊天](../space-chat/README.zh.md) — 频道、消息和投递给智能体。
- [人类收件箱](../human-inbox/README.zh.md) — 条目、决定和审批者策略。
- [自主级别](../autonomy/README.zh.md) — 许可和章程级别。

<a id="model-experience"></a>
## 模型体验

间接通过 space-chat、human-inbox 和 autonomy，它们记录自己对模型可见的变更。轮次决定 space-chat 写入 `<floor_control>` 的内容：智能体在本轮中的位置、谁在同时工作、谁接收它的结果，以及对交接方而言每位队友的结束情况。本包自身只增加恢复检查点后的通知。

#### KV 缓存影响

只有恢复检查点后的通知会进入模型请求。它追加在对话末尾，因此已缓存的前缀仍然有效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **智能体创建群组。** space-chat 只为人类创建者创建群组，因此智能体的 `createGroup` 会被拒绝。
- **检查点内容。** 回退只恢复工作区文件，不恢复产品 Session 的对话，并且需要 Session 工作台和 Git 工作树。没有已保存状态的记录无法回退到。
- **较早的消息。** `message` 只列出会话最近的 `historyWindow` 条消息。
- **早于 `messageId` 的审批摘录。** 在保存 `messageId` 之前记录的审批条目在对应消息删除后仍保留当时存下的摘录。
- **Always。** 范围为 `always` 的审批交给 human-inbox；本包不会为挂起的能力调用修改章程。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
