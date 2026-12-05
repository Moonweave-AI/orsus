---
description: "在绑定给智能体的环境内运行 Chromium，每个智能体一个浏览器上下文，通过宿主机回环 CDP 端点供 browser-use 提供方附加。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-browser-use-env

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

当智能体绑定到容器、虚拟机或远程环境，且其镜像包含 Chromium（`env-gui`），并且网页与 cookie 必须留在该环境内而不是宿主机上时，选择本包。将其挂载在宿主机组合中，位于 `@moonweaveai/dsh-experimental-environment`、其智能体绑定和 `@moonweaveai/dsh-remote-helper` 之后。它不注册到 `ctx.browserUse`；部署中唯一的 browser-use 提供方仍是单独的插件。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-browser-use-env'
  config:
    cdpPort: 9222
```

每个字段的默认值都与 `env-gui` 镜像布局一致。字段包括 `chromiumCommand`、`relayCommand`、`profileDir`（`/workspace/.chromium-profile`）、`policyDir`（`/etc/chromium/policies/managed`）、`policyFileName`、`cdpPort`、`display`（缺省时 Chromium 以无头模式运行）、`chromiumSandbox`（`false` 传入 `--no-sandbox`，因为容器本身就是隔离边界）、`listenPort`、`startTimeoutMs`、`pollIntervalMs`、`stopGraceMs`、`maxRelays`、`maxConnections`、`maxMessageBytes`，以及接管摘要的限制 `summaryMaxChars`、`summaryMaxUrls`、`summaryMaxCookieDomains`、`summaryMaxNamesPerDomain`、`summaryMaxFiles`、`summaryMaxScanEntries`、`summaryScanDepth`、`summaryIgnoredDirectories` 和 `summaryRequestTimeoutMs`。路径、显示器和策略文件名在加载时检查。

消费方为每个智能体请求一个端点：

```ts
import type { Agent } from '@moonweaveai/dsh-agent'
import type { Context } from '@moonweaveai/cordis'
import type { BrowserEndpoint } from '@moonweaveai/dsh-experimental-browser-use-env'

declare const ctx: Context
declare const agent: Agent

