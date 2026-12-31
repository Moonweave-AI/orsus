---
description: "本机全屏计算机操作提供方（ctx.hostScreen、fullDisplay CUA、ScreenDisplayProvider），提供操作系统无关驱动边界与 macOS ScreenCaptureKit + CGEventTap 驱动。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-computer-use-host-screen

[English](README.md) | 中文

## 概述

`@moonweaveai/orsus-experimental-computer-use-host-screen` 提供本机宿主电脑上的全屏计算机操作能力（`fullDisplay: true`）。它在 `ctx.computerUse` 中注册高优先级的 `scope: 'host'` 提供方，向 `ctx.screenSession` 挂载 `ScreenDisplayProvider`，并暴露 `ctx.hostScreen`（`HostScreenService`）用于免重新截屏的局部放大裁剪、派发前辅助功能目标检测、按住按键释放、显示器重配置追踪以及过滤合成事件后的人类输入监听。在 macOS 上，它通过扩展后的 `orsus-cua-native` Swift 助手执行 `ScreenCaptureKit` PID 树窗口排除与只听模式的 `CGEventTap`。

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
| `priority` | `10` | 在 `ctx.computerUse` 的 `scope: 'host'` 中的选择优先级（高于 `orsus-cua` 默认优先级 `0`）。 |
| `syntheticEventTag` | `'0x4f525355535f4355'` | 写入第 3 层 HID 事件 `kCGEventSourceUserData` 并由人类输入监听器忽略的 64 位十六进制标签。 |
| `personInputPolicy` | `'takeover-on-input'` | `'coexist'` 允许后台工作。人工接管会中断正在派发的输入，手动暂停和停止始终生效。 |
| `monitorPollIntervalMs` | `20` | macOS 和 Windows 活跃任务的人工输入检查间隔。 |
| `displayPollIntervalMs` | `500` | Windows 和 macOS 活跃会话缺少输入监听权限时的显示变更检查间隔，范围为 100–5000 毫秒。 |
| `preserveUserFocus` | `true` | 保持用户当前前台窗口焦点，并在极少数第 3 层回退移动后恢复物理光标位置。 |
| `captureFormat` | `'webp'` | 截屏与局部裁剪使用的图像编码格式（`'webp'`、`'jpeg'` 或 `'png'`）。 |
| `captureQuality` | `82` | 应用于 WebP 与 JPEG 输出的有损压缩质量（`1`..`100`）。 |
| `maxCachedFrames` | `2` | 内存中保留用于免重新截屏局部裁剪的全分辨率帧上限。 |
| `helperRestartLimit` | `1` | 助手崩溃后停止活跃屏幕会话前的最大自动重启次数。 |
| `orsusProcessPids` | 省略 | 可选显式指定截屏时需要排除的 Orsus Electron 进程树 PID 列表。 |
| `textChunkSize` | `16` | Windows `typeText` 每次可取消分块发送的 UTF-16 代码单元数（`1`..`256`，保留代理对完整）。 |
| `pointerNoisePx` | `2` | Windows 接管轮询忽略纯光标抖动的物理像素阈值（`0`..`50`）。 |
| `windowChangeWaitMs` | `400` | Windows 输入后观察窗口变化的等待上限毫秒数（`0`..`5000`，`0` 表示禁用观察）。 |
| `windowChangeCheckpointsMs` | `[40, 80, 160]` | Windows 在 `windowChangeWaitMs` 上限前用于检测稳定变化并提前结束等待的递增检查点毫秒列表（`1`..`5000`）。 |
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
| `checkPermissions(signal?)` | 无弹窗预检屏幕录制、辅助功能与输入监控。只有 macOS 授予这些权限；在其他系统上，值为 `false` 的标志会附带 `problem`，说明原因和下一步。`PERMISSION_DENIED` 仅用于缺少 macOS 权限；会话锁定或状态未知、没有显示器、目标受保护或已变化、输入只被部分接受、辅助程序缺失或过慢，各有自己的错误码。 |

<a id="architecture-decision"></a>
## 架构决策

**为何方案 A 优于方案 B（`trycua` Cua Driver 适配器）。** 本包采用方案 A：扩展本地签名的 macOS Swift 助手（`packages/experimental/cua-macos/native/Sources/CuaNative/`）并配合操作系统无关的 `HostScreenDriver` 接口。方案 B（`trycua` Cua Driver 适配器）面向外部虚拟机或容器服务，无法构造排除 Orsus 实时 Electron 进程树（主进程、Host、渲染进程与辅助进程）的本地 macOS `SCContentFilter(display:excludingWindows:)`，无法将 `kCGEventSourceUserData` 合成事件标签与 `<= 50 ms` 的本地只听 `CGEventTap` 配对，也缺少派发前 `AXSecureTextField` 拒绝能力。

