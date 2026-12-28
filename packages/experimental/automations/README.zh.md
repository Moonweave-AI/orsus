---
description: "Space 自动化引擎：触发器、条件，以及数据、智能体与外部三类动作，派发时重新检查授权人。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-automations

[English](README.md) | 中文

## 概述

`ctx.automations` 保存自动化规则，并在 Space 中发生事件时运行它们。规则包含授权主体、一个触发器、可选条件和一组动作。数据动作通过 Space 修改记录，智能体动作通过职责准入请求常驻成员，外部动作只有在授权人批准后才调用 MCP 工具、HTTP 端点或 A2A 对端。`a2a-call` 把动作中的常驻成员作为 `actor` 传给 A2A 客户端。当人们希望 Space 对记录、评论、定时或 webhook 事件作出反应，而不依赖模型决定是否行动时，选用本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

保存规则时会同时保留修订历史和最新内容。恢复旧版本会创建新版本，并校验操作人看到的当前版本。

规则可以带可选的 `binding`，指向组织团队或聊天频道。它是目录元数据：匹配、授权和派发都忽略它。省略 `binding` 的更新保留原值，`null` 清除它。

### 何时使用

当页面、数据库或项目需要携带规则时选用，例如“任务变为完成时通知负责人”或“每周一请分析师常驻成员写一份摘要”。其他包调用该服务。本包注册自动化创建、列举和更新工具。它注册 `a2a-call`、`mcp-call` 和 `http` 执行器。`a2a-call` 在 `ctx.a2aPeers` 存在时调用它。`mcp-call` 调用已为配置好的 MCP 服务器发布到 `ctx.tools` 的工具。`http` 调用 `httpAllowedHosts` 中的主机名；空名单拒绝所有主机。会话未记录空间时使用已绑定且活跃的智能体所属的空间。`$local` 需要经验证的组织绑定。`automation_list` 返回已绑定的智能体 ID。`ask-resident` 预算包含输入和输出令牌。送达回执指向接受指令的会话，任务是否完成需查看该会话的回复。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-automations'
  config:
    maxRulesPerScope: 100
```

插件需要 `storageDomain`、`duties`、`humanInbox` 和 `spaceRegistry`。每个字段都有默认值。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxRules` | 1000 | 已存储规则的上限。 |
| `maxRulesPerScope` | 100 | 每个范围页面已存储规则的上限。 |
| `maxActionsPerRule` | 10 | 一条规则的动作数上限，范围 1 到 100。 |
| `maxConditionNodes` | 50 | 一条规则的条件节点数上限，分组也计入。 |
| `maxConditionDepth` | 4 | `all` 与 `any` 分组的最大嵌套层数。 |
| `maxTextChars` | 8000 | 单个自由文本字段的字符上限，例如指令或通知文本。 |
| `maxArgsChars` | 8000 | `mcp-call` 参数序列化后的字符上限。 |
| `maxRunsRetained` | 5000 | 已存储运行记录的上限，先删除最旧的已结束运行。 |
| `maxScopeDepth` | 16 | 将记录匹配到规则范围页面时检查的祖先层数上限。 |
| `loopWindowSeconds` | 60 | 限制同一规则对同一记录触发频率的窗口，单位为秒。 |
| `maxFiresPerRecordInWindow` | 5 | 该窗口内同一规则对同一记录最多启动的次数；之后的事件记为 `skipped`。 |
| `scheduleTickSeconds` | 60 | 检查 `schedule` 规则的间隔，单位为秒。 |
| `agentWaitMinutes` | 60 | 智能体的工作已达上限时，交给它的请求最多等待多少分钟。等待期间该次运行保持进行中，其他规则照常执行。设为 `0` 时不等待，直接记为未接收。 |
| `agentRetrySeconds` | 20 | 两次尝试交接等待中请求的间隔，单位为秒。 |
| `scheduleTimeZone` | `''`（Host 系统时区） | 创建者未指明时区时，随 `schedule` 规则保存的 IANA 时区。 |
| `dueScanMinutes` | 15 | 扫描到期记录的间隔，单位为分钟。 |
| `maxDueRecordsPerScan` | 500 | 一次扫描中为一条规则检查的到期记录数上限。 |
| `externalTimeoutSeconds` | 30 | 外部执行器的调用被中止前可运行的秒数。 |
| `approvalExpiryHours` | 72 | 外部动作的批准请求失效前的小时数。 |
| `failureAlertWindowMinutes` | 1440 | 同一规则修订版本、同一原因的失败运行共用一条未处理收件箱提醒的分钟数。 |
| `httpAllowedHosts` | `[]` | `http` 动作可以调用的精确主机名。空名单拒绝所有主机。 |
| `httpTimeoutSeconds` | 30 | `http` 动作被中止前的秒数。 |
| `httpMaxBodyBytes` | 1000000 | `http` 请求或响应体的字节上限。 |
| `httpCredentialRef` | 空 | 作为 bearer token 发送的凭据引用。空值不发送凭据。 |
| `webhookSecrets` | `[]` | `space` 与 `secret` 组成的列表，密钥至少 16 个字符。Webhook 或 OneBot 请求须在 `X-Orsus-Webhook-Secret` 中或以 Bearer 令牌携带其中一个，且只能到达该空间的规则。成员在“自动化”页面为自己的空间创建密钥（`webhookSecret`）；它保存在 `ctx.credentials` 中，只显示一次，且只有空间的所有者或管理员可以更换。OneBot 客户端也可以改用它对请求体签名（`X-Signature`）。两者都没有的请求返回 401。 |

