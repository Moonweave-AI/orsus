---
description: "在绑定给智能体的环境内运行 Chromium，每个智能体一个浏览器上下文，通过宿主机回环 CDP 端点供 browser-use 提供方附加。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-browser-use-env

[English](README.md) | 中文

## 概述

提供 `ctx.browserEnvironment`，即在隔离环境内工作的智能体的浏览器运行时。Chromium 在首次使用浏览器时于环境内启动，保留一个持久 profile，并在托管策略下运行，该策略不保存银行卡、支付地址或密码。一个环境只有一个浏览器；绑定到它的每个智能体获得自己的浏览器上下文，以及限定在该上下文内的宿主机回环 DevTools 端点，browser-use 提供方附加到该端点。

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

当智能体绑定到容器、虚拟机或远程环境，且其镜像包含 Chromium（`env-gui`），并且网页与 cookie 必须留在该环境内而不是宿主机上时，选择本包。将其挂载在宿主机组合中，位于 `@moonweaveai/orsus-experimental-environment`、其智能体绑定和 `@moonweaveai/orsus-remote-helper` 之后。它不注册到 `ctx.browserUse`；部署中唯一的 browser-use 提供方仍是单独的插件。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-browser-use-env'
  config:
    cdpPort: 9222
```

每个字段的默认值都与 `env-gui` 镜像布局一致。字段包括 `chromiumCommand`、`relayCommand`、`profileDir`（`/workspace/.chromium-profile`）、`policyDir`（必须为 `/etc/chromium/policies/managed`）、`policyFileName`、`cdpPort`、`display`（缺省时 Chromium 以无头模式运行）、`chromiumSandbox`（`false` 传入 `--no-sandbox`，因为容器本身就是隔离边界）、`listenPort`、`startTimeoutMs`、`pollIntervalMs`、`stopGraceMs`、`maxRelays`、`maxConnections`、`maxMessageBytes`，以及接管摘要的限制 `summaryMaxChars`、`summaryMaxUrls`、`summaryMaxCookieDomains`、`summaryMaxNamesPerDomain`、`summaryMaxFiles`、`summaryMaxScanEntries`、`summaryScanDepth`、`summaryIgnoredDirectories` 和 `summaryRequestTimeoutMs`。路径、显示器和策略文件名在加载时检查。

消费方为每个智能体请求一个端点：

```ts
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Context } from '@moonweaveai/cordis'
import type { BrowserEndpoint } from '@moonweaveai/orsus-experimental-browser-use-env'

declare const ctx: Context
declare const agent: Agent

