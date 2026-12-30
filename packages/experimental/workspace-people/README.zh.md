---
description: "工作区领域的人员类型：person、team、role 和 space 实体，以及设计实验室的成员、智能体、团队、角色、任职和空间动作。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-workspace-people

[English](README.md) | 中文

## 概述

MCP 清单中的连接器共用一份当前 profile 插入的条目标识集合。移除连接器前会重新检查当前条目。

本包向工作区领域注册人员实体类型（`person`、`team`、`role`、`space`、`theme`、`plugin`、`skill` 和 `credential`）以及修改它们的动作，名称与设计实验室一致。每个动作都通过拥有该实体的服务来修改它，因此成员和智能体适用与其他类型相同的规则、活动行、撤销和变更流。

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

在 `workspace-domain` 之后挂载本包，需要 `ctx.storageDomain`、`ctx.spaceRegistry`、`ctx.org`、`ctx.residents`、`ctx.agentManagement` 和 `ctx.humanInbox`。组织 profile 会挂载它。

```yaml
- name: '@moonweaveai/orsus-experimental-workspace-people'
  config:
    defaultAgentModel: ''
    defaultAutonomy: ask
```

`defaultAgentModel` 是 `createAgent` 在未指定模型时使用的模型路由（`provider/model`）。为空表示每次创建都必须指定模型，缺少模型的创建会返回 `invalid` 和 `agent.model-required`。

`defaultAutonomy`（`ask` 或 `full`，默认 `ask`）是没有单独设置的智能体的自主程度，直到 `setDefaultAutonomy` 在 `setting` 表中保存另一个选择。每个选择对应 resident 包的一个章程向量：`ask` 是 `ask-for-sensitive`（人员调整为 L2），`full` 是 `full`（人员调整为 L3，工作区权限将其视为 Full）。`setAutonomy` 在执行成员批准下把向量写入智能体的章程，并在 `profile` 表中记录单独设置；`null` 移除该设置。`setDefaultAutonomy` 把向量写入每个没有单独设置的活跃智能体。`createAgent` 采用给定的单独设置，否则采用默认值。这两个动作和 `setMemberRole` 对智能体操作者都返回 `forbidden` 和 `settings.agent-change`，智能体带 `autonomy` 执行 `createAgent` 会返回 `forbidden` 和 `access.exceed-creator`；领域把每一次都记为一条被拒绝的行。

动作有 `createAgent`、`renameAgent`、`updateAgent`、`setAccess`、`setAutonomy`、`setDefaultAutonomy`、`retireAgent`、`restoreAgent`、`inviteMember`、`removeMember`、`updateMember`、`acceptInvite`、`setMemberRole`、`createTeam`、`renameTeam`、`deleteTeam`、`restoreTeam`、`setTeamOwner`、`createRole`、`updateRole`、`deleteRole`、`restoreRole`、`assignRole`、`createSpace`、`renameSpace`、`deleteSpace`、`restoreSpace`、`installPlugin`、`removePlugin`、`setPluginEnabled`、`expireConnectorAuth`、`reauthConnector`、`createSkill`、`updateSkill`、`assignSkill`、`deleteSkill`、`restoreSkill`、`createCredential`、`rotateCredential`、`deleteCredential` 和 `purge`。

| 类型 | 读取的所属服务 | 实体字段 |
|---|---|---|
| `person` | 空间成员和 resident | `kind`（`human` 或 `agent`）、`name`、`status`；成员有 `role` 和 `admin`；智能体有 `model`、`perms`、`paused`、`frozen`；已登录查看者本人的记录带 `grantedSessions`；以及 `roleId` |
| `team` | 组织 circle | `name`、`purpose`、`owner`（协调角色的持有人）、`coordinatorRole`、来自 Space 默认团队记录的 `isDefault`，以及默认团队仍使用预设名称时供界面翻译标签的可选字段 `nameKey` |
| `role` | 组织角色 | `name`、`team`、`desc`、`holder`；团队的协调角色不对外提供 |
| `space` | 空间注册表 | `name`、`status`（`active` 或 `trashed`）、`archived`、`members` |
| `plugin` | 插件管理器的插件包和 MCP 服务器 | `kind`（`plugin` 或 `connector`）、`name`、`desc`、`tier`（`core`、`official`、`workspace`）、`installed`、`on`、`version`、`agents`（持有授权的活跃智能体）；连接器的 id 为 `mcp:<server>`，另有 `conn`（`ok`、`signin`、`error`）、`connNote`、`oauth` |
| `skill` | 本包的 `skill` 表 | `name` 和 `desc`（`[zh, en]`）、`body`、`scope`（`space`、`personal`、`plugin`）、`from`、`on`、`draft`、`agents`、`trashed`、`updatedAt`、`by` |
| `credential` | 本包的 `credential` 表 | `name`、`provider`、`usedBy`（插件 id）、`rotatedAt`、`by`；绝不包含密钥值 |
| `theme` | 成员偏好 | `name`、`base`、`accent`（1 到 8）、`density`、`builtin`、`active`；仅限当前成员，并提供内置的 `light` 和 `dark` |

