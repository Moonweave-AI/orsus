---
description: "按会话的污点状态与敏感出口闸门：自上次人工验证输入以来影响过模型的最低信任，以及其不可信期间对敏感操作的批准或拒绝决定。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-taint

[English](README.md) | 中文

## 概述

为每个会话记录自上次人工验证输入以来影响过模型的最低信任，并在该信任为 `untrusted` 时决定工具调用的去向。网页、浏览器、MCP、频道、信息流、召回记忆与总线输入等不可信来源会降低该级别；只有真人自己的已验证消息会将其清除，计划触发绝不会。不可信期间，只有经提供方声明为只读或列入精确 `routineTools` 的工具调用才能免审批运行；所有出口及未分类工具都需要新的人工决定，否则被拒绝。当不可信内容遇到对外工具时选用它。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
  - [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当智能体把不可信输入与能发送、写入、安装、放宽访问或花费资源的工具混用时，选择本包。它要求挂载 `ctx.tools`、`ctx.sessionProjections` 与 `ctx.storageDomain`；已挂载时还会使用 `ctx.approval`、`ctx.egress`、`ctx.environments`、`ctx.residentBindings`、`ctx.residentMaintenance`、`ctx.skills`、`ctx.workingDirectory`、`ctx.humanInbox`、`ctx.autonomy`、`ctx.agentBus` 与 `ctx.sessions`。闸门适用于宿主机的每个智能体，而不只是常驻智能体。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-taint'
  config:
    sinks:
      external-send: approve
      egress-widen: refuse
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `sinks` | 见下文 | 本轮不可信期间每个出口类别的策略：`allow`、`approve` 或 `refuse`。每个省略字段都由 `resolveTaintSpec()` 填入默认值。 |
| `sinkTools` | `environment`（`request_change`、`restore`）；对外抓取/搜索/信息流/MCP 资源工具为 `external-send`；shell、终端与代码工具（`bash`、`pwsh`、`terminal_send`、`run_code`）为 `external-write`（shell 工具、`write` 与 `edit` 放宽 `sandbox_permissions` 时为 `environment-widen`）；`capability_request`；`plugin_manager` 变更（`capability-install`）与 `review_update`（`external-send`）；共享写入工具；带 `requestVerified` 的 `memory_remember` | 把指定工具定为出口的规则，可按参数值进一步选择；先于任何只读捷径检查。 |
| `mcpSink` | `external-send` | 提供方未声明为只读的 MCP 工具所属的出口类别；`none` 关闭该规则。 |
| `untrustedTools` | 网页、浏览器、计算机、频道、信息流、消息、插件市场及 MCP 资源工具；工作流、作业输出、终端读取、团队记忆、会话查询、压缩历史召回（`history_recall`）、Zotero 读取、邮件与日历连接器读取和搜索、空间、数据查询、项目图与工作区读取工具 | 其结果不可信的工具名或 `*` 模式。你设置的列表会替换这些默认值，因此它还必须列出外部内容工具（`zotero_read`、`connector_read`、`connector_search`、`history_recall`、`web_fetch` 以及上文其他工具）。 |
| `routineTools` | 内置本地文件、会话本地、本地只读查询与本地作业/终端/子智能体控制工具的精确名称，以及 `environment`、`plugin_manager`、`memory_remember` 与 `memory_request_forget` 的非出口动作 | 被污染期间在未命中任何出口或路径规则时无需决定即可运行的精确工具名（不允许 `*` 通配符）。 |
| `memoryRecallTools`、`fileReadTools`、`fileWriteTools`、`fileEditTools`、`pathArguments` | `memory_recall`；`read`、`read_image`、`grep`、`glob`；`write`；`edit`；`file_path`、`path` | 结果携带召回事实信任或文件标签的工具，以及存放路径的参数名。 |
| `fileCommandRules` | `str_replace_editor`：`view` 读取，`create` 写入，其他命令为编辑 | 由操作参数决定读取、写入或编辑的工具。 |
| `shellTools` | `bash`、`pwsh`、`terminal_send`、`run_code`（`dynamic: true`） | 文本参数为 shell、终端或程序文本的工具；被污染时的执行可能写入工作目录下的任意文件，`dynamic: true` 的结果始终不可信。 |
| `maxApprovalArgumentChars` | `100000` | 污点审批向人展示的参数 JSON 最大字符数；更长的调用会被拒绝，并要求拆分。 |
| `trustedFileRoots`、`maxTrackedFiles` | `[]`、`10000` | 未经智能体写入但视为 `internal` 的宿主机绝对目录（绝不作用于租用环境内），以及内存中保留的 `internal` 文件标签上限。 |
| `signalEgress` | `true` | 被污染的会话是否把其租用环境的出站切换为 `strict`。 |

默认策略：`egress-widen` 与 `environment-widen` 为 `refuse`，其余七类（`external-send`、`external-write`、`credential-use`、`capability-install`、`memory-write`、`space-write-shared` 与 `unclassified-tool`）为 `approve`。[配置目录](../../../docs/config-catalog.zh.md#moonweaveaiorsus-experimental-taint)列出所有接受的字段。无效的名称、模式、规则、根目录或上限会在加载时失败，不会注册任何内容。

### 污点期间的工具分类

会话处于不可信状态时，出口规则优先执行：已注册分类器、`sinkTools`，以及工作区越界或技能定义路径闸门（`write`、`edit`、`str_replace_editor` 与 `working_directory` 指向会话工作区之外时归为 `external-write`；写入 `.agents/skills`、`.claude/skills` 或 `.dsh/skills` 时归为 `capability-install`）。任何参数可抵达远程主机的工具——包括 `web_fetch`、`web_search`、`feed_read`、`feed_search`、`canti_feed_read`、`canti_feed_search` 与 MCP 资源工具——在污点期间即使已声明只读，也属于 `external-send` 出口。仅在出口检查通过后，才在以下情况免审批运行：提供方通过 `ctx.tools.attestEffect` 声明了 `effect: 'read'`、分类器返回 `'routine'`（该回答不能放行 `sinkTools` 或路径规则点名的调用），或精确工具名位于 `routineTools`（加载时拒绝通配符）。其他任何工具——包括加载后注册的新工具、外部子智能体后端以及未分类的空间或编制变更工具——都归类为 `unclassified-tool` 并执行出口策略。在用户设为完全访问的会话中，策略为 `approve` 的出口不再提出此问题；`refuse` 出口与来自 MCP 应用的调用仍受限制，已连接的应用仍按自身规则询问。

`routineTools` 中的内置常规分组仅使用精确名称，覆盖本地文件工具（`read`、`read_image`、`glob`、`grep`、`lsp`、`write`、`edit`、`str_replace_editor`、`working_directory`）、会话本地工具（`todo_write`、`create_goal`、`get_goal`、`update_goal`、`ask_user_question`、`exit_plan_mode`、`present`、`skill`、`load_workspace_dependencies`）、本地只读查询与观察工具（`list_agents`、`list_subagent_models`、`job_list`、`job_output`、`schedule_list`、`terminal_list`、`terminal_read`、`cordis_inspect_list`、`cordis_inspect_query`、`resident_charter_read`、`memory_recall`、`query_team_memory`、`session_search`、`session_event_read`、`session_event_search`、`session_event_trace`、`session_trace`、`history_recall`、`bus_list_threads`、`bus_thread_read`、`space_list`、`space_read`、`space_collaborators`、`workspace_get`、`workspace_list`、`workspace_activity`、`canti_space_query`、`canti_team_query`、`canti_project_query`、`canti_task_query`、`canti_agent_observe`、`canti_content_read`、`canti_content_find`、`feed_list`、`feed_sources`、`data_tree_query`、`data_history_query`、`data_object_read`、`data_reference_resolve`、`data_change_observe`、`project_execution_next`、`project_graph_overview`、`project_graph_expand`、`project_graph_path`、`project_graph_inspect`、`project_graph_changes`、`team_task_get`、`team_task_list`、`wait_agent`）、本地作业/终端/子智能体控制（`job_kill`、`interrupt_agent`、`terminal_close`、`terminal_signal`），以及 `environment`、`plugin_manager`、`memory_remember` 与 `memory_request_forget` 的非出口动作。

插件为自有工具分类时，既可通过 `ctx.tools.attestEffect(definition, { plugin, effect: 'read' })` 声明只读工具，也可调用 `ctx.taint.registerSinkClassifier`（对敏感调用返回出口类别，对安全本地调用返回 `'routine'`，其余返回 `undefined` 交由后续分类器）。由于 `ctx.taint` 是 Cordis `Service`，通过 `registerSinkClassifier` 与 `registerResultLabeler` 注册的回调会在调用插件卸载时自动清理。 分类器与标注器除工具名、输入和已声明效果外，还会收到调用方 `agent` 与 `callId`。`ctx.taint.registerSinkDescriber((call, sink) => ({ en, zh }))` 在审批问题中写明动作（`<en> was requested after the agent read ...`）；可选的 `approvalScope: { en, zh }` 句子会追加在问题末尾，说明批准还会允许什么。没有描述时，问题只写工具名与出口类别。标注器对某个结果返回 `verified` 时，该结果不会降低本轮可信度，否则 `untrustedTools` 中按工具名匹配的规则会降低。

### 读取状态与扩展规则

```ts
import type { Context } from '@moonweaveai/cordis'
import type { Session } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-experimental-taint'

declare const ctx: Context
declare const session: Session

const state = ctx.taint.stateOf(session)
if (state.level === 'untrusted') console.log(`untrusted since ${state.cause?.ref ?? 'unrecorded input'}`)

const dispose = ctx.taint.registerSinkClassifier((call) => {
  if (call.toolName === 'vault_read') return 'credential-use'
  if (call.toolName === 'vault_status') return 'routine'
  return undefined
})
dispose()
```

挂载 `ctx.agentBus` 时，本包注册一个信任来源，使总线在会话发出的每个信封上写入 `trust: ctx.taint.envelopeTrust(session)`，接收方继承发送方的污点；没有该标记的信封一律不可信。挂载 `ctx.autonomy` 时，本包注册一个出口闸门，使自治闸门与污点只发出一次询问。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

**状态。** `taint` 会话投影折叠日志：已接收的消息把级别降到其输入信任（沿用自治包的 `inputTrustOf`；总线信封除非标记为 `internal`，否则不可信；`agent:` 聊天中继始终不可信；未带 `trust: 'verified'` 的 `space-chat` 或 `work` 消息不可信；步前技能检查标为 `trust: 'untrusted'` 的 `skill-catalog` 或 `skill-invocation` 消息也会降低污点），属于真人自己已验证输入的消息将其重置（计划触发为 `internal`，绝不重置），每条 `plugin:taint/observed` 记录把级别降到所记录的信任。对绑定了 `selfSummaryTrust` 为 `untrusted` 的常驻智能体，渲染自我摘要时会降低会话污点（在观测记录提交前先持有失败关闭的内存标记）。记录只含工具名、调用 id 与规则，不含内容，且属于可忽略的插件记录，旧版本读取方会跳过。无法读取的记录按不可信处理，因此日志损坏不会提高信任。恢复或分叉的会话折叠出相同状态。

**标签。** `tools/result` 给每个结果打标签：先是已注册的标注器（总线工具给线程读取打标签），然后依次为 MCP 结果、`untrustedTools` 模式、召回事实与片段（取最低信任，读自 `trustFloor`）、按 `FileLabels` 检查所属技能目录的 `skill` 工具结果、文件读取与 shell 文本。文件标签按单个文件系统作用域（`host` 或每个租用环境 id 分别键控，绝不拼接为联合字符串）与规范路径键控；读取取所有活跃作用域中的最低信任，写入与目录树污染标记每个活跃作用域；宿主机符号链接解析（`realpathSync`）仅在宿主机路径上执行，绝不在环境路径上执行。智能体写入的文件带写入时的标签（被污染时写入为 `untrusted`，否则为 `internal`）；局部编辑保留较低标签；智能体未写入的文件除非位于宿主机 `trustedFileRoots` 下，否则不可信。不带路径的搜索覆盖工作目录，并取其下最低的标签。`untrusted` 文件与目录树标签存放在 `taint_file` 域中且永不淘汰，重启后仍在；`internal` 标签在内存中，受 `maxTrackedFiles` 限制，被淘汰的按未标记读取。闸门给调用打上其参数所处污点级别的标记（`labelOf`），`memory_remember` 取该级别与当前级别中较低者存储。

**Shell 与程序。** 污点期间，`bash`、`pwsh`、`terminal_send` 与 `run_code` 均属于 `external-write` 出口（放宽 `sandbox_permissions` 时为 `environment-widen`），因为任意 shell 或程序文本都可能访问网络或外部目标。任何已执行的被污染 shell 或程序调用——即使运行中途报错退出——都会污染工作目录树（`taintTree`）、`args.workdir`（如有）、会话工作区根目录、包含它的宿主机 `trustedFileRoots` 根目录以及指向工作目录外的路径标记（含 `../` 父目录树），后续读取保持不可信，直到干净的整文件写入将其替换；未运行即被拒绝或驳回的调用不会污染这些目录树。读取方面，点名不可信文件（按 `args.workdir ?? cwd` 解析）的 shell 文本按读取该文件判断；间接路径（`~`、`$`、反引号、`*`、`?`、`eval`、`source`、`xargs`）无条件标为不可信；`dynamic: true` 运行时（例如 `NodePtcRuntime` 直接开放 `node:fs` 的 `run_code`）的结果始终标为不可信。

**出口闸门。** `tools/pre-execute` 监听器以 `prepend: true` 注册，使其他监听器无法抢先回答被污染的出口调用，并先对允许与批准路径调用 `next()`，因此更晚的拒绝仍然有效。后续监听器（例如 PreToolUse 钩子）返回的 `ask` 不算对污点决定的批准：闸门以自己的新鲜 `ask` 取而代之，并在污点文本之后附上该监听器的理由。`tools/execute` 监听器拒绝分发闸门从未运行的出口调用，即排在闸门之前的监听器未委托就回答了 `allow` 或 `ask` 的情形。被污染时闸门按顺序分类：已注册分类器给出的出口类别、`sinkTools`、工作区越界与技能定义路径规则（每个路径段先去掉 HFS+ 会忽略的 U+200C 等默认可忽略码位，再依次做 NFKC、完整大小写折叠和 NFKC，且已存在技能目录下的路径按设备号与 inode 匹配，因此 `ſkills` 或全角字母等写法同样命中；已存在的悬空符号链接会追溯到其目标，写入时的原路径与目标路径都会检查，链接环或过长的链接链会请求审批）、分类器的 `'routine'` 回答（后注册分类器给出的汇点类别仍优先）、MCP 声明，再检查 `effect === 'read'` 或精确 `routineTools`，否则归为 `unclassified-tool`。随后应用类别策略：`allow` 继续，`refuse` 返回带类型的拒绝，指明来源工具与安全的下一步，`approve` 注册 `ctx.approval.requireFreshApproval(sessionId, callId)` 并返回 `ask` 决定，由审批服务内联应答或经人工收件箱应答器应答。`freshApproval: true` 持久化在收件箱条目上，使该调用不受 `ApprovalService.unblockForSession` 影响（`danger-full-access` 与 `setPolicy('never')` 绝不会自动放行），在 `ui-approval`、`workspace-comms` 与 `InlineApprovalBar` 中省略 `pluginId` 并隐藏多轮范围，令 `human-inbox.decide` 拒绝非 `once` 范围，并使该条目跳过 `approveOpenMatching` 与 `autonomy` 的 `disposeAsyncCredits`。向收件箱描述审批失败时，调用按失败关闭直接拒绝。参数超过 `maxApprovalArgumentChars` 的调用会被拒绝。`origin` 为 `mcp-app` 的调用（由 `ctx.mcpApps.callTool` 从 MCP 应用 iframe 转发）无论 Session 处于何种级别，都按 Session 不可信来决定，原因记为 `an MCP App`；其标记的标签为 `untrusted`，其 MCP 结果与其他 MCP 结果一样降低 Session 的信任。该调用所属类别的显式 `allow` 出口策略或 `mcpSink: none` 同样让 MCP 应用调用不经询问直接运行。决定在执行器中作出，因此工具模式或提示词无法绕过。挂载 `ctx.autonomy` 时，`approve` 决定交给自治闸门：在 `Approve for me` 模式下由审核器决定，并告知其已读取外部文字；只有 `credential-use` 和 `capability-install` 始终询问人。

**出站。** 每次状态变化后，以及被污染会话的每次调用与结果之前，对该会话或其绑定常驻智能体的活动租约调用 `egress.setTainted(environmentId, tainted, reason)`，因此污点之后租用的环境同样被标记。加载插件时会按日志重新标记每个被污染的会话。标记按会话跟踪，因此一个会话的已验证输入不会清除仍被另一个会话污染的环境，本包也绝不清除并非自己设置的标记。释放插件或会话会清除其设置的标记。

**生命周期与失败。** 若 `taint` 在打开 `taint_file` 存储域期间卸载，错误路径会在重新抛出前关闭该域，避免其长期处于占用状态。若会话观测记录无法追加，会话在内存中保持不可信，直到收到已验证消息，并记录该失败。出站服务失败会被记录，且不会削弱闸门。

| 源文件 | 作用 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.taint`：状态、标签、出口闸门、出站信号 |
| [`src/projection.ts`](src/projection.ts) | `taint` 会话投影 |
| [`src/config.ts`](src/config.ts) | 配置模式与 `resolveTaintSpec` 默认值 |
| [`src/egress.ts`](src/egress.ts) | 按会话的出站标记 |
| [`src/files.ts`](src/files.ts) | 分域文件与目录树标签、宿主机规范路径 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [自治子系统](../../../docs/subsystems/autonomy.zh.md#taint-and-sinks)：污点与自治级别的关系。
- [环境出站](../environment-egress/README.zh.md)：本包切换到的 `strict` 姿态。
- [自治包](../autonomy/README.zh.md)：污点复用的输入信任标签。

<a id="model-experience"></a>
## 模型体验

### 污点与出口闸门

#### 模型看到什么

本包不注册任何提示文本或模型工具。被拒绝的出口调用返回名称为 `TaintSinkRefused`、错误码为 `TAINT_SINK_REFUSED` 的工具错误，指明工具名、其出口类别、结果携带不可信输入的来源工具，以及下一步（请用户发送新消息）。需要询问的调用会显示携带完整调用的审批问题，被驳回时返回标准的驳回结果。

#### Token 影响

对提示词与工具模式无直接 token 影响。一次拒绝或驳回增加一条简短的工具结果。

#### KV 缓存影响

本包不追加或修改系统提示词及历史会话消息，既有提示前缀保持可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **批准仅限内联。** 非前台轮次中，`approve` 策略沿用现有审批路径（常驻智能体使用人工收件箱应答器）；在稍后决定后恢复调用的收件箱续接属于 S8-2。
- **工具参数只做标记而非追踪。** `labelOf` 记录调用所处的污点级别；本包不追踪每个参数字节来自哪个输入。
- **`lsp` 悬停文本不可信。** 悬停返回定义该符号的文件中的文档注释文本，结果不会指明该文件，因此每个带文本的悬停都会降低级别；位置结果只含 URI 与范围，不会降低。
- **技能目录是固定的名称列表。** 对 `.agents|.claude|.dsh/skills` 的写入按折叠大小写、Unicode 兼容形式与规范化写法的方式设闸，但工作区内技能提供方的 `customSkillDirs` 条目不会归为 `capability-install`；其中由智能体写入的技能在读取时仍为不可信。
- **其他可信根下的 shell 目标不被追踪。** 经人工批准的受污染 shell 调用只标记包含 `cwd`、`workdir` 或工作区根的目录树，并把 `cwd` 之外的路径记号按文件标记；通过持久 shell 的 `cd`、带自有 `cwd` 打开的终端或 `$VAR` 路径写入另一个 `trustedFileRoots` 条目下的文件，可能读作 `internal`。
- **排在闸门之前的监听器得到分发拒绝而非批准。** 其他插件在本插件之后以 `prepend: true` 注册 `tools/pre-execute` 监听器，并且未委托就回答被污染的出口调用时，该调用会在分发处以 `TaintSinkUngated` 被拒绝；绝不会按该监听器的回答运行。
- **shell 与程序的文件追踪取保守策略。** 被污染的 shell 与 `run_code` 调用会污染工作目录、`workdir`、工作区根目录、包含它的宿主机 `trustedFileRoots` 根目录以及指向工作目录外的路径标记（需干净的整文件写入才重新标为 `internal`），间接路径标记始终不可信，`dynamic: true` 运行时的结果始终不可信；宿主机无法解析远程或容器环境内的符号链接。
- **被淘汰的 internal 标签按未标记读取。** 超过 `maxTrackedFiles` 后最旧的 `internal` 标签被丢弃，该文件除非位于宿主机 `trustedFileRoots` 下否则按不可信读取；`untrusted` 文件与目录树标签会持久保留。
- **在运行中的调用内租用的环境从下一次闸门或结果起才被标记。** 环境服务不发出租约事件，因此恰由该调用首次租用并使用的环境，在该调用结束后才被标记为 `strict`。
- **只有会话控制器会记录所有者提示。** 不经控制器而经 CLI、SDK 或 ACP 进入的提示不是所有者输入，不会清除污点。
- **经过两个已有符号链接的路径按调用时解析的结果分类。** 第一个链接只有在同一调用中的后续写入之后才能解析时，闸门按调用运行前解析到的位置对路径分类，因此该写入之后实际到达的目标可能与分类时的目标不同。
- **宿主机路径解析不完整时报告为 `capability-install`。** 宿主机无法完整解析路径时，该调用被分类为 `capability-install` 并询问；该分类先于任何 `external-write` 分类报告。
- **无智能体的工具执行直接放行。** `ctx.taint` 按会话追踪状态，因此 `exec.agent === undefined` 的直接 `ctx.tools.execute` 调用没有可检查的会话。
- **外部子智能体后端出站受控且入站不可信。** 污点期间向未分类子智能体工具的出站委派会触发询问（`unclassified-tool`），其入站返回作为不可信投递消息到达。
- **召回的历史整体视为不可信。** 每次 `history_recall` 的结果都会把级别降为 `untrusted`，即使被召回的片段只含个人输入与框架文本；本包不计算被召回事件的最低信任度，因为日志不为挂载本包之前的工具结果保存逐事件标签。若某工具的提供方既不在此处声明其输出，也不注册标注器，则它不改变级别，因此返回外部内容的插件必须把名称加入 `untrustedTools` 或注册标注器。
- **`bus_list_threads` 与空 `bus_thread_read` 不可信。** 线程主题由发送方选择，因此列表与空线程总会降低级别；非空线程读取仅在每封信封都带有 `internal` 标记时才是 `internal`。
- **框架上下文为 internal。** 一轮中首次模型请求之后，级别至多为 `internal`，因此 internal 的召回或文件读取不会新增记录。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
