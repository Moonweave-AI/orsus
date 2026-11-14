---
description: "Space 自动化引擎：触发器、条件，以及数据、智能体与外部三类动作，派发时重新检查授权人。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-automations

[English](README.md) | 中文

## 概述

`ctx.automations` 保存自动化规则，并在 Space 中发生事件时运行它们。规则包含授权主体、一个触发器、可选条件和一组动作。数据动作通过 Space 修改记录，智能体动作通过职责准入请求常驻成员，外部动作只有在授权人批准后才调用 MCP 工具、HTTP 端点或 A2A 对端。`a2a-call` 把动作中的常驻成员作为 `actor` 传给 A2A 客户端。当人们希望 Space 对记录、评论、定时、信号或 webhook 事件作出反应，而不依赖模型决定是否行动时，选用本包。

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

当页面、数据库或项目需要携带规则时选用，例如“任务变为完成时通知负责人”或“每周一请分析师常驻成员写一份摘要”。其他包调用该服务。本包不注册模型工具。它注册 `a2a-call` 执行器，在 `ctx.a2aPeers` 存在时调用它。拥有 MCP 服务器和 webhook 的包负责注册那些执行器并提供事件。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-automations'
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
| `dueScanMinutes` | 15 | 扫描到期记录的间隔，单位为分钟。 |
| `maxDueRecordsPerScan` | 500 | 一次扫描中为一条规则检查的到期记录数上限。 |
| `externalTimeoutSeconds` | 30 | 外部执行器的调用被中止前可运行的秒数。 |
| `approvalExpiryHours` | 72 | 外部动作的批准请求失效前的小时数。 |

### 使用服务

该服务是供受信任 Host 插件使用的进程内能力。修改规则的操作接收带有编辑主体的 `AutomationEditor`；本包信任调用方传入真实主体。

| 成员 | 用途 |
|---|---|
| `create` / `update` / `remove` | 管理已存储规则。只有规则的授权人可以编辑，且该主体必须对范围页面有写权限。新规则默认停用，除非 `enabled` 为 true。 编辑或删除已显示的规则时，将用户看到的修订号传给 `update` 或 `remove`。事务写入前会检查当前授权人、范围页面权限和预期修订号。 |
| `get` / `list` | 读取一条规则或某个范围页面的规则，包括适配后的 Space 自动化。 |
| `ingest(event)` | 把 `AutomationEvent` 派发给所有匹配的已启用规则，并返回产生的运行记录。对同一规则重复同一事件 id 不会启动第二次运行。 |
| `test(id, event)` | 报告样例事件是否匹配、条件是否通过、哪些动作会运行，以及是否有动作要等待批准。它不写入、不投递、不发送。 |
| `runs({ ruleId, limit })` / `onRun` | 按从新到旧读取运行历史，或观察已存储运行的变化。 |
| `registerExecutor(kind, executor)` | 注册一种外部动作的提供方。插件自己注册 `a2a-call`。每种类型一个执行器，返回注销函数。 |

本包自己转发 Space 的变化：`space/record-event` 变为 `record.created`、`record.status.changed`、`record.property.changed`、`comment.created` 或 `record.button`，`space/comment-mentioned` 变为 `mention`。其他事件源的拥有者用 `chat.message`、`form.submitted`、`signal` 或 `webhook` 事件调用 `ingest`。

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

### 条件

条件是一棵树。`all` 在每个子条件都通过时通过，空的 `all` 通过，空的 `any` 不通过。叶子条件有 `property`（`eq`、`neq`、`contains`、`gt`、`gte`、`lt`、`lte`、`empty`、`not-empty`；`$status`、`$assignee` 和 `$title` 表示系统字段）、`member`（记录的 `assignee` 或 `creator`，或事件的 `actor`，在给定列表中）、`label`（记录标签满足 `any`、`all` 或 `none`）和 `time-window`（在指定 UTC 偏移下的星期与一天中的分钟；开始晚于结束的窗口跨越午夜）。需要事件所没有的记录的测试会失败。条件未通过时不启动运行，也不留下记录。

### 动作与派发

动作按顺序运行，遇到第一个 `failed` 或 `denied` 动作即停止；之后的动作得到 `skipped` 回执。同一范围页面的运行按到达顺序串行。

| 动作 | 行为 |
|---|---|
| `set-property`、`move`、`assign` | Space 以授权人身份对事件的记录执行修改。 |
| `create-record` | Space 在 `parentId` 下或范围页面下创建一个 `content` 或 `task` 页面。 |
| `notify` | 以授权人名义向所列人员发送一条收件箱 `reminder` 条目。 |
| `ask-resident` | 通过 `ctx.duties.deliver` 向该常驻成员投递类型为 `automation` 的 `TriggerEvent`，因此分诊、准入、预算和自主级别检查都会生效。事件保留其信任级别，记录和事件文本被框定为数据。 |
| `mcp-call`、`http`、`a2a-call` | 见下文。 |

每个动作派发前，引擎都会核对当前规则修订、记录是否仍在规则范围内、授权人的源记录读取权限以及范围页面写权限。数据动作还会检查目标写权限，Space 则会在自己的写入队列中再次检查权限。动作被拒绝后，同一运行的后续动作会停止。Space 要求人工预览的属性修改会失败；自动化无法确认预览。

