---
description: "基于 Electron WebContentsView 的智能体专属浏览器标签页，通过 Bearer 鉴权的单目标回环 CDP 中继和按可见性门控的录屏提供隔离浏览。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-browser-use-electron-tab

[English](README.md) | 中文

## 概述

提供 `ctx.agentBrowserTabs`，即在 Orsus 桌面壳内运行的智能体浏览器标签页运行时。每个智能体获得一个独立的 Electron `WebContentsView`，使用确定性的 `persist:agent-<hash>` 分区，在折叠时托管于隐藏离屏宿主窗口中，并通过 `127.0.0.1:0` 上带 Bearer 鉴权的单目标 CDP 中继暴露，全程不启用 Chromium 全局 `--remote-debugging-port`。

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

当桌面宿主机中的每个智能体需要独立的 Electron 浏览器标签页，并要求工作区隔离下载、默认拒绝浏览器权限、严格单目标 CDP 限定以及折叠态 0 fps 录屏门控时，选择本包。将其挂载在 `@moonweaveai/orsus-agent` 与 `@moonweaveai/orsus-browser-use` 之后。它会以 `browser-use-electron-tab` 占用独占的 `ctx.browserUse` 提供方槽位。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-browser-use-electron-tab'
  config:
    requireBearerAuth: true
    screencastMaxFps: 8
    sitePolicy:
      mode: all
      allow: []
      deny: []
```

每个配置项都有经 `resolveConfig()` 校验的默认值。可配置字段包括 `listenPort`（`0` 表示临时回环端口）、`requireBearerAuth`（`true`）、`maxConnections`（`8`）、`maxMessageBytes`（`67108864`）、`commandTimeoutMs`（`30000`）、`screencastMaxFps`（`8`）、`screencastQuality`（`70`）、`screencastMaxWidth`（`1280`）、`screencastMaxHeight`（`800`）、`screencastFormat`（`jpeg`）以及 `sitePolicy`（`mode`、`allow`、`deny`）。

调用方通过 `ctx.agentBrowserTabs` 打开并管理按智能体隔离的标签页：

```ts
import type {} from '@moonweaveai/orsus-experimental-browser-use-electron-tab'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Context } from '@moonweaveai/cordis'

declare const ctx: Context
declare const agent: Agent

const tab = await ctx.agentBrowserTabs.open(agent)
await tab.setVisibility(true)
await tab.setVisibility(false)
await ctx.agentBrowserTabs.close(agent)
```

对于支持请求头的 CDP 客户端，传入 `tab.endpoint` 并附带 `Authorization: Bearer ${tab.bearerSecret}`；对于仅接受 URL 的附加客户端（例如 Playwright MCP），传入 `tab.tokenizedEndpoint`（`/cdp/<secret>`）。请避免将 Bearer 密钥写入日志或工具输出。

登录状态随常驻智能体保留，未绑定时按会话隔离。工作目录变化不会更换分区。仅获得控制权的停靠区可调用 `sendDockInput`，导航与历史记录均受站点策略限制。工具栏通过 `subscribePage` 同步网址、标题及前进后退状态，即使画面静止也能更新。`onClosed` 通知预览端断开连接。登录期间仅接受原生视图输入，关闭停靠区会隐藏视图并保留输入锁。交还控制权后按当前可见性恢复预览。帧限速期间仅保留最新一帧，折叠即丢弃。清理存储必须收到桌面端的成功确认。

<a id="understand-the-implementation"></a>
## 理解实现

**隔离的 Electron 标签页。** 桌面主进程在 `DesktopAgentTabViews` 中以 `persist:agent-${sha256(partitionKey).slice(0, 24)}` 分区管理每个标签页，与侧边栏 webview 访客（`orsus-sidebar-browser-*`）和 Electron 默认会话严格分离。不可见的标签页托管在隐藏离屏宿主 `BrowserWindow` 中，启用 `backgroundThrottling: false`、`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false` 与 `webviewTag: false`，使页面在折叠期间持续渲染。分区会话一次性配置默认拒绝权限，禁用拼写检查/NTLM/支付/凭据提示，将下载限定到 `<workspaceDir>/downloads/` 并拒绝 `..` 路径穿越，同时拦截 `chrome://`、`devtools://`、`file://`、`javascript:` 以及[代理库](../../util/http-proxy/README.zh.md)识别的任一回环名称下的 Orsus 宿主机来源。

