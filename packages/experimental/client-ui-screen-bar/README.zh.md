---
description: "全屏电脑操作的悬浮控制栏、发送前确认卡片、首次权限引导与流式语音界面。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-screen-bar

[English](README.md) | 中文

## 概述

此实验性双面（Host/Client）包提供 560 px 悬浮全屏控制栏（`ScreenBar`、`ScreenBarApp`）、不超过 360 px 的附着确认卡片（`ReviewCard`）、首次使用权限引导面板（`FirstUseSheet`）及流式语音管线（`ScreenBarVoiceCapture`、`SpeculativeVoiceController`、`ScreenVoiceStreamBridge`）。全部界面文案由中英类型字典（`locales.ts`）管理，样式仅消费规范 `--dsw-*` 主题令牌，并通过二进制 `OAF1` 帧将 16 kHz 20 ms PCM 音频流送至 Host 的 `ctx.speechToText.openStream`。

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

在专用的 Electron `orsus-app://screen-bar/` 窗口中挂载 `mountScreenBarApp`，由 `window.orsusScreenBar` 提供状态快照、命令转发、实时系统权限探测、首次使用引导状态与二进制音频通道，无需加载完整客户端 Store。控制栏完整支持 `ready`、`teaching`、`working`、`paused`、`review`、`finished` 与悬浮球模式，并严格遵守焦点规范：在 `working`、`paused`、`finished` 状态下绝不抢夺用户当前桌面应用的焦点，且 `Escape` 绝不会批准或拒绝待确认项。拖动左侧把手可通过 CSS transform 将控制栏吸附至屏幕顶部左、中、右三个位置。设置页或控制栏帮助按钮可调用 `createScreenBarPreferencesStore().showFirstUseAgain()` 重新打开首次权限引导。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者信息 — 点击展开</summary>

Host 侧（`src/index.ts`、`tsconfig.host.json`）导出经 Schemastery 校验的配置解析（`resolveScreenBarConfig`）、二进制 `OAF1` 编解码器（`oaf1.ts`）以及 `ScreenVoiceStreamBridge`——负责解码 `OAF1` 帧并将单声道 PCM-16 样本送入 `ctx.speechToText.openStream`，同时向控制栏回传识别服务位置（`host-local` 或 `cloud`）与增量转写事件。Client 侧（`src/client/index.ts`、`tsconfig.client.json`）注册 `screen-bar` 词典命名空间，并提供 `Pcm20msFramer` / `ScreenBarVoiceCapture`（`AudioWorklet` -> `MessagePort` 零拷贝传输与 30 Hz RMS 声波）、`SpeculativeVoiceController`（600 ms 稳定部分转写推测启动及续说取消、运行中语音转向与 `⌘D` 长按/切换快捷键）以及仅使用 `--dsw-*` CSS 令牌的纯 React 展示组件。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[全屏电脑操作会话](../screen-session/README.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

无，此界面与音频传输包不直接注册面向模型的输入；提交的提示词与转向文案均作为普通用户消息进入绑定的 Session。

#### KV 缓存影响

无。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 独立 Electron 控制栏产物注入 `serveScreenBarDocument({ bundleDir })` 与桌面 Profile 注册需配合桌面端构建接入。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者信息 — 点击展开</summary>

无。

</details>
