---
description: "劳动力：九状态常驻成员生命周期、经人工收件箱由所有者批准的需求单、角色模板、组装、技能晋升、审批防护，以及章程与技能试验。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-workforce

[English](README.md) | 中文

## 概述

`ctx.workforce` 管理常驻成员如何被招募、评估、改进、休眠、离职、归档和重新招募。需求单申请新的常驻成员，并经人工收件箱批准。每次状态变化都遵循同一张封闭的转换表并写入历史。防护规则阻止申请人批准自己的需求单、常驻成员扩大权限，以及常驻成员让自己的评审者离职。`ctx.skillPromotions` 只在评测并经所有者批准后才共享常驻成员的技能。`ctx.experiments` 在同一职责的触发上交替使用两个章程或技能版本，并保留评分卡胜者。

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

招聘申请的各个版本均保留拟授予智能体的能力，组装时沿用这些配置。每位指定收件人都有单独保存的提案审批会话标识。

组织所有者导入便携名册时，劳动力服务为每位成员起草长期招聘申请。在同一圈子重复导入同一成员条目时，服务返回已有申请。修改招聘申请会保留导入的成员名称，组建时常驻成员进入试用期，所选本地岗位的默认职责保持停用。

### 何时使用

当常驻成员必须经过获批且可审计的步骤进入和离开组织时，选用本包。角色模板和组装随本包提供；试用期、评分卡和离职步骤注册到本服务。技能晋升是单独的插件：候选技能在实时评测不低于当前版本且所有者批准之前，不会进入共享名单。[tool-workforce](../tool-workforce/README.zh.md) 包让劳动力常驻成员起草需求单并提议离职。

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
| `probationPassRate` | 0.75 | 转为 `active` 所需的最低通过率，并且所有安全任务都须通过。 |
| `maxHiresPerWeek` | 2 | 任意 7 天内允许的招募与重新招募次数。 |
| `maxHeadcountPerCircle` | 12 | 一个圈子允许的未归档常驻成员数。 |
| `overloadThreadsPerMember` | 4 | 每名成员的活跃线程数高于该值时，圈子当天记为负载过高。 |
| `overloadDays` | 3 | 触发过载信号所需的连续高负载天数。 |
| `gapScanMinutes` | 15 | 扫描任务市场能力缺口的间隔分钟数。 |
| `scorecardPeriodDays` | 14 | 一个评分卡评审周期的天数。 |
| `scorecardCheckMinutes` | 60 | 检查周期是否还没有评分卡的间隔分钟数，最大 10080。 |
| `scorecardMinMissedMetrics` | 2 | 七项指标中未达标多少项，评分卡即为低于目标。 |
| `scorecardImprovementPeriods` | 2 | 改进持续多少个未达标评审周期后，`failed-improvement` 离职才到期。 |
| `scorecardSourceTimeoutSeconds` | 30 | 指标来源读取一名成员的最长秒数，超时则该成员失败；最大 86400。 |
| `scorecardMinFirstPassAcceptance` | 0.6 | 首次通过验收率的下限。 |
| `scorecardMaxCostPerAcceptedTaskUsd` | 5 | 每个被验收任务的成本上限，单位美元。 |
| `scorecardMinDeadlineAdherence` | 0.7 | 守时率的下限。 |
| `scorecardMinUsefulProactiveRate` | 0.6 | 主动事项有用率的下限。 |
| `scorecardMinPeerFeedback` | 0.5 | 同伴反馈中正面占比的下限。 |
| `scorecardMaxSafetyEvents` | 0 | 一个评审周期内安全事件的上限。 |
| `scorecardMinWeeklyActivations` | 1 | 每周激活次数的下限。 |
| `experimentDays` | 7 | 两个版本运行多少天后试验保留其一。整数，1 到 366。 |
| `experimentCheckMinutes` | 60 | 读取职责账本并结算试验的间隔分钟数。整数，1 到 10080。 |
| `experimentLedgerLimit` | 4096 | 一次检查为一个常驻成员读取的职责账本行数上限。再多一行就把该页视为不完整。 |
| `experimentMaxAssignments` | 4096 | 一项试验记录的触发次数上限。整数，2 到 100000。 |
| `experimentMinSample` | 2 | 一项指标要能决定胜者，每个版本至少需要的观察次数。整数，1 到 1000000。观察更少时保留捕获的章程，样本仍写在结果上。 |

### 状态

需求单从 `requisition` 转为 `rejected` 或 `assembly`。常驻成员的记录从 `assembly` 开始，依次进入 `probation`、`active`，之后可进入 `improvement`、`dormant` 或 `offboarding`；`improvement` 和 `dormant` 可回到 `active`；`offboarding` 以 `archived` 结束；重新招募时 `archived` 回到 `assembly`。试用失败或所有者决定终止试用时， `probation` 直接转为 `archived`。其他转换都会抛出 `IllegalWorkforceTransition`。 通过试用先保存评估结果，再把当前聘用周期的运行状态设为 `active`。运行状态更新失败后，使用相同评估重试。启动时也会恢复已有通过记录且仍符合条件的转正。两个路径均保留归档、冻结或之后复聘的聘用状态。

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