const browser: BrowserEndpoint = await ctx.browserEnvironment.open(agent)
// Attach a DevTools client to the full browser.endpoint URL to start Chromium on first use.
const { contextId } = await browser.ready()
```

缺少绑定时，`open()` 会报告 `BROWSER_ENV_NOT_BOUND`。宿主机绑定需要显式开启 `allowHostWorld`。桌面端同时启用 `useAgentTabForHost` 后，内置模式通过 `agentBrowserTabs` 连接智能体自己的隔离标签页。服务不可用时请求失败。切换浏览器模式会取消正在执行的宿主机命令，容器和远端仍使用各自环境里的 Chromium。`hostTabReady(sessionId)` 回答该会话运行中的智能体是否会操作桌面标签页；[侧边栏浏览器](../../client/ui-sidebar-browser/README.zh.md)仅在此时提供标签页共享。

`run(agent, signal, operation)` 按智能体串行执行操作。启用 `requireBearerAuth` 后，客户端通过 Authorization 请求头发送 Bearer 凭据。端点和凭据均不得写入日志或工具输出。

<a id="understand-the-implementation"></a>
## 理解实现

**每个环境一个浏览器。** 任一智能体的首次 `ready()` 或连接会租用环境，在其连接上挂载远程辅助子进程运行时，检查 profile 策略，并以 `--remote-debugging-port` 在环境回环地址上启动 Chromium。浏览器须在 `startTimeoutMs` 内返回有效的调试 URL。取消、进程退出或超时会中断仍在进行的发现请求。绑定到同一环境的智能体通过引用计数共享进程。最后一个智能体离开时，运行时停止 Chromium 及其中继，并释放租约。Chromium 崩溃后，运行时会在下次使用时重新启动。

**Profile 策略。** 镜像在所用 Chromium 发行版的托管策略目录内提供归 root 所有的策略文件 `policyFileName`。每次启动前，运行时读取该文件，要求 `PasswordManagerEnabled`、`AutofillCreditCardEnabled`、`AutofillAddressEnabled` 与 `PaymentMethodQueryEnabled` 为 `false`，`BrowserSignin` 为 `0`，`SyncDisabled` 为 `true`（`PROFILE_POLICY`）。文件不可用或 `policyDir` 指向其他目录时，以 `BROWSER_ENV_POLICY` 失败。启动命令还会在 profile 中关闭加密的服务器名称（`environment` 的 `withClearServerNames()`），使 HTTPS 页面能够通过出站代理。

**每个智能体一个上下文。** 每个会话在共享浏览器中创建一个浏览器上下文。宿主机网关通过环境内的中继进程桥接每条 DevTools WebSocket 连接。目标创建、存储和权限调用使用分配的上下文。网关检查浏览器级请求和附加会话请求中的上下文、目标和附加会话 ID。`Page.screencastFrameAck` 的 `params.sessionId` 携带数字帧 ID，且请求必须通过获准的页面会话发送。网关筛选目标列表和事件。Chromium 自动附加其他上下文的目标时，网关会恢复并分离这些目标。

**端点保护。** `127.0.0.1` 上的发现请求和 WebSocket 升级请求须携带私密路径段及回环 `Host` 头。网关拒绝带有 `Origin` 头的请求。等待升级的连接计入 `maxConnections`。网关按 `maxMessageBytes` 检查 CDP 帧，遇到无效消息或中继失败时关闭受影响的客户端连接。

**接管摘要。** 浏览器视图接受人类输入前，记录器先读取 cookie 和工作区基线。交还控制权时，摘要列出访问过的 HTTP 来源、按域名分组新增或改变的 cookie 名称，以及已确认变更的工作区相对路径。来源省略 URL 路径、查询串、片段和用户信息。cookie 值以摘要形式在内存中比较。记录器跳过浏览器配置目录及设置中指定的目录。绑定变化后，工作区变更会标记为未知。摘要会说明缺失或不完整的观测，记录器警告会省略私密诊断信息。

**生命周期。** 同一智能体会话的获取和释放由 `@moonweaveai/orsus-experimental-browser-use-runtime` 的共享 `SessionResources` 串行化。重新绑定智能体（`environment/changed`）会关闭其连接并释放原上下文，原绑定中尚未完成的就绪请求以 `BROWSER_ENV_REBOUND` 失败。如果会话在创建上下文期间关闭或重新绑定，回滚会复用创建上下文的中继，无需额外占用 `maxRelays` 的名额。

<a id="further-exploration"></a>
## 延伸阅读

- [浏览器使用子系统](../../../docs/subsystems/browser-use.zh.md)：提供方、所有权和环境运行时。
- [环境包](../environment/README.zh.md)：租约和智能体绑定。
- [MCP 环境包](../mcp-environment/README.zh.md)：MCP 服务器如何在同一环境内运行。
- [环境镜像包](../environment-images/README.zh.md)：包含 Chromium 的 `env-gui` 镜像。

<a id="model-experience"></a>
## 模型体验

### 环境浏览器

#### 模型看到什么

开启 `registerTools` 后，`browser_navigate`、`browser_snapshot`、`browser_click`、`browser_type`、`browser_scroll` 和 `browser_press_key` 返回页面地址、标题和可见文本。地址省略查询参数和片段。导航等待文档提交和 DOM 加载。输入工具拒绝敏感字段，在内置标签页请求用户登录。人工接管期间，智能体须等待用户交还控制权。交还摘要记录在 `computer/takeover` 的 `returned` 记录中。挂载了环境视图且浏览器不是桌面端 Agent 标签页时，`browser_navigate` 打开带可见密码框的页面，或 `browser_type` 指向敏感字段，会发起 `signin` 接管：用户在视图中登录并交还浏览器，之后 `browser_navigate` 返回登录后的页面。等待中的 `browser_click` 或 `browser_type` 会以 `cua/activity` 发布目标位置，视图在调用等待审批期间标出它。

#### Token 影响

每次工具调用返回的页面摘要最多包含 12000 个字符。接管交还摘要最多包含 `summaryMaxChars` 个字符（默认 2000）。

#### KV 缓存影响

工具结果追加到会话记录。环境视图会在交还时展示摘要，并在回合结束时移除这一请求上下文。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **提供方从宿主机附加。** 现有 browser-use 提供方在宿主机上启动其 MCP 服务器，因此通过本包的回环端点访问环境浏览器。让 MCP 服务器本身在环境内运行，需要在 `@moonweaveai/orsus-experimental-browser-use-runtime` 中增加放置选项，并在镜像中安装 MCP 服务器。
- **静态附加配置只对应一个智能体。** 提供方的 `attach` 端点在加载时固定。各个活跃智能体端点的私密 URL 由 `open()` 返回。
- **共享环境和浏览器 profile。** 环境内的进程可访问 Chromium 自身的调试监听端口。网关过滤仅作用于通过宿主机端点建立的连接。智能体的 Cookie 和存储随其上下文关闭而消失。
- **镜像必须自带策略文件。** 没有 `policyDir/policyFileName` 的镜像（`env-gui` 镜像有）每次启动都以 `BROWSER_ENV_POLICY` 失败；运行时不会安装策略。Chromium 以位于 `profileDir` 下的 `XDG_CONFIG_HOME` 与 `XDG_CACHE_HOME` 运行，`profileDir` 必须位于可写卷上：默认的 `/workspace/.chromium-profile` 需要 Docker 提供方的工作区卷。
- **`env-gui` 的显示器与 `browser` 服务相互独立。** 本运行时自行启动 Chromium；已有虚拟显示器上的有头浏览器请使用 `display`，且不要在同一 profile 上启动镜像自带的 `browser` 服务。
- **本包自己的端到端测试使用仅用于测试的运行时。** `browser-environment.e2e.ts` 通过 `docker exec` 启动 Chromium 镜像；真实绑定的运行是 `packages/experimental/environment/tests/gate-s1` 中的四常驻智能体探针。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
