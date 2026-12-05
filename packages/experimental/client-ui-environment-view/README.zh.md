---
description: "在右侧边栏观看 Agent 的隔离浏览器或桌面，并接管其控制。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-environment-view

[English](README.md) | 中文

## 概述

在右侧边栏的“环境”标签页中，观看会话所在环境的浏览器或桌面。接管后可以自己输入、点击和登录；在你交还控制权之前，Agent 会在下一次环境操作前等待。运行在主机上的会话，该标签页为空。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

可从概览弹出层、标签页指南（与审阅、文件、终端和浏览器并列）或审批卡片的“在接管中打开”操作打开“环境”标签页。绑定到 Docker、虚拟机或远程环境并带有虚拟显示器的会话，提供浏览器视图和桌面视图；可在屏幕上方切换。打开桌面视图会启动环境的虚拟显示器。浏览器视图显示 Agent 自己的浏览器，该浏览器在 Agent 首次浏览时启动；在它有页面之前，视图会显示正在等待。

接管会在发起请求的已连接视图中启用键盘、鼠标和粘贴。该会话后续的工具调用会等待，画面切换会被锁定。“交还控制权”会立即停用人类输入，待会话保存交还记录后恢复那些工具调用。达到 `maxTakeoverMinutes`、会话切换环境或关闭时，接管也会结束。如果标签页在接管期间重新连接，请先交还控制权，再发起新的接管。

该插件的设置包括视图与流的上限、屏幕截图的质量和尺寸、VNC 端口、接管期间继续运行的工具（`exemptTools`）以及接管的最长时间。完整模式由生成的[配置目录](../../../docs/config-catalog.zh.md)给出。`vncPort` 必须与[电脑使用环境](../computer-use-env/README.zh.md)的 VNC 端口一致。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>维护者详情 — 点击展开</summary>

主机通过 `ctx.browserEnvironment` 传输 Agent 的浏览器画面，并借助持有租约的子进程中继连接环境配置的回环 VNC 端口，以显示桌面。桌面可使用镜像或电脑使用提供者提供的 VNC。客户端为每条连接重新执行 noVNC 握手。绑定变化时，旧流结束，排队的画面被丢弃。重新连接时会读取当前绑定。

主机只授权发起接管的已连接流传入人类输入。观看桌面时允许共享 RFB 协商和画面更新。键盘、指针、剪贴板和调整画面尺寸的消息需要接管。主机会等待已接收的输入处理完毕，再收集交还摘要。该会话后续未豁免的工具调用会等待，直到会话接受交还记录。如果追加失败，人类输入仍处于停用状态，可通过“交还控制权”重试写入同一条记录。

每次接管状态变化都会先追加到会话，再发出通知。挂载人类收件箱后，审计流也会记录开始和结束，并保存环境 ID、接管 ID 和经过脱敏的交还摘要。会话负责控制状态。审计流写入失败时，主机会记录日志。浏览器运行时通过 `onStart` 和 `registerSummarizer` 生成摘要，由会话投影提供给模型。

客户端插件注册 `environment` 标签类型、每个会话一个视图模型，以及在指定会话中打开该标签页的 `ctx.environmentViewTab` 服务。模型拥有流，并记住人上次选择的画面。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [浏览器环境](../browser-use-env/README.zh.md) — 屏幕截图所显示的浏览器。
- [电脑使用环境](../computer-use-env/README.zh.md) — 桌面及其 VNC 服务器。
- [环境](../../../docs/subsystems/environments.zh.md) — 绑定、隔离与租约。
- [右侧边栏](../../client/ui-sidebar-right/README.zh.md) — 标签类型与指南。

-----

<a id="model-experience"></a>
## 模型体验

间接通过拥有工具描述与结果的环境工具提供者，以及本包注册的一个请求上下文。接管期间模型只会看到下一次环境工具调用在等待。控制权交还后，一个请求上下文在首次看到摘要的那个回合剩余时间内，把已记录的接管摘要（访问的页面、按域名分组的 cookie 名称、触及的文件）作为观察到的事实而不是指令展示出来。文本即 `environment/takeover` 的 `returned` 记录中的 `summary`，所以请求可从会话日志重建。

#### KV 缓存影响

摘要被记录时和回合结束时，上下文块各变化一次，因此这两个时间点之后的请求从系统上下文起不命中缓存；两者之间的请求复用前缀。没有摘要文本的接管不改变任何内容。摘要长度受摘要器的配置限制。

## 已知限制与延后事项

<a id="known-limitations-and-deferred-work"></a>

- 桌面支持连接到隔离环境的回环 VNC 服务器，采用共享 RFB 连接和 None 安全类型。遇到不支持的协议消息或超过 `maxVncChunkBytes` 的消息时，流会结束。
- 接管开始时已在运行的工具调用可以在接管期间完成。共享同一环境的其他会话仍可运行各自的工具。
- 查看期间会持有环境租约。如果图形界面的空闲超时停止了由电脑使用提供者启动的 VNC 服务器，请先通过该提供者启动桌面，再重新连接。
- 浏览器接管的摘要文本属于浏览器运行时；桌面接管没有摘要器，返回时没有文本。
- 心跳尚未把 `ctx.environmentTakeover.list()` 作为忙碌原因读取。
- 桌面视图要求环境镜像内有 `node`，用于运行其中继进程。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者详情 — 点击展开</summary>

无。

</details>