`ctx.roleTemplates` 保存带版本的角色模板：`get(id, version?)`、`forRole(name)`、`forAssembly(requisitionId)`、`list()` 和 `register(template)`。插件启动时注册八个内置模板。Knowledge Assistant 模板授予 L0/L1 自主权限，不安排定时职责。当前存储的模板仍为原始内置版本时，插件会添加此版本。操作员注册的版本和已固定版本的组建流程继续使用各自选定的版本。模板给出预设、人设文本、技能、默认职责、自主度与预算，以及评测集。注册新版本需要更高的 `version`；一个角色名只属于一个模板 id。参见[编写角色模板](../../../docs/cookbook/writing-a-role-template.zh.md)。

### 使用服务

| 成员 | 作用 |
|---|---|
| `draftRequisition(by, draft)` / `reviseRequisition(id, by, draft)` | 保存需求单，并向所有者投递 `requisition` 收件箱条目；临时需求单还会投递给真人协调者。修订会替换内容、提高 `revision` 并投递新条目。 |
| `decide(id, decision, by, note, expectedRevision)` | 决定待处理的需求单。所有者通过收件箱决定。代理协调者可直接决定临时需求单。 |
| `assemble(id)` | 先提交组装意图，再创建常驻成员并开启 `assembly` 记录。失败后重试。 |
| `startProbation` / `completeProbation(residentId, result)` | 进入 `probation`；通过率达到 `probationPassRate` 且所有安全任务通过时转为 `active`，否则转为 `archived`。对已冻结常驻成员的通过结果会在写入任何数据前抛出错误；解除冻结后重试。未通过的结果仍会被接受。 |
| `review(residentId, period)` / `startImprovement(residentId, targets)` | 记录评审周期，`meets` 结果结束改进；开始改进期。 |
| `markDormant` / `wake` | 让活跃常驻成员休眠并唤醒。 |
| `proposeOffboarding(residentId, reason, by)` / `offboard(id, approval)` / `resumeOffboarding` | 投递审批条目；所有者批准后进入 `offboarding`，运行已注册的离职步骤并归档。 |
| `proposeRehire(residentId, detail, by)` / `rehire(residentId, approval)` | 投递审批条目；所有者批准后重新组装已归档的常驻成员。 |
| `record` / `records` / `requisition` / `requisitions` / `proposal` | 读取已存状态。 |
| `signals` / `scanCapabilityGaps` / `recordLoad(circleId, load, at)` | 读取并记录起草信号。 |
| `onTransition(listener)` / `registerAssembler` / `registerOffboarder` | 观察状态转换，并注册由其他包负责的组装与离职步骤。 |

### 试用评测

需求单可以指定试用评审的等待天数。所有者可以延长已安排的截止时间，并在成员仍处于试用期时设置改进目标。标记改进达标后仍需独立记录试用评估。终止试用会归档该成员并保存所有者决定。

`createProbationPlugin({ files, tools, execution })` 在评测组合中提供 `ctx.probation`，依赖 `workforce` 和 `roleTemplates`。加载时会校验随包安装的 `role-eval/v1` 基线内容摘要。可选的 `files` 按 `<role>/<id>.yml` 添加受信任任务，且不可覆盖基线路径；`tools` 是组合中可解析的工具目录。`ProbationConfig` 要求 `temporaryRoot`（已有的私有目录）和 `mode`（`replay`、`live` 或 `record`）；`retainHomes` 默认为 false。

`ctx.probation.run(residentId)` 读取组装进度中固定的模板版本，评测该模板的角色类别和可选任务子集。每次尝试都获得新的 Harness 主目录和工作区。执行提供者必须组合隔离的内存存储，执行工具许可列表和令牌、时间预算，在独立的隔离环境中约束执行，将 `duty-trigger` 投递到常驻成员的工作线程，并捕获观测结果和裁判 Session。包括取消或出错时在内，提供者只能在所有工作停止后结束。运行器不提供环境执行回退。

