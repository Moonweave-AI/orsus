---
description: "在绑定给智能体的环境内提供桌面显示与计算机操作，注册为 computer-use 提供方并复用共享的 cua 对象 API。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-computer-use-env

[English](README.md) | 中文

## 概述

为在隔离环境内工作的智能体注册 computer-use 提供方。首次 `cua` 调用会在环境内启动虚拟桌面（Xvfb 加 XFCE，或无头 Wayland 合成器），并在环境回环地址上启动 VNC 服务器；桌面在配置的空闲时间后停止，下一次调用时再次启动。截图、AT-SPI 可访问性树以及 `xdotool` 或 `ydotool` 输入都通过远程辅助程序作为命令在环境内运行，因此桌面的任何部分都不接触宿主机。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发笔记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当智能体绑定到容器、虚拟机或远程环境，其镜像包含桌面（`env-gui`），并且智能体必须在那里而不是宿主机上操作图形应用时，选择本包。将其挂载在 `@moonweaveai/orsus-experimental-environment`、其智能体绑定、`@moonweaveai/orsus-remote-helper` 和 `@moonweaveai/orsus-computer-use` 之后。它占用唯一的 `ctx.computerUse` 提供方位置，因此在同一部署中会取代 macOS 提供方；它复用 `@moonweaveai/orsus-cua` 的 `cua` 请求校验、坐标映射和对象 API。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-computer-use-env'
  config:
    idleStopMs: 600000
