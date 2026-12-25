---
description: "组织注册表：圈子、角色、任命与整合决策记录。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-org

[English](README.md) | 中文

## 概述

`ctx.org` 保存圈子、圈内角色、角色的任职者，以及整合决策。圈子包含目的、职责标签、可选的上级圈子，以及协调者角色。两轮未解决的异议会通过 `ctx.humanInbox` 投递给配置的所有者。当多名常驻成员按圈子分担工作，且一项决策需要留下提案、轮次和升级记录时，选用本包。

编辑岗位保留所属圈子和在任指派。注册表在提交岗位名称、用途和职责时核验编辑权限。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

当常驻成员按圈子组织并设有协调者，或一项影响一个或多个圈子的提案必须保留轮次、并在两轮异议仍未解决时升级给所有者时，选用本包。其他包调用该服务。本包不注册模型工具。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-org'
  config:
    ownerPrincipal: owner
```

插件需要 `storageDomain` 和 `humanInbox`。`ownerPrincipal` 没有默认值；缺失或空白会在插件加载时失败。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `ownerPrincipal` | 必填 | 接收升级提案的人类主体，也是要求核对所有者身份的组织视图所使用的主体。 |

### 使用服务

先创建圈子，再用铸出的 id 写入它的协调者角色，然后任命成员。`coordinatorOf` 读取这三项记录，返回该角色当前开放任命上的成员。

| 成员 | 作用 |
|---|---|
| `createCircle` / `circle` / `circles` | 保存圈子。返回的 `coordinatorRole` 只是 id；角色行要稍后用 `createRole` 写入。 |
| `updateCircle` | `CirclePatch` 可修改名称、宗旨、职责标签或上级圈子。将上级设为 null 可把圈子移到根层。 |
| `createRole` / `role` / `roles` | 在已有圈子中保存角色。该圈子的协调者角色要把 `coordinatorRole` 作为 `id` 传入。 |
| `deleteRole` / `restoreRole` / `moveRole` | 为无人担任的角色写入删除标记、恢复它，或连同任命一起移到另一个有效圈子。协调者角色不能删除或移动。`role` 和 `roles` 接受 `includeDeleted`。 |
| `assignVacant` | 原子地填补空席；角色已有在任者时以 `OrgAssignmentInvalid` 拒绝，不结束现有任命。 |
| `assign` / `endAssignment` / `assignments` | 开放一项任命，或给当前开放任命写上 `until`。同一角色的新任命会在同一次写入中结束上一项开放任命。 |
| `coordinatorOf(circleId)` | 返回当前担任该圈子协调者角色的成员。 |
| `openDecision` / `addRound` / `resolve` / `decision` | 打开提案，追加 `clarify`、`react`、`amend` 或 `object` 轮次，并记录 `accepted` 或 `rejected`。 |

异议轮在其中有一条未标记 `resolved: true` 时视为未解决。没有任何这样条目的异议轮，包括空轮，视为同意，未解决计数回到零。澄清、反应和修正轮不改变计数。使计数达到二的那一轮会作为收件箱 `proposal` 投递给 `ownerPrincipal`，决策变为 `escalated`。

`resolve('accepted')` 要求计数为零。计数已经达到二时，`resolve('rejected')` 会被拒绝。

`readRegisteredSpaces(ctx)` 列出可选的 `spaceRegistry` 服务中的 Space，没有该服务时返回 `undefined`；插件用它决定未记录 Space 的数据行归属何处。

<a id="understand-the-implementation"></a>
## 理解实现

`handoffAssignment` 比较完整的原始未结束任职，在同一事务中结束原任职、任命继任者并写入回执。重放原请求不会改变后续席位变更；不同请求或并发所有权变更会被拒绝，且不写入。

### 存储

`circle`、`role`、`assignment` 和 `decision_record` 各有一张 `records` 表。创建圈子会保存为其生成的协调者角色 ID。同一角色的任命历史留在任命领域中，键为角色 ID 和 `since`。角色领域版本 2 增加可选的 `deletedAt` 删除标记；打开版本 1 的角色领域时只更新版本戳。

创建、编辑、归档和恢复圈子时，在同一事务中写入新版本和历史记录。日常读取仅返回活跃圈子。仍有在任岗位、活跃子圈子或未结决定时不能归档。圈子有父级时，父级必须处于活跃状态才可恢复。恢复旧版本会以曾保存的名称、目的、职责范围和父级创建一个新的活跃版本。编辑时可校验向所有者显示的版本。

每个领域的存储路由都必须支持原子批次，SQLite 和单文档 JSON 都支持。路由不支持时插件拒绝加载，并关闭已经打开的领域。

### 升级

当两轮异议仍未解决时，`addRound` 先在决策领域追加该轮，再向 `ctx.humanInbox` 投递。投递使用种类 `proposal`、分区 `decisions`，`from` 取最近一轮仍未解决异议中的第一条未撤回条目。`escalatedTo` 为 `{ kind: 'human', principal: ownerPrincipal }`，只在收件箱接受该条目之后写入。

投递失败时，决策保持 `open`，该轮仍然保存。下一次 `addRound` 会重试投递，不再追加新的一轮。若进程在收件箱已接受条目、而 `escalatedTo` 尚未写入时停止，重试可能再投递一条。

<a id="further-exploration"></a>
## 延伸阅读

- [`human-inbox`](../human-inbox/README.zh.md) 接收被升级的提案。
- [`resident`](../resident/README.zh.md) 定义任命上保存的 `MemberRef`。

<a id="model-experience"></a>
## 模型体验

<a id="organization-records"></a>
### 组织记录

<a id="what-the-model-sees"></a>
#### 模型看到的内容

本包不增加提示文本、工具声明或 Session 事件。宿主代码调用 `ctx.org`。

<a id="token-effect"></a>
#### 词元影响

模型请求不会因为本包增加词元。升级会通过 `ctx.humanInbox` 投递一条 `proposal`。

<a id="kv-cache-effect"></a>
#### KV 缓存影响

本包不改变模型请求，因此不会改动已经可以复用的提示前缀。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 圈子和角色的字段在创建时确定。上级圈子、目的和问责没有后续修改。
- 所有者在收件箱中的决定不会把 `accepted` 或 `rejected` 写回决策记录。
- 收件箱投递失败时决策保持 `open`。随后的 `addRound` 会重试投递，并丢弃这次调用带来的轮次。
- 若进程在收件箱已接受条目、而决策尚未标成 `escalated` 时停止，重试可能再投递一条。
- `coordinatorOf` 分三次读取圈子、角色和任命。

### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