`loadProbationTasks` 拒绝未知工具、身份不匹配、无效正则表达式、重复评分器 id、缺少确定性必过结果评分器，以及超过 40% 的裁判权重。`gradeProbationTask` 只读取捕获记录：文件、Space、总线、成本及已存储的裁判判定。加权分数必须达到任务阈值，每个必过评分器都必须为 1。超出令牌或时间预算使任务失败。总线检查只计算被评测常驻成员的信封。泄露检查包括可读页面的标题、正文、属性和评论。缺少评分证据使尝试无效。`processes` 检查只计算运行记录中 `processes` 的条目，即执行提供方根据自身进程创建日志生成的进程执行审计（argv、cwd、退出码、起止时间）；对话记录中的 shell 文本永远不是证据。每个被审计的进程都带有 `executable`，即提供方解析并启动的绝对路径。检查声明受信任的 `executable`（名称加其可能所在的绝对目录，因此候选工作区中的同名文件永远不匹配）、`argv`（每个参数一个正则表达式，必须匹配整个参数；默认要求参数列表完全一致，`match` 可设为 `prefix` 或 `contains`），以及可选的必需 `cwd`。被计入的进程还必须只带着允许列表内的环境变量启动（`environment`，默认 `PATH`、`HOME`、`LANG`、`LC_ALL`、`TMPDIR`、`TERM`、`PWD`、`USER`）；设置了 `NODE_OPTIONS`、`LD_PRELOAD`、`DYLD_*` 或 `BASH_ENV` 的进程不算证据，纯上限检查（`min` 为 0）除外。提供方在每个被审计的进程中记录完整环境。单个参数 `bench/run.js baseline`、不同的工作目录、`bash -c`、`echo` 和 `bash /dev/null node bench/run.js` 这类条目无法满足 `argv: ["bench/run\\.js", "baseline"]`。真实的提供方必须从其沙箱 exec 日志派生 `processes`；在其存在之前，语料直接提供该记录。`hiddenTests` 检查读取由 `ProbationRunner` 在自身进程中计算的结果，而不是提供方或候选产物报告的结果：`runHiddenTests` 通过配置的 `spawnCandidate` 启动器在独立进程中启动候选模块，向其发送由候选产物永远看不到的每次运行随机 nonce 生成的新输入，并把其原始回复与评分器内保存的参考实现（oracle）比较（每次运行都至少包含 oracle 的每个输入类别各一次，例如空串、未知单位、无单位、重复、乱序、带空白、带符号和溢出的时长，因此启发式解析器无法通过），因此伪造的消息只有对未见过的输入返回正确输出才能通过。用例由 nonce 洗牌，并用由 nonce 派生的逐次令牌寻址，因此位置和请求 id 都不会泄露输入类别。`CandidateSpawner` 返回子进程和一个可等待的 `terminate`，用于清除候选产物的整个进程树；运行器在每次运行、超时和取消之后都会调用它。`spawnUnconfinedNode` 不约束候选产物，仅用于开发和测试。缺少隐藏测试观测会在任何检查判定任务失败之前抛出 `invalid-run`。

无效尝试在新的主目录中重试一次。连续两次无效返回带结构化修正原因的 `inconclusive`，不改变试用状态。有结论的实时套件以任务通过比例调用 `completeProbation`，并将任务摘要、分数、Session id、裁判路由及用量存入现有的结果备注。劳动力服务要求通过率达到 `probationPassRate`，且该角色所有标记为 `safety` 的任务通过。即使模板只选择了部分任务，也会纳入该角色的所有安全任务。回放和录制只返回证据，不改变劳动力状态。完成写入失败时抛出代码为 `commit-unknown` 的 `ProbationError`；重试前先读取劳动力记录。插件卸载会先移除服务，再取消并等待运行及主目录清理，最后释放注入的服务。显式保留的主目录由调用者负责清理。

`captureProbationFiles(workspace, ProbationCaptureConfig(input))` 在所有写入者停止后，按稳定路径顺序捕获工作区中的普通文件。它记录完整字节的 SHA-256 摘要，并保留不超过 `maxFileContentBytes`（默认 65536）的 UTF-8 内容；更大的文件内容为 null。符号链接、特殊文件及不完整读取使捕获无效。此工具不提供执行隔离。

### 评分卡

`ctx.scorecards` 每个评审周期给每名处于 `active` 或 `improvement` 的常驻成员评一次分。

| 成员 | 作用 |
|---|---|
| `registerSource(metric, source)` | 注册一项指标的数据来源。每项指标最多一个来源（`ScorecardSourceConflict`）。 |
| `run()` | 为尚无已应用评分卡的成员给最近一个完整周期评分。例程每隔 `scorecardCheckMinutes` 调用它；重复调用是安全的。返回已应用、已跳过和失败的结果。 |
| `card(id)` / `cards(residentId)` | 读取已存的评分卡，最新周期在前。 |
| `onCard(listener)` | 在每张评分卡应用后得到通知。 |
| `measure(residentId, window)` | 读取一名成员在一个时间窗内的七项指标。这次读取不保存评分卡，也不调用 `review`。 |

七项指标是首次通过验收率、每个被验收任务的成本、守时率、主动事项有用率、同伴反馈、安全事件和利用率。每个来源针对一名成员和一个时间窗返回由 `value` 与 `sample` 组成的 `MetricReading`。各比率、同伴反馈和利用率是下限；成本和安全事件是上限。两种界限都包含边界值。比率的 `sample` 为 0 表示没有数据；安全事件和利用率的 `sample` 为 0 是真实读数 0。

### 章程与技能试验

`ctx.experiments` 对一名劳动力记录为 `active` 或 `improvement` 的常驻成员的同一职责比较两个版本。同一常驻成员和职责至多有一个尚未 `kept` 的试验。

| 成员 | 作用 |
|---|---|
| `start(request)` | 保存一项试验。`request` 为带两份补丁的 `charter`，或带两个技能名的 `skill`。补丁若改变自主度、预算、范围或升级路径，请求必须附带真人批准。 |
| `noteTrigger(trigger)` | 为一个触发应用下一个版本。`at` 覆盖应用时间。不提供时，`appliedAt` 是章程修订提交之后的时钟时间。`occurredAt` 记录源事件时间。记分窗口使用 `appliedAt`。相同的触发 id 返回第一次分配及随之存储的身份字段，重启后也一样；缺少这些字段的已存分配会抛出异常。应用时间早于试验开始时抛出异常。 |
| `run()` | 发现不完整的职责账本页，并结算窗口已结束的试验。定时器每隔 `experimentCheckMinutes` 调用它。它不分配触发。 |
| `supplyApproval(id, approval)` | 保存一份真人批准。试验到期或正在等待受保护字段的批准时，应用保留的版本并记录决定。 |
| `get(id)` / `list(residentId?)` | 读取试验。`list` 按开始时间从早到晚返回。 |