### 使用服务

该服务是供受信任 Host 插件使用的进程内能力。修改规则的操作接收带有编辑主体的 `AutomationEditor`；本包信任调用方传入真实主体。

将会话已记录的 `AutomationProposalId` 传给 `create`，批准与规则和修订在同一事务中写入。`discardProposal` 记录放弃决定。每位审核者的首次 `AutomationProposalDecision` 在规则删除后仍会保留。

| 成员 | 用途 |
|---|---|
| `create` / `update` / `remove` | 管理已存储规则。只有规则的授权人可以编辑，且该主体必须对范围页面有写权限。新规则默认停用，除非 `enabled` 为 true。 编辑或删除已显示的规则时，将用户看到的修订号传给 `update` 或 `remove`。事务写入前会检查当前授权人、范围页面权限和预期修订号。 |
| `get` / `list` | 读取一条规则或某个范围页面的规则，包括适配后的 Space 自动化。 |
| `ingest(event, only?, authorize?)` | 把 `AutomationEvent` 派发给所有匹配的已启用规则，并返回产生的运行记录。`only` 限定考虑的规则，`authorize` 在每条匹配规则自己的队列内以规则 id 调用，返回 false 则跳过该规则。对同一规则重复同一事件 id 不会启动第二次运行。 |
| `test(id, event)` | 报告样例事件是否匹配、条件是否通过、哪些动作会运行，以及是否有动作要等待批准。它不写入、不投递、不发送。 |
| `runs({ ruleId?, since?, until?, status?, limit?, cursor? })` / `onRun` | 按从新到旧读取运行历史，或观察已存储运行的变化。`runCursor(run)` 给出某次运行之后的游标。 |
| `stats(id)` | 规则的最近一次运行及近 30 天运行次数，旧运行被清理后仍照常统计。 |
| `registerExecutor(kind, executor)` | 注册一种外部动作的提供方。插件注册 `a2a-call`、`mcp-call` 和 `http`。执行器可用 `missingService()` 报告缺失的 Cordis 服务。每种类型一个执行器，返回注销函数。 |

本包自己转发 Space 的变化：`space/record-event` 变为 `record.created`、`record.status.changed`、`record.property.changed`、`comment.created` 或 `record.button`，`space/comment-mentioned` 变为 `mention`。`space/group-message` 变为 `chat.message`，只发给授权人在该群组中的规则；智能体的消息和私信从不转发。Space 页面之外的记录由其拥有者用 `attachRecords` 接入并调用 `ingest`：`workspace-work` 为任务这样做，任务因此有 `record.created`、`record.status.changed` 和 `record.due`。`set-property`、`move` 和 `assign` 只修改页面；对这类记录，其回执为 `skipped`。HTTP 路由产生 `webhook` 事件，OneBot 路由产生 `chat.message`。随附的包都不发送 `signal` 事件。已存储的 `signal` 触发器仍可读取，引擎仍会匹配 `ingest` 调用方提供的此类事件；Web 编辑器不会创建这类触发器。

