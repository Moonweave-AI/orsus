---
description: "全屏电脑操作的悬浮控制栏、发送前确认卡片、首次权限引导与流式语音界面。"
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-screen-bar

[English](README.md) | 中文

## 概述

浮条随会话状态接收桌面端的语言设置。更改语言时保留语音连接和待审核操作。此双面（Host/Client）客户端包提供 390 px 悬浮全屏控制栏（`ScreenBar`、`ScreenBarApp`）、不超过 360 px 的附着确认卡片（`ReviewCard`）、首次使用权限引导面板（`FirstUseSheet`）及流式语音管线（`ScreenBarVoiceCapture`、`SpeculativeVoiceController`、`ScreenVoiceStreamBridge`）。全部界面文案由中英类型字典（`locales.ts`）管理，样式仅消费规范 `--dsw-*` 主题令牌，并通过二进制 `OAF1` 帧将 16 kHz 20 ms PCM 音频流送至 Host 的 `ctx.speechToText.openStream`。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

首次使用时，标准宽度的面板并排显示权限名称和用途。窄窗口将用途换到下一行。滚动说明时，底部操作按钮保持可见。关闭面板或选择“以后再说”会返回工作区，麦克风保持关闭。下次打开时仍会显示权限面板。

AudioWorklet 向渲染进程提供 PCM 帧。能直接接收 MessagePort 的音频接收端可使用专用通道。桌面端的隔离预加载脚本仅提供二进制帧发送接口。

回合结束后主机释放控制权并保留结果面板。下一项任务沿用当前工作会话。关闭后再次打开时，若主机中仍保留控制栏创建的同一会话实例，则继续使用该会话。已停止或被替换的任务不会结束后续任务。

在专用的 Electron `orsus-app://screen-bar/` 窗口中挂载 `mountScreenBarApp`，由 `window.orsusScreenBar` 提供状态快照、命令转发、实时系统权限探测、首次使用引导状态与二进制音频通道，无需加载完整客户端 Store。控制栏完整支持 `ready`、`teaching`、`working`、`paused`、`review`、`finished` 与图标模式，并严格遵守焦点规范：在 `working`、`paused`、`finished` 状态下绝不抢夺用户当前桌面应用的焦点，且 `Escape` 绝不会批准或拒绝待确认项。拖动左侧把手可通过 CSS transform 将控制栏吸附至屏幕顶部左、中、右三个位置。设置页或控制栏帮助按钮可调用 `createScreenBarPreferencesStore().showFirstUseAgain()` 重新打开首次权限引导。

任务进行中隐藏控制栏会保留可见的小图标。快照报告 `docked` 时渲染进程绘制图标；指针离开控制栏时，桌面窗口也会设置该字段。图标仅因指针离开而显示时，点击图标或按切换快捷键会请求窗口直接展开，不发送 Host 命令；其他情况下每次用户操作只发送一次隐藏或展开命令。渲染进程通过 `setDockHold` 报告展开的进度、完成结果、草稿、输入框焦点、拖动或语音中间结果，语音中间结果还会展开图标。渲染进程应用窗口更新时不会再次请求调整大小。展开已结束的任务仍显示完成状态。

智能体工作或暂停时，标题显示任务，输入栏下方两行显示智能体最新的进度与最新的电脑操作。Host 仅用助手消息中的可见文本显示进度与完成摘要，并保留末尾 `liveTextMaxChars` 个字符（默认 280，范围 40–2000）；操作取自 `cua/activity`。新的回合会清空两者，任务结束、回到就绪或关闭时也会清除。在 macOS 上控制栏是面板窗口，因此会停留在其他应用全屏空间的最前面。打开对话或 Orsus 窗口不会隐藏进行中任务的控制栏。 智能体的回答会随生成写入输入栏下方的卡片，任务结束后仍保留，并滚动到最新一行。输入栏的位置和大小不变，控制栏一直显示，直到用户将其关闭。

隐藏任务详情或最小化控制栏后，任务会继续运行。重新展开进展即可滚动回看**此前步骤**，最近的步骤排在前面。控制栏仅在内存中保留当前任务最近的 64 条公开更新，含最新进度和操作。此前步骤仅包含助手的可见文本和操作类型。新回合开始、切换任务或会话、任务结束或关闭时都会清空列表。