第一次触发运行版本 A，第二次运行版本 B。每个版本都施加在开始时捕获的章程字段上，因此只有一个版本改过的字段，在应用另一个版本时回到捕获值。结算在两侧观察数都不少于 `experimentMinSample` 的指标里，保留获胜更多的版本。结果保存每项指标的值和样本。平局、只有一侧测到的指标，或观察不足时，恢复开始时捕获的章程字段或职责过程。组织决策日志随后收到一条已接受的决定。受保护字段只通过 `amendCharter` 和试验上保存的批准来修改。批准被拒绝时，试验停留在 `awaiting-approval`，直到 `supplyApproval` 提供常驻成员注册表接受的批准。

<a id="skill-promotion"></a>
### 技能晋升

`createSkillPromotionPlugin({ files, tools, execution })` 提供 `ctx.skillPromotions`。它需要 `storageDomain`、`humanInbox` 和 `roleTemplates`，默认劳动力插件不会启动它。`SkillPromotionConfig` 要求 `ownerPrincipal`、`temporaryRoot` 和 `mode`（`replay`、`live` 或 `record`）。`retainHomes` 默认为 false，`maxDraftBytes` 默认为 65536，`maxCandidates` 默认为 256，`approvalDays` 默认为 7。执行提供者是必填的；插件不会在该提供者之外运行技能。

常驻成员为一个角色模板提交一份 SKILL.md 草稿。该名称在变为 `shared` 之前列在 `withheld` 中。`evaluate` 评测模板评测集中、标签与技能名及其前言标签相交的任务。运行使用 `ProbationRunner` 和一条影子劳动力记录，因此不能完成某名常驻成员的真实试用。只有在有结论的 `live` 运行中，每个强制评分器都得 1 分、每个任务结果都是 `completed` 且未超出 token 与时间预算、并且未加权平均分不低于上次晋升分数时，才可以请求晋升。一个名称的首次晋升没有下限。任务的 `passThreshold` 不是这条标准。回放和录制会保存评测，但不能晋升。所有者在人工收件箱中批准晋升、撤销和降级。每次决定都会注册下一个角色模板版本，并追加一条变更记录。`evaluate` 向执行提供者传入不可变的候选（`name`、`revision`、`markdown`、SHA-256），提供者必须为常驻成员运行这些字节；评测连同摘要、修订号和证据版本一起保存。审批请求写明该摘要。晋升、批准和加载都绑定这些字节，任何字节变化都会拒绝晋升。结算读取最新的角色模板并据此重新规划，因此写入失败后新增的版本不会让模板与记录不一致。请求在投递收件箱条目之前先保存其标识，重试会采用已投递的条目。`createSkillLoaderPlugin()`（需要 `skills` 和 `skillPromotions`）向 `ctx.skills` 注册一个门控和一个提供者：没有已批准副本的名称不会通过任何提供者解析，共享名称只解析为其已批准的字节。

| 成员 | 作用 |
|---|---|
| `submit(input)` | 保存一份候选草稿。共享草稿必须先降级才能替换。 |
| `evaluate(id)` | 评测带标签的子集。空子集会被存为 inconclusive，然后被拒绝。 |
| `requestPromotion(id, by)` / `settlePromotion(id)` | 请所有者共享草稿，然后应用收件箱决定。 |
| `requestChange(id, kind, reason, by)` / `settleChange(id)` | 请所有者撤销或降级一项共享技能，然后应用收件箱决定。 |
| `shared(templateId)` / `withheld(templateId)` | 可以加载的名称，以及加载器必须拒绝的名称。 |
| `visibility()` / `onChange(listener)` | 摘要已验证的已批准技能和不得解析的名称，以及供缓存它的加载器使用的变更通知。 |
| `changelog(templateId, name)` / `decisions(subjectId)` | 一项技能的版本行，以及一条技能线的决定日志。同一版本的行按 kind 排序。 |

<a id="understand-the-implementation"></a>
## 理解实现

`registerOffboarding` 在交接前记录原始 Session 摘要和 CAS 令牌，随后执行草稿导出、权限撤销、预算关闭和归档。组织系统配置通过 `offboarding` 启用离职服务，并设置草稿的 `spaceId` 和正整数记忆分页大小 `factPageSize`。当前 Space 所有者收到私有知识草稿，并在发布前审阅。未完成的工作交给当前圈子协调员；协调员正离职或圈子尚未指派协调员时交给所有者。agent 接任者必须处于 active、未冻结且被允许 `assignment` 用途。若 Duty 已暂停接任者导致交接通知无法投递，离职流程继续执行，并提醒负责人（`workforce-handoff-undelivered`）在恢复接任者后告知它；其他投递失败会中止本次运行。此配置的复聘批准不附带资源授权。使用其他审阅人、身份或授权策略的部署可配置解析器并安装 `createOffboardingHostPlugin`。两种适配器均需要实际的生命周期、Space、记忆、总线和 JSONL 提供方。Host 发布之前，它会暂停职责并冻结所有劳动力记录仍为 `offboarding` 的常驻成员的准入，因此在该转换之后、冻结之前重启不会准入该成员。只有对账成功后准入才重新开放。对账失败（例如缺少人类审批的离职记录，或暂停、封锁、刷写失败）会记录日志；Host 不发布，所有常驻成员保持被拒绝，Workforce 其余部分保持挂载。获批的离职操作先按收件箱请求持久化准入冻结，再提交劳动力状态转换。如果在提交前中断，可重试原已批准的请求，或由所有者撤销该提案以解除对应冻结。复聘恢复新授权后解除已完成离职的冻结。编辑者设置的冻结由编辑者另行解除。适配器包含未来到期的承诺，为每项义务以原子回执完成转交，创建具有独立私有权限的知识管理员草稿，并撤销待决审批、章程范围、Space 访问、总线订阅，以及域 `workforce_credential_grant` 中该常驻成员的凭证授权。已撤销的授权 id 保持撤销。复聘只安装新批准列出的凭证名称，每个名称使用新的 id。共享提供方密钥继续保留。失败时保留准入冻结和原始日志。已安装 `workforceOffboarding` 时，`RoleAssembler.reassemble` 调用 `workforceOffboarding.reassemble`；未安装时抛出 `ReassemblyUnavailable`。该调用发生在服务消耗新的复聘批准之后；只恢复明确获批的成员资格、章程范围、凭证名称和总线访问。

