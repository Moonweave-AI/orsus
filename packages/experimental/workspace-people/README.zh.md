---
description: "工作区领域的人员类型：person、team、role 和 space 实体，以及设计实验室的成员、智能体、团队、角色、任职和空间动作。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-workspace-people

[English](README.md) | 中文

## 概述

本包向工作区领域注册人员实体类型：`person`（成员和智能体）、`team`、`role` 和 `space`。它还注册修改这些实体的动作，名称与设计实验室一致：`createAgent`、`renameAgent`、`updateAgent`、`setAccess`、`setAutonomy`、`setDefaultAutonomy`、`retireAgent`、`restoreAgent`、`inviteMember`、`removeMember`、`updateMember`、`acceptInvite`、`setMemberRole`、`createTeam`、`renameTeam`、`deleteTeam`、`restoreTeam`、`setTeamOwner`、`createRole`、`updateRole`、`deleteRole`、`restoreRole`、`assignRole`、`createSpace`、`renameSpace`、`deleteSpace` 和 `restoreSpace`。每个动作都通过拥有该实体的服务来修改它，因此成员和智能体适用与其他类型相同的规则、活动行、撤销和变更流。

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

在 `workspace-domain` 之后挂载本包，需要 `ctx.storageDomain`、`ctx.spaceRegistry`、`ctx.org`、`ctx.residents` 和 `ctx.agentManagement`。组织 profile 会挂载它。

```yaml
- name: '@moonweaveai/dsh-experimental-workspace-people'
  config:
    defaultAgentModel: ''
    defaultAutonomy: ask
```

`defaultAgentModel` 是 `createAgent` 在未指定模型时使用的模型路由（`provider/model`）。为空表示每次创建都必须指定模型，缺少模型的创建会返回 `invalid` 和 `agent.model-required`。

`defaultAutonomy`（`ask` 或 `full`，默认 `ask`）是没有单独设置的智能体的自主程度，直到 `setDefaultAutonomy` 在 `setting` 表中保存另一个选择。每个选择对应 resident 包的一个章程向量：`ask` 是 `ask-for-sensitive`（人员调整为 L2），`full` 是 `full`（人员调整为 L3，工作区权限将其视为 Full）。`setAutonomy` 在执行成员批准下把向量写入智能体的章程，并在 `profile` 表中记录单独设置；`null` 移除该设置。`setDefaultAutonomy` 把向量写入每个没有单独设置的活跃智能体。`createAgent` 采用给定的单独设置，否则采用默认值。两个动作对智能体操作者都返回 `invalid` 和 `settings.agent-change`，智能体带 `autonomy` 执行 `createAgent` 会返回 `invalid` 和 `access.exceed-creator`。

| 类型 | 读取的所属服务 | 实体字段 |
|---|---|---|
| `person` | 空间成员和 resident | `kind`（`human` 或 `agent`）、`name`、`status`；成员有 `role` 和 `admin`；智能体有 `model`、`perms`、`paused`、`frozen`；以及 `roleId` |
| `team` | 组织 circle | `name`、`purpose`、`owner`（协调角色的持有人）、`coordinatorRole`、`parent` |
| `role` | 组织角色 | `name`、`team`、`desc`、`holder`；团队的协调角色不对外提供 |
| `space` | 空间注册表 | `name`、`status`（`active` 或 `trashed`）、`archived`、`members` |
| `allowance` | 自治许可存储 | `agent`、`capability`、`scope`、`by`、`createdAt`、`expiresAt`、`status`（`active`、`revoked`、`expired`、`ended`）、`uses`、`session`；`revokeAllowance` 仅限成员且不可撤销 |
| `theme` | 成员偏好 | `name`、`base`、`accent`（1 到 8）、`density`、`builtin`、`active`；仅限当前成员，并提供内置的 `light` 和 `dark` |

权限与实验室一致。`inviteMember`、`removeMember`、`setAccess`、`retireAgent`、`restoreAgent` 和 `deleteSpace` 为敏感动作：成员直接执行，非 Full 的智能体需要请求批准。其他动作为常规动作。成员必须是空间所有者或管理员；智能体的资格由生命周期服务检查。`retireAgent` 和 `removeMember` 接受 `reassignTo`，即接收离开者目标的人（智能体归档时目标原本交给决定归档的成员，`removeMember` 则交给执行者）。两者都会结束该人的角色任命和团队负责人身份，智能体归档还会暂停其计划和自动化并结束其许可。它们以 `in-use` 停止，每个角色、所负责团队、目标、许可和已启用自动化各对应一条绑定，带 `force` 时执行。需要空间主体的成员动作（`inviteMember`、`removeMember`、`setMemberRole`、`createSpace`）会以 `people.human-only` 拒绝智能体操作者。

