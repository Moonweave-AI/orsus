---
description: "面向组合持久 agent（智能体）身份的维护者，说明常驻 agent 注册表：创建、读取、按比较并交换修订来修改章程，以及归档常驻 agent。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-resident

[English](README.md) | 中文

## 概述

让 agent 拥有超出会话寿命的持久身份：`ctx.residents` 创建常驻 agent，把它的章程存为带编号的修订，并且只通过对修订号的比较并交换来修改章程，因此两个写入方不会互相覆盖。保存章程时会检查预设、技能、范围与升级对象是否存在、自主级别是否在上限之内，并且修改自主、预算、范围或升级字段需要人类编辑者的审批。当多个包需要同一个常驻 agent 注册表时使用它。`openThread` 为每个常驻 agent 的每个主题键提供一个 Agent，重启后恢复，空闲时关闭。已存数据指向缺失记录时加载会失败。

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

获准的章程可指定模型路由、系统提示词、技能、MCP 服务及常驻预设中的插件。普通会话在创建智能体时应用章程配置。

`capabilities.pluginPermissions` 为每个所选插件 id 保存 `read`、`ask` 或 `write`：id 是 `plugins` 中的模块名，或对应 `mcpServers` 中名称的 `mcp:<server>`。没有条目的所选 id 为 `read`；`resolvePluginPermissions` 返回完整映射。指向未选 id 的键或其他级别以 `ResidentInputInvalid` 拒绝，含有它们的已存数据会让加载失败。修改该映射即修改受保护字段 `capabilities`。保存映射后，映射中没有的插件的工具对智能体隐藏，被调用时会拒绝，但每个智能体在组织中工作所必需的插件除外；`read` 还会隐藏会写入的工具。`mcpServers` 列出某个 MCP 服务器时才显示该服务器的工具；只要列出至少一个服务器，就会显示列出和读取 MCP 资源的工具。

章程的可选 `environment` 分区（`mode` 为 `own`、`project`、`host` 或 `ephemeral`，另有含提供方、镜像、资源、出站与空闲限制的请求）选择常驻 agent 的环境。普通线程在打开 Agent 时发出 `resident/charter-attach` 事件（`@mode serial`；监听器收到 Agent、章程与驻留者读取器、`claim()` 与 `onDispose()`）。`orsus-experimental-environment` 的 `environment-binding` 行监听该事件，绑定该分区并记录 `environment/bound`；修改该分区会在下一个回合边界重新绑定。章程含 `environment` 分区而没有监听器调用 `claim()` 时，线程启动失败。分区类型（`CharterEnvironment`）归 resident 所有，resident 不依赖环境包。该字段受保护，变更需要审批。没有该分区的章程不使用 `environment-binding` 的默认绑定。可选的 `heartbeat` 分区（`CharterHeartbeat`：间隔、抖动、时区、活跃与静默时段、检查清单和闲置预算份额）配置 `orsus-experimental-heartbeat` 的 tick；resident 只校验并存储它，运行时从不读取，变更需要审批。

`capabilities.skills` 是该常驻 agent 可加载的技能列表，空列表不放行任何技能。唯一例外是 `pluginPermissions` 列出 `@moonweaveai/orsus-tool-skill` 的章程：此时空列表放行该 Agent 可见的全部技能。

章程的 `role` 是可选的。`resident:identity` 渲染首个对该常驻 agent 作答的 `registerRoleTitles` 来源所返回的角色名，否则渲染章程的 `role`：一个角色为 `Role: "<title>"`，零个或多个为 `Roles: [...]`。

### 何时使用

当常驻 agent、它们的章程与生命周期状态必须在重启后保留，并被多个包共享时使用。若只需要单次激活内的短期队友，请改用 Agent Team；团队成员不是常驻 agent。