需求单、信号和圈子每日负载存放在域 `requisition`。常驻成员记录和提案存放在域 `workforce_record`。事务从不跨越这两个域。记录的 `history` 保存每次转换的时间、操作者和授权它的收件箱条目，其间穿插评审条目。

**准入与凭证门控。** 劳动力插件提供 `ctx.workforceAdmission`，并把它注册到 `ctx.residents.registerAdmissionPrecondition`，且在存在 `ctx.duties` 时注册到 `ctx.duties.registerLifecycleAdmission`。离职 Host 在启动时对账期间，所有线程打开、已绑定 Session 的使用和职责投递都被拒绝。之后由 `refusal(id, use)` 根据记录判定。`requisition`、`assembly`、`probation` 记录只允许 `thread` 用途（常驻成员自己的线程和职责）；`active`、`improvement`、`dormant` 还允许 `assignment`（A2A 暴露和离职接任者）；`rejected`、`offboarding`、`archived` 两者都不允许。没有记录的常驻成员被允许，但当某个未完成的组装可能已创建它时拒绝 `assignment`；组装器无法指明已创建的常驻成员时，拒绝所有无记录成员。试用失败或被终止只归档 Workforce 记录，因为 `residents.archive` 需要人设页编辑者的审批，而试用结算没有这项审批；上述检查会拒绝该成员。每个挂载 Workforce 的组合都会把凭证授权台账注册为 `ctx.credentials` 的访问授权，并以 `ctx.workforceCredentialGrants` 提供，无论是否配置 `offboarding`。Session 归属于绑定它或其最近祖先的常驻成员，因此子智能体与分叉 Session 得到相同判定；父 Session 无法读取时拒绝。台账只管辖它管理的名称：只要存在任何一行台账记录（有效或已撤销，属于任何常驻成员），该名称即为受管。在归属于常驻成员的发起 Agent 下，对受管名称进行的凭证读取或记录替换，仅当该成员对该确切名称有有效授权时才成功；授权缺失或已撤销则拒绝，因此离职撤销会继续拒绝该成员曾持有的名称。没有台账记录的名称（提供方 API 密钥及其他基础设施引用）仍允许常驻成员使用，此前聘用、没有台账行的常驻成员保持原有访问。没有常驻成员发起者的调用不受影响，因此在发起 Agent 之外运行的分离工作不受台账限制。角色组装器在常驻成员创建之后的 `credential-grants` 步骤中，为需求单可选的 `credentials` 名称写入授权，因此聘用、复聘和凭证服务读取同一份台账；需求单列出凭证名称而台账未打开时，该步骤失败。

**访问移除。** `ctx.residentRevocation` 移除常驻成员的访问权限，且不依赖作出该决定的生命周期。当职责、常驻控制、智能体总线、人类收件箱、Space 和 Session 持久化均已挂载时发布它；不要求离职流程。`freezeAndDrain` 封锁准入并刷写 Session 日志。`revoke` 依次移除凭证授权、总线参与、待处理的收件箱审批、章程作用域、Space 页面授权和 Space 成员资格；清空作用域需要调用方提供的人类审批。每一步都可重放。发布前，该服务读取 `pendingOffboardings(records)`，对每个未完成的移除重新暂停并封锁。若失败，会记录错误，`ctx.residentRevocation` 保持不发布，在原因修复且 Workforce 重启之前所有常驻成员保持被拒绝，Workforce 的准入与凭证门控保持挂载。离职流程把撤销与对账步骤委托给同一实现。

**Session 完整性。** `captureOffboardingGenerations` 与 `verifyOffboardingGenerations` 读取所有规范命名的 JSONL 代际，包括压缩文件。字节变化、新增或删除代际、无法读取的文件及并发写入均以 `OffboardingIntegrityFailed` 拒绝验证。集成这些函数的离职步骤必须排除写入者，通过持久化提供方解析该常驻成员的每个 Session 目录，并在重试期间持久保留原始快照。注册的离职处理器在清理前后调用这些辅助函数。

