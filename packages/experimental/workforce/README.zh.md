---
description: "劳动力：九状态常驻成员生命周期、经人工收件箱由所有者批准的需求单、角色模板、组装，以及审批防护。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-workforce

[English](README.md) | 中文

## 概述

`ctx.workforce` 管理常驻成员如何被招募、评估、改进、休眠、离职、归档和重新招募。需求单申请新的常驻成员，并经人工收件箱批准。每次状态变化都遵循同一张封闭的转换表并写入历史。防护规则阻止申请人批准自己的需求单、常驻成员扩大权限，以及常驻成员让自己的评审者离职。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

当常驻成员必须经过获批且可审计的步骤进入和离开组织时，选用本包。角色模板和组装随本包提供；试用期、评分卡和离职步骤注册到本服务。[tool-workforce](../tool-workforce/README.zh.md) 包让劳动力常驻成员起草需求单并提议离职。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-workforce'
  config:
    ownerPrincipal: ada
```

插件需要 `storageDomain`、`humanInbox`、`org` 和 `residents`。加载了 `taskMarket` 时会读取它。`ownerPrincipal` 必填。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `ownerPrincipal` | 必填 | 决定常任需求单以及所有离职和重新招募的人。 |
| `dormancyRetentionDays` | 45 | 常驻成员休眠多少天后，因休眠而离职才到期。 |
| `temporaryMaxDays` | 14 | 临时常驻成员的最长任期。 |
| `temporaryMaxDailyCostUsd` | 5 | 临时需求单可申请的最高每日成本上限。 |
| `probationPassRate` | 0.75 | 使试用期成员转为 `active` 的最低通过率，取值 0 到 1。 |
| `maxHiresPerWeek` | 2 | 任意 7 天内允许的招募与重新招募次数。 |
| `maxHeadcountPerCircle` | 12 | 一个圈子允许的未归档常驻成员数。 |
| `overloadThreadsPerMember` | 4 | 每名成员的活跃线程数高于该值时，圈子当天记为负载过高。 |
| `overloadDays` | 3 | 触发过载信号所需的连续高负载天数。 |
| `gapScanMinutes` | 15 | 扫描任务市场能力缺口的间隔分钟数。 |

### 状态

需求单从 `requisition` 转为 `rejected` 或 `assembly`。常驻成员的记录从 `assembly` 开始，依次进入 `probation`、`active`，之后可进入 `improvement`、`dormant` 或 `offboarding`；`improvement` 和 `dormant` 可回到 `active`；`offboarding` 以 `archived` 结束；重新招募时 `archived` 回到 `assembly`。试用失败使 `probation` 直接转为 `archived`。其他转换都会抛出 `IllegalWorkforceTransition`。

### 角色模板与组装

添加 `assembly` 块即可注册角色组装器并提供 `ctx.roleTemplates`。除上述服务外，它还需要 `budget` 和 `spaceRegistry`。没有该块时，`assemble` 会一直失败，直到其他包注册组装器。

```yaml
- name: '@moonweaveai/dsh-experimental-workforce'
  config:
    ownerPrincipal: ada
    assembly:
      spaceId: space-people
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `assembly.spaceId` | 必填 | 接收人设页面的 Space。 |
| `assembly.parentPageId` | 无 | 存放人设页面的页面；缺省时在 Space 顶层创建。 |
| `assembly.monthlyDays` | 30 | 常驻成员的月度预算上限等于其每日上限乘以该天数。 |
| `assembly.breakerDailyFraction` | 0.5 | 常驻成员的熔断阈值等于其每日上限乘以该比例，取值 0.01 到 1。 |
| `assembly.inboxScanPageSize` | 100 | 查找早先的开通审批条目时，每页读取的收件箱条目数。 |
| `assembly.maxStoredTemplateVersions` | 1024 | 已存模板版本总数上限，包含种子和历史版本；至少为 8。达到上限后拒绝注册。 |
| `assembly.resumeOnDecision` | true | 所有者决定开通审批条目后自动续跑组装。 |

`ctx.roleTemplates` 保存带版本的角色模板：`get(id, version?)`、`forRole(name)`、`list()` 和 `register(template)`。启动时会注册八个种子模板。模板给出预设、人设文本、技能、默认职责、自主度与预算，以及评测集。注册新版本需要更高的 `version`；一个角色名只属于一个模板 id。参见[编写角色模板](../../../docs/cookbook/writing-a-role-template.zh.md)。

