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

“在接管中打开”会在审批所属会话中选择浏览器。批准后，在已连接的视图中选择“接管”以接收控制权。后续工具调用会等待，画面切换会锁定。“交还控制权”会立即暂停输入，并在会话保存交还记录后恢复工具调用。达到 `maxTakeoverMinutes`、绑定变化或会话关闭时，也会发起交还。若交还时提示鼠标按钮释放失败，Agent 会保持暂停。请重试交还控制权。如果控制视图已断开，请结束会话。

该插件的设置包括视图与流的上限、屏幕截图的质量和尺寸、VNC 端口、接管期间继续运行的工具（`exemptTools`）以及接管的最长时间。完整模式由生成的[配置目录](../../../docs/config-catalog.zh.md)给出。`vncPort` 必须与[电脑使用环境](../computer-use-env/README.zh.md)的 VNC 端口一致。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>维护者详情 — 点击展开</summary>

主机通过 `ctx.browserEnvironment` 传输 Agent 的浏览器画面，并借助持有租约的子进程中继连接环境配置的回环 VNC 端口，以显示桌面。桌面可使用镜像或电脑使用提供者提供的 VNC。客户端为每条连接重新执行 noVNC 握手。绑定变化时，旧流结束，排队的画面被丢弃。重新连接时会读取当前绑定。

主机授权发起或领取接管的已连接流传入人类输入。主机会等待基线监听器结束，最多等待 `summaryTimeoutMs`，然后启用输入。观看桌面时允许共享 RFB 协商和画面更新。帧缓冲更新请求会刷新环境图形界面的空闲计时器。键盘、指针、剪贴板和调整画面尺寸的消息需要接管。收集交还摘要前，主机会等待已接收的输入处理完毕，并为桌面上仍按住的鼠标按钮发送释放操作。该会话后续未豁免的工具调用会等待交还记录保存。如果追加失败，可通过“交还控制权”重试同一条记录，期间输入仍停用。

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

交还控制权后，请求上下文会展示已记录的接管摘要，包括访问过的来源、按域名分组的 cookie 名称以及工作区文件变更。摘要会持续待发，直到包含摘要的请求在某个回合生成助手消息，且该回合结束。挂载信任追踪服务时，环境视图会在发出历史中仍含接管摘要快照的任意请求前，将摘要报告为不可信观测。摘要保存在 `environment/takeover` 的 `returned` 记录中。

#### KV 缓存影响

摘要可用后，上下文块会发生变化，并在收到摘要的回合结束后再次变化。两次变化之间的请求可以复用前缀。摘要器设置限制该内容块的长度。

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
