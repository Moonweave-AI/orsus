---
description: "在绑定给智能体的环境内提供桌面显示与计算机操作，注册为 computer-use 提供方并复用共享的 cua 对象 API。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-computer-use-env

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

当智能体绑定到容器、虚拟机或远程环境，其镜像包含桌面（`env-gui`），并且智能体必须在那里而不是宿主机上操作图形应用时，选择本包。将其挂载在 `@moonweaveai/dsh-experimental-environment`、其智能体绑定、`@moonweaveai/dsh-remote-helper` 和 `@moonweaveai/dsh-computer-use` 之后。它占用唯一的 `ctx.computerUse` 提供方位置，因此在同一部署中会取代 macOS 提供方；它复用 `@moonweaveai/dsh-cua` 的 `cua` 请求校验、坐标映射和对象 API。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-computer-use-env'
  config:
    idleStopMs: 600000
```

每个字段都有与 `env-gui` 布局一致的默认值。显示：`display`（`x11` 或 `wayland`）、`displayName`、`width`、`height`、`vncPort`、`runtimeDir` 和 `inputBackend`（缺省时 `x11` 选择 `xdotool`，`wayland` 选择 `ydotool`）。时间：`idleStopMs`、`startTimeoutMs`、`pollIntervalMs`、`stopGraceMs`、`commandTimeoutMs` 和 `launchTimeoutMs`。上限：`maxElements`、`maxDepth`、`maxOutputBytes` 和 `typeDelayMs`。可执行文件：`xvfbCommand`、`dbusCommand`、`sessionCommand`、`vncCommand`、`captureCommand`、`xdotoolCommand`、`compositorCommand`、`waylandVncCommand`、`grimCommand`、`ydotoolCommand`、`ydotooldCommand`、`launchCommand` 和 `pythonCommand`。显示名、运行时目录和输入后端在加载时检查。

本包没有消费者 API。它的工具是 `cua`，提供方名称是 `dsh-computer-use-env`。

<a id="understand-the-implementation"></a>
## 理解实现

**延迟启动，空闲停止。** 在绑定到该环境的智能体发出第一次 `cua` 调用之前，什么都不运行。该调用租用环境，在其连接上挂载远程辅助程序子进程运行时，启动会话总线和显示服务器，探测到显示器应答后启动桌面会话和 VNC 服务器（`x11vnc -localhost`，或在 `127.0.0.1` 上的 `wayvnc`）。当 `idleStopMs` 内没有操作运行时，所有进程按相反顺序停止并释放租约；下一次调用启动新一代。应用句柄带有代数（`app:<generation>:<pid>`），因此停止前的句柄会以 `STALE_APP` 失败，模型需要重新选择应用。已经退出的进程会在下一次调用时被发现并替换。

**每个环境一个显示器，每个环境一个队列。** 绑定到同一环境的智能体共享一个桌面，其操作逐个运行。每个智能体保留自己的应用名称、可访问性快照和截图坐标映射。重新绑定智能体（`environment/changed`）会清除它们。

**每个显示器名称只有一个 X 服务器。** 镜像声明了按需服务（`env-gui`：`display`、`vnc`、`browser`）的环境通过 `ctx.environments.ensureGui()` 拥有 X 显示器。桌面在 X 显示器上启动其栈之前先调用 `ensureGui()`：无论哪个使用者先到，环境都会启动显示器（或报告已在运行的显示器），桌面再附着到它。随后桌面只启动会话总线和桌面会话，只有环境未提供 `vnc` 服务时才启动 `x11vnc`。操作在运行前后调用 `touchGui()`，使环境的空闲计时器不会在操作运行期间停掉显示器。环境服务停止（空闲或某个服务退出）会使该栈被视为已终止，下一次调用先释放旧栈再启动新一代。桌面自身的空闲停止不停止环境的显示器，由环境自己的计时器处理。没有按需服务的镜像（`ENVIRONMENT_GUI_UNAVAILABLE`）和所有 Wayland 桌面使用桌面自己的显示栈，此时 `width`、`height` 和 `vncPort` 生效；`displayName` 必须与镜像的显示器一致，附着才能工作。

**观察。** 可访问性树来自使用 AT-SPI 的 Python 程序（`python3-gi`、`gir1.2-atspi-2.0`），它输出一行 JSON；元素索引遵循访问顺序，且只与其 `snapshotId` 一起有效。窗口和边界来自 `xdotool search`、`getwindowgeometry` 和 `getwindowname`；Wayland 桌面报告一个全屏窗口。截图是 ImageMagick `import`（X）或 `grim`（Wayland）输出的 PNG；宿主机通过附件存储接收它们，并用模型路由的 `imageRequestTarget()` 缩放，与 macOS 提供方完全一致，截图像素通过共享坐标映射回到窗口点。

**输入。** 指针和键盘输入在 X 上是 `xdotool` 命令行，在 Wayland 上是 `ydotool` 命令行。`setValue` 和 `performSecondaryAction` 改为调用 AT-SPI。没有命令被插入 shell。每个命令受 `commandTimeoutMs` 和 `maxOutputBytes` 限制。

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

使用共享请求模式的 `cua` 工具、一段说明环境内 Linux 桌面的描述，以及一个 computer-use 提示段，其中解释延迟启动、空闲停止与过期句柄、优先使用可访问性的操作方式，以及不支持的方法（`selectText`、HTML 粘贴，以及 Wayland 上的 `activate` 或 `show`）。在持久 PTC 中，该段会加入与其他提供方相同的 `cua` 对象 API 初始化。

#### Token 影响

增加一个约 500 词的提示段，挂载本提供方时它取代 macOS 提供方的提示段。可访问性树和截图的成本与其他提供方相同；`maxElements` 和 `maxDepth` 限制树的大小。

#### KV 缓存影响

该提示段和工具模式对一种配置是固定的，因此只一次性延长稳定前缀，后续轮次仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **只有一个提供方位置。** `ctx.computerUse` 只接受一个提供方；部署不能同时挂载本包和 macOS 提供方。
- **需要桌面镜像。** 环境镜像必须包含配置中命名的显示、会话、VNC、AT-SPI、输入和截图程序。会话及其应用以位于 `runtimeDir/home` 下的 `HOME` 与 XDG 目录运行，因为 Docker 根文件系统只读。`env-gui` 镜像把不含 AT-SPI 绑定的 uv 托管 `python3` 放在 `PATH` 最前，需在那里把 `pythonCommand` 设为 `/usr/bin/python3`。
- **重启会丢失窗口。** 空闲停止会结束桌面会话和所有打开的应用；模型应先把工作保存到文件。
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
