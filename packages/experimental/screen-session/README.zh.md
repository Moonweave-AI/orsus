---
description: "全屏计算机操作会话服务定义（ctx.screenSession）、教学与执行生命周期及标注计时器、接管计时器、双击 Esc 停止和弦、全局偏好与模拟显示提供方。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-screen-session

[English](README.md) | 中文

## 概述

`ctx.screenSession` 负责本机全屏计算机操作会话状态机。它将请求解析为冻结规格，把每次运行绑定到 Session，记录 `screen/opened` 与 `screen/closed` 事件，发布驱动悬浮条与覆盖层的 `screen/state` 更新，管理教学标注与“帮我做了，并且……”切换，经由 `ctx.memoryEngine` 存储并召回全局置顶偏好，驱动接管计时器与双击 Escape 停止和弦，通过共享审批编号路由敏感审查，并提供面向无密钥测试的 `FakeDisplayProvider`。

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

### 何时选择它

当宿主组合需要单一所有者来管理全屏计算机操作生命周期状态（`ready`、`teaching`、`working`、`paused`、`review`、`finished`）、教学与执行首步引导及自动过期的 `cua.annotate` 标注、由 `ctx.memoryEngine` 支撑的全局置顶用户偏好、人类接管检测与自动恢复计时、双击 Escape 停止、悬浮球折叠状态以及全屏区间的持久化 Session 审计记录时，选择本包。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-screen-session'
  config:
    defaultSpeed: balanced
    speedProfiles:
      deliberate:
        interStepDelayMs: 600
        verifyCadence: every-step
      balanced:
        interStepDelayMs: 250
        verifyCadence: commit-and-every-third
      fast:
        interStepDelayMs: 0
        verifyCadence: change-or-commit
    takeover:
      thresholdPx: 40
      resumeAfterMs: 2500
      afterReviewGraceMs: 1500
      travelResetMs: 500
    stopChordMs: 1000
    teachMarkLifetimeMs: 20000
    preferences:
      scopeId: default
      maxFacts: 32
      includeProfileSummary: true
    defaultAgent: default
    computerUseProvider: computer-use-host-screen
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `defaultSpeed` | `'balanced'` | 请求省略 `speed` 且未通过 `configure()` 选择速度时，由 `resolve()` 补全的速度预设。 |
| `speedProfiles.deliberate` | `{ interStepDelayMs: 600, verifyCadence: 'every-step' }` | `deliberate` 预设的步间延迟与校验频率。 |
| `speedProfiles.balanced` | `{ interStepDelayMs: 250, verifyCadence: 'commit-and-every-third' }` | `balanced` 预设的步间延迟与校验频率。 |
| `speedProfiles.fast` | `{ interStepDelayMs: 0, verifyCadence: 'change-or-commit' }` | `fast` 预设的步间延迟与校验频率。 |
| `takeover.thresholdPx` | `40` | 触发智能体暂停所需的累计指针移动逻辑像素阈值。 |
| `takeover.resumeAfterMs` | `2500` | 未固定暂停时，人类输入停止后自动恢复控制的静止毫秒数。 |
| `takeover.afterReviewGraceMs` | `1500` | `resolveReview` 恢复 `working` 后忽略指针移动的宽限毫秒数，避免点击批准按钮后松开鼠标触发误接管；鼠标点击与按键仍会立即暂停。 |
| `takeover.travelResetMs` | `500` | 指针停止移动超过该毫秒数后，将尚未达到阈值的累计 `pointerTravelPx` 清零。 |
| `stopChordMs` | `1000` | `working` 状态下两次按下 Escape 触发停止的时间窗口（毫秒）。 |
| `teachMarkLifetimeMs` | `20000` | 活跃 `cua.annotate` 教学标注自动过期并从覆盖层清除前的毫秒数。 |
| `preferences.scopeId` | `'default'` | 全屏偏好增删改查接口读写使用的全局记忆作用域标识。 |
| `preferences.maxFacts` | `32` | 全屏会话打开时召回至已记录运行时上下文的最大活跃全局偏好条数。 |
| `preferences.includeProfileSummary` | `true` | 在屏幕会话上下文中加入可用的全局个人资料摘要。摘要加载失败时，会话保留有效偏好并标记召回降级。 |
| `defaultAgent` | `'default'` | 请求省略 `agent` 时由 `resolve()` 补全的默认常驻智能体标识。 |
| `computerUseProvider` | `'computer-use-host-screen'` | 解析后的全屏规格绑定的计算机操作提供方名称。 |

本插件依赖 `sessions`，并可选集成 `systemPrompt` 与 `memoryEngine`。未知配置键、非有限阈值、越界延迟与空白字符串均在加载阶段失败。

### 使用服务

`ctx.screenSession` 暴露 `ScreenSessionService` 接口：

