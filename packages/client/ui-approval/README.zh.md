---
description: "通过作用域交互路径响应 Host 权限请求的浏览器批准界面。"
kind: "package-reference"
---
# @moonweaveai/orsus-client-ui-approval

[English](README.md) | 中文

## 概述

基于 Agent-scoped Remote Event waterfall 的浏览器审批界面。插件通过 `ctx.uiSession` 发布每个待处理请求、接管 Conversation composer、按需渲染关联的 Tool 详情，并将用户决定返回给等待中的 Host 请求。当浏览器必须为等待中的 Host 操作收集批准时，请使用它。同一会话中等待的审批全部显示，最早的在前；只有第一张卡片获得焦点并响应 ⌘↵（Ctrl+Enter）和 D。

嵌入会话可在提交待决审批前重新核验当前权限。有指定收件人的领域提案在已绑定会话中展示操作，并由提案所属服务提交决定。

## 目录

- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

审批卡片显示请求工具、风险标签（命令类工具为高，文件修改和联网为中，其余为低；标签只说明请求，不改变任何权限）、一行说明工具将做什么的通俗描述、已提供的详情和单次授权范围。聚焦审批详情区域后，Cmd/Ctrl+Enter 批准，D 拒绝；单独按 Enter 或 Esc 不作任何回应。插件挂载期间，这两个按键不能分配给可编辑快捷键。聚焦“拒绝”按钮后，Enter 保留按钮原生拒绝操作。待处理审批也通过会话待处理交互映射（`SessionStatus.pendingInteraction`，`kind: 'approval'`）提供给收件箱等其他界面；`classifyApproval` 共用风险分类。作答后，输入框上方会保留一行记录，显示本次决定、工具和时间，直到用户关闭；该记录不持久化，重新加载后由对话中的工具结果显示结果。输入控件与输入法候选保留各自的按键。键盘和指针操作共用同一待处理请求锁；已撤销或替换的请求不能再次作答，较早请求的失败也不会解锁替代请求。已连接应用的调用和代码评审操作以其实际动作命名，下方列出要发送的内容；服务器地址、操作名称和完整输入放在详情中。

当请求指明能力或带有 `similar` 时，卡片提供“仅允许本次”“本次会话内同类都允许”和“以后同类都允许”（任务范围的请求则为“本次任务内同类都允许”）；标记为 `freshApproval` 或带有 `computerAct` 的请求只提供一次性允许。带有 `similar` 时，按钮下方会用读者的语言说明长期允许覆盖什么，并且面板自身不授予能力授权，因为更窄的规则由发起方保存。答复及其范围通过 `remote.permissionPresets` 发送到 Host；如果 Host 没有接受该范围，输入框上方的一行会说明只允许了这一次。

<a id="model-experience"></a>
## 模型体验

无，因为本包只在浏览器中呈现审批请求，不注册任何面向模型的内容。

#### KV Cache 影响

无；审批请求和响应的呈现不会改变模型请求。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **面板只提供临时决定**——它支持仅本次允许和拒绝；持久权限策略仍由 Host 侧审批包拥有。请求方提供的本地化展示文案跟随界面语言，不改写审计原因，也不翻译模型生成的文本。
- **操作卡片。** `approvalCardOf(toolName, argumentsJson)` 与 `ApprovalCardView` 展示出口放宽差异（`egress_policy`：`add`、`remove`、`posture`）、能力安装差异（`capability_request`：`domains`、`credentials`、`permissions`）、环境变更差异（`environment`：`domains`、`gpus`、`image`、`snapshotId`）、对外发送预览（`send_email`、`send_message`、`mcp_send`、`channel_send`）、发布软件包摘要（`campaign` 且 `action: package`）以及结账摘要（`checkout`，带“在接管中打开”）。前台实时审批面板不携带调用参数，因此不显示卡片；client-ui-comms 的 Session 与频道审批栏及收件箱行会显示。只有宿主传入打开函数时才提供“在接管中打开”，接管界面上线前尚未接线。

- **请求卡片。** `ApprovalRequestCard` 为其他呈现方展示一条 `PendingApproval` 及其决定按钮；呈现方可提供折叠态 `preview`、额外的 `action`，以及在“仅允许本次”之外提供的持续授权 `grants`。决定被拒绝存储或失败时请求仍可作答，并显示失败原因。设置 `review` 后，请求不再显示为收起的一行，而是完整展示：标题、请求原因、给出时的命令，以及带按键提示的“允许”和“拒绝”。`discardingCommand(toolName, argumentsJson)` 返回命令工具调用中会丢弃未提交改动的命令（针对工作区的 `git restore`、`git checkout -- <path>`、`git reset --hard`、`git clean -f`）。`scopesOf` 会去掉 Host 拒绝的范围：仅限一次的条目只保留单次，未指明 Session 的条目不含 `session`。


<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
