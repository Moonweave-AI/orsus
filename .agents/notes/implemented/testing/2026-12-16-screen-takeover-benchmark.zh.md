# Agent Note: 宿主屏幕接管延迟基准

Status: implemented

[English](2026-12-16-screen-takeover-benchmark.md) | 中文

## 问题

宿主全屏计算机控制横跨三个包（`@moonweaveai/orsus-experimental-computer-use-host-screen`、`@moonweaveai/orsus-experimental-screen-session` 和 `@moonweaveai/orsus-experimental-environment`）。当智能体执行多步序列期间，用户移动指针超过 `thresholdPx` 或按下鼠标按键与键盘按键时，harness 必须在 p95 不超过 50 ms（`PF-1`）内暂停屏幕会话、获取共享宿主 `InputLease`、在原子步骤边界取消在途的 Tier-3 序列门控并调用 `releaseHeldInputs()`，避免按住的鼠标键或修饰键与用户争夺控制权。

## 决定

[screen-takeover.bench.ts](../../../../benchmarks/screen-takeover/screen-takeover.bench.ts) 在五个独立的编译后纯 Node worker 进程（[screen-takeover.worker.ts](../../../../benchmarks/screen-takeover/screen-takeover.worker.ts)）中验证端到端宿主接管路径，所有三个包均通过其构建后的 `lib/` 入口加载，不启用 TypeScript 加载器。

### 负载与计时边界

每个 worker 在 `FakeHostScreenDriver` 上挂载 `SessionRegistry`、`createScreenSessionPlugin` 与 `HostScreenTakeoverCoordinator`（配置 `thresholdPx: 40`、`resumeAfterMs: 2500`），先执行 10 轮不计时的预热循环，再在同一个活跃屏幕会话上执行 200 轮计时的接管循环。每轮都会打开一个 `Tier3SequenceGate`（`drag`）、持有共享宿主 `InputLease` 守卫、将左键与修饰键 `55` 标记为按住状态、发送一条带合成标记的干扰事件（`0x4f525355535f4355`）和一条 15 px 的低于阈值移动事件（断言均不触发暂停），随后在发送真实无标记触发事件（轮换 25 px 越阈值移动、鼠标左键按下、`Escape` 按键按下）前启动计时器。当 `ScreenSessionService` 进入 `paused`、`isHostInputBlocked` 为真、`Tier3SequenceGate` 被取消且中止、`releaseHeldInputs()` 返回已释放 `['left']` 与 `[55]`、并且共享宿主守卫释放使独占租约进入 `granted` 状态后，计时器停止。使用假时钟推进 `2500 ms` 静止自动恢复发生在两轮计时窗口之外。

### 内存端点与预算

每个 worker 将全进程峰值 RSS（`process.resourceUsage().maxRSS / 1024`）上报给 `recordPeakMemory`，并将 `p50 per takeover`、`p95 per takeover` 与 `200 takeovers total`（含进程 `cpuMs`）上报给 `recordTimings`。[budgets.ts](../../../../benchmarks/screen-takeover/budgets.ts) 设定参考机期望值：`p50Ms: 2`（`ciTimeBudget` = `5 ms`）、`p95Ms: 20`（`ciTimeBudget` = `50 ms`，执行 `PF-1`），以及前 40 轮与后 40 轮中位数比值的无缩放上限 `5`，以便在会话日志或监听器映射出现 `O(n)` 退化时触发 CI 失败。

## 校准证据

2026-12-16，Apple M5（`arm64`，Node `v26.12.0`）运行了五个独立 worker 样本（每个样本 200 轮计时接管，每个样本记录 420 条 `computer/takeover` 事件）。

| 测量项 | 5 样本中位数 | 样本范围 | CI 预算 |
|---|---:|---:|---:|
| 单次接管 p50（ms） | 0.151 | 0.117–0.189 | 5 |
| 单次接管 p95（ms） | 0.451 | 0.375–0.457 | 50 |
| 单次接管最大值（ms） | 5.123 | 4.177–6.510 | — |
| 200 次接管墙钟 / CPU（ms） | 43.208 / 57.621 | 39.472–51.424 / 40.454–73.121 | — |
| 尾段 / 头段中位数比值 | 0.705 | 0.650–1.096 | 5 |
| 全进程峰值 RSS（MB） | 122.4 | — | — |

## 考虑过的替代方案

- 在带 `tsx` 的 Vitest 单元测试中计时：在 TypeScript 加载器下运行且共享测试运行器堆，无法反映已编译 `lib/` 的执行情况或独立进程峰值 RSS。
- 在 `test:bench` 中接入真实操作系统 HID 钩子（`CGEventTap` / `WH_MOUSE_LL` / `libinput`）：无头 CI runner 缺少桌面会话与辅助功能授权，因此原生驱动系统调用延迟留在平台原生辅助程序验证中，而非跨平台基准通道。
- 将 2500 ms 静止计时器计入墙钟延迟：等待真实定时器测量的是休眠抖动而非接管响应速度；静止自动恢复语义由假时钟单元测试与录制会话快照验证。

## 影响

该基准在每次 CI 运行中跨 JavaScript 协调栈（`HostScreenTakeoverCoordinator`、`ScreenSessionService` 与 `InputLeaseController`）强制执行 50 ms 的 `PF-1` 接管上限。原生操作系统事件拦截投递延迟与平台 `releaseHeldInputs()` IPC 往返延迟不在本无头门禁覆盖范围内，由原生宿主运行环境单独验证。