### 使用服务

| 成员 | 作用 |
|---|---|
| `draftRequisition(by, draft)` / `reviseRequisition(id, by, draft)` | 保存需求单，并向所有者投递 `requisition` 收件箱条目；临时需求单还会投递给真人协调者。修订会替换内容、提高 `revision` 并投递新条目。 |
| `decide(id, decision, by, note, expectedRevision)` | 决定待处理的需求单。所有者通过收件箱决定。代理协调者可直接决定临时需求单。 |
| `assemble(id)` | 先提交组装意图，再创建常驻成员并开启 `assembly` 记录。失败后重试。 |
| `startProbation` / `completeProbation(residentId, result)` | 进入 `probation`；通过率达到 `probationPassRate` 时转为 `active`，否则转为 `archived`。 |
| `review(residentId, period)` / `startImprovement(residentId, targets)` | 记录评审周期，`meets` 结果结束改进；开始改进期。 |
| `markDormant` / `wake` | 让活跃常驻成员休眠并唤醒。 |
| `proposeOffboarding(residentId, reason, by)` / `offboard(id, approval)` / `resumeOffboarding` | 投递审批条目；所有者批准后进入 `offboarding`，运行已注册的离职步骤并归档。 |
| `proposeRehire(residentId, detail, by)` / `rehire(residentId, approval)` | 投递审批条目；所有者批准后重新组装已归档的常驻成员。 |
| `record` / `records` / `requisition` / `requisitions` / `proposal` | 读取已存状态。 |
| `signals` / `scanCapabilityGaps` / `recordLoad(circleId, load, at)` | 读取并记录起草信号。 |
| `onTransition(listener)` / `registerAssembler` / `registerOffboarder` | 观察状态转换，并注册由其他包负责的组装与离职步骤。 |

<a id="understand-the-implementation"></a>
## 理解实现

需求单、信号和圈子每日负载存放在域 `requisition`。常驻成员记录和提案存放在域 `workforce_record`。事务从不跨越这两个域。记录的 `history` 保存每次转换的时间、操作者和授权它的收件箱条目，其间穿插评审条目。

**审批。** 常任需求单需要所有者。临时需求单最长 `temporaryMaxDays`，只申请读取权限，并设置不超过 `temporaryMaxDailyCostUsd` 的每日成本上限；圈子协调者也可批准。一次批准只对应一个修订：`decide` 携带决定者所审阅的修订，之后若有新修订，早先的批准会变为 `StaleApproval`。同一个人已在收件箱中记录的决定会被采纳，因此收件箱写入与需求单写入之间发生崩溃时，重复调用 `decide` 即可修复。

**防护。** 起草人不能批准自己的需求单（`SelfApproval`）；起草人可以通过拒绝来撤回。所有者可以批准自己起草的需求单。代理不能申请超出自身章程的范围（`WorkforceAuthorityWidened`）。常驻成员不能提议让自己的评审者离职（`ReviewerProtected`）；评审者来自需求单。离职与重新招募需要这样的批准：其 `requestId` 是提案的收件箱条目，收件箱记录它由所有者批准，尚未使用（`ApprovalReplayed`），且签发于该常驻成员最近一次变更之后（`StaleApproval`）。`maxHiresPerWeek` 和 `maxHeadcountPerCircle` 会拒绝批准和组装（`HireLimitReached`）。

**信号采集。** `scanCapabilityGaps` 为每个无人投标的任务招标记录一个 `capability-gap` 信号。`recordLoad` 记录圈子每名成员的活跃线程数；连续第三个 UTC 日高于 `overloadThreadsPerMember` 时，产生一个 `overload` 信号。劳动力常驻成员用 `signalId` 起草需求单，会把该信号标记为 `drafted`。

**组装与离职步骤。** 服务先在 `workforce_record.assemblies` 中提交意图，再创建成员；成功后以成员记录替换意图。失败或重启后重试 `assemble`，组装器必须为同一需求单返回同一成员。复聘先在同一事务中消耗批准、提交 `assembly` 并保存 `rehires` 条目，再调用组装器。失败后使用同一批准重试 `rehire`。重新组装必须幂等，记录仍为 `archived` 时不得恢复权限。待完成复聘会阻止试用。`registerOffboarder` 添加按序运行的幂等步骤；失败后保持 `offboarding`，直到 `resumeOffboarding` 成功。