| 方法 | 用途 |
|---|---|
| `registerDisplayProvider(provider)` / `displayProvider()` | 注册 `ScreenDisplayProvider` 直至注销函数执行，或读取当前生效的显示提供方。 |
| `resolve(request)` / `resolveWithModelCheck(request, signal?)` | 桌面入口使用异步方法刷新显示器和指针位置。同步方法读取当前快照。取消或切换提供方会使待处理的打开请求失效。将默认值显式解析为冻结的 `ScreenSessionSpec`；缺少显示器、未知 Session 或模型路由不支持图像输入时直接失败。 |
| `open(spec, actor)` | 绑定现有 Session 或创建新的工作 Session，从 `ctx.memoryEngine` 召回全局偏好，记录 `screen/opened`，发送 `screen/state`，并返回携带 `AbortSignal` 的 `ScreenSessionHandle`。 |
| `get(id)` / `list()` | 读取打开中全屏会话的不可变快照，包括活跃教学标注、过期时间戳与已召回的偏好列表。 |
| `startTeaching(id, marks)` / `refreshTeachingMarks(id, marks)` / `clearTeachingMarks(id)` | 在覆盖层上进入或刷新 `teaching` 标注并启动 `teachMarkLifetimeMs` 自动过期计时器，或立即清除活跃标注。 |
| `continueFromTeaching(id, options?)` | 在“帮我做了，并且……”追问时将状态从 `teaching` 过渡到 `working`，清除活跃教学标注并返回先前的标注作为可复用的初始目标。 |
| `startWorking(id, step?)` / `updateStep(id, step)` | 进入 `working` 状态，清除过期的教学标注并更新覆盖层步骤说明。 |
| `markInputDispatched(id, input)` / `markInputVerified(id)` | 追踪尚未校验的输入动作，使中途停止时明确报告输入可能已送达且不会重试。 |
| `personInput(id, input)` / `pin(id, pinned)` / `waitUntilNotPaused(id, signal?)` | 在指针移动达到 `thresholdPx` 或任意按键与鼠标按下时立即暂停，管理 `resumeAfterMs` 静止计时器与手动固定暂停，并允许智能体派发等待控制权归还。 |
| `escPress(id, actor?)` | 首次按下在 `stopChordMs` 内激活提示，窗口内第二次按下干净停止，超时自动重置，且在 `review` 状态下绝不决定或取消待决审批。 |
| `enterReview(id, approval)` / `resolveReview(id, approval, outcome, options?)` | 将 `review` 状态绑定到悬浮条卡片与收件箱共享的同一 `ApprovalId`。 |
| `setHidden(id, hidden)` | 切换悬浮球折叠状态而不改变会话状态或取消计时器。 |
| `finish(id, outcome, summary?)` / `stop(id, actor, reason)` / `close(id)` | 结束全屏会话，停止时中止 `AbortController`，清除覆盖层标注，仅记录一次 `screen/closed`，并清理计时器与监听器。 |
| `listPreferences(options?)` / `addPreference(statement, options?)` / `updatePreference(factId, statement, options?)` / `removePreference(factId, options?)` / `clearPreferences(options?)` | 列出、新增、更新、删除或清空置顶偏好。通过 `options.key` 指定单个偏好。 |

<a id="understand-the-implementation"></a>
## 理解实现

**请求与规格分离。** 所有默认值（`agent`、`display`、`speed`、`takeover`、`stopChordMs`、`computerUseProvider`）都在 `resolve()` 中根据已校验的 `Config` 与当前 `ScreenDisplayProvider` 显式解析。`open()` 直接消费冻结的 `ScreenSessionSpec`，不存在隐藏回退默认值。若模型路由的 `inputModalities` 不包含 `'image'`，会立即抛出 `SCREEN_MODEL_NO_IMAGE_INPUT` 并指明需在 `Settings › Models` 中更改模型。

**状态机、教学与执行及计时器。** 所有静止自动恢复计时器、双击 Escape 和弦计时器与 `teachMarkLifetimeMs` 标注过期计时器均运行在单个可注入 `Clock` 之上（生产环境使用 `systemClock`，测试通过 `createScreenSessionPlugin()` 注入 `createFakeClock`）。通过 `startTeaching()`、`refreshTeachingMarks()` 或 `cua/activity` 的 `annotate` 事件绘制的教学标注会同步到 `displayProvider().annotate()`，并在到达 `teachMarkLifetimeMs`、调用 `clearTeachingMarks()`、更新步骤、调用 `continueFromTeaching()`（`teaching` -> `working`）或退出会话时自动清除。在 `working` 状态下，指针位移按欧氏距离累计直至达到 `takeover.thresholdPx`，而鼠标按键与键盘按下会立即暂停。未固定暂停期间的后续输入会重置 `takeover.resumeAfterMs`。固定暂停会取消计时器直到手动继续。若在未校验输入在途时停止，`screen/closed` 与 `finished` 状态均会记录明确提示，说明输入可能已送达且不会重试。

