---
description: "通过 Space peer 绑定进行鉴权的智能体管理、成员名册、常驻成员档案、与记忆更正 Host 控制器。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-resident-profile-controller

[English](README.md) | 中文

## 概述

在 `residentProfile` 命名空间下公开 Remote RPC 端点的 Host 控制器。它通过 Space 成员 peer 绑定认证人类调用者，校验身份页权限，返回常驻成员档案与当前记忆事实，并支持归属人类主体的记忆事实更正。组织所有者还通过它创建、配置、归档和恢复智能体。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

在包含 Space 注册表、常驻成员运行时、记忆存储以及 Space peer 认证的 Host 配置中挂载。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-resident-profile-controller'
```

通过绑定到有效 Space 成员 peer 的 Client 连接，使用 Typert Remote RPC 调用各个端点。

### 管理智能体

| 方法 | 请求 | 结果 |
| --- | --- | --- |
| `pluginCatalog` | 无 | `presetId`、可授予的 `plugins` 及各自提供的权限级别、附带原因的 `unavailable` 插件以及 `presets`；模块条目在本地元数据声明时带有软件包显示标题 `title` 与简介 `blurb`，每个插件都带有 `risky`（有会改变状态的工具）与 `dataDestinations` |
| `listRoster` | 无 | `humans` 与 `agents`（各带零个或多个 `roles`）以及 `canManage` |
| `createAgent` | `requestId`、`name`、`roleId?`、`model`、`systemPrompt`、`pluginPermissions` | `residentId`、`personaPageId`、`revision` |
| `updateAgent` | `residentId`、`expectedRevision`，以及 `name`、`model`、`systemPrompt`、`pluginPermissions` 中至少一项 | `residentId`、`revision` |
| `archiveAgent` | `residentId` | `residentId`、`status: 'archived'`、`revoked` |
| `restoreAgent` | `residentId` | `residentId`、`status: 'active'`、`revision`、`regrant` |
| `agentActivity` | 无 | 每个可读智能体一项 `{ residentId, state, task? }`；`state` 为 `working`、`idle`、`paused`、`refused` 或 `archived`，`task` 指出进行中运行所属的任务 |
| `getAssignment` | `residentId` | `residentId`、`revision`、`pluginPermissions` |
| `setAssignment` | `residentId`、`expectedRevision`、`pluginPermissions` | `residentId`、`revision` |

`pluginPermissions` 将 `pluginCatalog` 中的插件 id 映射到 `read`、`ask` 或 `write`。未列出的插件对该智能体不可用，更新会替换整个映射。只读插件只提供 `read`；只写插件提供 `ask` 与 `write`。即使目录不再提供某个插件，更新仍可保留或降低智能体已有的级别。

`createAgent`、`updateAgent`、`archiveAgent`、`restoreAgent` 与 `setAssignment` 要求调用者是与已绑定的本地组织所有者一致的 Space 所有者，或组织 Space 的管理员，即章程审批接受的权限。智能体从不决定审批。分配 `roleId` 还要求调用者是组织所有者。任何请求都不携带预算或自主级别；新智能体的这两项取自部署配置，由智能体创建时以创建者的权限为上限。

失败的调用可能已保存部分工作，在工作完成之前该智能体一直被拒绝。用相同的 `requestId` 和完全一致的字段重试 `createAgent`，或重试 `archiveAgent`、`restoreAgent`。未完成的归档还会在 Host 启动时继续执行。`listRoster` 报告 `creating`、`archiving` 与 `restoring`；在智能体保存之前就失败的创建不会出现在其中。

| 错误码 | 含义 |
| --- | --- |
| `gateway/bad-request` | 字段缺失、未知或超出范围 |
| `resident-profile/unauthenticated`、`resident-profile/forbidden`、`resident-profile/not-found` | 调用者或目标不被接受 |
| `resident-profile/agent-unavailable` | 所需服务（`capability`）未挂载 |
| `resident-profile/invalid-agent` | `field`（适用时还有 `pluginId`）在任何写入之前被拒绝 |
| `resident-profile/request-conflict` | `requestId` 已对应另一项创建 |
| `resident-profile/role-unavailable` | 角色为 `not-found` 或 `occupied`；`residentId` 指向已保存但仍被拒绝的智能体 |
| `resident-profile/lifecycle-conflict` | `reason` 为 `creation-incomplete`、`archive-incomplete`、`restore-incomplete`、`archived`、`offboarding` 或 `workforce-refused` |
| `resident-profile/agent-limit` | 部署中未归档的智能体已达 `limit` 个 |
| `resident-profile/revision-conflict` | 章程在编辑者读取 `expectedRevision` 之后已变更 |

归档需要人类收件箱和 Workforce 的撤销服务；恢复还需要智能体消息和 Duty。恢复不会带回任何凭据授权、范围或角色，其 `regrant` 列出必须重新授予或恢复的内容。归档的 `revoked` 逐项给出后果及数量：职责暂停、凭据授权与范围撤销、预算关闭、角色结束、目标交给决定者、后续任务与自动化规则暂停、聊天工作停止（随后总线撤销使成员身份保持可读且静默）以及授权额度。所属服务未挂载的步骤会报告 `unavailable` 且不改变任何内容。对于试用未通过或编制已结束的智能体，Workforce 仍然拒绝。

智能体调用方使用 `ctx.agentLifecycle`，[tool-resident](../tool-resident/README.zh.md) 的 `agent_create`、`agent_configure`、`agent_retire` 与 `agent_restore` 工具是它的薄封装。这些工具归类为 `workforce`：L2 时由成员批准该调用，L3 时调用直接运行并被报告。服务使每个结果保持在调用者自身授权之内，任何人授予的都不超过自己所持有的：拒绝调用者没有的插件或级别、将新智能体每个自主类别限制在创建者的级别、将其每日费用上限限制在创建者上限扣除其已创建智能体后的剩余额度、对已创建 `maxAgentsPerCreator` 个未归档智能体的创建者以 `resident-profile/creator-limit` 拒绝再创建、拒绝修改权限高于调用者的智能体、拒绝调用者归档自己。章程审批是收件箱保存的、由该智能体发给负责人的简报，解析器仅在该智能体的章程仍授予 workforce L2 或更高时接受它。请求不携带角色、自主级别或预算。 `createForOwner(spaceId, request)` 由模型工具调用创建智能体；请求使用目录权限预设（`careful`、`balanced` 或 `hands-off`），而不是插件权限。控制器将其注册为 Space 智能体目录的 `create`，因此 `canti_team_apply create` 经由它创建。调用所在的会话经 `ctx.agents.currentInitiator()` 决定权限：驻留智能体的会话以该智能体身份创建，走上述带上限和完全或询问自主规则的路径；成员自己的会话为负责人创建，但从不自行决定审批：调用会向收件箱发布草稿并以 `resident-profile/approval-required` 拒绝，直到负责人作出决定，之后用相同的 `requestId` 重复调用即可完成创建。没有会话的调用被拒绝。

管理智能体的成员使用 `ctx.agentManagement`，它与 `createAgent`、`updateAgent`、`archiveAgent` 和 `restoreAgent` 这几个 Remote 做同样的事，区别只在于成员由调用方指定而不是从 Peer 读取。[workspace-people](../workspace-people/README.zh.md) 的工作区动作会调用它。它像 Remote 一样在每一步检查成员的资格。

`presets` 为 `careful`（只读）、`balanced`（可读，写入前询问）与 `hands-off`（插件提供时可写）各给出每个插件一项权限；没有合适权限的插件不在其中。

智能体同时构成空间的[智能体目录](../../workspace/space/README.zh.md)，因此任务可以指派给智能体。已创建完成、未归档、未被暂停冻结且职责未暂停的智能体，可在其身份页所在空间接受指派。已归档的智能体保留已持有的任务，不再接受新任务。指派不会向智能体授予页面访问权、工具权限或审批权。

该目录同时提供空间的运行宿主，因此可由人为受派智能体开始运行。每次运行打开独立的常驻线程，主题为 `space-run:<runId>`；智能体的模型、系统提示词、插件权限、预算、沙箱和准入检查在其中原样生效，线程被拒绝时运行失败。挂载常驻工具策略时，宿主只准入空间注册的那些页面工具定义及其声明的效果，且仅限该会话、仅限运行仍处于开放状态期间。[自治规则](../autonomy/README.zh.md)仍管辖这些调用：章程或持久上限使读取或领域写入低于 L2 时，宿主的 `canWork` 为 false；授权结果在提交前报告各工具当前的拒绝原因。该智能体的其他线程不获得任何权限。

`getWorksAlone` 和 `setWorksAlone` 读取并保存代理是否自己做事，以及其指令、间隔和每日上限；`tryWorksAlone` 立即查看一次。空间中的变化对每个代理每 `worksAlone.eventGapMinutes`（默认 10 分钟）最多引发一次查看。流 `followAgentStates` 是实时工作的唯一推送来源：每一帧带有修订号、成员可读的每个代理的状态与任务活动，以及正在运行的 Session 及其步骤和工具。普通 Session 以及任意 Session 的最新文字（最多 `agentStates.shownTextChars` 个字符，默认 200）只发给启动它的人；没有记录启动者时发给本机的使用者。`agentStates.quietRunLimitMs`（默认 30 分钟）限制没有活动的运行，`agentStates.failedShownMs`（默认 15 分钟）是失败状态的显示时长。

### 智能体默认值

`agentDefaults` 的所有字段均可省略。

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `presetId` | `resident` | 新智能体和插件目录使用的预设 |
| `autonomy` | `read`、`write-domain`、`task` 为 4；`message-agent`、`message-human`、`external-send`、`merge-deploy` 为 2；`spend`、`workforce` 为 0 | 新智能体的自主级别：完整矩阵，或向量名 `ask-for-sensitive`、`full`，受 resident 包各类别上限约束。设置页可不重启编辑 |
| `dailyCostLimitUsd` | `5` | 新智能体的每日模型费用上限；智能体创建者的剩余额度为其上限 |
| `maxAgentsPerCreator` | `5` | 一个智能体最多可创建的未归档智能体数；超出则拒绝创建 |
| `monthlyDays` | `30` | 账本月度上限相当于每日上限的倍数 |
| `breakerDailyFraction` | `0.5` | 熔断窗口上限相当于每日上限的比例 |
| `supportPlugins` | `['@moonweaveai/orsus-skill-filesystem']` | 每种选择都会挂载、但不作为插件提供的预设模块 |

<a id="understand-the-implementation"></a>
## 了解实现

Host 使用 TypeScript 已编译的 JavaScript 打包，使 Node 能在 profile 启动时加载 Remote 装饰器。

<details>
<summary>实现细节</summary>

`createAgent` 创建的每个智能体都有一个保存其访问授权的人设页面。控制器把这些页面排除在 Space 快照导航之外，因此 Space 目录树和概览不会列出它们；页面仍然保存并可读取。

[控制器](src/index.ts) 使用 `@moonweaveai/orsus-experimental-space-peer-auth` 中的 `verifiedSpaceMember(invocation.peer)` 验证调用者身份；在只接受回环地址的 Host 上，该调用返回该空间唯一的人类所有者成员，远程 Host 仍需显式的 Space 登录。每个方法只接受固定的请求字段；任何其他字段（包括与调用者相同的 `actor` 或 `principal`）都会在认证之后、查找常驻成员之前以 `gateway/bad-request` 拒绝。未知的常驻成员与身份页位于其他 Space 的常驻成员返回相同的 `resident-profile/not-found` 错误。`listFacts` 的 `limit` 取值为 1 到 100（默认 20），其他值会被拒绝；`reason` 不得为空且最多 500 个字符。控制器验证常驻成员的身份页属于调用者所在的 Space，调用者为有效的人类 Space 成员，且该成员持有必需的页面操作权限（档案与事实查询需要 `'read'`；事实更正需要 `'write'`）。

`getProfile` 汇总常驻成员付款账户记录的当日及近 30 日模型费用。每日费用序列标明 Host 时区，没有费用记录的日期按零计。没有账户时省略费用。近期任务活动覆盖同一区间，最多列出 100 次执行，仅纳入任务及相应常驻线程会话均对调用者可见的记录。

记忆更正在 SQLite 中强制检查常驻成员归属与有效时间区间，对于不存在、不属于该常驻成员或已失效的事实统一返回 `resident-profile/fact-not-found` 错误。没有任何端点起草或应用章程提案。能力只能通过 `updateAgent` 修改，且要求组织所有者。

控制器会核对章程引用，验证当前空间页面、人类成员、可用的智能体预设和已注册的技能。它只接受自己为智能体操作记录的审批；劳动力请求不构成任何章程审批。

</details>

`getProfile` 还报告智能体的生命周期 `status`、`roles`、`canManage`，以及（对保存了能力配置的智能体）`config`。组织所有者以外的查看者只能看到自己担任角色的圈子中的角色。

[智能体生命周期](src/agent-lifecycle.ts)在保存新常驻成员的同一事务中为其设置准入屏障，在其预算账户和角色就绪后解除。归档先设置屏障，再排空工作、暂停职责、通过 `ctx.residentRevocation` 撤销访问、关闭预算账户、结束角色任职并归档常驻成员。[日志](src/agent-journal.ts)（存储域 `resident_agent_journal`）记录进度。每项操作都记录一条由调用者发给其本人的人类收件箱审批。[解析器](src/charter-access.ts)仅在日志显示该操作尚未完成时接受它；对于更新，则仅在章程仍处于所审批的版本时接受。解析器只接受组织所有者的决定；它不解析提案级的章程审批。当已存的 Workforce 记录处于 `offboarding` 时，归档依据该记录中的人工审批设置屏障；没有该审批时以 `offboarding` 拒绝。销毁时先等待已受理的操作结束，再移除解析器和关闭日志。

[插件目录](src/plugin-catalog.ts)读取所配置预设可见的工具，按提供方认证的插件 id 分组，该 id 即常驻成员工具策略检查的 id。无需选择的内在工具不列入目录。

启用 Duty 时，`getProfile` 返回职责接收的实际暂停状态。`setPaused` 要求调用者是当前 Space 在籍的人类所有者，目标是其可读取且未归档的同 Space 常驻成员。恢复操作解除该常驻成员的单独暂停，并返回全局暂停是否仍然生效。

<a id="further-exploration"></a>
## 进一步阅读

- [Space peer auth](../space-peer-auth/README.zh.md) 了解基于 Space 认证的 peer 绑定。
- [Resident](../resident/README.zh.md) 了解常驻成员配置、章程管理与线程状态。
- [Memory](../memory/README.zh.md) 了解记忆事实查询与失效处理。

<a id="model-experience"></a>
## 模型体验

无，此控制器通过 Remote RPC 处理人类用户的档案请求，不注册模型工具或提示词。

#### KV Cache 影响

在常驻成员轮次召回已更正的事实或读取更新后的章程之前，模型请求前缀保持不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 插件的 `write` 权限仅在智能体对该工具动作类别的自主级别允许时才无需确认。对外发送和合并部署上限为 2 级，因此仍会询问。
- 保存插件权限会清空智能体保存的技能列表。选择技能工具插件即允许全部技能。
- 通过组织分配的角色只有在某个包注册了角色名称时才会出现在智能体的模型身份中。
- 恢复智能体会解除其职责暂停，包括归档之前设置的暂停。若其身份页在回收站中，归档和恢复无法记录审批。
- 直接归档不会改动已有的 Workforce 编制记录。
- 指派给这些智能体的任务无法开始运行。空间运行通过空间智能体记录把会话绑定到任务页面；若接到智能体自己的会话上，会话将获得超出该智能体范围的页面访问权。智能体持有任务期间，任务也不提供手动开始或提交操作；如需推进，请改派给人员。
- 事实更正目前仅标记事实为无效；替代新事实的生成由后续常驻成员记忆轮次处理。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作备注</summary>

无。

</details>