权限与实验室一致。`inviteMember`、`removeMember`、`setAccess`、`retireAgent`、`restoreAgent` 和 `deleteSpace` 为敏感动作：成员直接执行，非 Full 的智能体需要请求批准。其他动作为常规动作。成员必须是空间所有者或管理员；智能体的资格由生命周期服务检查。`retireAgent` 和 `removeMember` 接受 `reassignTo`，即接收离开者目标的人（智能体归档时目标原本交给决定归档的成员，`removeMember` 则交给执行者）。两者都会结束该人的角色任命和团队负责人身份，智能体归档还会暂停其计划和自动化并结束其许可。它们以 `in-use` 停止，每个角色、所负责团队、目标、许可和已启用自动化各对应一条绑定，带 `force` 时执行。需要空间主体的成员动作（`inviteMember`、`removeMember`、`setMemberRole`、`createSpace`）会以 `people.human-only` 拒绝智能体操作者。

`about`、`avatar`、`title`，以及成员的 `email`，由本包保存在其领域的 `profile` 表中，每人一行，人员实体会携带它们。`createAgent` 和 `updateAgent` 接受前三项，`updateMember` 接受全部四项，空字符串会清除该字段。字符串为单语言。早期版本存储的 `duties` 列表可以照常读取，不再显示，也不再修改。目前没有服务存储的人员字段（`updateAgent` 的 `roleId` 和 `paused`、`updateMember` 的 `roleId`，以及 `createAgent` 和 `inviteMember` 的显式 `id`）会以 `person.field-unsupported` 并附字段名被拒绝，不会被静默丢弃。资料操作接受最长为 65,536 个字符的头像引用与图片 URL，其中包括当前头像选择器生成的引用。

`plugin` 类型读取插件管理器（`ctx.pluginManager`，可选）和 MCP 资源运行时（`ctx.mcpResources`，可选）；两者都没有时不提供任何行。插件包行来自启动时和每次插件动作之后取得的快照，因此其他界面安装的插件包会在下一次插件动作或重启后出现。`installPlugin` 先检查安装规格，再安装，并在给出 `approvedBuilds` 时一并传入；有待批准的构建脚本时以 `invalid` 和 `plugin.builds-pending` 返回，并带上包名。它是敏感动作，`removePlugin` 也是：它先从每个持有该插件授权的活跃智能体移除授权（批准的后果行统计这些智能体），再移除插件包；撤销按记录的安装规格重新安装。安装随附或被管理器保护的插件包，`removePlugin` 以 `plugin.protected` 拒绝，改用 `setPluginEnabled` 开关。`expireConnectorAuth` 在 `connector` 表中记录过期，并向空间的所有者和管理员发出一条收件箱提醒，返回提醒的 id。`reauthConnector` 仅限成员（智能体得到 `forbidden` 和 `approve.own`）：它发起该服务器的 OAuth 登录，成员需要在授权服务器完成时返回 `{status: 'redirect', authorizationUrl}`，否则重新连接并清除过期记录、处理提醒，返回 `{status: 'authorized'}`。对不是连接器的行，两者都返回 `invalid`。

共享目录从注册表中对应的提供方读取内置技能正文。目录不共享本机和项目技能的正文，提供方无法加载时正文留空。

技能存放在 `skill` 表中，限于其作者所在的空间。开启、不是草稿且不在回收站的技能，会以其英文名的 kebab-case 形式注册到技能注册表（`ctx.skills`，可选），英文描述和正文作为指令，智能体因此可以加载它；每个技能动作之后都会同步注册，启动时也会重新注册。`createSkill` 在名称为空时返回 `skill.name-empty`，在另一个未删除技能已有该英文名时返回 `skill.name-taken`，其撤销把技能移入回收站。`assignSkill` 把智能体记录在技能行上，不写入智能体的章程。`deleteSkill` 和 `restoreSkill` 把技能移入回收站或移回。

导入本地 `SKILL.md` 时，预览和默认安装目录使用文件头中有效的 `name`。如果名称缺失或无效，则使用根据父目录名生成的标识。导入时识别文件名不区分大小写。

`credential` 类型是清单：`createCredential` 记录名称、提供方和依赖该密钥的插件，可选的 `secret` 值写入凭据存储（`ctx.credentials`），不进入工作区存储。智能体等待审批的请求会隐藏密钥值、请求头和环境变量的值、作为命令参数传入的密钥以及地址中的密码（[`src/secret-input.ts`](src/secret-input.ts)）。连接器条目的描述、命令、参数、地址和失败说明同样隐藏这些密钥；仍含隐藏占位符的配置在安装、测试或导入时会被拒绝。`rotateCredential` 更新 `rotatedAt`，没有撤销，因为轮换后的密钥无法放回。`deleteCredential` 是敏感动作，以 `in-use` 停止，`usedBy` 中的每个插件各对应一条 `plugin` 绑定；带 `force` 时通过插件管理器关闭这些插件包并删除该行。它同时删除已存储的密钥。撤销会恢复该行，但不恢复密钥。