**智能体输入与审批。** 用户接管屏幕或等待审批时，智能体暂停派发输入。每次唤醒后都会重新检查会话状态与显示器输入租约。审批通过后仍保留用户固定的暂停。审批不可用时需手动交还控制权。同一显示器上同时中断的会话共用现有租约，先前的租约结束后，固定暂停的会话继续保留控制权。停止、关闭或完成会话会拒绝待派发的输入。无法等到在途输入结束时，会话以失败结束。

**全局置顶偏好。** 存储服务按主题和可选的偏好键筛选全局偏好，再应用 `preferences.maxFacts` 限制。只有已验证、有依据且仍有效的偏好才会进入 `screen-session:preferences`，已暂停或取消置顶的事实会被排除。编辑通过 `resolveConflict` 生成新版本并核对新文本。编号不存在时返回 `SCREEN_PREFERENCE_NOT_FOUND`。引擎不可用或无法核对编辑结果时返回 `SCREEN_MEMORY_UNAVAILABLE`。删除与清空仅对选中的偏好编号调用 `forgetWithClosure`。会话会记录召回的上下文，偏好变更后自动刷新已打开的会话。

**事件与释放。** `screen/opened` 与 `screen/closed` 作为读取必需事件合并进 `SessionEventMap`，防止旧读取方静默丢弃全屏边界。`screen/state` 在根 Cordis 总线上发出并隔离监听器异常，绝不写入 Session 日志。插件卸载时，先撤回 `ctx.screenSession`，再由 `dispose()` 关闭全部活跃会话，为尚未结束的区间补记 `screen/closed`，拒绝待决的暂停等待者并清除所有计时器。`screen/reveal` 请求桌面端显示已打开会话的悬浮条，其内容为屏幕会话（`id`）和所绑定的 Session（`session`）。

<a id="further-exploration"></a>
## 延伸阅读

- [计算机操作注册表](../../computer-use/computer-use/README.zh.md)——协调 `host` 与 `isolated` 计算机操作提供方的目标感知多提供方注册表。
- [用户审批](../../interaction/user-approval/README.zh.md)——与 `review` 状态共享 `ApprovalRequestId` 的审批生命周期服务。
- [记忆引擎](../memory/README.zh.md)——提供全局置顶偏好写入、取代式冲突消解与 `forgetWithClosure` 删除回执的双时态事实存储（`ctx.memoryEngine`）。

<a id="model-experience"></a>
## 模型体验

### 全屏会话生命周期、教学与执行提示词及已记录运行时上下文

#### 模型看到什么

当 `ctx.systemPrompt` 可用时，`ctx.screenSession` 注册一个系统提示词分区（`screen-session:teach-or-do`）与两个已记录的运行时上下文分区（`screen-session:preferences` 与 `screen-session:takeover-notice`）。`screen-session:teach-or-do` 引导模型根据上下文直接将每次全屏请求分类为 `teach`（截屏并用 `cua` `annotate` 绘制编号标注，零系统输入）或 `do`（直接调用 `cua` 操作，并在“帮我做了，并且……”追问时复用先前标注的目标坐标）。`screen-session:preferences` 在第 1 轮将会话打开时召回的活跃全局置顶偏好写入已记录的运行时上下文快照，`screen-session:takeover-notice` 记录人类接管提示。持久化的 `screen/opened` 与 `screen/closed` Session 事件仍保存在消息表面之外的 Session 日志中。

#### Token 影响

全屏会话处于活动状态时，`screen-session:teach-or-do` 向系统提示词增加约 180 个 Token。召回至 `screen-session:preferences` 的活跃全局偏好每条增加约 10–25 个 Token（上限受 `preferences.maxFacts` 约束，无偏好时为零 Token）。未开启全屏会话的普通对话不产生任何提示词或上下文 Token 开销。

#### KV Cache 影响

全屏会话期间，`screen-session:teach-or-do` 保持稳定。即使先从悬浮条开始工作再组装首个请求，也会包含这段提示。会话结束后，后续请求不再加入该提示和当前偏好。偏好和接管通知通过已记录的运行时上下文提供。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **原生显示驱动位于独立包中。** 本包提供 `ScreenDisplayProvider` 接口与确定性 `FakeDisplayProvider`；各平台截屏与原生输入驱动（`computer-use-host-screen`）通过 `registerDisplayProvider()` 接入。
- **桌面悬浮条与覆盖层窗口位于桌面壳层。** 根总线 `screen/state` 事件携带的状态、活跃教学标注、过期时间戳与悬浮球可见性标记由 `apps/desktop` 与 `client-ui-screen-bar` 消费。
- **全局偏好依赖 `ctx.memoryEngine`。** 当未挂载记忆引擎时，偏好增删改查方法会抛出 `SCREEN_MEMORY_UNAVAILABLE`；全屏会话打开则会优雅降级为空偏好列表并标记 `preferencesContextDegraded: true`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
