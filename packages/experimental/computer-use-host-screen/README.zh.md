---
description: "本机全屏计算机操作提供方（ctx.hostScreen、fullDisplay CUA、ScreenDisplayProvider），提供操作系统无关驱动边界与 macOS ScreenCaptureKit + CGEventTap 驱动。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-computer-use-host-screen

[English](README.md) | 中文

## 概述

`@moonweaveai/orsus-experimental-computer-use-host-screen` 提供本机宿主电脑上的全屏计算机操作能力（`fullDisplay: true`）。它在 `ctx.computerUse` 中注册高优先级的 `scope: 'host'` 提供方，向 `ctx.screenSession` 挂载 `ScreenDisplayProvider`，并暴露 `ctx.hostScreen`（`HostScreenService`）用于免重新截屏的局部放大裁剪、派发前辅助功能目标检测、按住按键释放、显示器重配置追踪以及过滤合成事件后的人类输入监听。在 macOS 上，它通过扩展后的 `dsh-cua-native` Swift 助手执行 `ScreenCaptureKit` PID 树窗口排除与只听模式的 `CGEventTap`。

## 目录

- [使用本包](#use-this-package)
- [架构决策](#architecture-decision)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择它

当宿主组合需要不带 `appHandle` 的全屏计算机操作（`screenshot`、`click`、`drag`、`scroll`、`hover`、`typeText`、`pressKey` 与 `annotate`）、截图自动排除 Orsus Electron 窗口、`AXSecureTextField` 派发前拒绝以及用于人类接管检测的非合成输入监听时，选择本包。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-computer-use-host-screen'
  config:
    priority: 10
    syntheticEventTag: '0x4f525355535f4355'
    captureFormat: webp
    captureQuality: 82
    maxCachedFrames: 2
    helperRestartLimit: 1
    requestTimeoutMs: 15000
    graceMs: 3000
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `priority` | `10` | 在 `ctx.computerUse` 的 `scope: 'host'` 中的选择优先级（高于 `dsh-cua` 默认优先级 `0`）。 |
| `syntheticEventTag` | `'0x4f525355535f4355'` | 写入第 3 层 HID 事件 `kCGEventSourceUserData` 并由人类输入监听器忽略的 64 位十六进制标签。 |
| `personInputPolicy` | `'takeover-on-input'` | 常规人工输入策略（`'takeover-on-input'` 在移动鼠标或按键时暂停；`'coexist'` 允许人类与智能体在后台派发期间并行工作而不互相干扰）。 |
| `preserveUserFocus` | `true` | 保持用户当前前台窗口焦点，并在极少数第 3 层回退移动后恢复物理光标位置。 |
| `captureFormat` | `'webp'` | 截屏与局部裁剪使用的图像编码格式（`'webp'`、`'jpeg'` 或 `'png'`）。 |
| `captureQuality` | `82` | 应用于 WebP 与 JPEG 输出的有损压缩质量（`1`..`100`）。 |
| `maxCachedFrames` | `2` | 内存中保留用于免重新截屏局部裁剪的全分辨率帧上限。 |
| `helperRestartLimit` | `1` | 助手崩溃后停止活跃屏幕会话前的最大自动重启次数。 |
| `orsusProcessPids` | 省略 | 可选显式指定截屏时需要排除的 Orsus Electron 进程树 PID 列表。 |
| `requestTimeoutMs` | `15000` | 单次原生助手请求的超时毫秒数。 |
| `graceMs` | `3000` | 优雅关闭与取消确认的等待毫秒数。 |
| `helperPath` | 省略 | 可选绝对路径，用于覆盖预置的 macOS Swift 助手可执行文件。 |

本插件依赖 `computerUse`、`tools`、`systemPrompt` 与 `agents`（使用真实 macOS 驱动时还需 `subprocess`）。未知配置键、相对 `helperPath`、非法十六进制标签与越界限制均在加载阶段失败。

### 使用服务

`ctx.hostScreen` 暴露 `HostScreenService` 接口：

| 方法 | 用途 |
|---|---|
| `driverCapabilities` | 当前生效的 `HostScreenDriver` 支持的静态平台与能力标记。 |
| `listDisplays(signal?)` | 枚举已连接显示器及其逻辑点坐标边界、缩放倍率与主显示器标记。 |
| `inspectTarget(x, y, displayId?, signal?)` | 检测指定逻辑显示坐标处的目标应用身份、辅助功能角色/标题/边界以及 `isSecureField`。 |
| `cropLatestFrame(key, rect, options?)` | 直接从内存缓存的全分辨率帧（按显示器或会话键）裁剪区域，不重新截屏。 |
| `subscribePersonInput(handler)` | 推送过滤掉 `syntheticEventTag` 后的真实人类指针与键盘输入事件。 |
| `subscribeDisplayChanges(handler)` | 在显示器插拔、移动或分辨率变化时通知监听器。 |
| `releaseHeldInputs(signal?)` | 释放第 3 层合成输入序列中可能保持按下状态的鼠标按键或修饰键。 |
| `checkPermissions(signal?)` | 无弹窗预检屏幕录制、辅助功能与输入监控权限状态。 |

<a id="architecture-decision"></a>
## 架构决策

**为何方案 A 优于方案 B（`trycua` Cua Driver 适配器）。** 本包采用方案 A：扩展本地签名的 macOS Swift 助手（`packages/experimental/cua-macos/native/Sources/CuaNative/`）并配合操作系统无关的 `HostScreenDriver` 接口。方案 B（`trycua` Cua Driver 适配器）面向外部虚拟机或容器服务，无法构造排除 Orsus 实时 Electron 进程树（主进程、Host、渲染进程与辅助进程）的本地 macOS `SCContentFilter(display:excludingWindows:)`，无法将 `kCGEventSourceUserData` 合成事件标签与 `<= 50 ms` 的本地只听 `CGEventTap` 配对，也缺少派发前 `AXSecureTextField` 拒绝能力。

**为何原生 `CGEventTap` 优于 `uiohook-napi`。** 在 macOS 上，`uiohook-napi` 不暴露 `kCGEventSourceUserData`（`CGEventGetIntegerValueField(event, .eventSourceUserData)`）。若无法读取该 64 位标签，智能体发出的第 3 层合成指针与键盘事件将与真实人类输入无法区分，从而误触发人类接管暂停。将只听模式的 `CGEventTapCreate(.cgSessionEventTap, .headInsertEventTap, .listenOnly, ...)` 放在现有已签名的 Swift 助手内，可直接读取 `kCGEventSourceUserData`、忽略智能体标签事件、仅排队真实人类输入，且不引入额外的原生 Node 插件。

<a id="understand-the-implementation"></a>
## 理解实现

**宿主作用域优先级与应用级共存。** `computer-use-host-screen` 以 `scope: 'host'` 和默认 `priority: 10` 注册到 `ctx.computerUse`，即使 `dsh-cua`（优先级 `0`）先占用工具槽位，宿主智能体的 `cua` 调用仍会路由到本包。显示器级操作（`screenshot`、`click`、`drag`、`scroll`、`hover`、`typeText`、`pressKey`、`annotate`、`getCapabilities`）直接由 `HostScreenDriver` 处理，而应用级操作（`getApp`、`getState` 或携带 `appHandle` 的调用）会委托给同作用域中优先级较低的宿主提供方（如 `dsh-cua`）。

**截屏排除、安全闸门与三层派发。** 全屏截屏对 `owningApplication.processID` 属于 Orsus Electron 进程树的每个窗口应用 `SCContentFilter(display:excludingWindows:)`，绝不仅依赖窗口共享属性。每次显示器输入派发前，提供方先检测目标元数据，携带目标的 `app`、`role`、`title`、`bounds` 与 `isSecureField` 执行 `cua/before-action` 瀑布流，并在目标为 `AXSecureTextField` 时以 `SECURE_FIELD_REFUSED` 拒绝 `typeText` 与 `setValue`。输入按第 1 层（辅助功能）、第 2 层（按进程 `PIDEventPoster`）与第 3 层（带标签 HID `CGEventPost`）依次路由，同时发送 `cua/activity` 并持久化 `CuaResultMeta`。

**崩溃恢复与显示器变更。** 原生助手崩溃时，所有活跃 `working` 屏幕会话会立即暂停，缓存帧与显示坐标映射会清空，助手最多按 `helperRestartLimit` 重启。任何在途未校验输入绝不重放。若崩溃次数超过 `helperRestartLimit`，活跃屏幕会话将以 `helper-crashed` 停止。显示器插拔或分辨率变化时，缓存几何信息会失效，活跃 `working` 会话会暂停等待人类查看或恢复。

<a id="further-exploration"></a>
## 延伸阅读

- [屏幕会话](../screen-session/README.zh.md)——全屏会话状态机（`ctx.screenSession`）与 `ScreenDisplayProvider` 接口。
- [CUA macOS](../cua-macos/README.zh.md)——已签名的 macOS Swift 助手与应用级桌面提供方。
- [计算机操作注册表](../../computer-use/computer-use/README.zh.md)——协调 `host` 与 `isolated` 提供方的目标感知多提供方注册表。

<a id="model-experience"></a>
## 模型体验

### 全屏 `cua` 工具与提示词指引

#### 模型看到什么

本提供方注册 `fullDisplay: true` 的 `cua` 工具，并贡献简短的 `computer-use:host-screen` 系统提示词分区，说明显示器级截屏、`screenshot-pixels` 坐标、`intent` 声明与不触发输入的 `annotate` 标注。持久化的 `CuaResultMeta` 会从模型可见文本中剥离，仅保留在会话元数据中。

#### Token 影响

系统提示词分区固定增加约 90 个 Token。显示器截图按配置的 WebP/JPEG 格式经由 `ctx.llm.imageRequestTarget` 投影，局部放大裁剪直接复用缓存全分辨率帧而不重新截屏。

#### KV Cache 影响

`computer-use:host-screen` 提示词分区在多轮对话间保持静态，不破坏系统提示词前缀缓存。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **Windows 原生执行需要 Windows 10 2004（build 19041）或更高版本。** `src/drivers/windows/` 实现了 `WDA_EXCLUDEFROMCAPTURE`、每显示器 DPI 缩放、三层 UIA/`PostMessageW`/带标签 `SendInput`、`WH_MOUSE_LL`/`WH_KEYBOARD_LL` 过滤、`IsPassword` 拒绝与 UIPI 提权检测；旧版 Windows 会以 `DISPLAY_UNAVAILABLE` 显式报错。
- **Linux Wayland 以显式降级模式运行。** `src/drivers/linux/` 在 X11 上提供完整截屏、XTest、AT-SPI 与 XInput2 人工输入监听，在 Wayland 上使用 XDG Desktop Portals（带 `restore_token` 的 ScreenCast + PipeWire、RemoteDesktop 与 AT-SPI），并将 `supportsPersonInputMonitor` 设为 `false` 且给出显式降级说明（暂停需通过悬浮条、Esc 与键盘触发）。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