`about`、`avatar`、`title`、`duties`，以及成员的 `email`，由本包保存在其领域的 `profile` 表中，每人一行，人员实体会携带它们。`createAgent` 和 `updateAgent` 接受前四项，`updateMember` 接受全部五项，空字符串或空列表会清除该字段。字符串为单语言，`duties` 保留实验室的行（`id`、`text`、`cadence`、`on`），但不执行它们。目前没有服务存储的人员字段（`updateAgent` 的 `roleId` 和 `paused`、`updateMember` 的 `roleId`，以及 `createAgent` 和 `inviteMember` 的显式 `id`）会以 `person.field-unsupported` 并附字段名被拒绝，不会被静默丢弃。

<a id="understand-the-implementation"></a>
## 理解实现

| 文件 | 作用 |
|---|---|
| [`src/people.ts`](src/people.ts) | `person` 类型、智能体和成员动作 |
| [`src/teams.ts`](src/teams.ts) | `team` 和 `role` 类型、团队、角色和任职动作 |
| [`src/spaces.ts`](src/spaces.ts) | `space` 类型和空间动作 |
| [`src/allowances.ts`](src/allowances.ts) | `allowance` 类型和 `revokeAllowance` |
| [`src/themes.ts`](src/themes.ts) | 成员范围的 `theme` 类型、`saveTheme`、`useTheme`、`deleteTheme` 和作为逆操作的 `restoreAppearance` |
| [`src/support.ts`](src/support.ts) | 修订计数、失败转换、管理者检查、补丁辅助 |
| [`src/schema.ts`](src/schema.ts) | `workspace_people` 存储域 |

智能体动作对成员调用 `ctx.agentManagement`，对智能体调用 `ctx.agentLifecycle`，因此创建、归档和恢复保持 resident profile controller 的日志、围栏和审批规则。团队和角色动作调用组织注册表；空间动作调用空间注册表。

变更流为每个实体携带修订号，客户端只保留更高的修订号。不保存修订号的所有者（`person` 成员和 `role`）在 `workspace_people` 域（版本 1，表 `rev`，键为 `<kind>:<id>`）中有一个计数器。表 `invitation` 以主体 ID 为键，保存通过 `inviteMember` 邀请的成员的邮箱、状态（`invited` 或 `accepted`）、邀请者和时间。智能体的 `person` 修订号加上章程修订号，`team` 修订号加上 circle 修订号，因此其他界面造成的变更同样会使其增加。所属服务在这些动作之外做出的变更不会增加计数器，所以成员和角色的撤销无法检测到它们。

团队通过归档其 circle 来删除，实体以 `drop` 补丁离开该类型；`restoreTeam` 是其逆操作。含有协调角色以外角色的团队执行 `deleteTeam` 会返回 `invalid` 和 `team.has-roles`，除非 `mergeInto` 指向另一个有效团队；此时角色连同任职者移入该团队，带 `roles` 的 `restoreTeam` 会把它们移回。`deleteRole` 结束任职者的任命，并在组织注册表中为角色写入删除标记（角色领域版本 2）；`restoreRole` 是其逆操作，`createRole` 由 `deleteRole` 撤销。带 `team` 的 `updateRole` 会移动角色。

<a id="further-exploration"></a>
## 进一步探索

- [工作区领域](../workspace-domain/README.zh.md) — 本包所注册的注册表、权限、活动和撤销。
- [Resident profile controller](../resident-profile-controller/README.zh.md) — 面向成员和智能体的智能体生命周期。
- [组织](../org/README.zh.md) — circle、角色和任职。
- [空间](../../workspace/space/README.zh.md) — 成员、角色和空间。

<a id="model-experience"></a>
## 模型体验

间接通过拥有各类型的服务，这些服务自行记录对模型可见的变更；本包不增加模型输入。

#### KV 缓存影响

无关；本包不向模型请求添加任何内容，因此不会改变前缀复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **未注册的类型和动作。** `plugin`、`skill` 和 `credential` 类型，以及 `purge`、`installPlugin`、`removePlugin`、`setPluginEnabled`、`expireConnectorAuth`、`reauthConnector`、`createSkill`、`updateSkill`、`assignSkill`、`deleteSkill`、`restoreSkill`、`createCredential`、`rotateCredential`、`deleteCredential` 和 `grantAllowance`（自治许可存储只在批准决定时授予）动作，等待各自的所有者。
- **离职级联。** `removeMember` 和 `retireAgent` 只移交组织角色和目标；智能体另外依赖 resident profile controller 的归档级联。其他领域拥有的任务、项目和目标，在这些领域提供对应步骤之前不会被重新分配。
- **邀请。** `inviteMember` 立即在空间注册表中创建成员并使用临时密码，只有人类邀请者会在结果中收到该密码；本包记录 `invitation` 行，因此在 `acceptInvite` 之前该人显示为 `invited`。登录不会自动接受邀请，也不会发送邮件。
- **智能体操作者。** 智能体不能邀请或移除成员，也不能创建空间，因为空间注册表按成员主体授权这些操作。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