<a id="minimal-configuration"></a>
### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-resident'
  config:
    maxResidents: 24
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxResidents` | `24` | 未归档常驻 agent 的数量上限；再创建一个会以 `ResidentLimitReached` 失败。已归档的不计入。 |
| `threadIdleCloseMinutes` | `120` | 工作线程关闭前可空闲的分钟数。 |
| `memoryRecallBudgetMs` | `15000` | 工作线程的一次模型请求等待记忆查询的最长时间（毫秒）。超时后，该回合余下部分不带记忆继续。 |
| `requireBudgetAdmission` | `false` | 在没有已加载插件注册 `budget` 准入前置条件时拒绝常驻 agent。 |
| `requireWorkforceAdmission` | `false` | 对 `workforce` 准入前置条件同样如此。 |

两个数值字段都必须是不小于 1 的整数。使用其他值的插件行在加载时失败。当必需的所有者缺席（尚未加载、加载失败、已卸载或正在重载）时，线程打开、已绑定 Session 的使用、归属于常驻 agent 的模型请求，以及在常驻 agent 发起的 Agent 下进行的凭证访问，都会以 `ResidentAdmissionDenied` 或凭证拒绝被挡下。这些检查随常驻插件本身一起停止，也无法覆盖既没有发起 Agent、也没有标记 Session 的凭证或模型调用。生成的[配置目录](../../../docs/config-catalog.zh.md#moonweaveaiorsus-experimental-resident)是所有受支持字段的完整真源。

使用记忆管线时，已登记的 resident 工作线程在会话日志持久化后，将符合条件的原始文本发布到该 resident 的私有 agent 作用域。成功的纯文本工具结果保留实际工具归属。关闭可选 `episodeExtraction` 模型时，作用域内的记忆后台任务处理这些来源。启用 `episodeExtraction` 时，原始来源在独立片段模型运行之前即可读取，该模型负责其区间的派生记录。通过外部绑定关联 resident 的工作会话由 [Tool-memory](../tool-memory/README.zh.md)负责保存和提示词召回。

省略 `episodeExtraction` 时关闭提取。启用后需要模型路由和支持安全重放提取的记忆提供方。符合条件的工作区间由禁止工具执行的每日维护 Session 处理。使用记忆管线时，限长摘录保留常驻代理自身工作 Session 中完整、直接且已验证的人工文本，以及同一轮次中已完成的可见回复。回复所在轮次不得使用工具或未验证输入。摘录排除分叉继承的事件、转述输入、附件、工具数据、推理和可识别格式的凭证。每项事实都必须引用已准入的事件序号。不支持来源证据的提供方沿用原有摘录协议。

工作器只提交格式有效且引用均指向已准入事件的回复。重启后可验证并使用已记录的维护回复，无需再次请求模型。每个作业保留摘录限额和协议。未完整持久化的实时来源等待刷新。作业完成后释放 Agent，并保留当天的维护 Session。片段信任根据来源范围结束前的 Session 污染状态计算。

`requireReadIsolation`（默认 `false`；随附的组织配置设为 `true`；需要 `requireToolPolicy`）在没有沙箱策略执行读取隔离时拒绝所有常驻代理的工具调用。

提供方可以通过 `residentToolPolicy.admit({ sessionId, residentId, plugin, tools, open })` 为单个会话准入特定工具，`tools` 中的每一项将一个定义与其声明的 `read` 或 `write` 效果配对。准入只匹配该常驻代理该会话中完全相同的已注册定义对象，并随其释放函数或策略停用而移除。它只免除插件权限和定义认证要求：准入冻结、读取隔离、缺少策略委托以及 `open()` 返回 false 仍然拒绝，委托的自治规则按声明的效果评估。`admitted(agent, definition)` 供该委托识别这类调用。`recheck(agent, definition)` 返回拒绝原因，供紧邻提交前使用；`permits(residentId, effect)` 报告常设限制；委托未提供限制时两者都按拒绝处理。

当 `ctx.sandboxPolicy` 已挂载时，本包限制常驻会话及其后代会话，以及任何无法读取常驻祖先链的会话。它们无法读取 Harness 主目录（`ORSUS_HOME` 和默认主目录）或 `ctx.credentials.secretPaths()` 指定的文件；主目录下的 `orsus-runtimes`、`skills` 和 `AGENTS.md` 仍可读取，严格位于主目录内部的工作区也可读取。凭据提供方所改写文件的 `<file>.*` 同级文件同样被拒绝。文件工具在所有平台上执行该限制。Shell 命令仅在 Seatbelt 或 bubblewrap 下运行；在 Windows、仅有 Landlock 的 Linux、SSH、自定义运行器或无约束执行器以及 `danger-full-access` 下会被拒绝，审批无法覆盖该拒绝。

该限制不覆盖这些路径之外的文件（例如 `~/.ssh`、浏览器配置目录或桌面应用数据）、配置在主目录之外的存储根目录、可通过套接字或网络访问的同一用户服务（容器守护进程、终端复用器、到本机的 SSH）、授予常驻代理且运行在 Host 进程环境中的 MCP 服务器，以及子进程清理规则无法识别名称的环境变量。网络访问不受限制，且不依赖自主级别分类器对联网命令的识别。

宿主可对已获授权的对话调用 `collectSessionEvidence`，获取经过验证的用户消息和符合条件的完整回复，排除工具结果。`admitsEvidenceText` 会过滤空白文本和已知格式的凭据。

### 知识问答

`knowledgeAssistantCharter` 创建 `knowledge-assistant` 角色，只提供只读范围和 L0/L1 自主级别，沿用普通创建与人类审批流程。问答线程、命令面板模式、按提问者授权的检索，以及保存为页面或创建任务，由 `@moonweaveai/orsus-experimental-client-ui-knowledge` 提供。

本包不回答问题，不搜索 Session，不召回记忆，也不创建页面。

### 使用服务

`ctx.residentControls` 对确切的 `{ sessionId, residentId }` 绑定持久保存冻结限制。`freezeThread` 先保存限制，再以 `keepInbox: true` 取消正在运行的轮次；冻结线程拒绝打开、恢复和执行工具。`releaseThread(sessionId, approval)` 要求通过验证的当前人格页面人类编辑者批准。验证失败时保留冻结。`frozenThreads` 和 `isFrozen` 读取限制；`escalationRecipients` 和 `authorizedHumans` 解析当前获授权的人类收件人。 仅在冻结记录仍存在时，待处理输入才会在 maintenance 和 dispose 后保留。

`ctx.residents` 是本包导出的 `ResidentService` 类型。 本包还为记忆工具提供 `ctx.residentMemory`。它通过持久化的线程绑定查询指定的 Session ID，并为每个常驻 agent 与事实组合记录一条待处理的遗忘请求。请求需要支持精确查询的记忆 provider，且该事实必须归调用者所有并在当前时刻成立。后续审批在撤回事实前必须重新核验归属与有效期。

| 调用 | 结果 |
|---|---|
| `provision({ name, charter }, approval)` | 校验章程与 `approval`，以章程修订 1 创建 `active` 状态的常驻 agent，并在其上记录 `approval`。调用者可提供未使用的 `id`，以及一个 `fence`：从保存常驻成员的事务起拒绝准入，直到其持有者解除。 |
| `rename(id, name, expectedRevision, approval?, patch?)` | 仅当 `expectedRevision` 是当前修订时改名，并追加修订 `expectedRevision + 1`：除 `patch` 的字段（按章程修订的规则审核）外，它重复当前章程，并记录所提供的审批。报告 `charter-amended`；基于旧修订的提案随之过期。 |
| `get(id)` / `list()` | 读取常驻 agent 及其当前章程；`list` 包含已归档的，按创建时间再按 id 排序。 |
| `validateCharter(draft)` | 在分配角色或人设页之前检查引用与自主级别规则，不写入数据或授予审批。`provision` 会再次检查，包括审批。 |
| `amendCharter(id, patch, expectedRevision, approval?)` | 校验结果后替换补丁中的章程字段。仅当 `expectedRevision` 是当前修订时才成功，成功后追加修订 `expectedRevision + 1`。 |
| `activateProbation(id, settledAt)` | 将已持久化的编制试用通过结果应用于仍存为 `probation` 的常驻 agent。归档、冻结或之后复聘的成员不能使用这项结果；被冻结或离职冻结的常驻 agent 即使存为 `active` 也返回 `ineligible`。其他 `active` 的常驻 agent 返回 `already-active`。 |
| `archive(id, approval)` | 校验 `approval`，把常驻 agent 标记为 `archived`，并把 `approval` 连同 `archivedAt` 记为 `archivedBy`；其章程与各修订仍可读取。 |
| `reactivate(id, { approvedBy, reason })` | 以最新已应用章程将归档身份恢复为 `active`，保留记忆及 Session 关联。相同审批和理由可安全重试；外部授权需要新审批。失败抛出 `ResidentReactivationFailed`，保留归档状态。 |
| `registerCharterResolver(resolver)` | 加入某个提供方对章程所指对象以及谁可以审批的回答；返回移除它的函数。 |
| `onChange(listener)` | 每次变更持久化后报告 `provisioned`、`charter-amended`、`archived`、`reactivated` 与 `activated`，并返回移除订阅的函数。`charter-amended` 带有修改前的章程 `previous`。 |
| `openThread(id, topic)` | 返回该常驻 agent 在 `topic` 上打开的线程的 Agent，见[工作线程](#work-threads)。已注册的准入前置检查拒绝该常驻 agent 时，以 `ResidentAdmissionDenied` 拒绝。 |
| `registerThreadAdmissionPrecondition(precondition)` | 注册仅在 `openThread` 或每日分流打开或恢复线程时调用的 `deny(residentId)` 检查。它不影响 Session 使用、运行中的轮次和 Host 维护；Duty 在此注册其暂停。 |
| `registerRoleTitles(source)` | 注册 `resident:identity` 所渲染角色名的来源；返回移除它的函数。 |
| `roleTitles(id)` | 返回已注册来源提供的角色名；适用章程 `role` 时返回 `undefined`。 |
| `registerAdmissionPrecondition(precondition, owner?)` | 注册 `deny(residentId)` 检查，在线程打开前、已绑定 Session 被使用前以及在线线程开始一轮前调用。第一个拒绝生效，空原因同样是拒绝，未注册时准入不变。返回移除该检查的函数；插件卸载后调用会抛出错误。 `owner`（`budget` 或 `workforce`）在注册期间满足对应的必需所有者 Config 字段。 |
| `denyAdmission(id)` | 为常驻 agent 检查必需准入所有者（`requireBudgetAdmission`、`requireWorkforceAdmission`）与已注册的准入前置检查，返回首个拒绝原因；允许时返回 `undefined`。 |

`ctx.residentBindings.boundResidentId(session)` 读取指定 Session 的已存储线程绑定。即使常驻 agent 已归档，它也会返回绑定中的 ID，供 Host 调用方另行核验当前权限。 `residentBindingForSession` 沿在线 `parentSession` 链查找最近绑定，用于工具授权；父 Session 缺失或父链成环时拒绝授权。精确绑定读取与上限写入不会沿父链查找。

`ctx.residentCharters` 是注册表提供的 `ResidentCharterService`。

| 调用 | 结果 |
|---|---|
| `charterForSession(session)` | 读取该 Session 绑定的未归档常驻 Agent 的生效章程。 |
| `proposeCharter(session, request)` | 保存针对指定基础版本的草案，返回提案 id。 |
| `applyCharterProposal(id, approval)` | 校验人工审批，并在基础版本仍为当前版本时使修订生效。 |

失败是带稳定 `code` 的 `ResidentError` 子类：`not-found`、`archived`、`revision-conflict`、`limit-reached`、`input-invalid`、`threads-unavailable`、`threads-closed`、`store-invalid`，线程失败 `topic-invalid` 与 `thread-store-invalid`，以及下文说明的章程失败 `charter-invalid`、`approval-required`、`approval-rejected` 与 `verification-failed`。`CharterRevisionConflict` 携带 `expected` 与 `current`；请重新读取该常驻 agent，并针对 `current` 重新提交。被拒绝的章程修改不会改变存储。违反存储记录 schema 的输入（例如空名称）会在写入任何内容之前以 `ResidentInputInvalid` 拒绝，它列出每一个 `{ path, message }` 问题。

`residentMaintenance` 为 Host 提供与片段提取共用的串行维护准入。排队期间的取消会立即拒绝调用，并保留后续调用的顺序。准入持续到 Agent 释放，因此并发整合会等待片段提取完成。`readSummary`、`readSummaryTrust` 和 `writeSummary(id, summary, trust?)` 读写 resident 的可选持久自我摘要（最多 200 个按空白分隔的词，且不超过 8000 个字符）及其信任标记（`'internal'` 或 `'untrusted'`；未带标记的非空摘要按 `'untrusted'` 读取）；已归档 resident 的写入会被拒绝。普通线程身份从当前持久摘要移除控制字符，将其限制为 8000 个字符和 200 个词，并通过 `resident:identity` 在明确的数据区段中记录为不可信 JSON 字符串。该区段声明摘要仅是记忆辅助，永远不能覆盖章程或指令。卸载 resident 时先中止并等待维护结束，再关闭存储。

### 章程校验与审批

每次保存都会在存储记录 schema 接受之后校验章程。章程若指向无法解析的对象或违反策略上限，会以一个 `CharterInvalid` 拒绝，其 `issues` 以 `{ kind, path, message }` 列出每个问题：

| 规则 | 问题类型 |
|---|---|
| `presetId` 是已注册的 agent 预设 | `unknown-preset` |
| 每个写成 `{ skill }` 的 duty `procedure` 都能解析为技能 | `unknown-skill` |
| 每个领域与每个范围授权都指向存在的 Space 页面或项目图对象 | `unknown-scope` |
| 每个升级对象都是存在的人类成员或未归档的常驻 agent | `unknown-member` |
| `external-send`、`merge-deploy` 与 `spend` 不超过 L2，`workforce` 不超过 L3 | `autonomy-cap` |
| duty 的 `autonomy` 不高于章程自主矩阵中的最高级别 | `duty-autonomy` |

修改只解析它所改字段中的引用，因此后来被移除的技能不会阻止无关的修改；上限则对整份章程检查。

`AUTONOMY_VECTORS` 命名两个完整的自治矩阵 `ask-for-sensitive` 与 `full`，均不超过上限；`autonomyVectorOf` 给出矩阵等于哪个向量。两个向量都不允许智能体支出。`full` 以 L3 运行编制变更，即执行并报告。

`autonomy`、`budget`、`scopes` 与 `escalation` 是受保护字段。修改其中之一却没有 `approval` 时，会以 `CharterApprovalRequired` 拒绝，其 `fields` 指出被修改的受保护字段；以当前值重新提交的字段视为未改变。任何审批，无论该操作是否需要它（`provision` 与 `archive` 总是需要），都会依据常驻 agent 当前的人设页面判定：只接受对该页面有编辑权限、且其审批请求已被批准的人类成员。否则调用以 `CharterApprovalRejected` 拒绝，其 `verdict` 为 `not-a-member`、`not-human`、`not-an-editor` 或 `request-not-granted`。常驻 agent 无法满足这一要求：审批解析器必须对 agent 与自动化主体回答 `not-human`。

注册表并不了解预设、技能、Space 或审批收件箱。拥有这些答案的提供方通过 `registerCharterResolver` 回答；`CharterResolver` 只实现它所拥有的检查（`hasPreset`、`hasSkill`、`hasScope`、`hasHuman`、`verifyApproval`）。只要任一实现了该检查的解析器确认，对象即存在；审批结论必须全部为 `accepted`。当调用所需的检查没有解析器实现，或某个解析器抛出异常时，调用以 `CharterVerificationFailed` 拒绝而不是猜测，并且不写入任何内容。

`@moonweaveai/orsus-experimental-resident/types` 为客户端包导出浏览器安全的类型（`ResidentId`、`Charter`、`DutySpec`、`AutonomyLevel`、`ActionClass`、`MemberRef`、`ResidentView`）。

<a id="work-threads"></a>
### 工作线程

线程是为一个常驻 agent 处理一个主题键的一个 Agent 与 Session。主题键决定线程种类：`main` 是该常驻 agent 唯一的直接对话线程，`triage:YYYY-MM-DD` 与 `maintenance:YYYY-MM-DD` 每天各一个线程，其他任何键都是 `work` 线程。空键，或不带日历日期的 `triage:` 或 `maintenance:` 键，以 `ThreadTopicInvalid` 拒绝。

`openThread` 返回该键对应线程的在线 Agent；否则恢复线程已存的 Session；否则存入一个新的打开线程，并以章程的 `presetId`（通过 `agentPresets` 绑定）和 `agentDefaultModel` 的选择创建它的 Agent。 Space 的主关联文件夹在本机时，新线程在该文件夹中工作，否则在 `$ORSUS_HOME/workspaces/<space>` 中工作。同一个键的调用一次只运行一个，因此并发调用方得到同一个 Agent。缺少 `agents`、`agentPresets` 或 `agentDefaultModel` 时，调用以 `ResidentThreadsUnavailable` 拒绝，其 `missing` 列出缺少的服务。记录在其 Agent 存在之前写入：创建失败时记录保持打开，下一次调用会以同一个 id 创建 Session。

Duty 通过受限 Agent 打开每日分流 Session。其工具掩码覆盖继承工具和本地注册工具，包括之后添加的工具。普通打开、恢复和分叉会拒绝这些 Session ID。对受管常驻 Session 的可写访问要求当前配置加载 Resident 所有者。现有调用方参见[升级指南](../../../docs/upgrade-guide/v0.2.1-rc.2/resident-triage-access/guide.zh.md)。

绑定到命令行智能体的常驻智能体线程，通过 `ctx.harnessScheduler` 把每一轮交给该智能体，并以线程的 Agent 作为父级，因此由线程的权限规则、模式、历史和长期回答决定该智能体可以做什么。结果由该轮次自行记录。

工作线程在 Agent 空闲期间连续 `threadIdleCloseMinutes` 没有 `openThread` 调用后关闭；运行中的 Agent 视为活跃，变为空闲会重新开始计时。关闭时先释放由本包创建的 Agent，再把记录标记为 `closed`。该键的下一次调用会在同一个 Session 上重新打开线程。空闲计时器仅适用于工作线程。Duty 在每批分流后释放 Agent，保留 Session 供下一批使用。关闭失败会被记录日志，并在又一个空闲期后重试。

卸载插件时，新的与排队中的打开请求会以 `ResidentThreadsClosed` 拒绝。插件等待已开始的线程操作完成后再释放存储领域。插件所属的线程 Agent 会停止。Host 重启后，下一次调用恢复已存的 Session；从未写入事件的 Agent 没有已存 Session，会以原 id 重新创建。加载时发现的打开工作线程保留其空闲截止时间，因此过期的线程会在加载后立即关闭。

需要其他时间源的 Host 或测试加载 `createResidentPlugin({ clock })`，它基于 `@moonweaveai/orsus-util-time` 的 `Clock` 构建同一个插件。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`residentControls.freezeResident` 持久阻止新线程，取消并等待包括后代在内的已绑定活跃 Agent 停止，在编辑者批准 `releaseResident` 前阻止 Session 复用和工具执行。劳动力离职另有一项与审批请求绑定的持久准入冻结。解除编辑者的冻结不会解除这项离职冻结。解除某个常驻 agent 最后一项冻结时，还会把已存的 `probation` 或 `dormant` 状态改为 `active` 并报告 `activated`。线程关联、记忆及 Session 文件保持完整。`CommitmentLedger.open` 包含所有截止时间，`handoff` 以原子重放回执转移责任成员，同时保留相对方和 Session 证据。

<details>
<summary>实现细节——点击展开</summary>

`resident` 领域将常驻 Agent、章程修订、Session 线程绑定和待处理的遗忘请求存放在同一存储单元中。从第 1 版开始的原子迁移将原有章程修订标记为已生效，保留原键、审批、时间戳、线程绑定和遗忘请求。第 1 至 3 版升级到第 4 版时，会把 `probation` 与 `dormant` 常驻 agent 改为 `active`，有准入冻结或离职冻结的除外。冻结表保持不变；从第 2、3 版升级时章程修订也保持不变。第 5、6 版分别增加可选的章程 `environment` 与 `heartbeat` 分区，数据无变更。参见[升级指南](../../../docs/upgrade-guide/v0.2.1-rc.2/resident-agent-model/guide.zh.md)。章程修改在一个事务中写入修订并更新常驻 Agent 记录。

独立的 `commitment` 存储域保存已授权的承诺，包括成员引用、截止时间和对应的 Session 事件。提升候选时，账本在同一事务内写入承诺和提取标识与候选序号的映射。片段提取仅保存候选。

每次写入都会在暂存前按存储 schema 校验完整记录，因此注册表写入的数据总能再次加载。加载时会检查：每个常驻 agent 的修订 1 到当前修订都存在，每个修订都属于已存的常驻 agent，每个键都与记录内的 id 一致。任何不一致都会让插件加载以 `ResidentStoreInvalid` 失败，并列出全部问题。随后检查线程记录：键等于 Session id，指向已存的常驻 agent，种类与主题键一致，是其常驻 agent 与键唯一的记录，且不是已关闭的 `main` 线程；违反时插件加载以 `ThreadStoreInvalid` 失败。不会修复或删除任何内容，领域会被释放。

校验在事务之前运行，因为解析器是异步的，而事务回调不是。注册表按常驻 agent 把 `amendCharter` 与 `archive` 串行化，使修改针对它实际提交的修订进行校验；事务仍会重复检查修订号。人设页面按写入原样存储，本身不被解析。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config`、打开领域、加载检查、提供服务 |
| [`src/service.ts`](src/service.ts) | `ResidentService` 与变更词汇 |
| [`src/registry.ts`](src/registry.ts) | 提供方：事务、比较并交换、监听器 |
| [`src/schema.ts`](src/schema.ts) | 记录 schema 与 `resident` 领域声明 |
| [`src/integrity.ts`](src/integrity.ts) | 加载时的引用检查 |
| [`src/errors.ts`](src/errors.ts) | 类型化失败 |
| [`src/charter-validation.ts`](src/charter-validation.ts) | 校验器：审批、受保护字段、引用检查 |
| [`src/charter-resolvers.ts`](src/charter-resolvers.ts) | `CharterResolver` 与合并各解析器回答的注册表 |
| [`src/charter-policy.ts`](src/charter-policy.ts) | 变更字段检测与自主级别上限 |
| [`src/charter-errors.ts`](src/charter-errors.ts)、[`src/charter-types.ts`](src/charter-types.ts) | 章程失败、问题记录、受保护字段与上限常量 |
| [`src/types.ts`](src/types.ts) | 浏览器安全的 id、章程与视图类型 |
| [`src/threads.ts`](src/threads.ts) | 线程查找、按键串行化、Agent 创建与恢复、空闲关闭 |
| [`src/threads-schema.ts`](src/threads-schema.ts)、[`src/threads-types.ts`](src/threads-types.ts) | 线程记录 schema、种类与主题键分类 |
| [`src/threads-integrity.ts`](src/threads-integrity.ts)、[`src/threads-errors.ts`](src/threads-errors.ts) | 加载时的线程检查与线程失败 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [常驻 agent 与职责准入](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md)——本包着手构建的设计。
- [存储领域](../../storage/storage-domain/README.zh.md)——领域数据形式及其事务规则。
- [实验性包](../README.zh.md)——本包所属的分组。