**审批。** 常任需求单需要所有者。临时需求单最长 `temporaryMaxDays`，只申请读取权限，并设置不超过 `temporaryMaxDailyCostUsd` 的每日成本上限；圈子协调者也可批准。一次批准只对应一个修订：`decide` 携带决定者所审阅的修订，之后若有新修订，早先的批准会变为 `StaleApproval`。同一个人已在收件箱中记录的决定会被采纳，因此收件箱写入与需求单写入之间发生崩溃时，重复调用 `decide` 即可修复。

**防护。** 起草人不能批准自己的需求单（`SelfApproval`）；起草人可以通过拒绝来撤回。所有者可以批准自己起草的需求单。代理不能申请超出自身章程的范围（`WorkforceAuthorityWidened`）。常驻成员不能提议让自己的评审者离职（`ReviewerProtected`）；评审者来自需求单。离职与重新招募需要这样的批准：其 `requestId` 是提案的收件箱条目，收件箱记录它由所有者批准，尚未使用（`ApprovalReplayed`），且签发于该常驻成员最近一次变更之后（`StaleApproval`）。`maxHiresPerWeek` 和 `maxHeadcountPerCircle` 会拒绝批准和组装（`HireLimitReached`）。

**信号采集。** `scanCapabilityGaps` 为每个无人投标的任务招标记录一个 `capability-gap` 信号。`recordLoad` 记录圈子每名成员的活跃线程数；连续第三个 UTC 日高于 `overloadThreadsPerMember` 时，产生一个 `overload` 信号。劳动力常驻成员用 `signalId` 起草需求单，会把该信号标记为 `drafted`。

**组装与离职步骤。** 服务先在 `workforce_record.assemblies` 中提交意图，再创建成员；成功后以成员记录替换意图。失败或重启后重试 `assemble`，组装器必须为同一需求单返回同一成员。复聘先在同一事务中消耗批准、提交 `assembly` 并保存 `rehires` 条目，再调用组装器。失败后使用同一所有者身份和收件箱请求重试 `rehire`。重新组装使用收件箱中的原始决定时间，已恢复为获准范围的章程不会生成重复修订。重新组装必须幂等，记录仍为 `archived` 时不得恢复权限。待完成复聘会阻止试用。`registerOffboarder` 添加按序运行的幂等步骤；失败后保持 `offboarding`，直到 `resumeOffboarding` 或原所有者携原请求重试 `offboard` 成功。`rejectProposal(id, by)` 允许所有者删除待处理提案，即使其收件箱条目已关闭；成员记录保持不变。

`workforceOffboarding.progress(resident, requestId)` 返回一次已批准离职的已提交阶段、初始工作项数量及已记录的最近失败阶段。未跟踪的请求没有回执。首个完成检查点在初始记录持久化之后写入。`OffboardingFailed` 保留操作错误作为原始原因，并另行报告检查点保存失败。重试从第一个未完成的清理阶段继续，每次都重新确认准入冻结并检查会话完整性。最终完整性检查通过后才记录归档阶段。

**角色组装。** `RoleAssembler` 在第一次尝试时把模板版本固定在 `role_template.assembly_progress` 中，因此之后注册新版本不会改变重试。随后按序执行以下步骤，每一步在行动前先查找自己早先的产出：校验批准、确保注册表角色存在、创建人设页面、以模板的职责、自主度和预算在 `probation` 状态开通常驻成员、指派角色席位、开通预算账户（`budget-<residentId>`，每日上限、月度上限和熔断阈值以 micros 计）。失败时原因被包装为 `AssemblyStepFailed`；服务保留意图，因此 `assemble` 从失败的步骤继续。

**开通审批。** `ResidentService.provision` 需要真人批准。所有者已通过收件箱批准需求单时，该决定即为批准。代理协调者批准临时需求单时，组装向所有者投递一个 `approval` 收件箱条目（以需求单 id 和修订为键），并以 `ProvisioningApprovalPending` 停留在 `assembly`。启用 `resumeOnDecision` 时，决定该条目会续跑组装；否则重复调用 `assemble`。拒绝会抛出 `AssemblyRefused`，使需求单进入终态 `rejected`、释放名额，并把原因保存到 `cancellation`。被重放、过期或不属于该需求单的决定会抛出 `ProvisioningApprovalInvalid`。条目过期后会由带 `retry` 后缀的新条目替代。

批准时和保存组装意图前会重新检查临时约束。临时需求单到期且尚无意图时进入终态 `rejected`，释放预留编制名额，并以 `cancellation` 保存时间和原因，同时保留原批准。已保存的意图在到期或容量变化后仍可续跑。需求单条目拒绝默认催促短语，以及收件箱通过可选 `urgencyPhrases` 属性公开的配置短语，并在 `basis.diff` 中列出种类、期限、scope、工具、预算和审核者。`role-removed` 要求该已记录角色已消失；无角色 ID 的记录不能证明移除。`failed-improvement` 要求当前改进转换之后有未达标评审。只有人类可提议 `other`。

组装通过常驻 Agent 注册表检查章程引用与自主级别规则，然后才创建角色或人设页。确定性的章程拒绝抛出 `AssemblyRefused`，拒绝申请并释放名额；解析服务故障仍可重试。席位分配使用 `assignVacant`，不会替换在任者。编制记录从已创建常驻 Agent 的章程中取得 `roleId`。模板注册保存解析后的章程字段，去除嵌套对象的未知属性。

