---
description: "工作区领域核心：实体类型与动作注册表、权限、审批重放、活动、撤销，以及 workspace Remote 背后的变更流。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-workspace-domain

[English](README.md) | 中文

## 概述

各产品领域在此注册实体类型和动作。本包对成员和智能体执行动作的方式完全一致：校验输入、检查权限、通过所属服务应用变更、写入带撤销信息的活动行，并发布带修订号的实体补丁。`workspace` Remote 向空间成员提供查询、动作、撤销、活动和变更流。本包只注册一个示例类型 `label`；其他类型归各自的所属领域。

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

未绑定常驻智能体的会话通过工具写入时，用户权限保持不变，工具会传入 `agentAuthored`。动态记录智能体来源和用户标识。

挂载本包需要 `ctx.storageDomain`、`ctx.spaceRegistry`、`ctx.residents` 和 `ctx.humanInbox`；`ctx.autonomyCaps` 可选。组织 profile 会挂载它。

```yaml
- name: '@moonweaveai/orsus-experimental-workspace-domain'
  config:
    approvalTtlMinutes: 1440
    activityPageSize: 50
    activityScanLimit: 2000
```

`approvalTtlMinutes` 是未答复的审批保持开放的时长。`activityPageSize`（1 到 500）限制一次 `activity` 调用返回的行数。`activityScanLimit` 限制一次 `activity` 调用在查找匹配行时读取的账本行数。

### 服务

`ctx.workspaceDomain` 是 [definition.ts](src/definition.ts) 中的服务定义；传输类型在可用于浏览器的 [types.ts](src/types.ts) 中。

- `registerKind(kind, adapter)` 注册一个实体类型的读取方：`list(filter, actor)` 和 `get(id, actor)`，均为同步且按查看者区分。它返回撤销函数，需在 `ctx.effect()` 中调用。
- `registerAction(name, { authority, actionClass?, input, plan })` 注册一个动作并返回撤销函数。`authority` 为 `routine`、`sensitive` 或 `never`。`input` 是校验器，例如 zod 模式。`plan(input, actor)` 不改变任何内容；它返回 `target`、过去时的 `text`、可选的 `ask`、`consequence`、`bindings`、`forbid`、`capability`、`silent`、`reads` 和 `sensitive`、`apply()`，以及可选的 `inverse(outcome)`。`forbid` 使该调用对该执行者以 `forbidden` 被拒；`sensitive` 在动作本为常规时仍对智能体的调用设闸；`silent` 不写活动行也不提供撤销；`reads` 标明不作任何更改的调用，其结果不会为重复请求而存储；`capability` 为 `onSettled` 命名可重复使用的能力。动作还可定义 `preapproval(input, actor)`，指出其已存额度覆盖智能体敏感调用的成员；以及 `withoutSecrets(input)`，返回每个密钥值都已替换的输入。`apply()` 返回值和 `EntityPatch` 列表，其中含每个实体变更后的修订号。
- `act(name, input, actor, { force })` 执行动作并返回 `ActResult`：`ok`（值、活动 id、`undo` 句柄、补丁）、`pending`（`itemId`）、`in-use`（`bindings`），或带 `I18nText` 原因（`key` 和 `params`）的 `refused`、`invalid`、`forbidden`。请求问题以结果返回；动作自身的缺陷会抛出异常。
- `undo(activityId, actor, requestId?)` 执行存储的逆操作，若被涉及的实体已变化则以 `undo.changed-since` 拒绝。逆操作本身被拒绝时，结果带有该操作的状态和原因。批量动作的撤销要么全部完成，要么全部不做：某一步被拒绝后，已撤销的步骤会重新执行，该行随之记录由此得到的修订号，因此拒绝原因消除后仍可撤销该批次。此后他人做出的任何变更仍会以 `undo.changed-since` 拒绝。如果 Host 在该行更新前停止，或某一步无法重新执行，之后的尝试可能以 `undo.changed-since` 拒绝。
- `query(kind, filter, actor)`、`get(kind, id, actor)` 和 `activity(filter, actor)` 负责读取。kind 适配器可实现 `withholds(id, actor)`，此时 `activity` 返回该实体的行时不带标签和摘录。`ApplyOutcome.target` 指明由该操作新建的实体。`quoteRule()` 把同一判断注册到 Space 注册表，团队页面因此遵循同一规则。
- `watch(listener)` 观察变更流，`announce(spaceId, patches)` 发布所属服务在动作之外所做变更的补丁，`onSettled(listener)` 在动作重放之前观察已结清的审批，`flush()` 在进行中的审批重放全部结束后完成。

操作者是 `{ kind: 'human' | 'agent', id, spaceId }`。Remote 根据已认证的传输 Peer 构造它；任何请求字段都不能指定操作者。

`ctx.executionEnvelope` 解析行动者。没有档案的代理以启动其会话的成员权限行事；带档案的代理在该成员离开空间后被拒绝，其行动者带有 `forMember`。

### Remote

`workspace` 命名空间包含 `query`、`get`、`act`、`undo`、`activity` 和 `watch` 流。一元路由在 [space-peer-auth](../space-peer-auth/README.zh.md) 的成员白名单中。`watch` 流与 `inbox/watchApprovals` 一样不在凭证白名单上。Host 建立订阅后，`watch` 发出确认帧，其 `seq` 为 `0`，`epoch` 为空且不含补丁。随后客户端可查询初始状态，同时通过流接收并发变更。流中的 `put` 补丁携带当前查看成员可读的实体，成员不可读的实体补丁会被丢弃。确认帧带有 `heartbeatMs`：没有变更时，流至少按这个间隔发送一个 `beat` 帧，使客户端能区分连接已断与空间没有动静。

