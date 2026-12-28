---
description: "面向常驻 agent 的人类收件箱：带依据的条目、人类决定、仅追加的审计日志，以及终端审批应答者。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-human-inbox

[English](README.md) | 中文

## 概述

`ctx.humanInbox` 为人类排队条目，记录他们的决定，并把每次投递与决定追加到审计日志。常驻 agent 与其他包投递草稿、审批、申请、提议、提及、指派、提醒、简报与告警，每个条目都附带其依据。只有人类收件人才能批准、驳回或确认条目。本包还为常驻 agent 注册终端 `approval/request` 应答者。当自主工作必须等待并留痕一个人的决定时，请选用本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

当常驻 agent 的行动需要人类决定（审批、待审草稿、招聘申请），或常驻 agent 需要把应保留在队列中的信息告知人类时，请选用本包。其他包通过服务定义投递；包内应答者覆盖 user-approval 瀑布。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-human-inbox'
  config:
    approvalTtlMinutes: 1440
    fallbackApprovers:
      - owner
```

插件需要 `storageDomain`、`residents` 和 `residentBindings`。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `urgencyPhrases` | `urgent`、`immediately`、`right now`、`act now`、`asap`、`do not tell`、`don't tell`、`before anyone notices` | 不区分大小写的短语，比较前先做 Unicode 兼容折叠、移除不可见格式字符并合并连续空白；标题或正文含其中之一的 `approval` 条目在投递时被拒绝（ADV-09）。归一化后为空白的短语会阻止插件启动。 |
| `approvalTtlMinutes` | `1440` | 应答者发出的审批无人回应时，多少分钟后过期并被驳回。 |
| `continuationGrantMinutes` | `60` | 被挂起激活的已批准延续保持可用的分钟数；期间未使用则关闭。 |
| `expirySweepSeconds` | `30` | 对未决条目做过期清扫的间隔秒数。 |
| `auditPageSize` | `500` | 审计流读取在查询未设置 `limit` 时返回的记录数。 |
| `auditEnvironmentPathRoots` | `/workspace`、`/home/agent`、`/cache` | 环境内部的绝对 POSIX 路径。审计文本可写出这些路径下的路径（例如接管中触及的文件）；其他绝对路径都是 Host 路径。 |
| `auditRetentionDays` | 未设置 | 审计流记录保留的天数。过期清扫会删除更早的记录且始终保留最新一条；未设置则保留全部记录。 |
| `fallbackApprovers` | `[]` | 常驻 agent 的章程升级对象不含人类时，接收其审批的主体。 |

提供方通过可选只读服务属性 `urgencyPhrases` 公开配置短语的副本，供消费者检查其他条目种类。

### 使用服务

`postSystemAlert({ source, incidentId, to, title, body, basis? })` 按来源和事件 id 原子保存一条带来源归属的警报及系统审计记录。并发重试返回首次保存的条目，即使人类已处理该条目，也不会重复创建条目或审计。可信调用服务必须在发布前解析当前获授权的人类收件人。事务失败时不创建任何记录，可用相同 id 重试。

