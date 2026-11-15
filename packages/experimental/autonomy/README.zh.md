---
description: "常驻智能体自治矩阵执行：工具动作类别、tools/pre-execute 闸门，以及越级动作转为收件箱草稿或审批。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-autonomy

[English](README.md) | 中文

## 概述

`ctx.autonomy` 根据章程、职责、任务及当前输入信任度检查常驻智能体的工具调用。只有明确注册的本地只读工具定义可以执行。其他动作保存为人工草稿或被拒绝。工具运行时会在进入工具主体前复核权限。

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

此包让常驻智能体的工具调用受当前 Host 权限约束。已归档常驻智能体绑定的 Session 仍受自治策略约束，无法执行工具。没有常驻绑定的普通 Agent 及无 Agent 的调用继续走常规执行流程。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-autonomy'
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

插件需要 `tools`、`sessions`、`storageDomain`、`residentBindings`、`residentCharters`、`residentControls`、`residents` 和 `workingDirectory`。缺少 `residentToolPolicy` 时加载会以 `AutonomyPolicySeatMissing` 失败，因为 resident 插件只在 `requireToolPolicy: true` 时挂载该席位。插件在提供服务前安装规则执行逻辑。移除常驻智能体策略席位时，规则执行逻辑与两个服务一并卸载。相反的不匹配（`requireToolPolicy: true` 但本插件缺席）会拒绝每个已绑定常驻智能体的调用，并提示 "Resident tool policy is unavailable."。挂载 `humanInbox` 与 `residents` 后，它还会自行注册收件箱端口。

在 `resident` 插件上设置 `requireToolPolicy: true`，使绑定的调用在本插件挂载前一直被拒绝。

### 使用服务

`ctx.autonomyCaps.lower({ residentId, sessionId, reason })` 复核确切的已观测 Session 绑定和有效常驻智能体后，持久保存 L1 上限。每次动作准入和工具主体执行都会复核当前上限，包括此前已批准的调用。`capOf(residentId)` 读取上限。`release(residentId, approval)` 要求通过验证的当前人格页面人类编辑者批准；验证失败时保留上限。上限保存在 `autonomy_cap` 存储域中，可跨 Host 重启保留。 子 Session 在 pre-execute 和主体入口均沿父链解析最近的已绑定祖先，并使用其章程与上限；父链不可用或成环时拒绝授权。

`ctx.autonomy` 是 `AutonomyService`：

| 方法 | 用途 |
|---|---|
| `declare(toolName, actionClass)` | 为工具指定动作类别；返回的释放函数会移除声明。 |
| `registerClassifier(classifier)` | 动态分类，例如应用中心里 MCP 服务器声明的类别；先于声明被询问。分类器会收到调用的常驻智能体和该智能体解析到的工具定义。 |
| `registerWriteScope(resolver)` | 为草稿的路径文本分类增加目录。 |
| `registerReadTool(tool)` | 为一个确切的本地只读工具定义登记资格。工具提供方负责检查读取权限。 |
| `readToolLease(tool)` | 返回当前注册在进程内的标识（如有）。 |
| `registerInbox(port)` | 提供 `postDraft` 和 `postReport`；挂载 `ctx.humanInbox` 时插件会基于它注册一个。同一时刻只能有一个提供方。`humanInbox` 端口对同一常驻智能体、工具和参数返回已有的未决草稿，而不重复发布。 |
| `turnToken(session)` | 提供方在开始等待前获取当前已提交轮次的令牌。 |
| `bindTurn(session, token, limits)` | 为令牌对应的轮次设置职责和任务限制，并重置信任度。 |
| `noteInput(session, token, trust)` | 记录当前 Host 提供方对令牌对应轮次的信任判定。只有 `verified` 能解除 L1 上限。 |
| `classify(agent, toolName, input, charter)` | 返回 `{ kind: 'class', actionClass }` 或 `{ kind: 'scope-violation', reason }`。 |
| `evaluate(agent, toolName, input, charter)` | 返回形成有效级别的各项级别。 |
| `inbox()` | 返回已注册的收件箱端口（如有）。 |

<a id="understand-the-implementation"></a>
## 理解实现

### 分类

以下分类用于草稿分流和拒绝。已注册的本地只读定义归为读取。名称、动态分类器、声明和路径检查都不能授予执行权限。

| 调用 | 类别 |
|---|---|
| 允许目录内的 `write`、`edit`、`str_replace_editor`（`view` 除外） | `write-domain` |
| 同样的调用在允许目录之外，或没有可读路径 | 范围违规 |
| 匹配合并或部署模式且工作目录在允许范围内的 `bash`、`pwsh` | `merge-deploy` |
| 工作目录在允许范围内的其他 shell 命令 | `write-domain` |
| 工作目录超出允许范围的 shell 命令 | 范围违规 |
| `read`、`read_image`、`grep`、`glob`、`web_search`、`web_fetch`、`str_replace_editor view` | `read` |
| `todo_write` | `task` |
| 其他所有调用，包括未声明类别的 MCP 工具 | `external-send` |