const browser: BrowserEndpoint = await ctx.browserEnvironment.open(agent)
// Attach a DevTools client to browser.endpoint; Chromium starts on the first connection.
const { contextId } = await browser.ready()
```

智能体没有环境绑定时 `open()` 以 `BROWSER_ENV_NOT_BOUND` 失败，绑定到宿主机自身世界时以 `BROWSER_ENV_UNSUPPORTED` 失败。`run(agent, signal, operation)` 按顺序执行同一智能体的操作，其他智能体并行进行。处于 `attach` 模式的提供方将 `browser.endpoint` 作为其 `endpoint`；固定的 `listenPort` 适合只服务一个智能体的组合。

<a id="understand-the-implementation"></a>
## 理解实现

**每个环境一个浏览器。** 任一智能体的首次 `ready()` 或连接会租用环境，在其连接上挂载远程辅助子进程运行时，检查 profile 策略，以 `--remote-debugging-port` 在环境回环地址上启动 Chromium，并等待端口响应。绑定到同一环境的智能体通过引用计数共享该进程；最后离开的智能体停止它、结束其中继进程并释放租约。崩溃的 Chromium 在下次使用时被替换。

**Profile 策略。** 镜像在 `policyDir` 中携带策略文件 `policyFileName`，归 root 所有且环境用户不可写，因此智能体运行的任何进程都无法削弱它。每次启动前，运行时读取该文件，要求 `PasswordManagerEnabled`、`AutofillCreditCardEnabled`、`AutofillAddressEnabled` 与 `PaymentMethodQueryEnabled` 为 `false`，`BrowserSignin` 为 `0`，`SyncDisabled` 为 `true`（`PROFILE_POLICY`）；文件缺失、不可读、格式错误或更弱时，启动以 `BROWSER_ENV_POLICY` 失败。运行时从不写入该文件。该策略是安全不变量，而不是设置项。

**每个智能体一个上下文。** 每个会话在共享浏览器中创建一个浏览器上下文。智能体的端点自行响应 `/json/version`，并通过环境内的中继进程（`node -e` 将其 stdio 复制到调试端口）把每个 WebSocket 桥接到浏览器，因此宿主机从不监听浏览器的端口。桥接将客户端限定在其上下文内：`Target.createTarget`、存储和权限调用被固定到该上下文，其他上下文的目标列表和事件被丢弃，指向其他上下文、目标或会话的请求失败。浏览器附加到该连接的其他上下文的页面会被立即恢复并分离，以免阻塞其他智能体。

**端点加固。** 监听器只绑定 `127.0.0.1`，只接受回环 `Host` 头，拒绝携带 `Origin` 头的升级请求，并要求路径中包含不可猜测的片段。并发连接数和消息大小分别受 `maxConnections` 和 `maxMessageBytes` 限制。

**接管摘要。** 环境视图的接管服务挂载时，运行时向它注册一个开始监听器和一个摘要器。人接管 `browser` 界面时，记录器把只读 DevTools 探针接到智能体自己的端点，读取该上下文的 cookie，并通过 `ctx.environmentBindings.filesystemOf` 列出工作区。控制权返回时再读一次，渲染成一段有界文本：访问过的页面地址（仅保留协议、主机和路径，去掉查询串、片段、用户信息和较长的不透明路径段）、新出现或已改变的 cookie 名称（按域名分组）、以及创建、修改或删除的工作区相对路径。cookie 值只在内存中以摘要比较，不会离开探针；工作区列表跳过 `.git`、`node_modules` 和浏览器 profile 目录。探针、cookie 或列表失败时，对应部分被省略并记入 Host 日志。其他界面的接管不会从本包得到摘要。

**生命周期。** 同一智能体会话的获取和释放由 `@moonweaveai/dsh-experimental-browser-use-runtime` 的共享 `SessionResources` 串行化。重新绑定智能体（`environment/changed`）会关闭其连接并释放其上下文，下次使用在新环境中启动。释放智能体或插件会关闭所有端点、上下文、中继、浏览器和租约。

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

工具名称、schema 和提示文本均无变化：所挂载的提供方保留自己的工具名称，例如 Playwright MCP 的 `browser_navigate`。其浏览器工具操作位于智能体环境内的页面；其结果是普通工具结果。人接管浏览器并返回控制权后，本包生成的摘要记录在 `environment/takeover` 的 `returned` 记录中，并由环境视图展示给下一步。

#### Token 影响

没有接管的请求不受影响。一次接管返回后，在一个回合的各步骤中至多增加 `summaryMaxChars` 个字符（默认 2000）。

#### KV 缓存影响

本包自身不追加或修改任何模型可见消息；摘要由环境视图作为请求上下文展示，上下文块在返回时和回合结束时各变化一次。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **提供方从宿主机附加。** 现有 browser-use 提供方在宿主机上启动其 MCP 服务器，因此通过本包的回环端点访问环境浏览器。让 MCP 服务器本身在环境内运行，需要在 `@moonweaveai/dsh-experimental-browser-use-runtime` 中增加放置选项，并在镜像中安装 MCP 服务器。
- **静态附加配置只对应一个智能体。** 提供方的 `attach` 端点在加载时固定，因此固定的 `listenPort` 只服务一个智能体；多个智能体从 `open()` 读取各自的端点。
- **智能体上下文不持久化。** Chromium 将附加上下文的 cookie 保存在内存中；持久 profile 保存浏览器自身状态。智能体的 cookie 随浏览器进程结束。
- **镜像必须自带策略文件。** 没有 `policyDir/policyFileName` 的镜像（`env-gui` 镜像有）每次启动都以 `BROWSER_ENV_POLICY` 失败；运行时不会安装策略。Chromium 以位于 `profileDir` 下的 `XDG_CONFIG_HOME` 与 `XDG_CACHE_HOME` 运行，`profileDir` 必须位于可写卷上：默认的 `/workspace/.chromium-profile` 需要 Docker 提供方的工作区卷。
- **`env-gui` 的显示器与 `browser` 服务相互独立。** 本运行时自行启动 Chromium；已有虚拟显示器上的有头浏览器请使用 `display`，且不要在同一 profile 上启动镜像自带的 `browser` 服务。
- **拒绝宿主机环境。** 绑定到宿主机的智能体保持提供方自身的启动模式。
- **本包自己的端到端测试使用仅用于测试的运行时。** `browser-environment.e2e.ts` 通过 `docker exec` 启动 Chromium 镜像；真实绑定的运行是 `packages/experimental/environment/tests/gate-s1` 中的四常驻智能体探针。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