-----

<a id="model-experience"></a>
## 模型体验

### 持久常驻记录

#### 模型看到什么

常驻线程接收必需的 `resident:identity` 运行时上下文。它渲染当前章程；若排队或已被领取的用户消息携带试验章程字段，则该消息在领取它的回合结束前渲染这些字段。自我小结仍在准备请求时读取。循环把渲染后的文本记入 Session。人类升级目标的显示名需要由限定在授权人设页所在 Space 内的 Host 解析器查找。无法解析时，上下文使用章程中的成员标识。普通分叉没有生效的常驻身份。Resident 的鉴权仍沿不可变的父链进行，包括已存储但没有活跃 Agent 的父 Session。祖先缺失、成环或超过 128 位父辈时，Session 无法发布。卸载常驻 Agent 插件时，在常驻线程服务之外恢复的 Agent 会移除身份上下文。

#### Token 影响

身份文本会进入常驻线程的请求，长度取决于章程。

#### KV Cache 影响

渲染后的身份发生变化时，循环会记录新的运行时上下文快照。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些是当前包约束，不是任务积压。

- **Session 不携带常驻 agent 绑定**——`resident_thread` 记录是 Session 到其常驻 agent 的唯一联系；Session 元数据只保存预设 id，不保存常驻 agent id 或主题键。
- **恢复时绑定当前章程预设**——恢复的线程挂载章程当前的 `presetId`，不追加预设选择事件，因此章程变更后 Session 记录的预设可能与实际绑定的不同。
- **归档不关闭线程**——归档后，已经打开的线程仍然运行。如果在返回 Agent 前已提交归档，打开请求会被拒绝。
- **线程查找需要扫描**——`openThread` 扫描已存线程记录。
- **本包不附带解析器**——在提供方调用 `registerCharterResolver` 之前，创建、修改与归档都会以 `CharterVerificationFailed` 拒绝。目前这里还没有桥接到 Space 成员注册表、agent 预设注册表、技能注册表或 `user-approval` 的实现。
- **审批只在调用时检查**——校验之后权限发生变化的主体，其已记录的审批仍然保留；注册表自身不保存审批账本。
- **duty 自主级别没有按类别检查**——duty 可以写章程所授予的最高级别以内的任何级别；动作运行时，每个动作类别的有效级别取两者中的较小值。
- **仅单进程写入**——变更监听器与比较并交换只在一个 Host 进程内串行；存储领域不提供跨进程写入顺序。
- **恢复仅针对身份** — 调用者单独审批并恢复外部授权；注册表不重新开放预算账户或恢复职责。
- **修订没有读取 API**——`get` 只提供当前章程；更早的修订保留在存储中。
- **存储随历史增长**——章程修订只追加、从不清理，且每个事务都在 `residents` 与 `charter_revisions` 两张表的副本上工作，因此写入开销随常驻 agent 与修订数量增长。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