**角色组装。** `RoleAssembler` 在第一次尝试时把模板版本固定在 `role_template.assembly_progress` 中，因此之后注册新版本不会改变重试。随后按序执行以下步骤，每一步在行动前先查找自己早先的产出：校验批准、确保注册表角色存在、创建人设页面、以模板的职责、自主度和预算在 `probation` 状态开通常驻成员、指派角色席位、开通预算账户（`budget-<residentId>`，每日上限、月度上限和熔断阈值以 micros 计）。失败时原因被包装为 `AssemblyStepFailed`；服务保留意图，因此 `assemble` 从失败的步骤继续。

**开通审批。** `ResidentService.provision` 需要真人批准。所有者已通过收件箱批准需求单时，该决定即为批准。代理协调者批准临时需求单时，组装向所有者投递一个 `approval` 收件箱条目（以需求单 id 和修订为键），并以 `ProvisioningApprovalPending` 停留在 `assembly`。启用 `resumeOnDecision` 时，决定该条目会续跑组装；否则重复调用 `assemble`。拒绝会抛出 `AssemblyRefused`，使需求单进入终态 `rejected`、释放名额，并把原因保存到 `cancellation`。被重放、过期或不属于该需求单的决定会抛出 `ProvisioningApprovalInvalid`。条目过期后会由带 `retry` 后缀的新条目替代。

批准时和保存组装意图前会重新检查临时约束。临时需求单到期且尚无意图时进入终态 `rejected`，释放预留编制名额，并以 `cancellation` 保存时间和原因，同时保留原批准。已保存的意图在到期或容量变化后仍可续跑。需求单条目拒绝默认催促短语，以及收件箱通过可选 `urgencyPhrases` 属性公开的配置短语，并在 `basis.diff` 中列出种类、期限、scope、工具、预算和审核者。`role-removed` 要求该已记录角色已消失；无角色 ID 的记录不能证明移除。`failed-improvement` 要求当前改进转换之后有未达标评审。只有人类可提议 `other`。

组装通过常驻 Agent 注册表检查章程引用与自主级别规则，然后才创建角色或人设页。确定性的章程拒绝抛出 `AssemblyRefused`，拒绝申请并释放名额；解析服务故障仍可重试。席位分配使用 `assignVacant`，不会替换在任者。编制记录从已创建常驻 Agent 的章程中取得 `roleId`。模板注册保存解析后的章程字段，去除嵌套对象的未知属性。

<a id="further-exploration"></a>
## 延伸阅读

- [劳动力子系统](../../../docs/subsystems/workforce.zh.md)列出类型和生成的 Cordis API。
- [人工收件箱](../human-inbox/README.zh.md)承载审批条目。
- [组织](../org/README.zh.md)指明圈子的协调者。
- [任务市场](../task-market/README.zh.md)记录本包读取的能力缺口。
- [编写角色模板](../../../docs/cookbook/writing-a-role-template.zh.md)注册模板并检查组装。

<a id="model-experience"></a>
## 模型体验

### 劳动力服务

#### 模型看到什么

本包不增加提示文本、工具声明或 Session 事件。[tool-workforce](../tool-workforce/README.zh.md) 向常驻成员提供 `workforce_draft_requisition`、`workforce_propose_offboarding` 和 `workforce_read`。

#### Token 影响

本包不会让任何模型请求增加 token。

#### KV 缓存影响

本包不改变模型请求，因此已可复用的提示前缀保持不变。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 临时常驻成员的 `expiresAt` 会被保存，但到期时没有定时器提议其离职。
- 过载样本来自 `recordLoad` 的调用者。本包自身不测量圈子负载。
- 代理协调者批准临时需求单后，所有者的收件箱条目仍保持打开，之后会以 `RequisitionNotPending` 失败。
- 收件箱条目已过期的需求单无法决定。修订它即可投递新条目。
- 重新招募保留常驻成员原来的 `kind` 和 `expiresAt`。
- 收件箱已接受条目后需求单写入失败，会留下一个无需求单引用的打开条目。
- 临时常驻成员的离职同样需要所有者批准。
- 试用期运行、评分卡和离职步骤属于之后注册到本服务的包。
- `RoleAssembler.reassemble` 会抛出 `ReassemblyUnavailable`；复聘需要后续包提供的组装器。
- 种子模板只使用定时触发器；标准评测类别之外的角色，其模板选用最接近的类别。
- 人设页面以 `content` 类型创建，操作者为所有者。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