挂载 `ctx.tools` 时，智能体窗口拥有 `automation_create`、`automation_list` 和 `automation_update`。智能体创建的规则属于操控该 Session 的成员，并记录其 `origin`（Session，以及存在时的常驻成员）；`list(scopePage, { sessionId, agentId })` 按窗口读取。`automation_create` 用一张批准卡片（名称、时间、执行者、内容）询问成员，允许后规则即开启；无法询问任何人（批准策略为 `never`），或规则会操作已连接应用等外部服务时保持停用。`ask-resident` 动作可指定接收结果的 `page`，智能体步骤默认交给发起调用的常驻成员。会话工具提交的修改通过引擎的 `onDraftChange` 发布，无需等待首次运行。成员可用 `approveExternal` 持续批准外部操作。智能体只能修改或删除停用的规则。修改触发器、条件或动作会撤销持续批准。智能体可单次运行已启用的内部规则。`dryRun(rule, editor, event?)` 说明未保存规则的每个动作会做什么；应用调用只做准备，从不执行。若会话没有空间，已绑定且活跃的常驻成员提供所属空间。`$local` 章程需要已核实的组织绑定。`automation_list` 返回已绑定的常驻成员标识。`ask-resident` 预算合计输入和输出令牌。送达回执指明接收指令的会话，是否完成需查看回复。要向已有文档追加不重复的来源，常驻成员通过 `workspace_act` 调用 `appendDocSources`，传入 `{ id, items: [{ sourceUrl, text }] }`，按来源网址去重。以回执的 `added`、`skipped` 和 `headRevisionId` 核对追加数量、跳过数量和文档版本。

频道值 `orsus:reply-draft:<群组 ID>` 将回复草稿限定在一个群组内。只有该群组已保存的成员消息能触发规则，消息到达时授权人和智能体都须在群内。唯一的步骤让智能体在工作会话中拟稿，权限上限为 L1，附带群组和原消息 ID。手动运行、通用事件接入和 OneBot 均不能代替该来源。普通频道名和未限定频道的规则保留原有匹配方式。

<a id="understand-the-implementation"></a>
## 理解实现

### 规则

规则包含 `scopePage`、`authorizer`、`name`、`trigger`、`conditions`、`actions`、`enabled` 和 `revision`。当记录是范围页面本身或位于其下（在 `maxScopeDepth` 个祖先之内）时，记录事件匹配该规则。不带记录的事件在未指定范围页面或指定的是该规则的范围页面时匹配。`scopePage` 与 `authorizer` 不会改变；要迁移或改派，请新建规则。每次修改都会提高 `revision`。

| 触发器 | 参数 | 事件数据 |
|---|---|---|
| `record.created` | 无 | 无 |
| `record.status.changed` | 可选 `from`、`to` | `from`、`to` |
| `record.property.changed` | `propertyId` | `propertyId`、`from`、`to` |
| `record.due` | `leadMinutes` | `leadMinutes`、`dueAt` |
| `record.button` | `propertyId` | `propertyId` |
| `comment.created`、`mention` | 无 | 无 |
| `chat.message` | 可选 `channel` | `channel` |
| `form.submitted` | 可选 `formPageId` | `formPageId` |
| `signal` | 可选 `entity` | `entity` |
| `webhook` | `hook` | `hook` |
| `schedule` | `everyMinutes` | `rule` |
| `integration` | `connection`、`trigger` | `connection`、`trigger`、`title`、`subject`、`url`、`actor` 以及变更的字段 |

### 条件

条件是一棵树。`all` 在每个子条件都通过时通过，空的 `all` 通过，空的 `any` 不通过。叶子条件有 `property`（`eq`、`neq`、`contains`、`gt`、`gte`、`lt`、`lte`、`empty`、`not-empty`；`$status`、`$assignee` 和 `$title` 表示系统字段）、`member`（记录的 `assignee` 或 `creator`，或事件的 `actor`，在给定列表中）、`label`（记录标签满足 `any`、`all` 或 `none`）和 `time-window`（在指定 UTC 偏移下的星期与一天中的分钟；开始晚于结束的窗口跨越午夜）。需要事件所没有的记录的测试会失败。条件未通过时不启动运行，也不留下记录。

### 动作与派发

