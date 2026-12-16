---
description: "在右侧边栏观看 Agent 的隔离浏览器或桌面，并接管其控制。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-environment-view

[English](README.md) | 中文

## 概述

在三档尺寸的计算机停靠区（`chip`、`docked` 与 `expanded`，始终保留至少 `400 px` 对话栏）中观看会话环境的浏览器或桌面，通过无障碍桌面条在本机、智能体浏览器标签页和智能体虚拟电脑之间切换，管理智能体电脑生命周期，完成浏览器标签页登录移交，并在“设置 › 电脑使用”中配置浏览器、全屏与智能体电脑选项。接管后可以自己输入、点击和登录；在你交还控制权之前，Agent 会在下一次环境操作前等待。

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

可从概览弹出层、标签页指南（与审阅、文件、终端和浏览器并列）、`Mod+Shift+Backslash` 快捷键或审批卡片的“在接管中打开”操作打开计算机停靠区。可在 `chip`（折叠胶囊态，后台零截图/录屏轮询）、`docked` 与 `expanded`（始终为对话栏保留至少 `400 px`）之间切换，或在查看“这台电脑”时点击展开进入全屏模式。通过 `role="tablist"` 桌面条（`Control+Alt+ArrowLeft`/`ArrowRight`，Linux 为 `Control+Alt+PageUp`/`PageDown`）在本机、智能体浏览器标签页与智能体虚拟电脑之间切换；仅在展开且可见时每 2 秒刷新一次 `152×95` 缩略图；通过 `⋯` 菜单执行唤醒、休眠、重启、重置（需确认）与移除（需确认），或点击 `+` 为智能体分配电脑（小/中/大规格、本地容器/远程 SSH/云端/镜像源）并查看本地容器运行时引导。当智能体浏览器标签页遇到密码或认证界面时，实时视图重挂接到停靠区并展示“请登录 — Orsus 已暂停”横幅，点击“交还”后记录 `computer/takeover` 并恢复智能体运行。在 `settings.section` 插槽（`id: 'computer-use'`，`order: 25`）中配置浏览器、全屏与智能体电脑设置。

“在接管中打开”会在审批所属会话中选择浏览器。批准后，在已连接的视图中选择“接管”以接收控制权。后续工具调用会等待，画面切换会锁定。“交还控制权”会立即暂停输入，并在会话保存交还记录后恢复工具调用。达到 `maxTakeoverMinutes`、绑定变化或会话关闭时，也会发起交还。若交还时提示鼠标按钮释放失败，Agent 会保持暂停。请重试交还控制权。如果控制视图已断开，请结束会话。

该插件的设置包括视图与流的上限、屏幕截图的质量和尺寸、VNC 端口、接管期间继续运行的工具（`exemptTools`）以及接管的最长时间。完整模式由生成的[配置目录](../../../docs/config-catalog.zh.md)给出。`vncPort` 必须与[电脑使用环境](../computer-use-env/README.zh.md)的 VNC 端口一致。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>维护者详情 — 点击展开</summary>

主机通过 `ctx.browserEnvironment`（桌面端 Electron 标签页使用 `ctx.agentBrowserTabs`）传输 Agent 的浏览器画面，将宿主机桌面预览完全委托给 `ctx.hostScreen` 并输出结构化状态帧（`HOST_SCREEN_READY`、`HOST_SCREEN_UNAVAILABLE`、`HOST_SCREEN_PERMISSION_REQUIRED`）而不再回退调用系统截图命令，同时借助持有租约的子进程中继连接环境配置的回环 VNC 端口以显示容器或虚拟机桌面。桌面可使用镜像或电脑使用提供者提供的 VNC。客户端为每条连接重新执行 noVNC 握手。绑定变化时，旧流结束，排队的画面被丢弃。重新连接时会读取当前绑定。允许使用主机的视图在连接前完成默认环境绑定。选择不存在的目标会明确失败，不会报告为切换成功。

控制面快照投影已登记的目标状态和缓存遥测。打开设备选择器，以及完成目标切换或容器操作，都不会等待其他容器的实时资源用量采样。

主机授权发起或领取接管的已连接流传入人类输入。主机会等待基线监听器结束，最多等待 `summaryTimeoutMs`，然后启用输入。观看桌面时允许共享 RFB 协商和画面更新。帧缓冲更新请求会刷新环境图形界面的空闲计时器。键盘、指针、剪贴板和调整画面尺寸的消息需要接管。收集交还摘要前，主机会等待已接收的输入处理完毕，并为桌面上仍按住的鼠标按钮发送释放操作。该会话后续未豁免的工具调用会等待交还记录保存。如果追加失败，可通过“交还控制权”重试同一条记录，期间输入仍停用。

每次接管状态变化都会先追加到会话，再发出通知。挂载人类收件箱后，审计流也会记录开始和结束，并保存环境 ID、接管 ID 和经过脱敏的交还摘要。会话负责控制状态。审计流写入失败时，主机会记录日志。浏览器运行时通过 `onStart` 和 `registerSummarizer` 生成摘要，由会话投影提供给模型。

客户端插件注册 `environment` 标签类型、每个会话一个视图模型，以及在指定会话中打开该标签页的 `ctx.environmentViewTab` 服务。模型拥有流，并记住人上次选择的画面。多个视图共享连接；挂载另一个视图不会取消目标切换。重新加载或最后一个视图释放时，模型取消待处理调用并清除忙碌状态，已取消的响应不能覆盖后续选择。打开指定会话时会等待侧栏席位挂载，不改变主页面。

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

间接地，通过注入请求上下文并记录于 `computer/takeover` `returned` 条目中的接管摘要（包括访问来源、按域名分组的 cookie 名称及工作区文件变更，以及 `host` 和 `tab` 接管的目标与时长提示）影响模型，直至包含该摘要的请求在某个回合生成助手消息并结束，且在挂载信任追踪服务时于发出含该摘要的请求前将其报告为不可信观测。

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