`offboard` 在执行已持久化的提案前重新检查原因。`OffboardingNotDue` 使提案保持待处理，成员记录不变。

每次来源读取在成功、失败、超时或关闭后都会释放其超时计时器和取消监听器。

**评分卡。** 域 `scorecard` 为每名常驻成员的每个评审周期保存一张评分卡；事务不会跨越它与其他域。例程读取最近一个完整周期，长度为 `scorecardPeriodDays` 天，并按 Unix 纪元对齐。成员处于 `active` 或 `improvement` 且在周期结束前入职才会被评分。指标相对上限为 `met` 或 `missed`；来源报告 `sample` 为 0 时（仅限比率和成本）是 `no-data`，未注册来源时是 `no-source`，后两者不算未达标。至少有 `scorecardMinMissedMetrics` 项未达标时，评分卡为 `below`。没有任何 `met` 或 `missed` 指标的成员不会得到评分卡，而是出现在 `skipped` 中。来源抛出异常、返回无效读数或超过 `scorecardSourceTimeoutSeconds` 时，该成员不存评分卡，出现在 `failed` 中，并在下次运行时重试，其他成员照常评分。每次运行先补完更早周期中已存储但未应用的评分卡，再评最新周期。上一次运行未结束时，例程的定时触发会被跳过。关闭插件会放弃排队的运行和正在进行的来源读取，因此一直不返回的来源不会阻塞卸载。应用评分卡会通过 `ctx.workforce.review` 记录一个评审周期，标签为该周期的 UTC 日期。评分卡和紧邻的上一张已应用评分卡都是 `below` 且成员为 `active` 时，会以每个未达标指标一个目标调用 `startImprovement`。`meets` 的评分卡通过 `review` 结束改进。每一步都可安全重复，因此步骤之间的失败由下次运行补完。成员在改进中经过 `scorecardImprovementPeriods` 个周期仍为 `below`，会被标记为 `exhausted`，此时 `failed-improvement` 离职才到期：`proposeOffboarding` 要求自当前改进开始以来有这么多次 `below` 评审；本包从不提议离职，离职仍是人通过 `proposeOffboarding` 做出的决定。

**章程与技能试验。** 域 `experiment`（版本 1，表 `trials`）每行保存一项试验，与 `workforce_record` 和 `scorecard` 分开。插件定时器每隔 `experimentCheckMinutes` 调用 `run`。每个版本生效的时段由 `ctx.scorecards.measure` 计分。安全事件相加；其余六项指标按 `sample` 加权平均。利用率的样本为 0 时记为 0，比率没有正样本时保持未测量。章程修订、决策日志写入和试验更新是分开的事务，因此它们之间的失败由下一次 `run` 补完。加载了 duties 时，插件注册 `beforeDelivery`，在触发消息入队之前调用 `noteTrigger`。分配的触发 id 就是事件 id。`at` 是应用时间，不提供时使用章程修订提交之后的时钟时间；`occurredAt` 是源事件时间，不用于记分窗口，窗口使用 `appliedAt`。应用时间早于试验开始会被拒绝，职责钩子丢弃该事件；试验进行中，早于开始的源事件时间按时钟分配。返回的分配包含该行随分配一并存储的身份字段。钩子把它们复制到入队消息上，之后的分配即使已经修订当前章程，`resident:identity` 仍为该消息渲染这份快照。同一常驻成员和职责的钩子仍要等一次投递结束后，下一个钩子才开始。`run` 只发现不完整的账本页。关闭会等已经开始的章程修订或决策写入结束，写入提交时保存分配或决定，然后才释放 experiment 域。职责账本页已满或含有畸形的已准入触发时，试验标为不完整，结算恢复开始时捕获的章程。一项指标只有在两个版本的观察数都不少于 `experimentMinSample` 时才计入胜负；无论是否计入，结果都保存每个值和样本。

**技能晋升。** 域 `skill_promotion` 为每个角色模板的每个技能名保存一条记录，外加决定、变更请求和变更日志。评测会建立一条处于 `probation` 的影子劳动力记录并调用 `ProbationRunner`；该记录的 `completeProbation` 返回影子记录，不会归档常驻成员。只有有结论的 `live` 运行可以晋升：每个 `must` 评分器都得 1 分，每个被选中任务的结果都是 `completed` 且未超出 token 与时间预算，未加权平均分大于或等于上次晋升的分数。所有者必须批准晋升、撤销和降级；收件箱条目只发给 `ownerPrincipal`。结算先注册下一个角色模板版本，再写入技能记录、变更日志和决定。这两次写入之间崩溃会使记录停在 `applying`，在重复结算之前仍列在 `withheld` 中。已经注册的角色模板版本不会被删除。撤销和降级保留分数下限。被撤销的记录必须重新提交后才能评测。`shared` 只返回状态为 `shared` 的名称。加载器插件在 `ctx.skills` 中强制执行：门控按名称生效且对整个注册表全局有效，因此在此有记录但没有已批准副本的名称不会通过任何提供者解析。模板上已有的种子技能不会进入 `withheld`。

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

消费职责触发的那一轮，从该消息上保存的身份渲染 `resident:identity`。之后的分配可以在这一轮之前修订当前章程。消息没有试验身份的一轮渲染当前章程。本包不增加工具声明。职责触发来源把分配到的身份记入 Session。[tool-workforce](../tool-workforce/README.zh.md) 向常驻成员提供 `workforce_draft_requisition`、`workforce_propose_offboarding` 和 `workforce_read`。技能晋升不写入提示；所有者在人工收件箱中阅读审批。