动作按顺序运行，遇到第一个 `failed` 或 `denied` 动作即停止；之后的动作得到 `skipped` 回执。同一范围页面的运行按到达顺序串行。带有 `failed` 动作的已结束运行（包括重启后记为失败的运行）会向规则授权人发布来源为 `automations` 的收件箱 `alert`，除非规则设置了 `notify: false`；只有当提醒尚未处理，且规则修订版本、`failureAlertWindowMinutes` 起始时间窗和诊断信息（不计 UUID、时间、长十六进制标识和长数字）都相同时，失败的运行才共用一条提醒。提醒处理后再次失败会发布新提醒。提醒以规则名称为标题、以它报告的首次运行的诊断信息为正文，标题文案由阅读它的客户端按其语言生成。收件箱无法更新已发布的事项，因此提醒不显示次数和之后的诊断信息；运行历史保留每一次运行。收件箱拒收时只上报该错误，运行记录不变。

| 动作 | 行为 |
|---|---|
| `set-property`、`move`、`assign` | Space 以授权人身份对事件的记录执行修改。 |
| `create-record` | Space 在 `parentId` 下或范围页面下创建一个 `content` 或 `task` 页面。 |
| `notify` | 以授权人名义向所列人员发送一条收件箱 `reminder` 条目。 |
| `ask-resident` | 通过 `ctx.duties.deliver` 向该常驻成员投递类型为 `automation` 的 `TriggerEvent`。事件带有包含 `autonomyCap`、`budgetCap` 和 `permission`（`ask`、`auto` 或 `full`；未声明的步骤按 `auto` 即“帮我批准”运行，回复草稿按 `ask`）的 `limits`。权限由人在规则页面选择，智能体不能给规则 `full`。只有本机所有者或空间的所有者、管理员可以保存 `full`；规则授权人无权授予时，规则按 `auto` 运行，运行记录会说明。早期版本默认写入的 `budgetCap` 65536 按 2000000 投递。职责准入会丢弃为 0 的预算上限，正的上限用完后 `ctx.autonomy` 不再允许任何动作，并在 follow-up 之前通过 `ctx.autonomy` 装上权限和词元额度。事件保留其信任级别，记录和事件文本被框定为数据。 |
| `mcp-call`、`http`、`a2a-call` | 见下文。 |
| `app-call` | 以授权人身份、按连接的规则，通过 `ctx.integrations` 调用已连接应用的 `operation`。`input` 中的 `{{event.<field>}}` 只替换一次为事件取值，从不求值。 |

每个动作派发前，引擎都会核对当前规则修订、记录是否仍在规则范围内、授权人的源记录读取权限以及范围页面写权限。数据动作还会检查目标写权限，Space 则会在自己的写入队列中再次检查权限。动作被拒绝后，同一运行的后续动作会停止。Space 要求人工预览的属性修改会失败；自动化无法确认预览。

### 外部动作

创建含有 `a2a-call` 的规则、启用它、修改它的动作，或在启用状态下保存它，需要 `ctx.a2aPeers.sendMessage`。`mcp-call` 与 `ctx.tools.execute` 同理。停用规则，以及重命名保持停用的规则，不需要这些服务。缺少所需服务时，保存会以 `AutomationServiceUnavailable`（`code: 'service-unavailable'`）拒绝，已存储的规则和修订保持原样。已保存的动作在应当运行时若缺少服务，会记录指出该服务的失败回执。恢复服务或替换动作后即可启用规则。

外部动作只有在 `ctx.autonomy` 对规则授权人放行后才会运行。动作类别是 `external-send`。常驻智能体的允许级别来自其章程；人没有章程，因此其授权的规则只受类别策略约束。允许级别 0 会拒绝该动作，已保存的摘要也不例外。更高的允许级别仍需要 `approveExternal: true` 保存的摘要，或一次新的收件箱批准。没有该批准时，引擎向授权人的收件箱发布一条 `approval` 条目，回执为 `pending-approval`，运行保持打开。规则页面所在空间的现任所有者也会收到该条目，以便在授权人无法处理时拒绝它；收件箱只允许授权人批准。引擎会在条目存在之前存储该请求及其等待回执。拒绝或过期会把回执标为 `denied`。一次性批准只适用于原运行的规则修订，派发时再次核验启用状态、授权人及其当前页面权限。执行器运行前，引擎会保存一条执行声明。完成提交失败时，恢复把远程结果记为不确定，并且不会再次发送，除非执行器设置了 `idempotent`，那时会用同一个 `idempotencyKey` 重试。每次调用都会收到规则 id、运行 id、授权人、该键和 `AbortSignal`。关闭开始后引擎不再启动调用，`close()` 会等待所有已启动的执行器结束，包括已超时的执行器。超时或中止会记录远程结果不确定。`a2a-call` 把动作中的常驻成员作为 `actor`，并把该信号传给 `ctx.a2aPeers.sendMessage`。`http` 动作只接受不含内嵌凭据的 `http` 和 `https` URL，且主机名必须在 `httpAllowedHosts` 上。`mcp-call` 使用公开工具名 `mcp__<server>__<tool>`。