仅限管理者的操作（`managerDecides`）会让代理等待 owner 或 admin。若 Session 处于 Full 访问模式，且本轮提示由本 Space 的 owner 或 admin 在本机输入，则无需等待；活动记录以此人作为 `allowedBy`，并在文本参数中记录 `allowedReason: manager-full-session`。由其他成员、房间、定时任务或上级代理等任何其他来源发起的轮次、受限的代理以及 Session 之外的调用仍需等待。

类型适配器用 `resolveEntityRefAmong` 按名称或 id 解析引用，用 `pageAfterCursor` 对已排序的行分页。

<a id="understand-the-implementation"></a>
## 理解实现

`act` 按此顺序执行：未知动作、输入校验、`plan`、操作者检查、`never`、绑定、权限、`apply`、活动行、发布。未知的人或智能体为 `invalid`。访客成员和非 active 的常驻智能体为 `forbidden`，并记录为 `refused`。`plan` 抛出 `WorkspaceActionForbidden`（该操作者永远不能对此目标执行该动作）时，记录为 `refused` 并返回 `forbidden`。`never` 动作对所有人拒绝并记录。计划可以把 `authority` 设为比其动作注册类别更严格的类别，例如智能体删除并非自己拥有的实体时用 `sensitive`，智能体发布自己的草稿时用 `never`；更宽松的类别会被忽略。带绑定的计划在未设置 `force` 时以 `in-use` 停止；智能体强制执行带绑定的 routine 动作时按 sensitive 处理。

智能体的 sensitive 动作在智能体为 Full 时立即执行：其章程中该动作类别的自主级别不低于 3，且没有持久上限把它压在级别 1。否则为 Ask：领域把请求存入 `pending` 表，向空间的所有者和管理员发出 `workspace-action` 审批，记录一行 `pending`，并返回 `pending`。收件箱处理该条目后，领域以原智能体身份重放存储的动作，并把 `approvedBy` 设为作出决定的成员，或记录一行 `denied`。非人类的决定者会被拒绝并记录。谁可以决定由收件箱的审批者策略负责；领域不增加自己的审批者规则。以 `managerDecides` 注册的动作例外：智能体的调用无论其自主级别或放行额度如何都要等待决定，请求进入人类收件箱而不是会话提示，本包注册的审批人策略只允许空间的所有者或管理员决定。当 `withoutSecrets` 替换了某个值时，`pending` 表和审批只保存替换后的输入，完整输入留在宿主内存中直到作出决定；宿主重启后再批准，则记录为 `refused`（`act.secrets-lost`），不执行任何内容。

已应用的动作通过 `recordActivity` 在空间审计账本中存储一行活动：动作、权限、结果、`allowedBy`、来源、`entity`、可本地化的 `text`、`itemId` 和逆操作。逆操作是 `workspace.inverse` 撤销操作，含逆动作、其输入以及由 `{ kind, id, rev, op }` 组成的 `touched` 列表。撤销是空间账本的 `undoActivity`：其 `check` 比较每个涉及实体的当前修订号与存储值，不一致则以 `activity/changed-since` 拒绝；其 `run` 重复检查，并以撤销成员的身份执行逆动作，不再写第二行。已移除的实体既可以是不存在，也可以停留在移除时的修订号。

变更流订阅带类型的 `workspace/changed` 事件，与 `space/changed` 并列。`space/changed` 是只含原因、不含实体数据的失效信号。`workspace/changed` 携带 `{ spaceId, epoch, seq, activityId?, patches }`，只含实体 id 和修订号。`seq` 在每个 `epoch` 内按空间从 1 计数，`epoch` 标识 Host 进程。Remote 在每次订阅的每个 `epoch` 内为成员可见的批次从 1 开始编号。标有 `access` 的补丁表示可读取该实体的人发生了变化；不再有权读取的订阅者会收到 `drop`。账本仍会为每一行发出 `space/changed`。

存储是 `workspace_domain` 存储域（版本 1），含 `pending` 表和示例类型的 `label` 表。审计行字段 `entity`、`text` 和 `itemId` 为可选，因此早先的行仍然有效，`space` 域版本不变。动作的变更与其行是两次独立写入；变更后若行写入失败，`act` 会发布补丁并抛出 `WorkspaceActivityLost`。

<a id="further-exploration"></a>
## 进一步探索

- [Space](../../workspace/space/README.zh.md) — 审计账本、`recordActivity` 和 `undoActivity`。
- [人类收件箱](../human-inbox/README.zh.md) — 审批和审批者策略。
- [自主级别](../autonomy/README.zh.md) — 决定 Ask 或 Full 的章程级别和上限。
- [Space 对等认证](../space-peer-auth/README.zh.md) — 成员白名单。

<a id="model-experience"></a>
## 模型体验

间接通过各实体类型的所属服务，它们记录自己对模型可见的变更；领域不增加任何模型输入。

#### KV 缓存影响

独立；领域不向模型请求贡献内容，因此不会改变前缀复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **许可。** 本域既不使用也不授予许可。动作的 `preapproval` 查询许可，`onSettled` 观察者授予许可，二者都位于拥有许可类型的包中。
- **智能体撤销。** 智能体可以请求 `undo`，但空间账本要求撤销者是编辑成员，因此目前只有成员能撤销。
- **按进程的流编号。** `seq` 和 `epoch` 不持久化；Host 重启会开始新的 epoch，客户端重新加载。
- **审批文本。** 收件箱条目的标题和正文以英文回退形式携带字典键；客户端根据 `pending` 活动行本地化。
- **类型。** 此处只注册了 `label`。通信类型位于 [workspace-comms](../workspace-comms/README.zh.md)；其他类型和动作归各自的所属领域。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