**为何原生 `CGEventTap` 优于 `uiohook-napi`。** 在 macOS 上，`uiohook-napi` 不暴露 `kCGEventSourceUserData`（`CGEventGetIntegerValueField(event, .eventSourceUserData)`）。若无法读取该 64 位标签，智能体发出的第 3 层合成指针与键盘事件将与真实人类输入无法区分，从而误触发人类接管暂停。将只听模式的 `CGEventTapCreate(.cgSessionEventTap, .headInsertEventTap, .listenOnly, ...)` 放在现有已签名的 Swift 助手内，可直接读取 `kCGEventSourceUserData`、忽略智能体标签事件、仅排队真实人类输入，且不引入额外的原生 Node 插件。

<a id="understand-the-implementation"></a>
## 理解实现

macOS 在首次主动操作时才准备 Swift 助手，优先使用指定路径或可用的预编译文件。准备失败或取消后可重试。打开屏幕会话前调用 `prepareDisplays()` 刷新显示器，空闲时只订阅显示变更不会启动助手或轮询。同一显示器上的会话分别保留自己的截图，直至缓存淘汰。

隔离环境缺少可执行的提供方时，工具返回 `COMPUTER_ENV_UNSUPPORTED`，不会操作主机。屏幕会话处于工作或暂停状态时才监听人工输入。无坐标输入会在审查前读取驱动可提供的焦点信息；输入时刻焦点落在 Orsus 窗口时，驱动会将其交还给智能体正在操作的窗口，或 Orsus 后面的窗口；该窗口已关闭时返回 `WINDOW_CHANGED`。指向 Orsus 窗口的指针操作会送达其后面的窗口：驱动先将该窗口前置，再请 Desktop 让指针穿过操作栏，最后最小化主窗口。仍然留在原处的 Orsus 窗口会像其他窗口一样接收操作。每条助手回复维护独立的意图令牌：`inbox.nextStep` 中的用户插话（steer）、暂停、人工接管或停止会使此前决定的所有输入动作立即失效（尚未进入驱动时返回未发送的 `INPUT_SUPERSEDED`，派发中途中断时诚实标记可能部分发送并保证执行一次 `releaseHeldInputs()`，绝不重复发送）。审批绑定至所检查的窗口、控件与内容，在人工批准或等待超过一秒后重新检查，若目标已变化则以 `ACTION_TARGET_CHANGED` / `TARGET_CHANGED` 拒绝派发。采集或审查期间的显示变化会使原坐标失效，需要重新截图。

**宿主作用域优先级与应用级共存。** `computer-use-host-screen` 以 `scope: 'host'` 和默认 `priority: 10` 注册到 `ctx.computerUse`，即使 `orsus-cua`（优先级 `0`）先占用工具槽位，宿主智能体的 `cua` 调用仍会路由到本包。显示器级操作（`screenshot`、`click`、`drag`、`scroll`、`hover`、`typeText`、`pressKey`、`annotate`、`getCapabilities`）直接由 `HostScreenDriver` 处理，而应用级操作（`getApp`、`getState` 或携带 `appHandle` 的调用）会委托给同作用域中优先级较低的宿主提供方（如 `orsus-cua`）。

**macOS 截屏排除、安全闸门与三层派发。** 全屏截屏对 `owningApplication.processID` 属于 Orsus Electron 进程树的每个窗口应用 `SCContentFilter(display:excludingWindows:)`，绝不仅依赖窗口共享属性。每次显示器输入派发前，提供方先检测目标元数据，携带目标的 `app`、`role`、`title`、`bounds` 与 `isSecureField` 执行 `cua/before-action` 瀑布流，并在目标为 `AXSecureTextField` 时以 `SECURE_FIELD_REFUSED` 拒绝 `typeText` 与 `setValue`。输入按第 1 层（辅助功能）、第 2 层（按进程 `PIDEventPoster`）与第 3 层（带标签 HID `CGEventPost`）依次路由，同时发送 `cua/activity` 并持久化 `CuaResultMeta`。

**崩溃恢复与显示器变更。** 原生助手崩溃时，所有活跃 `working` 屏幕会话会立即暂停，缓存帧与显示坐标映射会清空，助手最多按 `helperRestartLimit` 重启。任何在途未校验输入绝不重放。若崩溃次数超过 `helperRestartLimit`，活跃屏幕会话将以 `helper-crashed` 停止。显示器插拔或分辨率变化时，缓存几何信息会失效，活跃 `working` 会话会暂停等待人类查看或恢复。

**审批与信任策略。** 无论哪个 provider 持有工具槽，本 provider 都会挂载 `cua` 审批策略。`tools/pre-execute` 监听器（以 `prepend` 注册）用 `cua` 操作 schema 校验参数，在 autonomy 或 taint 门控询问任何人之前，拒绝未知方法或不接受的参数，并说明有效方法或参数。存在 `ctx.taint` 时，`metadata` 方法的结果与失败调用标为 `verified`（其余 `cua` 结果仍为不可信），按效果对调用分类，并在审批问题中写明动作（例如 `Clicking in the agent's desktop (application app-1, window 2)`）。受污染时，`observe` 调用直接通过；隔离桌面上的 `focus` 与 `pointer-move` 调用直接通过；`input`、`launch` 以及 Host 电脑上除 `observe` 与 `metadata` 之外的所有调用都会询问。用户在隔离桌面上允许一次 `input` 或 `launch` 调用后，同一 Session、同一轮次、同一环境中的后续同类调用不再询问，并记录为 `allowance` 决定，批准指明了人时一并记录此人。这类调用的审批问题会说明：批准后本轮剩余时间里也允许在智能体桌面上点击、输入、打开应用并浏览网页。用户在收件箱中作出决定时，该批准还会通过可选的 `egress` 服务（`openWebBrowsing`，由该 Session 持有）为该环境开放网页浏览，直到覆盖结束；存储的允许规则或自动决定不会开放浏览。声明 `intent` 为 `send`、`submit`、`delete`、`publish` 或 `pay` 的调用、新一轮次、用户接管、环境变化或被拒绝的审批会结束该覆盖并关闭浏览；`computer-use-guard` 仍会对敏感动作询问。