### 外部动作

只有当授权人批准了规则当前的外部动作时，外部动作才会运行：由授权人以 `approveExternal: true` 调用 `create` 或 `update`，会保存这些动作的摘要，修改其中任何一个都会撤销批准。没有当前批准时，引擎向授权人的收件箱发布一条 `approval` 条目，回执为 `pending-approval`，运行保持打开。授权人批准后，动作使用为其类型注册的执行器运行，回执随之更新，使用的是发出请求时的动作。拒绝或过期会把回执标为 `denied`。一次性批准只适用于原运行的规则修订。派发时再次核验启用状态、授权人及其当前页面权限。每次执行器调用都会收到规则 id、运行 id、作为批准记录人的授权人，以及在超时或关闭时触发的 `AbortSignal`。`a2a-call` 还会收到动作中的常驻成员作为 `actor`。执行器把该常驻成员传给 `ctx.a2aPeers.sendMessage`，不传事件的操作者。`http` 动作只接受不含内嵌凭据的 `http` 和 `https` URL。

引擎建立批准索引后会再次读取收件箱决定，因此原运行仍在保存回执时作出的决定也会在当前进程处理。派发前，引擎提交一条表示派发中断的回执，并将批准标记为已消费。若进程或后续写入失败，远端结果未知，恢复时会保留动作失败状态。

### 现有 Space 自动化

Space 的属性自动化和按钮触发器在 `list` 与 `get` 中显示为只读规则，id 为 `legacy:<触发器 id>`，没有动作；`origin.agentId` 指出 Space 在该行评论中提及的 AI 成员。Space 仍像以前一样运行它们，引擎从不派发它们，所以不会重复触发。授权已失效的触发器显示为停用。

### 运行记录

每次派发会在任何动作开始前存储一条 `automation_run`，并为每个动作记录回执。恢复时会记录中断的运行，并保留可能已开始的动作的结果。仍在等待处理的其他批准可以单独结算。结果有 `succeeded`、`partial`、`failed`、`denied`、`skipped`（循环保护）和 `pending-approval`。被准入丢弃或推迟的 `ask-resident` 动作只是一种回执状态，不算运行失败。循环保护限制同一规则在 `loopWindowSeconds` 内对同一记录启动的次数，从而停止自身修改再次触发自己的规则。

### 定时器

`schedule` 规则按自纪元起每 `everyMinutes` 一个时段触发一次，每 `scheduleTickSeconds` 检查一次；Host 停机期间错过的时段不会补发。`record.due` 规则每 `dueScanMinutes` 扫描范围页面的记录，并对每条记录、每个到期时间和每个提前量只触发一次。

### 存储

`automation_rule` 域保存 `rules`。`automation_run` 域保存 `runs` 和以收件箱条目 id 为键的 `pending_external`，因此一次运行更新与其待批准项一起提交。

<a id="further-exploration"></a>
## 延伸阅读

- [`space`](../../workspace/space/README.zh.md) 提供记录、访问检查和本包消费的事件。
- [`duty`](../duty/README.zh.md) 准入 `ask-resident` 动作投递的触发。
- [`human-inbox`](../human-inbox/README.zh.md) 保存批准和提醒条目。

<a id="model-experience"></a>
## 模型体验

### 自动化规则

#### 模型看到的内容

本包不增加工具声明，也不增加 Session 事件。收到 `ask-resident` 触发的常驻成员会看到来自 duty 包的一条 `duty-trigger` 消息；文本写明规则、指令、请求的限制，以及位于不可信数据框内的事件文本。

#### 词元影响

每个被投递的 `ask-resident` 动作会增加一条触发消息的文本，其长度受指令长度和每个值约 2000 字符的框定事件摘录限制。其他动作不增加词元。

#### KV 缓存影响

触发文本作为新的用户消息追加，不改变已可复用的提示前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- `ask-resident` 动作的 `autonomyCap` 和 `budgetCap` 只写在触发文本中；职责准入没有按触发器生效的字段来强制它们，所以仍由常驻成员的章程和职责自主级别决定。
- 外部动作使用授权人保存的批准或收件箱批准，而不是按会话的 `ctx.autonomy` 评估，因为该评估需要一个运行中的常驻成员回合。A2A 客户端自己的上限仍作用于作为 `actor` 传入的常驻成员。
- 本包不附带 `mcp-call` 或 `http` 执行器；在有执行器注册之前，这两类已批准动作会以 `No executor is registered` 失败。`a2a-call` 由本包注册，当 `ctx.a2aPeers` 不存在时失败。
- 超过 `externalTimeoutSeconds` 的 `a2a-call` 记为失败。A2A 客户端不接受本包的 `AbortSignal`，所以对端的 HTTP 请求仍可能完成。
- Space 的属性自动化和按钮会被列出，但不能通过本服务编辑。
- `notify` 动作发送收件箱提醒，而不是 Space 页面通知。
- 不支持动作取值的文本模板；`set-property` 和 `notify` 按存储的文本原样使用。
- `chat.message`、`form.submitted`、`signal` 和 `webhook` 事件需要各自的拥有者调用 `ingest`。

### 开发备注

<details>
<summary>维护者的工作背景——点击展开</summary>

无。

</details>
