---
description: "常驻智能体自治矩阵执行：工具动作类别、tools/pre-execute 闸门，以及越级动作转为收件箱草稿或审批。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-autonomy

[English](README.md) | 中文

## 概述

`ctx.autonomy` 根据章程、职责、任务及当前输入信任度检查常驻智能体的工具调用。常驻智能体的调用只有在工具提供方证明其效果、且智能体的插件权限允许该效果时才会执行。未经证明的工具会保存为草稿或被拒绝。工具运行时会在进入工具主体前复核权限。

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

此包让常驻智能体的工具调用受当前 Host 权限约束。已归档常驻智能体绑定的 Session 仍受自治策略约束，无法执行工具。挂载权限预设后，普通工作会话也使用风险策略。敏感类别的调用由权限模式决定由谁判断（见下文）。需要人决定时，即使审批策略为 `never`，人也只决定这一次调用；已记住的模式和已保存的授权额度无法覆盖它，确认也不会授予持续权限。无 Agent 的调用继续走常规执行流程。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-autonomy'
  config:
    mergeDeployPatterns:
      - '\bgit\b[^;&|\n]*?\b(?:push|merge)\b'
      - '\bdeploy\b'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `mergeDeployPatterns` | git push/merge、`gh pr merge`/`release`/`workflow run`、包发布、`docker push`、`kubectl apply/rollout/delete`、`terraform apply`、`deploy` | 不区分大小写的正则表达式。匹配其中之一的 shell 命令属于 `merge-deploy`。无效表达式会在加载时以 `AutonomyConfigInvalid` 失败。 |