<a id="further-exploration"></a>
## 延伸阅读

- [屏幕会话](../screen-session/README.zh.md)——全屏会话状态机（`ctx.screenSession`）与 `ScreenDisplayProvider` 接口。
- [CUA macOS](../cua-macos/README.zh.md)——已签名的 macOS Swift 助手与应用级桌面提供方。
- [计算机操作注册表](../../computer-use/computer-use/README.zh.md)——协调 `host` 与 `isolated` 提供方的目标感知多提供方注册表。

<a id="model-experience"></a>
## 模型体验

### 全屏 `cua` 工具与提示词指引

#### 模型看到什么

本提供方注册 `fullDisplay: true` 的 `cua` 工具，并贡献简短的 `computer-use:host-screen` 系统提示词分区，说明显示器级截屏、`screenshot-pixels` 坐标、`intent` 声明、不触发输入的 `annotate` 标注，以及把可预期的步骤作为一条回复中的多个调用发送（`CUA_BURST_GUIDANCE`）。持久化的 `CuaResultMeta` 会从模型可见文本中剥离，仅保留在会话元数据中。

#### Token 影响

系统提示词分区固定增加约 160 个 Token。显示器截图按配置的 WebP/JPEG 格式经由 `ctx.llm.imageRequestTarget` 投影，局部放大裁剪直接复用缓存全分辨率帧而不重新截屏。

#### KV Cache 影响

`computer-use:host-screen` 提示词分区在多轮对话间保持静态，不破坏系统提示词前缀缓存。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **Windows 10 2004 及以上版本。** 使用 Win32 枚举显示器和 DPI，GDI 按需截图。Windows 只允许窗口所属进程设置截图保护，因此驱动请 Desktop 设置（最多等待 `windowProtectionWaitMs`，默认 600），仍然可见的 Orsus 窗口会被涂掉，可点击穿透的浮层除外。只向按所在显示器 DPI 绘制的经典 Win32 和 Windows Forms 控件投递消息。其他窗口（浏览器、WinUI、WPF、Qt、终端）在元素支持时使用 UI Automation `Invoke`，否则先把窗口带到前台再用 `SendInput`；Windows 拒绝时不会输入任何内容，长文本按 `textChunkSize` 分块可取消地发送。启用 `preserveUserFocus` 时会放回指针；用户原来的窗口在不遮住结果时也会放回前台。输入后观察仅截取目标窗口矩形，按 `windowChangeCheckpointsMs` 直至 `windowChangeWaitMs`（默认 400，`0` 表示不检查）采样，在检测到非 Orsus 稳定变化时立即提前返回（忽略纯 Z 序前置与 Orsus 自身窗口）并在无变化时提示模型。UI Automation 提供密码框检查。接管通过 `GetLastInputInfo` 的活动时间判断，不读取按键内容，忽略 Orsus 操作栏上的活动及 `pointerNoisePx` 内的微小指针抖动，读取失败时保持安全侧触发接管。停止请使用操作栏或桌面快捷键。
- **Windows 的各部分单独失败。** 读不出的显示器或窗口会被跳过，锁定状态未知不再阻止操作，没有 UI Automation 时截图和指针输入照常。模型看不了图片的任务会在本轮内借用另一个能看图的已配置模型；没有这样的模型时，Windows 上 `screenshot` 返回前台窗口的编号文字。`selfTest()` 在不发送输入的情况下逐项试验。
- **Linux X11。** 需要 `xrandr`、ImageMagick `import`、`xdotool` 和 Python 3 的 AT-SPI 绑定。输入和显示变化监听还需 `xinput` 与 `xev`。驱动在可见窗口中通过 AT-SPI 定位控件，检查密码框，在已聚焦的可编辑控件中插入 Unicode 文本。部分工具包会忽略合成窗口消息，因此已聚焦的窗口使用 XTest 发送按键。未检测到桌面会话时跳过主机屏幕注册。
- **Linux Wayland。** 需要 Python 3 PyGObject（Gio、GLib、Atspi、Gst 1.0，可选 Gdk 3.0）及 GStreamer 的 `pipewiresrc`、`videoconvert`、`pngenc`、`appsink`。每个授权会话保持原 D-Bus 连接，通过 `OpenPipeWireRemote` 截图。远程输入仅用于同一会话内选定的屏幕与已授权设备。拒绝或撤销授权后停止，不能自动监听人工接管。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