引擎建立批准索引后会再次读取收件箱决定，因此原运行仍在保存回执时作出的决定也会在当前进程处理。已批准的动作若其 MCP 服务器、A2A 对端或已连接应用尚不可用（例如刚启动时），会等到可用或请求过期为止。

`app-call` 不经过自主性门禁，由连接决定每次调用：被禁止的操作拒绝执行，允许的直接执行，需要询问的操作要么使用成员保存规则时给出的批准（绑定连接、操作和未填值的输入），要么在收件箱中展示确切内容后批准。修改触发器、条件或动作会撤销已保存的批准。连接自身账号造成的变更不会启动规则，已启用的规则会让其连接保持监视。没有 `ctx.integrations` 时无法保存此类规则，已保存的规则报告 `unavailable`。

标注 `requireApproval` 的操作不能使用保存规则时的批准。每次事件都会把替换后的输入、操作和连接送至收件箱。恢复执行时，系统核对预览和授权人的单次决定。已有授权额度、内容变更或输入摘要不一致都会阻止调用。

`approvalAuthority(itemId)` 返回待处理外部操作审批背后的当前授权人和范围页面，供决策界面重新检查。

### 现有 Space 自动化

Space 的属性自动化和按钮触发器在 `list` 与 `get` 中显示为只读规则，id 为 `legacy:<触发器 id>`，没有动作；`origin.agentId` 指出 Space 在该行评论中提及的 AI 成员。Space 仍像以前一样运行它们，引擎从不派发它们，所以不会重复触发。授权已失效的触发器显示为停用。

### 运行记录

同一规则的所有运行都投递到同一个常驻成员会话，该会话以规则命名并保留在导航中。运行仍未结束而该会话正在工作时视为运行中。每次派发会在任何动作开始前存储一条 `automation_run`，并为每个动作记录回执。重启时仍处于 `running` 的运行在下次启动时按已存储的回执修复：没有回执时标为 `failed`，条目从未投递的请求变为失败回执。其动作不会重复执行。仍在等待处理的其他批准可以单独结算。结果有 `succeeded`、`partial`、`failed`、`denied`、`skipped`（循环保护或 `skip` 重叠策略）、`cancelled`（`cancel` 重叠策略）和 `pending-approval`。每条回执记录 `durationMs`，`ask-resident` 回执还记录其启动的 `sessionId`。被准入推迟的 `ask-resident` 动作不影响运行成功，因为常驻智能体稍后会接收。被准入丢弃的动作视为失败：运行为 `failed`，若其他动作已有进展则为 `partial`，授权者会收到失败提醒。循环保护限制同一规则在 `loopWindowSeconds` 内对同一记录启动的次数。该规则的 `create-record` 动作创建的记录共用源记录的额度，从而停止新页面的级联。

`ask-resident` 运行在代理轮次结束前保持 `running`。指定了页面的步骤在页面发生变化，或代理调用 `automation_nothing_new`（记为 `nothing-new: <原因>`），或 `appendDocSources` 发现页面已有全部条目（记为 `already-there`）时成功；否则以 `page-not-written` 失败。会话投影 `automationAgentWork` 保存每个已投递请求的结果。

### 定时器

`schedule` 规则采用一种计时：`everyMinutes`（按纪元对齐）、`weekly`（星期集合加当天的分钟数，按 `utcOffsetMinutes`）或五段式 `cron` 表达式（按 `utcOffsetMinutes`）。调用方可以省略 `utcOffsetMinutes`；若同时没有 `timeZone`，规则按所替换规则的时区保存，否则按 `scheduleTimeZone` 保存。明确给出的 `0` 表示 UTC。`weekly` 和 `cron` 还可以给出 IANA 时区 `timeZone`，此时以它代替偏移并跟随夏令时：切换时重复的本地时间只触发一次，被跳过的本地时间当天不触发。纯函数 `nextFire`、`nextFires` 和 `firesBetween` 计算触发时间，并从 `/types` 导出，因此编辑器预览的时间与引擎使用的相同。引擎每 `scheduleTickSeconds` 检查一次，每个时段只触发一次；Host 停机期间错过的时段不会补发。