`purge` 只注册一次，用于 `person`：它用 `drop` 补丁把已退役的智能体移出 person 类型，其日志仍留在驻留者处，`restoreAgent` 可使其恢复。它是敏感动作，没有撤销，对未退役的智能体（`purge.not-retired`）、成员（空间保留成员记录）和实验室的其他类型（`purge.kind-unsupported`）一律拒绝。

加载失败的 bundle 行在 `error` 中携带拒绝代码；插件管理器给出说明文字时，另在 `errorDetail` 中携带。只有读取该行的 Space 所有者或管理员会收到 `errorDetail`，其中的凭据已隐藏，主目录写作 `~`；成员、访客、智能体和广播的补丁只得到代码，因此应用补丁的页面要到下一次读取后才重新显示这段文字。

插件加载期间，随包技能行的 `providerModule` 记录注册该技能的加载器模块。注册表变化时目录会刷新，本地技能正文不共享。

`readSkillFile` 按 `id` 和 `path` 返回技能中的一个文件。

<a id="understand-the-implementation"></a>
## 理解实现

| 文件 | 作用 |
|---|---|
| [`src/people.ts`](src/people.ts) | `person` 类型、智能体和成员动作 |
| [`src/teams.ts`](src/teams.ts) | `team` 和 `role` 类型、团队、角色和任职动作 |
| [`src/spaces.ts`](src/spaces.ts) | `space` 类型和空间动作 |
| [`src/plugins.ts`](src/plugins.ts) | `plugin` 类型（插件包和连接器）、安装、移除、启用和连接器授权动作 |
| [`src/skills.ts`](src/skills.ts) | `skill` 类型、技能动作和向技能注册表注册 |
| [`src/credentials.ts`](src/credentials.ts) | `credential` 清单类型及其动作 |
| [`src/purge.ts`](src/purge.ts) | 已退役智能体的 `purge` |
| [`src/themes.ts`](src/themes.ts) | 成员范围的 `theme` 类型、`saveTheme`、`useTheme`、`deleteTheme` 和作为逆操作的 `restoreAppearance` |
| [`src/support.ts`](src/support.ts) | 修订计数、失败转换、管理者检查、补丁辅助 |
| [`src/schema.ts`](src/schema.ts) | `workspace_people` 存储域 |

智能体动作对成员调用 `ctx.agentManagement`，对智能体调用 `ctx.agentLifecycle`，因此创建、归档和恢复保持 resident profile controller 的日志、围栏和审批规则。团队和角色动作调用组织注册表；空间动作调用空间注册表。智能体行的 `waiting` 即组织页面统计的等待事项：该智能体请求的全部未处理审批，包括已暂缓的审批。通知和提及不计入。

变更流为每个实体携带修订号，客户端只保留更高的修订号。不保存修订号的所有者（`person` 成员和 `role`）在 `workspace_people` 域（版本 1，表 `rev`，键为 `<kind>:<id>`）中有一个计数器。表 `skill` 和 `credential` 以 id 为键，保存这两个类型；表 `purged` 标记被 `purge` 移除的已退役智能体；表 `connector` 以服务器名为键，保存授权已过期的连接器的过期说明、时间和收件箱提醒。表 `invitation` 以主体 ID 为键，保存通过 `inviteMember` 邀请的成员的邮箱、状态（`invited` 或 `accepted`）、邀请者和时间。智能体的 `person` 修订号加上章程修订号，`team` 修订号加上 circle 修订号，因此其他界面造成的变更同样会使其增加。所属服务在这些动作之外做出的变更不会增加计数器，所以成员和角色的撤销无法检测到它们。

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

- **未注册的类型和动作。** `grantAllowance` 动作（自治许可存储只在批准决定时授予）等待其所有者。`purge` 只处理 `person`；实验室清除的其他类型属于其他领域，且该动作名只能注册一次。`plugin` 类型尚无按工具的权限（`tools`），名称和描述只提供英文。`assignSkill` 只把分配记录在技能行上，不写入智能体的章程，因为智能体生命周期暂时无法修改技能列表。`credential` 清单从不读取密钥本身。
- **离职级联。** `removeMember` 和 `retireAgent` 只移交组织角色和目标；智能体另外依赖 resident profile controller 的归档级联。其他领域拥有的任务、项目和目标，在这些领域提供对应步骤之前不会被重新分配。
- **邀请。** `inviteMember` 立即在空间注册表中创建待加入邀请（邮箱可选），并在结果中返回单次有效的 `inviteToken` 供链接加入；本包记录 `invitation` 行，因此在该成员登录认领邀请或管理者运行 `acceptInvite` 之前该人显示为 `invited`。不会发送邮件。
- **智能体操作者。** 智能体不能邀请或移除成员，也不能创建空间，因为空间注册表按成员主体授权这些操作。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
