---
description: "全屏计算机操作会话服务定义（ctx.screenSession）、状态机、接管计时器、双击 Esc 停止和弦与模拟显示提供方。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-screen-session

[English](README.md) | 中文

## 概述

`ctx.screenSession` 负责本机全屏计算机操作会话的状态机。它依据校验后的配置将调用方请求显式解析为冻结规格，将每次全屏运行绑定到现有或新建的工作 Session，记录读取必需的 `screen/opened` 与 `screen/closed` Session 事件，在根总线上发布驱动悬浮条与覆盖层窗口的 `screen/state` 更新，通过可注入时钟管理鼠标与键盘接管计时器，执行双击 Escape 停止和弦，将敏感步骤路由到共享审批编号，并提供面向无密钥测试与快照的确定性 `FakeDisplayProvider`。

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

当宿主组合需要单一所有者来管理全屏计算机操作生命周期状态（`ready`、`teaching`、`working`、`paused`、`review`、`finished`）、人类接管检测与自动恢复计时、双击 Escape 停止、悬浮球折叠状态以及全屏区间的持久化 Session 审计记录时，选择本包。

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
    stopChordMs: 1000
    defaultAgent: default
    computerUseProvider: computer-use-host-screen
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `defaultSpeed` | `'balanced'` | 请求省略 `speed` 时由 `resolve()` 补全的速度预设。 |
| `speedProfiles.deliberate` | `{ interStepDelayMs: 600, verifyCadence: 'every-step' }` | `deliberate` 预设的步间延迟与校验频率。 |
| `speedProfiles.balanced` | `{ interStepDelayMs: 250, verifyCadence: 'commit-and-every-third' }` | `balanced` 预设的步间延迟与校验频率。 |
| `speedProfiles.fast` | `{ interStepDelayMs: 0, verifyCadence: 'change-or-commit' }` | `fast` 预设的步间延迟与校验频率。 |
| `takeover.thresholdPx` | `40` | 触发智能体暂停所需的累计指针移动逻辑像素阈值。 |
| `takeover.resumeAfterMs` | `2500` | 未固定暂停时，人类输入停止后自动恢复控制的静止毫秒数。 |
| `stopChordMs` | `1000` | `working` 状态下两次按下 Escape 触发停止的时间窗口（毫秒）。 |
| `defaultAgent` | `'default'` | 请求省略 `agent` 时由 `resolve()` 补全的默认常驻智能体标识。 |
| `computerUseProvider` | `'computer-use-host-screen'` | 解析后的全屏规格绑定的计算机操作提供方名称。 |

本插件依赖 `sessions`。未知配置键、非有限阈值、越界延迟与空白字符串均在加载阶段失败。

### 使用服务

`ctx.screenSession` 暴露 `ScreenSessionService` 接口：

| 方法 | 用途 |
|---|---|
| `registerDisplayProvider(provider)` / `displayProvider()` | 注册 `ScreenDisplayProvider` 直至注销函数执行，或读取当前生效的显示提供方。 |
| `resolve(request)` / `resolveWithModelCheck(request, signal?)` | 将默认值显式解析为冻结的 `ScreenSessionSpec`；缺少显示器、未知 Session 或模型路由不支持图像输入时直接失败。 |
| `open(spec, actor)` | 绑定现有 Session 或创建新的工作 Session，记录 `screen/opened`，发送 `screen/state`，并返回携带 `AbortSignal` 的 `ScreenSessionHandle`。 |
| `get(id)` / `list()` | 读取打开中全屏会话的不可变快照。 |
| `startTeaching(id, marks)` / `startWorking(id, step?)` / `updateStep(id, step)` | 在 `ready`、`teaching` 与 `working` 之间推进状态并更新覆盖层步骤说明。 |
| `markInputDispatched(id, input)` / `markInputVerified(id)` | 追踪尚未校验的输入动作，使中途停止时明确报告输入可能已送达且不会重试。 |
| `personInput(id, input)` / `pin(id, pinned)` / `waitUntilNotPaused(id, signal?)` | 在指针移动达到 `thresholdPx` 或任意按键与鼠标按下时立即暂停，管理 `resumeAfterMs` 静止计时器与手动固定暂停，并允许智能体派发等待控制权归还。 |
| `escPress(id, actor?)` | 首次按下在 `stopChordMs` 内激活提示，窗口内第二次按下干净停止，超时自动重置，且在 `review` 状态下绝不决定或取消待决审批。 |
| `enterReview(id, approval)` / `resolveReview(id, approval, outcome, options?)` | 将 `review` 状态绑定到悬浮条卡片与收件箱共享的同一 `ApprovalId`。 |
| `setHidden(id, hidden)` | 切换悬浮球折叠状态而不改变会话状态或取消计时器。 |
| `finish(id, outcome, summary?)` / `stop(id, actor, reason)` / `close(id)` | 结束全屏会话，停止时中止 `AbortController`，仅记录一次 `screen/closed`，并清理计时器与监听器。 |