`overlap` 决定同一规则的上一次运行仍未结束（运行中或等待批准）时新运行的行为：`allow` 并行运行，`skip` 记录一次 `skipped` 运行（定时触发的默认值），`queue`（其他触发的默认值）在范围队列中排在上一次之后，`cancel` 将上一次结束为 `cancelled` 并使其待处理批准过期，然后运行。`previewRunNow(id)` 与 `runNow(id, editor, confirmedRevision)` 为授权人手动启动一次运行，不匹配触发器和条件；授权、重叠策略、回执和批准与事件运行相同，运行记录 `manualBy`。`ownerAgentRule` 与 `recurringTaskRule` 构造负责人智能体（带 `autonomyCap` 的 `ask-resident`）和周期任务（`create-record`）的标准规则；`creatingRun(pageId)` 找到创建某条记录的运行。存在 `ctx.humanInbox` 时，`@moonweaveai/orsus-schedule` 的 `schedule/reminder-delivered` 事件会向每位提醒参与者发布一条 `reminder` 收件箱条目。`record.due` 规则每 `dueScanMinutes` 扫描范围页面的记录，并对每条记录、每个到期时间和每个提前量只触发一次。

### 存储

第 3 版 `automation_rule` 保存规则、修订记录和提案决定。第 3 版 `automation_run` 保存运行记录、按收件箱条目索引的待处理动作和按规则索引的 `rule_stats`。旧记录缺少可选计数器 `runRevision` 时从零开始。每次保存运行变更时，同一事务都会递增计数器，包括运行结束和审批结果。清理历史不重置计数器。旧版严格读取器无法读取已更新的计数器。打开第 1 或第 2 版存储时会逐版本迁移原有记录。

<a id="further-exploration"></a>
## 延伸阅读

- [`space`](../../workspace/space/README.zh.md) 提供记录、访问检查和本包消费的事件。
- [`duty`](../duty/README.zh.md) 准入 `ask-resident` 动作投递的触发。
- [`human-inbox`](../human-inbox/README.zh.md) 保存批准和提醒条目。

<a id="model-experience"></a>
## 模型体验

### 自动化规则

#### 模型看到的内容

具备工具权限的智能体可以看到创建、列举和更新自动化的工具声明。起草会话不能调用工具。收到 `ask-resident` 触发的常驻成员会看到来自 duty 包的一条 `duty-trigger` 消息；文本写明规则、指令、请求的限制，以及位于不可信数据框内的事件文本。

#### 词元影响

每个被投递的 `ask-resident` 动作会增加一条触发消息的文本，其长度受指令长度和每个值约 2000 字符的框定事件摘录限制。工具声明和结果也会消耗词元。

#### KV 缓存影响

触发文本作为新的用户消息追加，不改变已可复用的提示前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- `ctx.autonomy` 不存在时，无法装上限的 `ask-resident` 动作会被丢弃。正的 `budgetCap` 限制整次运行的词元，涵盖为它服务的每个轮次，在批准之后或重启之后也一样；用完后 `ctx.autonomy` 不再允许任何动作，但已在进行的模型响应仍会完成。一直调用被拒绝工具的运行会结束，运行记录会说明是令牌上限还是拒绝让它结束的。
- 部署方必须提供 `ctx.a2aPeers` 才能使用 `a2a-call`。随附的配置档均未提供该服务。Web 编辑器提供智能体、通知、HTTP 和 MCP 动作。设置了凭据引用却无法解析密钥时，`http` 失败关闭。
- Space 的属性自动化和按钮会被列出，但不能通过本服务编辑。
- `notify` 动作发送收件箱提醒，而不是 Space 页面通知。
- 不支持动作取值的文本模板；`set-property` 和 `notify` 按存储的文本原样使用。
- 随附的包都不发送 `form.submitted` 事件；由其拥有者调用 `ingest`。
- 数据动作只修改 Space 页面。由任务触发的规则可以询问智能体、发送通知或对外调用，但不能设置任务的属性。

### 开发备注

<details>
<summary>维护者的工作背景——点击展开</summary>

无。

</details>