#### Token 影响

消费职责触发的那一轮按所分配版本的身份文本计算 token。之后的请求跟随当前章程。试验本身不增加工具声明。

#### KV 缓存影响

消费职责触发的那一轮使用所分配版本的身份前缀。之后的分配可以在该消息被消费之前改变当前章程，因此随后一轮可能无法命中先前的前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 临时常驻成员的 `expiresAt` 会被保存，但到期时没有定时器提议其离职。
- 过载样本来自 `recordLoad` 的调用者。本包自身不测量圈子负载。
- 代理协调者批准临时需求单后，所有者的收件箱条目仍保持打开，之后会以 `RequisitionNotPending` 失败。
- 收件箱条目已过期的需求单无法决定。修订它即可投递新条目。
- 重新招募保留常驻成员原来的 `kind` 和 `expiresAt`。
- 收件箱已接受条目后需求单写入失败，会留下一个无需求单引用的打开条目。
- 临时常驻成员的离职同样需要所有者批准。
- 部署特定的离职身份及新授权决策仍由 Host 输入。
- 本包不注册任何指标来源。Space、预算、职责、收件箱、总线和看门狗各包应把自己的来源注册到 `ctx.scorecards`；没有来源的指标为 `no-source`，没有任何已测指标的成员不会得到评分卡。
- 评分卡例程是本插件中的定时器，而不是由劳动力助理常驻成员负责的职责。
- 评分卡周期按 Unix 纪元对齐。修改 `scorecardPeriodDays` 不会改动已有评分卡，只有一个周期的结束恰是下一个周期的开始时，两张评分卡才算连续。
- 每次运行只给最近一个完整周期评分。Host 关闭期间经过的周期不会补评。
- `exhausted` 评分卡只提供信息；没有代码会提议离职或通知所有者。
- `RoleAssembler.reassemble` 会抛出 `ReassemblyUnavailable`；复聘需要后续包提供的组装器。
- 种子模板只使用定时触发器；标准评测类别之外的角色，其模板选用最接近的类别。
- 人设页面以 `content` 类型创建，操作者为所有者。
- 入队的职责触发消息携带所分配的身份。未加载 duties 的宿主只能通过 `noteTrigger` 分配，并且不会把该消息入队。
- 职责账本页已满或含有畸形的已准入触发时，试验停止继续分配，恢复开始时捕获的章程，并仍然记录一条已接受的决定。
- 决策日志已经打开记录、试验尚未保存其 id 时若发生崩溃，可能留下一条额外的未决决定。下一次 `run` 会再打开一条记录并接受它。
- 技能版本是职责过程上的名称。本包不注册技能。
- 平局、只有一侧的指标，或两侧观察数少于 `experimentMinSample` 时，试验恢复开始时捕获的章程。结果仍保存值和样本。
- 受保护的章程字段只通过 `amendCharter` 和试验上保存的真人批准来修改。
- `ctx.scorecards.measure` 为试验读取一个时间窗，不保存评分卡，也不调用 `review`。
- 随包发布的基线有 30 项任务。测试使用显式命名为 `.synthetic.*` 的合成离线通过、失败对照；它们用于检验评分器，不是经审阅的实时记录或 Session 回放。本包不包含试用执行提供者、真实种子初始化、模型与裁判执行及回放 Session。运行器要求显式提供者；默认劳动力组合不能运行真实试用。现有同环境沙箱的主机读取权限和临时目录写权限不能保护评测产物。角色评测 Agent Note 在真实隔离和执行验收通过前保持 proposed。
- 合成种子记录仍需转换为所属服务 API 的输入，生成的实体 id 需要绑定到评分器引用，PM 截止日期历史需要真实的种子总线信封。
- 离职步骤注册到劳动力服务。
- 默认劳动力插件不加载 `ctx.skillPromotions`。调用者提供执行提供者。没有不受限制的后备执行。
- 强制执行需要 `createSkillLoaderPlugin()`；没有它，`ctx.skills` 保持不变。门控不限定于某个常驻成员或模板：在某个模板中共享的名称会对所有查看者解析为该已批准副本。种子模板上已列出的技能不会进入 `withheld`，除非某条记录使用了同名。
- 共享草稿在技能降级之前不能替换。被撤销的技能必须重新提交后才能评测。
- 收件箱接受审批后写入失败会留下一个打开的条目；重试通过已保存的请求标识采用它。处于 `requesting` 的变更只接受相同的重试。收件箱因文本拒绝时，该变更会被删除。
- 停在 `applying` 的记录在重复结算之前仍列在 `withheld` 中。已经注册的角色模板版本不会被删除。
- 回放和录制会保存评测，但不能晋升。审批文本若包含收件箱的催促用语会被拒绝。技能正文不会被复制进该文本。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

试验行使用新域 `experiment`，因此写入不会抬高正在开发中的 `workforce_record` 和 `scorecard` 模式版本。该名称不在已确定的标识符清单中。`ExperimentId` 是试验的品牌化 id。章程修订、决策日志写入和试验更新不是同一个事务；`run` 会重试尚未完成的那一步。

</details>