| `fallbackApprovers` | 无 | 章程升级链未指定人类时，接收该常驻智能体草稿与报告的主体。 |
| `maxArgumentChars` | 2000 | 草稿或报告正文中保存的参数 JSON 文本的最大长度；更长的文本会被截断并注明原始长度。 |
| `maxApprovalArgumentChars` | 100000 | 可以请求人类审批的参数 JSON 文本的最大长度。审批事项和高风险调用的草稿都携带完整文本，因此更长的调用以 `AUTONOMY_APPROVAL_UNREVIEWABLE` 失败。 |
| `maxRefusalsInRow` | 5 | 由触发器启动的运行（例如自动化规则）连续被拒绝这么多次调用后结束。运行记录会说明原因。 |
| `continuationTtlMinutes` | 1440 | 被挂起激活的收件箱条目在无人应答时保持打开的分钟数，之后过期。见[延续](#continuations)。 |
| `verifyHumanPrompts` | `false` | 当 Session 日志不含未验证输入时，Host 所有者在常驻智能体自己线程中提交的提示是否在该轮解除不可信输入限制。见[输入信任](#input-trust)。 |

插件需要 `tools`、`sessions`、`storageDomain`、`residentBindings`、`residentCharters`、`residentControls`、`residents` 和 `workingDirectory`。缺少 `residentToolPolicy` 时加载会以 `AutonomyPolicySeatMissing` 失败，因为 resident 插件只在 `requireToolPolicy: true` 时挂载该席位。插件在提供服务前安装规则执行逻辑。移除常驻智能体策略席位时，规则执行逻辑与两个服务一并卸载。相反的不匹配（`requireToolPolicy: true` 但本插件缺席）会拒绝每个已绑定常驻智能体的调用，并提示 "Resident tool policy is unavailable."。挂载 `humanInbox` 与 `residents` 后，它还会自行注册收件箱端口。

在 `resident` 插件上设置 `requireToolPolicy: true`，使绑定的调用在本插件挂载前一直被拒绝。

### 使用服务

`ctx.autonomyCaps.lower({ residentId, sessionId, reason })` 复核确切的已观测 Session 绑定和有效常驻智能体后，持久保存 L1 上限。每次动作准入和工具主体执行都会复核当前上限，包括此前已批准的调用。`capOf(residentId)` 读取上限。`release(residentId, approval)` 要求通过验证的当前人格页面人类编辑者批准；验证失败时保留上限。上限保存在 `autonomy_cap` 存储域中，可跨 Host 重启保留。 子 Session 在 pre-execute 和主体入口均沿父链解析最近的已绑定祖先，并使用其章程与上限；父链不可用或成环时拒绝授权。触发、预算或持久上限设定了上限的运行绝不会按“完全访问”处理：由矩阵和最低的上限决定。

`ctx.autonomy` 是 `AutonomyService`：

| 方法 | 用途 |
|---|---|
| `declare(toolName, actionClass)` | 为工具指定动作类别；返回的释放函数会移除声明。 |
| `registerClassifier(classifier)` | 动态分类，例如应用中心里 MCP 服务器声明的类别；先于声明被询问。分类器会收到调用的常驻智能体和该智能体解析到的工具定义。 |
| `registerWriteScope(resolver)` | 为草稿的路径文本分类增加目录。 |
| `registerInbox(port)` | 提供 `postDraft`、`postReport` 和 `describeApproval`；挂载 `ctx.humanInbox` 时插件会基于它注册一个。同一时刻只能有一个提供方。`humanInbox` 端口对同一常驻智能体、工具和参数返回已有的未决草稿，而不重复发布。 |
| `turnToken(session)` | 提供方在开始等待前获取当前已提交轮次的令牌。 |
| `bindTurn(session, token, limits)` | 为令牌对应的轮次设置职责和任务限制，并重置信任度。 |
| `turnUntrusted(session)` | 读取本轮是否没有已验证输入（此时所有等级上限为 L1）；`memory_remember` 据此选择存入的可信等级。 |
| `requestMemoryConfirmation(request)` / `registerMemoryConfirmation(handler)` | 向 resident 的人类接收人发出 `memory-confirmation` 提案，并注册应用已批准条目的唯一函数；`tool-memory` 注册它来把事实替换为 `verified` 副本。 |该条目适用与 `approval` 相同的审批人规则和紧迫措辞筛查；未注册处理函数时请求会被拒绝。
| `noteInput(session, token, trust)` | 记录当前 Host 提供方对令牌对应轮次的信任判定。只有 `verified` 能解除 L1 上限。 |
| `classify(agent, toolName, input, charter)` | 返回 `{ kind: 'class', actionClass }` 或 `{ kind: 'scope-violation', reason }`。 |
| `approvalScopes(residentId, toolName, input)` | 列出人类批准一次调用时可选的时长：敏感调用只有 `once` 与 `always`，其余调用提供全部范围。仅由工具定义分类的工具按默认类别判断，默认类别属于敏感。 |
| `evaluate(agent, toolName, input, charter, effect?)` | 返回形成有效级别的各项级别。经证明的 `read` 使用读取类别；经证明的 `write` 永远不使用读取类别。 |
| `inbox()` | 返回已注册的收件箱端口（如有）。 |

授权额度（`ctx.autonomyAllowances`）是带 `once`、`session`、`hour`、`always` 范围的已存授权，存放在 `autonomy_cap` 域（版本 2）的 `autonomy_allowances` 表。人选择“本次会话内”或“以后都允许”时，答复连同所批准调用的键一起保存（`matcher.kind: 'similar'`），例如 `bash:gh pr`、`files:/tmp/report`、`web:example.com`、`local:files` 或 `tool:<name>`。只有当后续调用的每个部分都有已覆盖的键时，它才覆盖该调用，因此 `&&` 后面的第二条命令仍会询问。普通会话把这类答复按文件夹保存在 `autonomy_smart_policy` 域。保存答复时，同一会话中已在等待的同类问题也会一并得到处理。`hour` 额度绑定到所批准的操作或参数。敏感类别的调用，以及出口闸门（`registerSinkGate`，由污点包使用）点名的 `credential-use` 或 `capability-install` 类出口，每次都询问，其答复不保存任何内容。远程命名空间 `autonomyAllowance` 供 Space 所有者与管理员列出和收回额度；`listAnswers` 与 `withdrawAnswer` 还提供普通会话中给出的答复，仅限所有者，并显示在设置 › 通知与权限中。过期清扫会结束已到期的 `hour` 额度。已批准且未指明 Session 的草稿，其 `once` 许可覆盖该智能体任一 Session 中的一次调用。

最高风险（第 3 级）的调用每次都会询问；只有绑定到完全相同参数的 `once` 许可才覆盖它。例外是对工作区外某个文件夹的普通文件修改、向某个远程仓库的非强制推送，以及向某台主机发送数据，人可以对该文件夹、仓库或主机放行。用户主目录、根目录下的一级文件夹、启动文件和系统文件夹除外。

在 `Approve for me` 模式下，由模型代替人作出决定。闸门依次处理：对安全底线所列操作提问；策略的拒绝；策略规定只能由人决定的类别；已保存的答复；明显无害的调用（第 0 和 1 级：读取、修改工作区内的文件、测试和构建），这类调用立即运行，其中 shell 命令只有属于 [shell-instant.ts](src/shell-instant.ts) 中少数几种简单形式时才算；其余所有调用，无论风险高低，都交给通过 `registerContextualReviewer` 注册的审核器（[auto-review](../auto-review/README.zh.md)）。规则不决定这类调用，只向审核器提供事实，例如某条命令会发布软件包或打开密钥，由审核器对照人的要求来权衡。审核器认为需要时才询问人。审核器没有给出明确答复或未挂载时，安装依赖、删除构建文件夹等日常工作在沙箱内运行，其余询问。读取过他人所写的文字后，审核器会得到提示，只有本地文件操作和普通网页读取无需审核即可运行。命令行智能体通过 `decideHarnessAction` 得到同样的决定。

在 `Ask for approval` 模式下，读取、搜索、普通网页读取以及工作目录内的编辑无需询问即可运行，其余询问。无人可问时（`Full access` 之外审批策略为 `never`），会话即为只读：读取和搜索照常运行，拒绝信息会说明原因以及如何切换。`Full access` 不做任何询问，例外是安全底线所列的操作、部署自身的规则，以及读过外部文字后审阅者交给人决定的敏感调用。安全底线所列操作包括：擦除或覆盖磁盘与分区、递归删除根目录、系统目录或用户主目录（包括通过循环删除）、fork 炸弹；在 cmd 与 PowerShell 写法中还包括删除备份、启动配置或整个注册表配置单元，以及无法读出内容的编码命令。

仍会拒绝的情况及原因：`never` 类别（例如付款），只能由人本人完成；部署配置的 `deny` 规则；超出常驻成员写入范围的调用；章程、职责、任务或上限为常驻成员设定的 0 级，只有人能解除（`AUTONOMY_L0`）；没有经核实的执行能力或插件权限的工具；以及词元额度已用完的触发运行（`AUTONOMY_BUDGET`），这是花费上限，并如实报告。从提供方缓存中再次读取的文本不计入该额度。该次运行启动的子智能体所用词元计入额度；Orsus 重启后从零重新计算这部分。

触发器可以携带人为其工作选定的权限，自动化规则即如此。此时由该权限（而非常驻成员自身的级别）决定级别、会话权限预设和沙箱；它从会话日志中的触发消息读取，重启后依然有效。这是规则的选择，而非智能体的：服务写入它时 `appliesPermission(session)` 返回 true，因此监听方不会把它保存为智能体的级别。在“请求批准”下，工作目录内的修改若同时要求完全访问权限，仍会询问。

`decideHarnessAction` 让命令行智能体请求的操作经过同样的规则。对于某个智能体 Session 启动的，适用该 Session 的模式、历史和长期回答。对于没有 Session 的运行（`run`），适用该运行的模式，审核器把它的 `task` 当作指令，“本次会话内”的回答持续到该运行结束，“以后一律”的回答归属于该运行的文件夹，与该文件夹中的普通 Session 共用。规则不可用时，向人询问一次。

持久选择放行的每次调用都会记入 Session，带 `source: 'allowance'`，并在已知时带 `by`，即授予它的人：回答方报告的人；若卡片回答时未指明任何人，则为该 Session 的唯一所有者。新许可覆盖到的未决收件箱审批，记录为由该许可及其授予人批准。无法指明任何成员时，许可不存储 `by`，日志条目也不带它，且该许可不会结束任何未决收件箱条目。

会话中启动另一项任务时，该会话记住的模式和工作许可结束（[core/session](../../core/session/README.zh.md) 的 `endsSessionGrants`）。

<a id="understand-the-implementation"></a>
## 理解实现

### 插件权限

工具提供方用 [`ctx.tools.attestEffect()`](../../core/tools/README.zh.md) 为自己的定义作证明：所属插件标识，以及 `read` 或 `write` 效果；当效果由参数决定时按调用判定。章程中的 `capabilities.pluginPermissions` 管辖每个经证明的调用：

| 权限 | 经证明的读取 | 经证明的写入 |
|---|---|---|
| 已保存的映射中缺少该插件 | `AUTONOMY_PLUGIN_UNAVAILABLE` | `AUTONOMY_PLUGIN_UNAVAILABLE` |
| `read` | 按自治级别 | 拒绝，不生成草稿 |
| `ask` | 按自治级别 | 按自治级别，且须在人类批准本次调用的收件箱事项之后 |
| `write` | 按自治级别 | 按自治级别 |

保存时没有映射的智能体对每个插件都是 `read`。以 `intrinsic` 证明的、读取常驻智能体自身记录的工具不需要映射条目。未经证明的定义、已证明定义的副本，或 `execute` 被替换的定义永远不会执行：它会成为草稿，没有收件箱时以 `AUTONOMY_UNSUPPORTED` 失败。

| 插件标识 | 读取 | 写入 |
|---|---|---|
| `@moonweaveai/orsus-tool-fs` | `read`、`read_image` | `write`、`edit` |
| `@moonweaveai/orsus-tool-fs-search` | `grep`、`glob` | |
| `@moonweaveai/orsus-tool-str-replace-editor` | `view` 命令 | 其他命令 |
| `@moonweaveai/orsus-tool-bash`、`-pwsh` 及其 `-persistent` 变体 | | 每条命令 |
| `@moonweaveai/orsus-tool-web` | `web_search`、`web_fetch` | |
| `@moonweaveai/orsus-tool-todo` | | `todo_write` |
| `@moonweaveai/orsus-tool-skill` | `skill` | |
| `@moonweaveai/orsus-experimental-tool-memory` | `memory_recall` | `memory_remember`、`memory_request_forget` |
| `mcp:<server>` | | 每个工具；忽略服务器的只读提示 |
| 内在读取 | `resident_charter_read` | |

一项 `ask` 审批只覆盖一次调用：它的 Session、调用 ID、工具和参数的 SHA-256，以及章程修订号、级别、权限和提供方租约。审批在第一次进入工具主体时用掉。其他审批应答方的回答不满足 `ask`。拒绝、过期、取消、`never` 审批策略，或缺少收件箱或审批服务，都使调用不被执行。Host 停止时仍在等待的调用之后不会执行；收件箱在下次启动时使其事项过期。

常驻工具策略为调用会话准入的定义（例如空间任务运行的页面工具）不需要插件权限和定义认证。准入声明每个工具的效果：读按 `read`、写按 `write-domain`，在执行前和进入工具主体时分别依据职责章程、职责、任务与持久上限、可用性和触发预算评估。L0 以 `AUTONOMY_L0` 拒绝；L1 以 `AUTONOMY_TASK_L1` 拒绝读写且不生成草稿；L2 走与其他受管调用相同的审批流程，L3 要求报告已送达。不可信输入的 L1 上限不适用于这类调用：任务运行的提示永远不是经过验证的所有者提示，且准入本身已限定调用可触及的范围。在主体开始后才提交的工具调用 `residentToolPolicy.recheck`；级别下降、章程变更或常驻代理不可用时它会拒绝。`residentToolPolicy.permits` 只报告章程与持久上限是否允许某效果达到 L2 或更高，无法预知职责或任务限制。该会话中的其他工具遵循常规规则。

<a id="input-trust"></a>
### 输入信任

设置 `verifyHumanPrompts: true` 时，常驻智能体自己线程（不含子 Session 或分叉 Session）的一轮在追加了满足以下全部条件的 `user` 消息后成为已验证：

- **所有者入口。** 来源带有 `ownerEntry`。仅当没有端点限制的所有者 Peer 直接调用 `session/prompt` Remote 方法时，Session Controller 才记录它，且只针对绑定常驻智能体的 Session。进程内调用 `sessionController.prompt()`（包括在另一个 Remote 方法内部调用）不会记录它，尽管写入的是同样带请求 ID 的 `user` 来源。以任何其他方式编辑排队中的提示都会移除它。
- **谁符合条件。** 唯一符合条件的主体是 Host 的 `owner`，即本地应用及其启动令牌连接的 Peer。连接层没有单独的常驻智能体所有者身份。其他种类的主体会记录为 `principal`，不符合条件。Space 登录与 watchdog 的 Peer 携带 `owner` 主体但限定了固定端点列表，不符合条件。
- **没有引用。** 消息的任何文本都不包含 `[CHAT CONTEXT]`，无论在哪一行或哪个位置。
- **历史干净。** Session 日志中本轮及此前任何轮次都没有未验证的用户消息，包括继承与被替换的事件。`residentInputTrust` Session 投影从日志推导此结果，因此在重启和恢复后依然成立。没有 Session 投影注册表时，任何提示都不会通过验证。一旦出现未验证输入，该 Session 之后的任何提示都不再通过验证；要使用已验证提示，请新建线程。

Host 上下文消息不改变信任度。其他任何消息，包括聊天投递、职责触发、智能体消息、作业通知、注入的记忆和恢复转发，都是未验证输入。工具结果不会降低信任度：已验证轮次读取的文件或页面可能带有指令，这些指令会以已验证级别运行。被召回的 `untrusted` 记忆事实是例外：`memory_recall` 会调用 `noteInput(…, 'untrusted')`，使该轮余下部分的上限为 L1。信任度为 `internal` 的职责触发属于内部输入，不会验证任何内容；`verified` 与未标注的工作区触发为已验证，`untrusted` 或来自外部来源且未标 `verified` 的触发保持不可信。插件代码运行在 Host 内部，受信任不会自行写入 `ownerEntry`。`noteInput` 仍由 Host 提供方决定，且不查看历史。

### 分类

类别决定使用哪个章程级别。经证明的读取使用读取类别。其他调用按下表分类。名称、动态分类器、声明和路径检查都不能授予执行权限。

| 调用 | 类别 |
|---|---|
| 允许目录内的 `write`、`edit`、`str_replace_editor`（`view` 除外） | `write-domain` |
| 同样的调用在允许目录之外，或没有可读路径 | 范围违规 |
| 匹配合并或部署模式且工作目录在允许范围内的 `bash`、`pwsh` | `merge-deploy` |
| 工作目录在允许范围内的其他 shell 命令 | `write-domain` |
| 工作目录超出允许范围的 shell 命令 | 范围违规 |
| `read`、`read_image`、`grep`、`glob`、`web_search`、`web_fetch`、`str_replace_editor view` | `read` |
| `todo_write` | `task` |
| 其他所有调用，包括未声明类别的 MCP 工具 | `external-send`（sensitive，见下） |

第二阶段类别（`STAGE2_ACTION_CLASSES`）来自工具声明（`declare`）或对调用的规则：`environment` 的 `request_change` 或 `restore`、`image_generate`、`image_edit`、`speech_synthesize`、`capability_request`，以及 `campaign` 的 `package`。每个类别有一条由 `registerActionClass` 保存、`actionClassPolicy` 读取的策略。

| 种类 | 类别 | 规则 |
|---|---|---|
| `routine` | `media-generate`（受 spend 约束）、`commerce-stage`（受 write-domain 约束） | 适用约束它的宪章类别的级别。 |
| `sensitive` | `environment-widen`、`environment-destroy`、`egress-widen`（external-send）、`capability-install`、`external-send`、`calendar-accept`（message-human）、`publish`、`deploy`、`hardware-flash`（merge-deploy） | `Approve for me`（代为审批）：审阅者放行人要求过或明显属于该要求的调用，只把真正的高风险交给人。`Full access`：直接运行；读过外部文字后先由审阅者判断。`Ask for approval`，以及使用自定义自治矩阵而非命名权限的常驻成员：每次调用都由人决定。批准不存入许可。需要人决定而没有收件箱时以 `AUTONOMY_NO_INBOX` 失败。参数超过 `maxApprovalArgumentChars` 的调用以 `AUTONOMY_APPROVAL_UNREVIEWABLE` 失败，无人值守激活要保存它时也一样。 |
| `never` | `trade`、`payment`、`transfer`、`purchase-confirm` | 任何级别、批准之后也以 `AUTONOMY_NEVER_CLASS` 拒绝。`registerActionClass` 对它们设置其他种类时抛出 `AutonomyNeverClassChanged`。 |

`external-send` 既是宪章类别，也是 sensitive 类别：宪章级别仍然约束调用，并且与所有敏感类别一样，由权限模式决定每次调用由谁判断。它适用于声明了 `external-send` 的工具（例如 `connector_send`），也适用于没有效果租约且可能写入的未声明工具，例如其服务器未声明类别的 MCP 工具。未声明的工具在持有效果租约、在任务所有者的准入下运行、或其 MCP 注解或名称表明只读时，保留受级别约束的类别，不需要逐次决定。希望某个工具不需要逐次决定的提供方，为它声明一个 routine 类别。`registerActionClass` 对把 sensitive 类别注册为 `routine` 的请求抛出 `AutonomySensitiveClassRelaxed`；sensitive 类别仍可更换约束它的宪章类别，或改为 `never`。

草稿分类按路径文本检查当前工作目录和已注册的根目录。shell 模式匹配可能漏掉间接执行。工具和后端必须在真正改变外部状态的位置执行权限限制。

### 级别

有效级别取章程、职责、任务和常驻智能体持久上限限制中的最低值。未知或不可信输入将上限设为 L1。路径越界时，在应用级别策略前直接拒绝。

| 级别 | 结果 |
|---|---|
| L0 | 返回 `AUTONOMY_L0`。 |
| L1 | 收件箱可用时保存草稿，返回 `AUTONOMY_DRAFTED`。没有收件箱或写入失败时，拒绝执行。审批策略为 `never` 时以 `AUTONOMY_POLICY_DENIED` 拒绝，因为该策略不接受任何审批。 |
| L2 | 对经证明的调用请求一次性审批。 |
| L3 | 通过主体检查后执行经证明的调用，并向收件箱发布 `brief` 报告。没有收件箱时，调用在开始前被否决。无法保存的报告会记录日志，并在工具结果中说明。包装器在主体之后抛出而跳过 post-execute 时，由 `tools/result` 观察者发布报告，或以 error 级别记录 `AUTONOMY_REPORT_FAILED`。 |
| L4 | 主体检查通过后执行经证明的调用。`ask` 写入仍需审批。 |

即使达到 L4，未经证明的工具也只会成为草稿或被拒绝。常驻智能体的 `run_code` 会被拒绝。请在常驻智能体作用域使用原生工具模式。

<a id="continuations"></a>
### 延续

绑定到职责的激活没有等待中的人类。配合实现了 `suspendToolCall` 与 `consumeContinuation` 的 `humanInbox` 提供方，此类激活中需要批准的调用（审阅者或敏感类别交给人的调用，或会起草、会询问的级别）被保存而不是内联询问：收件箱存入带延续（激活 id、工具以及参数文本的 SHA-256）的批准条目，调用以 `AUTONOMY_SUSPENDED` 失败。条目正文给出原因；轮次携带不可信输入时，还有一行“The turn carried untrusted input.”。适用与内联批准相同的参数长度上限。恢复调用时，审批审计记录收件箱中的原始正文。批准后发起调用的 Session 被唤醒，并被指示重复完全相同的调用，`consume` 至多放行一次：闸门放行调用时这次使用即被消耗，此后在本体检查被拒（其间章程变化）或 Host 在两者之间停止，都不会恢复它，下一次重复会再次被挂起。参数变化、重复调用、拒绝、过期，以及比收件箱 `continuationGrantMinutes` 更早的批准，都会使调用再次挂起。批准不存入许可。前台批准不创建延续；常驻智能体的前台批准仍显示为普通批准条目。

### 接缝

`tools/pre-execute` 处理草稿和审批；它自己的拒绝（MCP 服务器、插件访问、级别 0、没有收件箱、无法审阅的调用）先于调用 `next()`，所以自治拒绝的调用不会运行后续监听器。`tools.guardBody()` 检查确切的持久绑定、当前章程、正在运行的轮次权限实际工具定义的效果租约、插件权限和已批准的参数。Session 脱离存储后，或已跟踪轮次的最新已提交事件尚未传到自治观察器时，策略会拒绝工具调用，也不会保存草稿。每项授权最多使用一次。提供方负责其注册，并在定义或授权变化时撤销注册。 当携带不可信输入的轮次发起的外部发送被存为草稿或被无人值守激活存为收件箱审批时，插件会发出 `autonomy/untrusted-send-drafted` 事件并附带常驻智能体标识、Session 标识和工具名；看门狗把它记为事件。`registerSinkGate` 让污点等提供方点名因级别之外的原因需要决定的调用；`sinkAskOf` 汇总各闸门（拒绝优先），`noteSinkApproved` 与 `sinkApproved` 让提供方得知人类已批准该调用。

<a id="further-exploration"></a>
## 延伸阅读

- [`resident`](../resident/README.zh.md)拥有章程、动作类别和策略上限。
- [`duty`](../duty/README.zh.md)准入本包所限制的轮次。

<a id="model-experience"></a>
## 模型体验

### 工具拒绝

#### 模型看到什么

插件权限下的拒绝会指出插件，并说明它不可用（`AUTONOMY_PLUGIN_UNAVAILABLE`）。草稿结果带有代码 `AUTONOMY_DRAFTED`，给出收件箱 ID，并说明动作没有执行。L3 报告失败的结果末尾带有包含 `AUTONOMY_REPORT_FAILED` 的通知。工具错误会说明拒绝、范围违规、常驻权限无法确认或执行能力不受支持。`never` 类别的调用以 `AUTONOMY_NEVER_CLASS` 失败，并说明由所有者完成。无人值守激活中需要批准的调用以 `AUTONOMY_SUSPENDED` 失败，说明它已保存在收件箱，并要求模型结束本轮；批准后相同的重复调用返回它自己的工具结果。审批必须来自 Host 审批服务。

#### Token 影响

调用被拒绝之前没有影响；每次拒绝增加一条简短的工具错误。

#### KV Cache 影响

不增加提示词文本，缓存前缀不受影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

此包的执行策略依赖 Host 所加载的提供方。

- 并非由规则启动的智能体会话，在重启后重新打开时会再次采用智能体保存的权限，即使该会话的模式是由不管理该空间的人选定的。
- **草稿交付**需要 `humanInbox` 和接收人（章程中的人类或 `fallbackApprovers`），或通过 `registerInbox` 注册的其他提供方。
- **职责和任务权限**需要当前 Host 提供方。历史来源字段视为不可信。轮次结束提交后，或 Session 脱离存储时，令牌失效。轮次停止监听器可以在同一轮次中继续发起步骤，因此触发该监听器时令牌仍然有效。
- **效果描述的是工具，而不是它能触及的范围。** 文件、进程和网络的约束仍由提供方的沙箱负责。读取不改变用户或智能体依赖的任何存储状态，但可以把参数发送到 Host 之外：`web_search` 和 `web_fetch` 把查询和 URL 发送给搜索提供方和目标服务器，`memory_recall` 把查询发送给所配置的嵌入服务。因此只读智能体可以借此泄露数据。
- **MCP 服务器允许列表。** 在任何级别、租约或只读分类之前，每个 MCP 工具调用以及每个 `list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource` 调用都会对照章程的 `mcpServers` 检查。列表之外的服务器，或缺少 `server` 参数的资源调用，会以 `AUTONOMY_PLUGIN_UNAVAILABLE` 拒绝；没有能力选择的章程没有列表。如果智能体调用了一个已注册、但章程对它隐藏的其他工具，也会以同一代码拒绝，并且不会保存草稿，因为任何批准都无法让该智能体运行它。
- **常驻智能体无法运行**未经证明的工具，包括 `run_code`、子智能体与工作流委派、智能体消息、作业、定时、LSP、终端、浏览器、任务工具。MCP 资源工具在章程的 MCP 服务器允许列表下运行。只通过 PTC 呈现工具的部署会使常驻智能体没有可用工具。
- **轮次信任只覆盖输入消息。** 已验证轮次内读取的工具结果不会降低信任度。拥有 shell 或代码访问权限、且能取得本地 Host 所有者凭据的常驻智能体可以冒充所有者提交提示；请用沙箱限制此类访问。
- **L3 报告**在主体调用之后发布，进程在主体与报告之间停止时不会保留，因此已执行的写入可能缺少报告；Session 日志仍记录该调用。
- **轮次授权。** 带上限的触发由 duty 准入调用 `applyTriggerLimits`，外部自动化动作由 `decideExternal` 回答。没有生产方调用 `bindTurn`。除非启用 `verifyHumanPrompts` 且提示符合条件，或 Host 生产方调用 `noteInput`，轮次都按不可信处理，有效级别上限为 L1，此时读取也只生成草稿。
- **延续靠重复调用恢复。** 模型必须在唤醒指示之后重复完全相同的调用；本包不能自行运行被保存的调用，改动参数的模型会得到新条目。只唤醒发起调用的 Session，不会唤醒该常驻智能体的其他线程。正在运行轮次的 Session 会在授权有效期内于下次空闲时被唤醒；等待保存在内存中，因此批准在 Host 停止期间到达、或 Session 无法重新打开时不会被唤醒。已批准的条目在授权失效前仍可使用，所以下一次重复完全相同的调用仍会运行一次。
- 通过 `registerUsePolicy` 注册的 **Session 使用策略**现在会在 Agent 的每次工具调用时看到操作 `execute-tool`，必须能正确处理它。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