```

每个字段都有与 `env-gui` 布局一致的默认值。显示：`display`（`x11` 或 `wayland`）、`displayName`、`width`、`height`、`vncPort`、`runtimeDir` 和 `inputBackend`（缺省时 `x11` 选择 `xdotool`，`wayland` 选择 `ydotool`）。缩略图：`thumbnailWidth`（`152`）、`thumbnailHeight`（`95`）和 `thumbnailQuality`（`70`）。时间：`idleStopMs`、`startTimeoutMs`、`pollIntervalMs`、`stopGraceMs`、`commandTimeoutMs` 和 `launchTimeoutMs`。上限：`maxElements`、`maxDepth`、`maxOutputBytes` 和 `typeDelayMs`。指针移动：`pointerGlideMs`（`160`；`0` 表示直接跳转）和 `pointerGlideStepMs`（`16`）；使用 `xdotool` 时，指针输入和拖动从上次读回的指针位置出发，经过间距至少 2 像素的缓动中间点滑动，使查看器和指针下的应用看到连续移动；`ydotool` 直接跳转。可执行文件：`xvfbCommand`、`dbusCommand`、`sessionCommand`、`vncCommand`、`captureCommand`、`xdotoolCommand`、`xwininfoCommand`、`xpropCommand`、`compositorCommand`、`waylandVncCommand`、`grimCommand`、`ydotoolCommand`、`ydotooldCommand`、`launchCommand` 和 `pythonCommand`。显示名、运行时目录和输入后端在加载时检查。

本包提供 `ctx.computerEnvironmentThumbnails`，用于按需采集缩放后的 JPEG 桌面缩略图（默认 `152×95`，无请求时不执行任何后台轮询）。其模型工具是 `cua`，提供方名称是 `orsus-computer-use-env`。

<a id="understand-the-implementation"></a>
## 理解实现

**延迟启动，空闲停止。** 第一次 `cua` 调用租用环境，并通过远程辅助程序启动显示栈。启动过程等待显示器就绪、已配置的 X 窗口管理器就绪，并等待提供方启动的 VNC 服务器发送协议问候。进程提前退出或就绪探测超时时，调用返回 `COMPUTER_ENV_START`。连续 `idleStopMs` 未运行操作后，提供方停止显示栈并释放租约，再由下一次调用重新启动。无法确认清理完成时，下一次调用返回 `COMPUTER_ENV_STOP`。替换桌面会话的启动产生新的代数，因此此前的应用句柄会在任何坐标映射之前返回 `STALE_APP`。重新附着到同一个由环境运行的会话时代数不变，因为其窗口和进程仍然存在。

**每个环境一个显示器，每个环境一个队列。** 绑定到同一环境的智能体共享一个桌面，其操作逐个运行。

**每个显示器名称只有一个 X 服务器。** 声明按需服务的环境（如 `env-gui` 的 `display`、`dbus`、`desktop`、`vnc` 和 `browser`）通过 `ctx.environments.ensureGui()` 管理 X 显示器。提供方附着到此显示器，并启动自己的会话总线。只有环境未运行 `desktop` 服务时，提供方才启动桌面会话，因为同一显示器上的第二个会话会再运行一个窗口管理器和面板，并在每次空闲停止时把两者一起替换。只有环境未提供 `vnc` 服务时，提供方才启动 `x11vnc`。环境和提供方分别计时。`cua` 操作在运行前后刷新环境的空闲计时器。环境停止服务后，下一次调用会先释放旧栈再启动新栈。没有按需服务的镜像和 Wayland 部署使用提供方自己的显示栈，此时 `width`、`height` 和 `vncPort` 生效。附着到环境的 X 服务器时，`displayName` 必须与镜像中的显示名一致。每个智能体保留自己的应用名称、可访问性快照和截图坐标映射。重新绑定智能体会清除它们。

**观察。** 提供方读取 AT-SPI 可访问性树。在 X 上按窗口读取时，应用、标题和精确的屏幕边界必须唯一匹配一个顶层对象。提供方用 `xwininfo` 读取客户区矩形，并用 `xprop` 读取窗口管理器的 `_NET_FRAME_EXTENTS` 属性，以便也能匹配带装饰的窗框。该属性缺失时只匹配客户区矩形。窗口几何信息或窗框数据无效时，操作返回 `COMPUTER_ENV_COMMAND`。Wayland 报告一个全屏窗口，当应用只有一个可见的顶层可访问性对象时才允许按窗口读取。匹配缺失或不唯一时返回 `STALE_WINDOW`。每个快照将元素索引绑定到观察时的 AT-SPI 对象。使用已有索引执行操作时，提供方在观察范围内查找同一对象，对象标识已失效时返回 `STALE_SNAPSHOT`。X 使用 ImageMagick `import` 截图，Wayland 使用 `grim`。宿主机将 PNG 存入附件存储，应用 `imageRequestTarget()` 后再将截图像素映射回窗口坐标。

**输入。** 指针和键盘输入在 X 上是 `xdotool` 命令行，在 Wayland 上是 `ydotool` 命令行。`setValue` 和 `performSecondaryAction` 改为调用 AT-SPI。在 X 上提供方报告 `fullDisplay: true`：不带 `appHandle` 的 `screenshot` 截取根窗口，不带 `appHandle` 的指针输入使用该显示截图的像素。在 X 上执行指针输入后，提供方用 `xdotool getmouselocation` 读回指针位置并报告 `pointerAtTarget`。`getApp` 只启动桌面条目 ID；对于不匹配任何应用的 pid、窗口 ID 或条目，返回 `APP_NOT_FOUND`。没有命令被插入 shell。每个命令受 `commandTimeoutMs` 和 `maxOutputBytes` 限制。

**放置。** 没有环境绑定的智能体以 `COMPUTER_ENV_NOT_BOUND` 失败；绑定到宿主机自身世界的智能体以 `COMPUTER_ENV_UNSUPPORTED` 失败。消息不包含宿主机路径或凭据。

**生命周期。** 释放插件会结束每个智能体会话、停止每个桌面、关闭每个世界，并在释放提供方注册之前释放每个租约。

<a id="further-exploration"></a>
## 延伸阅读

- [计算机操作子系统](../../../docs/subsystems/computer-use.zh.md)：提供方与环境桌面。
- [环境包](../environment/README.zh.md)：租约与智能体绑定。
- [环境内浏览器](../browser-use-env/README.zh.md)：共享世界打开器的浏览器运行时。
- [环境镜像包](../environment-images/README.zh.md)：`env-gui` 镜像。
- [CUA 包](../cua/README.zh.md)：共享的 `cua` 协议和对象 API。

<a id="model-experience"></a>
## 模型体验

### 环境桌面

#### 模型看到什么

使用共享请求模式的 `cua` 工具、一段说明环境内 Linux 桌面的描述，以及一个 computer-use 提示段，其中解释延迟启动、过期句柄、X 上的整屏操作循环、优先使用可访问性的操作方式，以及不支持的方法（`selectText`、HTML 粘贴，以及 Wayland 上的 `activate` 或 `show`）。在持久 PTC 中，该段会加入与其他提供方相同的 `cua` 对象 API 初始化。

#### Token 影响

增加一个约 500 词的提示段，挂载本提供方时它取代 macOS 提供方的提示段。可访问性树和截图的成本与其他提供方相同；`maxElements` 和 `maxDepth` 限制树的大小。

#### KV 缓存影响

该提示段和工具模式对一种配置是固定的，因此只一次性延长稳定前缀，后续轮次仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **只有一个提供方位置。** `ctx.computerUse` 只接受一个提供方；部署不能同时挂载本包和 macOS 提供方。
- **需要桌面镜像。** 环境镜像必须包含配置指定的程序。`pythonCommand` 默认为 `/usr/bin/python3`，该解释器在 `env-gui` 中提供 AT-SPI 绑定。使用其他镜像时，可将它指向提供 `gi` 和 `Atspi` 类型库的解释器。Docker 根文件系统只读时，会话及其应用使用 `runtimeDir/home` 下的 `HOME` 和 XDG 目录。
- **提供方自有会话的重启会丢失窗口。** 环境没有 `desktop` 服务时，空闲停止会结束桌面会话和所有打开的应用；模型应先把工作保存到文件。长时间等待审批也计入空闲时间。
- **Wayland 的能力更小。** `ydotool` 只支持 `src/input.ts` 中列出的键名，窗口激活不可用，窗口列表就是整个输出。
- **没有 `selectText`、HTML 粘贴或 `fn` 修饰键。** 它们返回 `UNSUPPORTED`。
- **AT-SPI 覆盖不一。** 不发布可访问性节点的应用显示为空树；截图和坐标输入仍可使用。
- **VNC 没有密码。** 它只监听环境回环地址；向用户暴露它属于环境端口转发的职责。
- **冒烟端到端测试使用替代应用。** 它从固定摘要的基础镜像构建一个小于 1 GB 的仅用于测试的桌面镜像，在 GTK 编辑器中编辑文档、在 Thunar 中移动文件并填写 zenity 表单；LibreOffice 和浏览器表单不在其中运行。没有 Docker 时跳过。它通过仅用于测试的 `docker exec` 运行时运行桌面栈，而不是发布的辅助程序。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