**单目标 CDP 中继。** 桌面主进程为每个标签页附加 `webContents.debugger.attach('1.3')`，并通过带类型的桌面宿主机 IPC 协议中继 `agentTab.cdpCommand` 和 `agentTab.cdpEvent`，从不启用 `--remote-debugging-port`。宿主机侧的 `AgentTabCdpGateway` 监听 `127.0.0.1:listenPort`，校验回环 `Host` 头，对携带 `Origin` 头的请求返回 `403`，对缺失或错误 Bearer 令牌的请求返回 `401`，并仅针对该标签页提供 `/json/version`、`/json/list` 和 `/devtools/page/<targetId>`。`CdpTabScope` 拒绝 `Browser.close`、`Browser.crash`、`Target.createBrowserContext`、`Target.disposeBrowserContext`、`Target.createTarget`、跨目标的 `Target.attachToTarget` 和 `Target.closeTarget`、非当前源的 `Storage.getCookies` 以及违反站点策略的 `Page.navigate`。

**按可见性门控的录屏。** macOS 上有可见订阅时，若隐藏窗口一个帧周期未刷新，控制器按当前视口大小请求重绘。只有常规录屏帧会发送给预览。收起、移交登录和取消最后一个订阅时停止请求。`ScreencastController` 默认处于折叠状态（`visible: false`，`0 fps`）。展开停靠区时按配置的画质与尺寸调用 `Page.startScreencast`，并在内存中按 `screencastMaxFps` 限速分发帧。折叠时立即调用 `Page.stopScreencast`，对在途帧仅发送确认并丢弃，确保折叠时零帧输出且绝不向磁盘写入帧文件。

**生命周期、登录移交与重挂接。** 按智能体的标签页所有权由 `@moonweaveai/orsus-experimental-browser-use-runtime` 的 `SessionResources` 串行化管理。智能体退出、显式调用 `close(agent)` 或插件卸载时会停止录屏、关闭回环网关、销毁 Electron 标签页，并在所拥有的资源全部关闭后才释放 `ctx.browserUse`。`inspectAuthSurface()` 通过 DOM 元数据与 CDP 可访问性角色检测认证界面（`input[type=password]`、`autocomplete="current-password"`、`one-time-code`、WebAuthn 与 SSO 提示），绝不读取或记录用户输入的凭据值。`beginSignInHandoff(bounds)` 将实时 `WebContentsView` 重挂接到主窗口停靠区矩形（`'dock'`），在宿主机网关和桌面主进程双侧锁定智能体 CDP 输入（`Input.*`、`Runtime.evaluate`、`Runtime.callFunctionOn` 及 DOM 修改/聚焦命令均返回 `AGENT_TAB_TAKEOVER_ACTIVE`），并聚焦视图以支持原生输入法、通行密钥与密码管理器。`completeSignInHandoff()` 将视图恢复到离屏宿主（`'hidden'`）并重新放行智能体 CDP 输入。`getSitePolicy()`、`updateSitePolicy()` 与 `clearPartition()` 负责运行时站点规则与按智能体隔离的浏览器存储清理。

<a id="further-exploration"></a>
## 延伸阅读

- [浏览器使用子系统](../../../docs/subsystems/browser-use.zh.md)：独占提供方注册与浏览器运行时所有权。
- [环境浏览器包](../browser-use-env/README.zh.md)：面向隔离环境的容器侧 Chromium 运行时。

<a id="model-experience"></a>
## 模型体验

### Electron 智能体浏览器标签页

#### 模型看到什么

本包注册 `ctx.agentBrowserTabs` 并占用 `ctx.browserUse`，自身不额外添加面向模型的工具或系统提示文本。附加的 browser-use 客户端保持各自的工具名称与 schema，同时仅在该智能体的隔离 `persist:agent-<hash>` Electron 标签页内操作。

#### Token 影响

无。本包不会向模型提示或会话历史增加任何 token。

#### KV 缓存影响

无。本包不修改系统提示、请求上下文或工具 schema。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **默认桥接仅适用于桌面端。** `HostIpcElectronTabBridge` 依赖 Electron 桌面宿主机 IPC 通道（`process.send`）。无头模式或独立 Web 运行需提供替代 `ElectronTabBridge` 或选用其他 browser-use 提供方。
- **交互式登录控件。** 接管服务或标签页运行时负责记录 `computer/takeover` 会话事件。 `beginSignInHandoff`、`completeSignInHandoff` 与 `agentTab.reparent`（`'dock'` 与 `'hidden'`）负责主进程重挂接与 CDP 输入锁定，而计算机停靠区横幅与边界同步由 `@moonweaveai/orsus-experimental-client-ui-environment-view` 负责。
- **每个标签页限定单一页面目标。** 设计上拒绝弹窗与 `Target.createTarget`，使每个智能体标签页始终限定在单一可审计的 `WebContentsView` 内。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