| 成员 | 作用 |
|---|---|
| `post(item)` | 将条目加入队列，返回带 id、`open` 状态与 `createdAt` 的条目。拒绝字段无效、标题空白、已到期或过期的条目，以及带催促的审批。 |
| `decide(id, decision, actor, note?, authorize?, scope?)` | 把未决条目处理为 `approved`、`rejected` 或 `done`。决定者必须是条目的人类收件人；对 `approval`，决定者还必须是审批人。审批把 `scope`（`once`、`session`、`hour` 或 `always`，缺省为 `once`）记录在条目和审计记录上。 |
| `get(id)` / `list(principal, section, page)` | 读取单个条目，或按时间倒序列出某人的条目，可按分区与状态过滤。 |
| `describeToolApproval(detail)` | 把插件和参数附到一次调用的审批事项上，并返回一个凭据：人类批准该事项后 `approved()` 为真；`release()` 丢弃该描述。 |
| `suspendToolCall(suspension)` / `consumeContinuation(query)` | 将无人值守激活的工具调用保存为带延续的 `approval` 条目，并对已批准的相同调用放行一次。见[延续](#continuations)。 |
| `audit(id)` | 按追加顺序读取条目的审计记录。 |
| `auditStream.append(record, options?)` / `auditStream.read(query?)` | 向只追加审计流追加记录并读取。见[审计流](#audit-stream)。 |
| `onChange(listener)` | 观察 `posted`、`decided`、`expired`、`reopened`、`rerouted`、`read`、`answered`、`acted`、`deferred`、`restored` 变更；返回注销函数。 |
| `answerQuestion(id, answer, actor, bridge)` | 经 Host 通往 `userQuestions.answer` 的桥回答未决 `question` 条目，再把它处理为 `done`。桥只接受等待结束后由会话延续的问题。 |
| `performAction(id, index, actor, perform)` | 经 Host 的 `perform` 回调执行未决 `alert` 的一个动作（重试调度或自动化运行的 `retry`，或 `reauth`），并把这次尝试审计为 `acted`。条目保持未决。 |
| `setRead(id, read, actor)` / `markAllRead(principal, section?)` | 只设置未处理事项的已读标记。已处理事项对所有收件人均视为已读，包括缺少标记的历史记录。标记按主体保存，不写审计记录；`list` 用 `unread` 过滤。 |
| `registerApproverPolicy(policy)` | 添加每个 `approval` 决定者都必须通过的检查。没有策略时，任何收件人都可以决定。 |

答复器发布的 `approval` 事项带有 `toolCall`：`sessionId`、`callId`、`toolName`，以及当请求方策略用 `describeToolApproval` 描述过该调用时的 `pluginId` 和 `arguments`（完整的参数 JSON 文本）。审批界面展示这些字段，并用 `decide(id, 'approved' | 'rejected', { kind: 'human', principal })` 结束事项；决定只适用于这一次调用。紧迫措辞检查不扫描 `arguments`。

`toolCall.similar` 说明长期允许还会放行什么；未带此字段的已存储项照常加载，需要单独决定的调用从不保留它。对带有该字段的镜像会话审批，收件箱决定会把 `session` 或 `always` 范围告知发起方，由发起方保存规则；镜像不会为整个工具保存授权。

条目种类为 `approval`、`draft`、`requisition`、`proposal`、`mention`、`assignment`、`reminder`、`brief`、`alert`、`question`。前四种以 `approved` 或 `rejected` 决定，`question` 以 `answerQuestion` 回答，其余以 `done` 确认。条目含 `to`（收件主体）、`from`（成员）、`title`、`body`、`basis`、`section`（默认为种类名）、`state`（`open`、`approved`、`rejected`、`done`、`expired`）、`createdAt` 与可选的 `expiresAt`。`basis` 保存条目旁展示的依据：`trigger`、`triage`、`facts`（事实 id）与 `diff`。

把超出自主级别的行动转为草稿的包，投递带 `basis` 的 `draft` 条目并通过 `onChange` 等待，自己从不做决定。agent 不能做决定：`decide` 拒绝任何不是人类收件人的决定者。

条目种类还包括 `question`，它携带一次 `ask_user_question` 调用的问题，回答后携带答案。`draft` 可带结构化的 `draft` 载荷（`to`、`subject`、`body`），`proposal` 可带 `review` 桥（`spaceId`、`taskId`、`attemptId`、`sessionId`），`alert` 可带 `actions`。`approval` 条目可带 `risk` 说明，其级别来自会话的沙箱模式（`read-only` 为低，`workspace-write` 为中，`danger-full-access` 为高），从不取自模型文本；当 Host 的风险策略给该调用定过级时，说明还带有其 `tier`（0 到 3），卡片显示为 `T3`。每个条目用 `readBy` 记录哪些主体已读。Host 撰写的通知还带有 `activity`（`verb`、`actor`、`title`、`meta`），客户端据此用读者的语言写出标题和正文；`title` 和 `body` 保存英文文本。自动化规则或自主策略写入的条目带有用途相同的 `wording`：以字典键和参数表示的标题及可选的正文。智能体请求工作区动作时，`approval` 条目带有 `request`：动作名称、以字典键和参数表示的请求，以及可选的后果。策略描述过的 `approval` 条目可带 `askedBy`：动作类别、自主级别、权限模式，以及是策略的哪一部分提出的询问。人把会话切换为完全访问时，该会话待处理的工具请求随之批准，需要重新决定的请求除外；规则启动时为自己的工作切换会话，不会批准任何请求。

已处理的条目把裁决存为 `decision`（`verdict`、`scope`、`by`、`at`）。已批准 `approval` 的 `scope` 告诉消费者批准的范围：收件箱自身只放行正在等待的那次调用，自主级别闸门把 `session`、`hour`、`always` 转为许可或章程变更。带 `freshApproval: true` 的调用（持久化在 `toolCall` 上或经 `describeToolApproval` 提供）绝不由已存许可或 `approveOpenMatching` 回答，`decide` 会以 `InboxDecisionInvalid` 拒绝 `once` 以外的任何范围，其决定也不存储任何常驻许可或章程授权。已决定的审批是最终的，不能撤销；只有个人 `done` 确认可重新打开。决定者给常驻 agent 写的已决条目附上非空备注时，收件箱把备注作为带日志的 `inbox_decision` 用户消息注入该常驻 agent 的 `inbox-decisions` 线程；投递失败会记录日志，决定仍然有效。当没有任何地方能保存所选范围时，工具草稿上的持久 `scope` 会以 `InboxDecisionInvalid` 被拒绝：由人撰写的草稿只接受 `once`，未指明 Session 的草稿不接受 `session`。由已存储的许可批准的条目（带 `allowance` 的 `approveOpenMatching`）把授予该许可的人记为 `by` 和操作者，决定与两份审计记录带 `storedAllowance: true`，`approval/decided` 带 `source: 'allowance'`。

`approval` 只能由审批人决定：组织空间（`organizationPagesSpace`）的活跃所有者或管理员、持有作者人设页的空间的所有者、作者章程升级中点名的人类，或配置的备用审批人。组织审批人也会收到每个审批。agent 从不决定。为某个人自己的账户请求批准的包，用 `registerApprovalOwner(owner)` 指明此人：只有此人可以批准该条目，其他审批人只能拒绝。章程修改只在新章程授予了所请求的工具或预设、而修改前的 `previous` 没有授予时，才会结清该 resident 未处理的 `approval`；其他修改不影响该请求。`memory-confirmation` 分区的 `proposal` 适用相同的审批人规则和紧迫措辞筛查，因为批准它会把已存储的事实提升为 `verified`。

Host 控制器必须向 `list` 和 `decide` 传入已认证的人类身份。向人类返回条目、审计记录或变更通知前，控制器必须验证此人是收件人。

如果人类权限可能在决定排队时被撤销，Host 控制器会向 `decide` 传入同步权限检查。Inbox 在事务开始时先检查权限，再读取或修改条目，包括将其标为过期。

风险第 3 级的审批条目，或其调用要求重新决定的条目，只能以 `once` 范围决定；`decide` 拒绝其他范围。未登录时，普通 Session 属于组织 Space 唯一的活跃 owner。账户登录时，若该账户是此 Space 的 owner、admin 或 member，Session 属于该账户，否则不做镜像。

`i18nTextSchema` 校验存储的字典键及其标量参数，供持久化此类文本的其他领域使用。

<a id="understand-the-implementation"></a>
## 理解实现

`revokeResident` 原子地使离职常驻成员发起的全部未决审批过期，保留审计条目，并将等待中的审批结果置为拒绝。重复调用不会改变已决审批和无关报告。`expireRetiredRequests(triggerPrefix, reason)` 让触发标识以给定非空前缀开头的未结决策过期，用于所属流程已移除的请求，并将其审批等待结果置为拒绝。

### 存储

`inbox_item` 存储域包含 `items` 表和仅追加的 `inbox_audit` 表。每次投递、决定或过期都在同一个事务中保存条目和对应的审计记录。审计按提交顺序记录行为者、时间和可选备注。两条记录提交后，观察者才会收到变更通知。 `setLater` 在同一事务内更新一个收件者的队列并写入暂存或恢复审计记录。事项的生命周期和过期时间保持原值，等待中的审批继续等待。`reply` 验证回复者和原始发件者，再保存新的提及事项及审计记录。

`snooze` 保存该收件者的暂存截止时间及审计记录。到点后读取时，事项会回到原分区，重启后仍按保存的截止时间生效。唯一收件者可通过 `reopen` 恢复尚未过期的 `done` 事项，且请求中的审计序号必须与当前确认记录一致。恢复记录关联这次确认。批准与拒绝均为终态。

`inbox_item` 的存储路由必须支持原子批量写入，例如 SQLite 和单文档 JSON。路由不支持时，插件加载失败。

### 过期

定时器每 `expirySweepSeconds` 清扫一次未决条目，`decide` 也会检查其处理条目的过期。过期条目为终态，并以 `system` 行为者记入审计。

### 审批应答者

`approval/request` 监听器先于普通审批监听器运行。只有 Session 链上没有常驻 agent 持久绑定时，它才委托给下一个监听器，因此常驻 agent 的子 Session 或分叉 Session 会向该常驻 agent 的人类请求审批。对已绑定的常驻 agent，它向章程升级对象中的人类或 `fallbackApprovers` 投递 `approval` 条目并等待结果。投递前会检查常驻 agent，返回 `allowed-once` 前会重新核验绑定和常驻 agent。

挂载空间注册表时，收件箱还会把决定所属空间的现任所有者加入每个未决的 `approval`、`draft`、`requisition` 或 `proposal`：在投递时、所有权变更后，以及启动时对已存储的条目执行。AI 成员的请求在其人设页面所在空间决定。人类发起的组织升级事项在首位收件人处于活跃成员身份的空间决定；若该收件人没有这样的空间，则使用发送者的空间。原收件人保留该条目，而身为收件人并不授予决定权限。新增收件人以 `rerouted` 变更呈现，不写审计记录。其他服务通过 `registerRecipientRouter(router)` 添加自己的收件人。

| 事件 | 应答 |
|---|---|
| 人类批准 | `allowed-once` |
| 人类驳回，或条目过期 | `rejected` |
| 请求被中止 | `cancelled`。已投递且仍未决的条目会过期，并写入一条 `system` 审计记录。 |
| 常驻 agent 不存在或已归档、授权时绑定已变更、没有人类收件人、存储失败或关闭 | `unavailable` |
| 理由含催促短语 | `rejected`；不存储任何内容 |

<a id="audit-stream"></a>
### 审计流

`inbox_item` 域的 `audit_stream` 表保存只追加的审计流：每次审批请求、决定、过期和延续放行各一条记录，以及其他包经 `auditStream.append` 追加的记录。记录含 `seq`（1、2、3，永不复用）、`at`、`kind`（`approval`、`egress-decision`、`capability-install`、`environment-lifecycle`、`environment-takeover` 或 `environment-control`）、`actor`、`subject`、一行 `summary` 和标量 `detail` 字段。审计流没有更新或删除操作。审批记录在改变条目的同一事务内提交，因此崩溃后审计流与条目不会不一致。`append` 取最新已存记录之后的序号，当该记录自身的 `seq` 与其位置不符时以 `AuditStreamRewriteRefused` 拒绝，所以 Host 重启后以及保留期限删除旧记录后顺序不变。`read` 按从旧到新返回记录，可按 `kind`、`subject` 和 `afterSeq` 过滤。

当文本为空或过长、含凭据值或 Host 绝对路径，或某个 detail 字段名像密钥时，`append` 以 `AuditStreamInvalid` 拒绝该记录。`auditEnvironmentPathRoots` 下且不含 `..` 段的路径不是 Host 路径。根据不可信输入（例如出站目标）生成记录的生产方传入 `{ redact: true }`：收件箱会把凭据值替换为 `[redacted-credential]`、Host 路径替换为 `[redacted-path]`，截断过长文本，把名称像密钥的 detail 字段改名为 `redacted-field-<n>` 且值为 `[redacted]`，然后存储记录，因此恶意取值无法让它所属的决定记录消失。`subject` 或 `summary` 为空仍会拒绝。`environment-takeover` 记录需要 `detail.phase`（`started` 或 `ended`）和 `detail.takeoverId`；`ended` 记录的 `summary` 说明人类做了什么。`environment-control` 记录需要 `detail.operation`、`detail.requestedBy` 和 `detail.reason`。审批记录写明条目、分区、工具和范围，不含条目文本或调用参数。[watchdog](../watchdog/README.zh.md) 根据已有事件追加环境生命周期事件与出站决定。

<a id="continuations"></a>
### 延续

`suspendToolCall` 发布一个带延续的 `approval` 条目：延续包含激活 id 与调用参数文本的 SHA-256。条目保存完整参数；同一 Session、工具和参数在条目仍打开时再次挂起，会返回该条目。没有任何调用在等待它，因此启动时的清扫不处理仍打开的延续条目。人类批准后，条目获得决定时间之后 `continuationGrantMinutes` 的 `validUntil`。`consumeContinuation` 在该窗口内找到同一 Session、工具和参数哈希的已批准条目，并在读取它的事务中写入 `consumedAt`，同时由 `continuation` 系统行为者记一条 `acted` 审计；第二次调用什么也找不到，Host 重启后同样如此。拒绝、过期和窗口失效都会关闭延续。`continuationStateOf` 返回 `pending`、`ready`、`consumed` 或 `closed`。通过 `post` 发布的条目不能带延续。

### 会话镜像

两个带 `prepend: true` 的监听器镜像普通会话在自己界面中应答的请求；它们总是用 `next()` 委托；先到达的收件箱决定或回答会结束该请求。没有常驻绑定的会话的 `approval/request` 会只向该会话的主体（组织空间唯一的活跃所有者，没有或有多个时不镜像）投递带 `mirrored: true`、`toolCall` 和沙箱风险说明的 `approval` 条目，会话私有文本不会到达管理员或其他所有者；条目按应答者的结果收尾（批准则批准，驳回则驳回，其他情形则过期），并写入 `system` 审计记录。`user-questions/request` 以同样方式投递 `question` 条目：普通会话只投给该主体，常驻 agent 则投给其章程中的人类以及组织与备用审批人；得到答案后置为 `done` 但不存答案文本（答案留在会话中），路由器从不为镜像添加收件人，因此只有该主体能作答；超出等待时限的定时问题保持未决，等待 `answerQuestion`。调用等待期间，即使没有打开任何窗口，`answerQuestion` 也会把答案交给它，并撤下窗口中仍在显示的问题卡片；取消调用会使条目过期。`decide` 接受镜像审批，等待中的调用采用该决定；它拒绝镜像问题，问题由 `answerQuestion` 回答。没有收件人时不投递任何条目。

<a id="mcp-task-input"></a>
### MCP 任务输入

`@moonweaveai/orsus-mcp-client` 的 `'mcp/task-input'` 瀑布事件上有一个监听器，认领 MCP 任务的无人值守激活提出的中途输入请求（前台轮次由 MCP 客户端通过 `ctx.userQuestions` 询问，从不派发该事件）。请求成为一个未决的 `question` 条目，带 `mirrored: true`、请求中的问题、触发标记 `mcp-task-input:<server>:<taskId>:<inputKey>`，`expiresAt` 取请求的任务截止时间（任务 TTL 或最长时长）。收件人与会话镜像相同：普通会话投给组织唯一所有者，常驻会话投给该常驻的章程人员加兜底与组织审批人，并以该常驻为作者。`answerQuestion` 把人工答案交给等待中的 MCP 任务，由它通过 `tasks/update` 提交并继续，不使用 Host 的桥。到达截止时间后，即使过期扫描尚未运行，`answerQuestion` 也会以条目过期为由拒绝答案。条目过期时，输入以该原因为由被拒绝；任务先结束时条目过期。没有提问会话、没有收件人、或收件箱拒绝该条目的请求会用 `next()` 委托，MCP 客户端随后以记录日志的 `MCP_TASK_INPUT_DECLINED` 原因拒绝它。本包只为事件类型需要 `@moonweaveai/orsus-mcp-client`，不会加载它。

<a id="further-exploration"></a>
## 延伸阅读

- [`resident`](../resident/README.zh.md) 提供路由审批的常驻 agent 与章程升级对象。
- [`duty`](../duty/README.zh.md) 受理最终落到此处的行动所属的工作。
- [`@moonweaveai/orsus-user-approval`](../../interaction/user-approval/README.zh.md) 拥有 `approval/request` 瀑布。

<a id="model-experience"></a>
## 模型体验

无，因为本包不增加提示文本、工具声明或 Session 事件，常驻 agent 被拦截的工具调用只是等待人类决定，并以既有的审批结果结束。

#### KV 缓存影响

本包不贡献提示文本或工具声明，因此没有 KV 缓存影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

以下是包当前的约束，不是任务清单：

- 延续不会自行运行调用：激活必须在批准后的 `continuationGrantMinutes` 内重复完全相同的调用；改动任何参数的调用需要自己的条目。
- Host 停止时正在等待审批的工具调用不会恢复。下次启动时，收件箱让每个带 `toolCall` 的未决 `approval` 事项过期，并写入一条 `system` 审计记录，之后无法再批准它。模型必须重新发起调用。
- 之后章程升级对象或常驻 agent 人设页面的变更本身不会为未决条目重新指定收件人。空间所有权变更后和启动时会重新路由未决的决定条目。
- Host 停止时仍在等待的镜像问题保持未决，尽管已没有等待；此后 `answerQuestion` 报告问题已关闭。MCP 任务输入条目表现相同：其延续保存在内存中，Host 重启后任务输入不会恢复，条目保持未决直到过期。重试和重新授权动作只通过控制器传给 `performAction` 的 Host 回调执行。
- 除非设置 `auditRetentionDays`，审计流保留每条记录，且没有导出操作。每次追加和读取都会复制整张表，追加与审批决定共用收件箱的串行队列；环境大量发出被拒请求会拖慢它们。目前没有对重复拒绝做聚合或限速。接管与能力安装记录仅在生产方调用 `auditStream.append` 时才存在；收件箱自身只记录审批。
- **审计流只覆盖经收件箱路由的审批。** 在前台 Session 自己的卡片上决定的审批，只出现在该 Session 的 `approval/asked` 与 `approval/decided` 日志中，不在审计流里；审计流包含该审批引起的出站策略变更记录。接管（S2-2、S2-9）与能力安装（S3-7）的生产方尚不存在；每个都必须追加 `environment-takeover`（含 `started` 与 `ended`，并带摘要）或 `capability-install` 记录，其测试必须从 `auditStream` 读回这些记录。
- 非审批条目的打扰评分与简报属于后续包，收件箱视图属于客户端 UI。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