控制条包含头像拖柄、指令输入框、展开按钮，以及停止、麦克风、暂停或发送、返回 Orsus 按钮。点按拖柄将控制条收为图标，拖动拖柄移动控制条。工作或暂停时默认展开进度，可手动收起。收起审批卡后停用决策快捷键，重新展开时仍核对原审批目标。拖柄动画显示最近操作，启用减少动态效果时停用。审批期间与讲解期间没有可暂停的操作，暂停按钮不可用，并在悬停提示中说明原因。

Host 通过 Session Controller 将智能体绑定到所选显示器。文本输入与语音识别最终结果可在 `ready`、`teaching`、`working`、`paused`、`review` 与 `finished` 全状态下启动或转向任务；语音绝不会批准或拒绝待确认项。已配置的整句停止词 `stopWords`（默认含 `停`、`停下`、`停一下`、`停止`、`暂停`、`等等`、`等一下`、`等一等`、`stop`、`wait`、`pause`、`hold on`）在 `working` 或未固定 `paused` 下从部分转写即可立即暂停输入。绑定会话及其子智能体的所有审批与用户提问按先进先出顺序（`1 / N`）进入单滚动区、不超过 360 px 的确认卡片（`允许一次`、`拒绝` 以及承载常驻授权范围、手动接管和在 Orsus 中打开的 `…` 菜单），在控制条或 Orsus 主窗口任一处作答都会立即关闭另一处。从 Orsus 主窗口发起或继续回合时，绑定的控制条会自动进入 `working`。停止任务会取消当前轮次。Host 无法确认送达时，错误事件带回该指令：控制栏说明情况并把文字放回输入框；任务已结束时先显示该文字，开始新任务后放回输入框。请先检查对话再重试。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者信息 — 点击展开</summary>

Host 侧（`src/index.ts`、`tsconfig.host.json`）导出经 Schemastery 校验的配置解析（`resolveScreenBarConfig`，含 `stopWords` 与 `speechProviderId`）、本地化平实确认卡格式化（`review-copy.ts`）、整句停止词匹配（`stop-words.ts`）、二进制 `OAF1` 编解码器（`oaf1.ts`）、`DesktopScreenHostBridge`（跟踪 `ctx.speechToText.follow()` 就绪状态、在打开控制条时自动加载 `standby` 模型、为计时提问持有 `attachWait` 声明、统一排队父会话与子智能体的审批及提问，并在审批后异常时发送 `continueNow` / `askAgain` 恢复提示）以及 `ScreenVoiceStreamBridge`（按 `streamId` 去重开流错误）。Client 侧（`src/client/index.ts`、`tsconfig.client.json`）注册 `screen-bar` 词典命名空间，并提供 `Pcm20msFramer` / `ScreenBarVoiceCapture`（`AudioWorklet` -> `MessagePort` 零拷贝传输、记忆 `audioDeviceId` 并在设备断开时回退默认麦克风，以及 30 Hz RMS 声波）、`resolveMicStatus`（`mic-status.ts`，将语音模型、系统权限或设备阻塞映射为一句话和一个修复按钮）、`SpeculativeVoiceController` 以及仅使用 `--dsw-*` CSS 令牌的纯 React 展示组件。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[全屏电脑操作会话](../../experimental/screen-session/README.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

无，此界面与音频传输包不直接注册面向模型的输入；提交的提示词与转向文案均作为普通用户消息进入绑定的 Session。

#### KV 缓存影响

无。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 控制条做不到所要求的事时，会显示一句话、一个操作按钮，技术信息收在“详细信息”里，全部来自 `src/notices.ts` 的同一张表。屏幕控制或 Host 仍在启动时，它会如实说明并自行继续；`screenReadyWaitMs`（默认 30000）限定等待时间。`agentReadyWaitMs`（默认 20000）限定负责这台电脑的智能体就绪的时间；始终没有启动的 Host 会在一分钟后告知。只有 macOS 缺少授权时才称为权限问题。
- 屏幕控制需要已注册的显示器服务。语音输入还需要流式语音识别服务和麦克风权限。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者信息 — 点击展开</summary>

无。

</details>