草稿分类按路径文本检查当前工作目录和已注册的根目录。shell 模式匹配可能漏掉间接执行。工具和后端必须在真正改变外部状态的位置执行权限限制。

### 级别

有效级别取章程、职责、任务和常驻智能体持久上限限制中的最低值。未知或不可信输入将上限设为 L1。路径越界时，在应用级别策略前直接拒绝。

| 级别 | 结果 |
|---|---|
| L0 | 返回 `AUTONOMY_L0`。 |
| L1 | 收件箱可用时保存草稿，返回 `AUTONOMY_DRAFTED`。没有收件箱或写入失败时，拒绝执行。 |
| L2 | 对符合条件的读取发起一次人工审批。 |
| L3 | 通过主体检查后执行符合条件的读取，并向收件箱发布 `brief` 报告。没有收件箱时，调用在开始前被否决。无法保存的报告会记录日志，并在工具结果中说明。包装器在主体之后抛出而跳过 post-execute 时，由 `tools/result` 观察者发布报告，或以 error 级别记录 `AUTONOMY_REPORT_FAILED`。只有已注册的只读租约能到达 L3 执行，其他工具都会变成草稿或否决。 |
| L4 | 主体检查通过后执行符合条件的读取。 |

即使达到 L4，不受支持的动作也只会成为草稿或被拒绝。常驻智能体的 `run_code` 会被拒绝。请在常驻智能体作用域使用原生工具模式，以保留符合条件的读取工具。

### 接缝

`tools/pre-execute` 处理草稿和审批。`tools.guardBody()` 检查确切的持久绑定、当前章程、正在运行的轮次权限以及实际工具定义的只读注册。Session 脱离存储后，或已跟踪轮次的最新已提交事件尚未传到自治观察器时，策略会拒绝工具调用，也不会保存草稿。每项授权最多使用一次。提供方负责其注册，并在定义或授权变化时撤销注册。 当携带不可信输入的轮次发起的外部发送被存为草稿时，插件会发出 `autonomy/untrusted-send-drafted` 事件并附带常驻智能体标识、Session 标识和工具名；看门狗把它记为事件。

<a id="further-exploration"></a>
## 延伸阅读

- [`resident`](../resident/README.zh.md)拥有章程、动作类别和策略上限。
- [`duty`](../duty/README.zh.md)准入本包所限制的轮次。

<a id="model-experience"></a>
## 模型体验

### 工具拒绝

#### 模型看到什么

草稿结果带有代码 `AUTONOMY_DRAFTED`，给出收件箱 ID，并说明动作没有执行。L3 报告失败的结果末尾带有包含 `AUTONOMY_REPORT_FAILED` 的通知。工具错误会说明拒绝、范围违规、常驻权限无法确认或执行能力不受支持。审批必须来自 Host 审批服务。

#### Token 影响

调用被拒绝之前没有影响；每次拒绝增加一条简短的工具错误。

#### KV Cache 影响

不增加提示词文本，缓存前缀不受影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

此包的执行策略依赖 Host 所加载的提供方。

- **草稿交付**需要 `humanInbox` 和接收人（章程中的人类或 `fallbackApprovers`），或通过 `registerInbox` 注册的其他提供方。
- **职责和任务权限**需要当前 Host 提供方。历史来源字段视为不可信。轮次结束提交后，或 Session 脱离存储时，令牌失效。轮次停止监听器可以在同一轮次中继续发起步骤，因此触发该监听器时令牌仍然有效。
- **文件、shell 和原始 PTC** 需要能约束实际副作用的后端。路径文本分类本身不能支持这些操作。
- **读取工具的可用性**取决于提供方是否明确注册确切的工具定义。
- **L3 报告**在主体调用之后发布，进程在主体与报告之间停止时不会保留。只有已注册只读租约的工具能在 L3 执行，所以丢失的报告描述的是一次本地读取，而不是外部效果。
- **轮次授权。** 带上限的触发由 duty 准入调用 `applyTriggerLimits`，外部自动化动作由 `decideExternal` 回答。其他生产方仍不调用 `bindTurn` 或 `noteInput`，所以没有这些调用的轮次仍按不可信处理，有效级别上限为 L1。
- 通过 `registerUsePolicy` 注册的 **Session 使用策略**现在会在 Agent 的每次工具调用时看到操作 `execute-tool`，必须能正确处理它。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
