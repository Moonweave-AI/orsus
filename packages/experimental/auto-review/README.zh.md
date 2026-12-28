---
description: "为 Web profile 添加实验性逐调用 Auto review，在工具以 Full access 执行前使用当前 agent 的模型审查。"
kind: "package-bundle"
---

# @moonweaveai/orsus-experimental-auto-review

[English](README.md) | 中文

## 概述

每次原生或 PTC inner 工具调用执行前，使用当前 agent 的 provider 与模型评估待执行动作。在随附的 Web 与 Desktop 组合中，[`org-system-profile`](../org-system-profile/README.zh.md) 默认挂载本包以审查「帮我批准」模式下的操作；设置 `registerAutoPreset: true` 还会暴露独立的「自动审查」权限预设。获准调用立即执行，被拒绝调用会请求用户审批。Auto review 是实验功能：它可能误放行不安全动作、误拒绝有用操作，并消耗额外 token。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

评审环境记录待执行操作对应的 Session 当前工作目录。

### 安装到 profile

随附的 `web` 与 Desktop profile 已通过 `@moonweaveai/orsus-experimental-org-system-profile` 挂载 `auto-review`，并从启用工作区层的 profile 组合包列表中移除重复的 `@moonweaveai/orsus-experimental-auto-review` 条目。对于未包含工作区层的自定义 Web profile，可从源码 checkout 安装本包：

```sh
pnpm orsus plugin --profile custom-web add ./packages/experimental/auto-review
```

Reconciliation 将声明的 patch 激活为 profile 层；没有 `orsus.bundle.patch` 的包只是已安装依赖。在随附 Web 组合中，`auto-review` 审查处于「帮我批准」模式的会话（`registerAutoPreset: false`）；如需把自动审查作为单独模式提供，在 `auto-review` 行覆盖 `registerAutoPreset: true`。然后在 composer 菜单或 `/permission` 选择器中选择带 `EXP` 标记的「自动审查」，并确认当前会话风险对话框。显式 `/permission auto` 命令直接切换。通用设置与未来会话默认值不提供 Auto。

通过同一 CLI 从自定义 profile 移除此层：

```sh
pnpm orsus plugin --profile custom-web remove @moonweaveai/orsus-experimental-auto-review
```

### 获得的能力

Auto 在每个受支持调用的 body 执行前审查一次，包括每个已开始的 PTC `tools.*` inner call。它按实际效果分类：普通项目内操作和精确清理本 Session 创建的对象属于 low，直接允许；不可逆删除既有对象、生产操作、外部写入和安全控制变更属于 medium，需要当前 human 或直接父级明确授权动作、目标与范围。跨信任边界泄露敏感信息属于 high，始终拒绝。效果不明确和授权冲突未解决时拒绝。选择 Auto 会设置 `ask` 审批策略，因此被拒绝调用会请求用户审批，获批后才执行；审批被拒绝或取消时 body 不执行。进程内委派 child 固定 `never` 策略，其拒绝是最终结果。Reviewer 响应不合法和技术失败会以具体错误使调用失败，且从不执行。

最终拒绝使用普通工具卡片。折叠行标识 Auto review；展开输出说明 body 未执行，并显示可选理由。[Web 权限包](../../client/ui-permission-presets/README.zh.md)拥有选择器交互，[工具 UI](../../client/ui-tool/README.zh.md)拥有理由展示。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部机制——点击展开</summary>

[`cordis.patch.yml`](cordis.patch.yml)把本包自身插入为 `auto-review` 行。[`src/index.ts`](src/index.ts)要求 approval、LLM、permission、Session 与 tools 服务，然后在同一个 effect 中安装 preset contribution 和置前的 pre-execute listener。Review 结束后，拒绝会读取 Session 的审批策略：`never` 下为最终拒绝；`ask` 下 listener 先交给后续 pre-execute listener，只有它们放行调用时才返回 tools 流水线的 `ask` 决定，因此后续的拒绝、取消或 `ask`（带自己的理由）优先。`ask` 决定携带英文审计理由，以及保留原始 reviewer 理由的本地化提示文本。[权限 owner](../../interaction/permission-presets/README.zh.md)提供当前身份和进程目录；Auto 使用 Full access 的沙箱值与 `ask` 审批策略，不改变工具定义。

Reviewer 从当前 Session surface 与待执行调用重建五个分区：固定策略、仅 cwd 的环境、带来源的项目约束、过滤后带来源的历史，以及完整待审动作。原生 schema 来自最新 request header。PTC binding 冻结其 schema，经由调度器传入临时执行元数据；开始与结算事件都不序列化描述或参数 schema。主 agent 的 `system/message` 节点、assistant 正文与 reasoning、tool results 全部排除。外层评审输入是冻结的 `RequestUserInput`，不含持久身份或来源；保留历史在评审文本中仍携带原始来源。在人类指令和直接父级指令中，从 `[CHAT CONTEXT]` 到恰好为 `[END CHAT CONTEXT]` 的一行之间的文本是聊天引用，角色为 `fact`。起始标记无论出现在何处都会开启引用；同一行中在它之前键入的文字保留指令角色。只有换行符（其前可带回车符）能结束收尾行；缺少该结束行时，消息的其余部分为 `fact`。[决策记录](../../../.agents/notes/implemented/feature/2026-08-28-auto-review.zh.md)拥有权威、生命周期与 child 继承的理由。

