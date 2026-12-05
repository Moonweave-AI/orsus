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

接管会把键盘、鼠标和粘贴交给你。标签会变为“由你控制”，Agent 之后的工具调用会等待，画面切换会被锁定。交还控制权后，Agent 继续运行。接管也会在 `maxTakeoverMinutes` 之后自行结束，会话的环境发生变化或会话关闭时同样结束。已在运行的工具调用不会被中断。

该插件的设置包括视图与流的上限、屏幕截图的质量和尺寸、VNC 端口、接管期间继续运行的工具（`exemptTools`）以及接管的最长时间。完整模式由生成的[配置目录](../../../docs/config-catalog.zh.md)给出。`vncPort` 必须与[电脑使用环境](../computer-use-env/README.zh.md)的 VNC 端口一致。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>维护者详情 — 点击展开</summary>

主机插件 `environmentView` 是类型化的 Remote 服务，提供 `status`、`startTakeover`、`returnTakeover` 和流式方法 `attach`。每次调用都由网关提供会话的 Agent，所以客户端只能访问自己会话的环境。`attach` 产出一个 `ViewFrame` 流，并从该流的上行读取人的输入。浏览器画面通过 `ctx.browserEnvironment` 读取 Agent 自己的浏览器上下文的 DevTools 屏幕截图；帧会合并，所以较慢的客户端只看到最新一帧。桌面画面通过环境内的中继进程，把 RFB 字节流转发到环境本地回环上的 VNC 服务器，主机不打开任何监听端口，客户端用 noVNC 绘制。每个流持有一个环境租约；查看者上限限制流的数量，流结束或插件停止时，所有套接字、中继进程和租约都会释放。

`ctx.environmentTakeover` 拥有接管状态。`start` 要求隔离的环境绑定，且每个会话只能有一个接管。接管期间，`tools/execute` 监听器会挂起该会话除 `exemptTools` 之外的所有工具调用，其他会话的调用不受影响。`returnControl` 在 `summaryTimeoutMs` 内运行已注册的摘要器，记录交还，清除状态，并释放被挂起的调用。每次开始和交还都是一条 `environment/takeover` 会话事件，先追加再作为 Cordis 事件发出；交还之后，该事件的监听器看到的已是 Agent 控制中。`registerSummarizer` 接缝让摘要包可以向 `returned` 记录添加文本，`onStart` 让它记录接管开始时的状态；浏览器运行时的浏览器摘要器同时使用二者。已记录的 `returned` 记录的投影与名为 `environment:takeover-summary` 的请求上下文把该摘要从日志展示给模型：它从交还起显示到首次看到它的那个回合结束，没有文本的交还会清除较早的摘要。浏览器画面只在人已接管浏览器时接受输入；VNC 字节始终放行，因为它们承载协议握手，客户端在接管之前让查看器保持只读。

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

- 浏览器输入在主机上把关；桌面输入由客户端的只读查看器把关，因为 VNC 字节流无法按意图过滤。
- 接管开始时已在运行的工具调用会在接管期间完成，只有之后的调用会等待。
- 标签页打开期间查看会持有环境租约，可能让空闲环境保持运行。图形界面空闲停止会结束桌面视图，重新连接即可再次启动。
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