<a id="understand-the-implementation"></a>
## 理解实现

**请求与规格分离。** 所有默认值（`agent`、`display`、`speed`、`takeover`、`stopChordMs`、`computerUseProvider`）都在 `resolve()` 中根据已校验的 `Config` 与当前 `ScreenDisplayProvider` 显式解析。`open()` 直接消费冻结的 `ScreenSessionSpec`，不存在隐藏回退默认值。若模型路由的 `inputModalities` 不包含 `'image'`，会立即抛出 `SCREEN_MODEL_NO_IMAGE_INPUT` 并指明需在 `Settings › Models` 中更改模型。

**状态机与计时器。** 所有静止自动恢复计时器与双击 Escape 和弦计时器均运行在单个可注入 `Clock` 之上（生产环境使用 `systemClock`，测试通过 `createScreenSessionPlugin()` 注入 `createFakeClock`）。在 `working` 状态下，指针位移按欧氏距离累计直至达到 `takeover.thresholdPx`，而鼠标按键与键盘按下会立即暂停。未固定暂停期间的后续输入会重置 `takeover.resumeAfterMs`。固定暂停会取消计时器直到手动继续。若在未校验输入在途时停止，`screen/closed` 与 `finished` 状态均会记录明确提示，说明输入可能已送达且不会重试。

**事件与释放。** `screen/opened` 与 `screen/closed` 作为读取必需事件合并进 `SessionEventMap`，防止旧读取方静默丢弃全屏边界。`screen/state` 在根 Cordis 总线上发出并隔离监听器异常，绝不写入 Session 日志。插件卸载时，先撤回 `ctx.screenSession`，再由 `dispose()` 关闭全部活跃会话，为尚未结束的区间补记 `screen/closed`，拒绝待决的暂停等待者并清除所有计时器。

<a id="further-exploration"></a>
## 延伸阅读

- [计算机操作注册表](../../computer-use/computer-use/README.zh.md)——协调 `host` 与 `isolated` 计算机操作提供方的目标感知多提供方注册表。
- [用户审批](../../interaction/user-approval/README.zh.md)——与 `review` 状态共享 `ApprovalRequestId` 的审批生命周期服务。

<a id="model-experience"></a>
## 模型体验

### 全屏会话生命周期事件

#### 模型看到什么

`ctx.screenSession` 不直接注册提示词分区或模型工具。其持久化的 `screen/opened` 与 `screen/closed` Session 事件保存在消息表面之外的 Session 日志中，供对话展示器、SDK 消费方与下游上下文提供方重建完整的全屏区间。

#### Token 影响

本服务本身不向模型请求增加任何 Token。

#### KV Cache 影响

本服务不修改系统提示词或已缓存的请求前缀。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **原生显示驱动位于独立包中。** 本包提供 `ScreenDisplayProvider` 接口与确定性 `FakeDisplayProvider`；各平台截屏与原生输入驱动（`computer-use-host-screen`）通过 `registerDisplayProvider()` 接入。
- **桌面悬浮条与覆盖层窗口位于桌面壳层。** 根总线 `screen/state` 事件携带的状态与悬浮球可见性标记由后续工作包中的 `apps/desktop` 与 `client-ui-screen-bar` 消费。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