卸载时先关闭选择与 review admission，经由既有 preset writer 将存活 Auto Session 切换到会请求批准的 `read-only` preset，再中止并等待在途 review 结清，最后撤回 listener 与 contribution。切换不排入策略变更通知；模型在下一次 runtime-context 快照中看到新策略。有持久终端正在打开或启动的 Session 保留终端与沙箱值，每次操作前请求批准，并在警告中列出。持久 Auto Session 缺少完整 integration 时不能发布；安装后重新打开需要用户显式操作。重装只恢复选项，不把存活 Session 切回 Auto。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [实验包](../README.zh.md)——发布策略与依赖隔离。
- [Web bundle](../../bundle/web-app/README.zh.md)——此 patch 扩展的稳定 profile。
- [Auto review 决策](../../../.agents/notes/implemented/feature/2026-08-28-auto-review.zh.md)——固定风险策略、权威与生命周期。
- [Tools](../../core/tools/README.zh.md)——执行、取消与 PTC 结果传播。

-----

<a id="model-experience"></a>
## 模型体验

### 逐调用 reviewer

#### 模型看到什么

Reviewer 使用最新 `request/header.config` 的 provider 与模型，并沿用 shipped adapter 默认 reasoning。固定 `REVIEW_POLICY` 替代恰好一个动作的人工审批：allow 后立即以 Full access 执行。其余四个分区只包含上文列出的保留事实。响应为一个严格 JSON text 对象，包含 `risk` 与 `decision`；deny 可附字符串 `reason`。Reasoning blocks 可以位于这唯一 text block 之前。只有 `low + allow`、`medium + allow/deny` 和 `high + deny` 合法。

#### Token 影响

每个受支持调用额外产生一次模型请求，不缓存、重试、截断、压缩，也不设单独的小型输出预算。超窗请求以 provider 错误使调用失败。

#### KV Cache 影响

固定 reviewer policy 可以共享前缀；保留历史与待审动作随调用变化。Auto 不向主 agent 增加专门 runtime context 或模式切换提示词。

### Approve for me 中的 reviewer

#### 模型看到什么

在 `Approve for me` 模式下，自治闸门对每个并非明显无害的调用都调用 `reviewContextualAction`，审核器使用自己的策略 `APPROVE_FOR_ME`：代替人作出决定，把完成某项任务的指令视为涵盖其明显需要的步骤，只有当操作可能造成难以挽回的严重损害、且指令没有涵盖这种效果时才询问。`CHECKS` 部分列出闸门从操作中读出的事实，`TURN_STATE` 部分说明智能体自上一条人类指令以来是否读过外部文字。人在 Session 中输入的消息，以及经 Host 核实来自所有者的聊天消息或触发消息，都算作人类指令；其他智能体、定时任务或访客发来的文字只作为事实。答复为 `{"decision":"allow"}` 或 `{"decision":"ask","reason":"..."}`；原因是写给人看的，使用其语言。答复可以放在代码围栏内。请求失败或在 `contextualTimeoutMs` 的一半时间内没有答复时会再发送一次；第二次仍超时、出错或无法读取时返回 `uncertain`，由闸门决定。`externalAction` 用来描述命令行智能体的请求，代替工具调用。对于由某个 Session 启动的智能体，`pendingInput` 补充当前轮次中尚未写入日志的输入。对于由用户在没有 Session 的情况下启动的智能体，请求用 `task` 代替 `agent`：每一条都是人类指令，没有项目指令，由默认模型（`agentDefaultModel`）审核；没有默认模型时答复为 `uncertain`。

#### Token 影响

在 `Approve for me` 模式下，只有闸门自己不决定的调用才产生请求；答复无法读取时再请求一次。

#### KV Cache 影响

策略固定，可以共享前缀；保留的历史、核对过的事实与待审动作随调用变化。主 agent 不会收到任何新增内容。

### 工具拒绝

#### 模型看到什么

在 `ask` 审批策略下，模型只看到审批结果，例如 `the user rejected tool "<name>"`，或获批调用的普通结果。最终拒绝消息为 `Auto review rejected tool "<name>"; its body was not executed`。Reviewer 失败消息为 `Auto review of tool "<name>" failed; its body was not executed: <error>`。普通原生错误渲染在每条消息前加 `Error: `。PTC 使用既有 inner-call 异常与 catch 行为；被捕获的拒绝不强制外层 `run_code` 失败。可选原始理由是面向用户的持久结构化错误详情，绝不进入主模型内容。风险、reviewer prompt、reasoning 与原始响应都不持久化。

#### Token 影响

被拒绝或失败的调用只向主对话贡献其普通错误结果。

#### KV Cache 影响

拒绝追加普通工具结果，不改写更早的上下文，也不隐藏既有模型可见信息。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 随附 Web 与 Desktop 以 `registerAutoPreset: false` 挂载 `auto-review` 服务「帮我批准」模式；Headless、SDK、ACP、通用设置与新会话默认值不包含独立的 `Auto review` 预设。
- Auto 不提供文件沙箱。外层 `run_code` transport 及PTC 程序内直接 Node 效果不经过 inner-tool review。
- 模型分类可能出错。不提供确定性工具豁免、持久 grant、可配置策略或重试层。
- 进程内 Auto child 独立审查自身调用。进程外 child 在父委派调用获准后保留原生权限系统。
- reviewer 在带行级豁免的情况下，通过已废弃的同步 `snapshotEvents()` 读取 Session 动作历史。此前的调用、PTC start 与直接父级的初始 prompt 目前都没有投影或分页读取方，因此迁移按[同步读取决策](../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.zh.md)继续延期。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
