# MCP

[English](mcp.md) | 中文

## 摘要

模型上下文协议（Model Context Protocol，MCP）让模型使用外部服务器提供的工具。每个已配置服务器都会提供普通 Harness 工具，支持取消、权限检查、结果记录和受支持的图像输出。调用方作用域中配置了服务器时，共享工具负责发现和读取资源，服务器指令则加入已记录的系统提示词。客户端优先使用 MCP 规范版本 2026-07-28，也能连接使用旧版 `initialize` 握手的服务器。本参考页介绍 MCP 包组的职责、作用域和组合选择；服务器配置由[客户端 README](../../packages/mcp/mcp-client/README.zh.md) 维护。

## 目录

- [配置](#configuration)
- [职责与作用域](#responsibilities-and-scope)
- [协议与结果](#protocol-and-results)
- [资源与指令](#resources-and-instructions)
- [资源提供方类型](#resource-provider-types)
- [MCP 应用](#mcp-apps)
- [限制](#limits)
- [延伸阅读](#further-reading)

-----

<a id="configuration"></a>
## 配置

MCP 服务器需要主动配置。在目标 Cordis 作用域中，为每台服务器配置一个 `@moonweaveai/orsus-mcp-client` 条目。每个随附 profile 都提供[工具注册表](tools.zh.md)，并统一挂载共享资源服务一次；用户只需配置客户端条目。调用方没有可见的已配置服务器时，在 native 或 PTC 模式下都不会获得 MCP 提示词文本或工具。

| 选择 | 配置维护位置 |
|---|---|
| 服务器身份、本地进程或 HTTP 端点、凭据和进程环境 | [客户端配置](../../packages/mcp/mcp-client/README.zh.md#use-this-package) |
| 工具与资源请求超时、启动失败策略和重连 | [客户端配置](../../packages/mcp/mcp-client/README.zh.md#use-this-package) |
| 资源发现与读取 | 随附 profile 已包含 [MCP 资源服务](../../packages/mcp/mcp-resources/README.zh.md#use-this-package)；该服务没有配置字段 |
| 在智能体的环境内运行服务器 | 客户端 `placement: environment`，并挂载[放置提供方](../../packages/experimental/mcp-environment/README.zh.md#use-this-package) |
| 服务器指令大小限制 | 客户端 `maxInstructionBytes`；组合提供[系统提示词装配](system-prompt.zh.md) |
| 权限决策和受支持的图像输出 | [工具执行](tools.zh.md)和[附件](attachment.zh.md) |

客户端先提供规范版本 2026-07-28，对没有该版本的服务器回退到 `initialize` 握手；将 `protocolVersion` 设为 `2026-07-28` 会拒绝这些服务器，其他值在加载时失败。[配置目录](../config-catalog.zh.md#moonweaveaiorsus-mcp-client) 列出客户端接受的字段和默认值。

-----

<a id="responsibilities-and-scope"></a>
## 职责与作用域

客户端是每服务器一个的连接插件，也是 Harness 工具注册表的消费者。它不发布共享的 `ctx.mcp` 服务。外部服务器实现 MCP 操作；SDK 拥有协议交换；客户端将发现的工具适配到 Harness 执行过程。

`mcp-resources` 拥有共享资源工具，并在调用方作用域中选择提供方。每个 MCP 客户端通过自己的连接提供资源操作。作用域中的首个提供方启用本地共享工具，移除最后一个提供方时移除这些工具；继承的提供方仍然可见。服务独立于任何单一客户端拥有这些工具注册。只要可见的客户端条目保持激活，连接失败就不会移除共享资源工具。

配置的 `serverName` 在注册作用域内标识服务器。同一作用域中的两个条目不能占用相同名称；不同 Agent 作用域可以复用该名称。公开工具名包含配置的服务器名称，因此不同服务器的同名工具仍可区分。注册副作用拥有名称和已发现工具；插件释放时关闭连接并移除其贡献。

[原生 Cua Driver 提供方](../../packages/experimental/computer-use-cua-driver-native/README.zh.md) 复用客户端导出的结果适配器，无需打开 MCP 连接。桌面提供方选择属于[计算机使用子系统](computer-use.zh.md)。

-----

<a id="protocol-and-results"></a>
## 协议与结果

stdio 和 Streamable HTTP 都使用官方 SDK 的逐请求版本与能力元数据、请求头路由、可缓存的列表结果、多轮往返请求、发现、协议校验和取消机制（2026-07-28 版本，不初始化会话；旧版服务器使用 SDK 的会话握手）。客户端不依赖 Roots、Sampling 或 Logging，并通过客户端标识元数据文档向远程授权服务器表明身份。当声明了 Tasks 扩展的服务器对 `tools/call` 返回任务句柄且挂载了 `ctx.jobs` 时，客户端会将其提升为 `mcp` 后台任务：`tasks/get` 按已校验的指数退避与上限轮询，任务中途的 `elicitation/create` 在前台轮次经 `ctx.userQuestions`、在无人值守轮次经带单次延续的作用域化 `'mcp/task-input'` 瀑布事件提交 `tasks/update`（[人工收件箱](../../packages/experimental/human-inbox/README.zh.md#mcp-task-input)将其认领为随任务过期的 `question` 条目，无人认领或已过期的请求以记录日志的 `MCP_TASK_INPUT_DECLINED` 原因拒绝），智能体通过 `job_output` 收取结果，`job_kill` 发送 `tasks/cancel`。工具列表变化通过通知或订阅触发发现。刷新失败时保留上一代工具；连接恢复遵循[客户端生命周期](../../packages/mcp/mcp-client/README.zh.md#use-this-package)。

结果适配器为程序化调用方保留规范 MCP JSON，并准备普通工具内容。受支持的图像使用附件系统；不受支持的富内容产生明确的文本诊断。工具注册表仍决定策略失败和结果替换。[工具契约](tools.zh.md) 维护记录和最终呈现规则；[客户端结果参考](../../packages/mcp/mcp-client/README.zh.md#use-this-package) 维护 MCP 特有的投影细节。

-----

<a id="resources-and-instructions"></a>
## 资源与指令

资源调用必须显式指定配置的服务器名称。系统提示词组装服务可用时，资源服务从派发所用的同一注册表列出调用方可见的名称，包括没有工具或指令的服务器。共享注册表在分发前，于调用 Agent 的作用域中解析该名称；不可用的服务器会在发出网络请求前失败。常驻 Agent 还要同时通过自主性 `tools/pre-execute` 闸门和常驻工具体守卫：服务器不在常驻智能体章程 `mcpServers` 列表中的每个 MCP 工具调用和每个资源调用，都会在任何只读分类或租约生效之前被以 `AUTONOMY_PLUGIN_UNAVAILABLE` 拒绝；当章程带有显式 `pluginPermissions` 映射时，为已列出的服务器授予 `mcp:<server>` 即可授权该服务器的资源读取，无需单独添加 `@moonweaveai/orsus-mcp-resources` 条目。发现和读取均按需执行，也支持只提供资源而不提供工具的服务器。[资源包](../../packages/mcp/mcp-resources/README.zh.md) 维护分页和内容渲染规则；其生成的工具 schema 位于[工具目录](../tool-catalog.zh.md#moonweaveaiorsus-mcp-resources)。

资源提供方仍由连接拥有。作用域释放时移除注册；MCP 客户端控制取消和恢复。规范结果为程序化调用方保留完整 JSON，文本投影则以描述替换二进制 blob。返回的文本进入普通工具历史；服务器连接本身不会触发内容读取。

组合包含系统提示词装配时，客户端将非空白的服务器指令发布为带服务器归属的作用域章节。指令保持字面文本，并在发布前通过配置的大小限制。替换连接仅在发现成功后发布指令；缺少指令时不添加章节。[系统提示词子系统](system-prompt.zh.md) 维护装配与记录规则。

-----

<a id="resource-provider-types"></a>
## 资源提供方类型

连接提供方接收一个操作与原始工具执行对象，其中包含调用方和取消信号。

```ts type-equiv
/** One supported resource operation, with server-owned cursors and URIs. */
type McpResourceRequest =
  | { method: 'resources/list' | 'resources/templates/list'; cursor?: string }
  | { method: 'resources/read'; uri: string }
```

```ts type-equiv
/** One configured server's resource access, owned by its MCP connection plugin. */
interface McpResourceProvider {
  /**
   * Read the connection's state.
   * @returns the current state; absent on providers that do not supervise a connection.
   */
  status?(): McpServerState
  /**
   * Drop the live generation, if any, spend no more of the outage's budget, and connect again with a full budget.
   * @returns after the new attempt settles; a failed attempt is reported through `status`, not by rejection.
   */
  reconnect?(): Promise<void>
  /** Sign-in operations; present only for a server configured with OAuth. */
  readonly oauth?: McpServerOAuth
  /**
   * Run an operation against one live connection generation.
   * @param request - MCP resource method and parameters.
   * @param exec - caller identity and cancellation for this invocation.
   * @returns the protocol result as lossless JSON.
   */
  request(request: McpResourceRequest, exec: ToolExecution): Promise<JsonValue>
}
```

-----

<a id="mcp-apps"></a>
## MCP 应用

内嵌 `ui://` 资源且媒体类型为 `text/html;profile=mcp-app` 的 MCP 工具结果携带一个交互式应用。实验性的 [MCP 应用宿主](../../packages/experimental/mcp-apps-host/README.zh.md)通过 `ctx.attachments` 保存每个文档，将其记录为可忽略的 `mcp-apps/resource` 会话事件，聊天界面在接收它的轮次末尾以沙盒框架渲染。仅读取内嵌资源，不读取工具 `_meta.ui.resourceUri` 和 `resource_link` 间接引用。

应用的 `tools/call` 请求作为 Remote 调用到达宿主，并通过 `ctx.tools.execute` 以会话的 Agent 身份运行，因此审批、钩子和策略与模型发起的调用一致。转发的调用带有 `origin: 'mcp-app'`：挂载 taint 插件后，每次出口或非只读调用前都会询问人，即使已验证的消息清除了 Session 的污点，其结果也会降低 Session 的信任。工具必须对该 Agent 可见且由应用自己的 MCP 服务器提供；其他请求以类型化代码拒绝。调用还需要 `approval` 服务（或 `allowUnapprovedCalls` 豁免），并受单个应用的并发调用数、窗口内调用数、参数大小和标识字符串长度限制。每个结果都记录为不含参数和结果的 `mcp-apps/call` 事件；同一应用和同一代码的重复拒绝共用一条记录和一条汇总。

框架沙盒仅授予 `allow-scripts`，因此文档具有不透明来源，无法访问存储、Cookie、父页面、顶层窗口、弹窗、表单或模态框。内容安全策略拒绝网络、框架、base 和表单目标。聊天界面仅接受来自该框架自身窗口且来源为 `null` 的消息，应答 `ui/initialize`、`ping` 和 `tools/call`，并拒绝其他所有请求。

-----

<a id="limits"></a>
## 限制

不支持 MCP 提示词模板、同步多轮往返请求中的人工输入征询（请求被拒绝）和资源订阅；Tasks 与多轮往返请求需要 2026-07-28 版本。Tasks 后台任务在 `orsus-jobs-local` 下属于进程内状态，卸载时取消而不会在重启后恢复。资源工具需要调用方可见的已配置服务器；二进制资源保留为程序化数据，模型接收其文本描述。没有工具能力的服务器以空工具集连接。连接和发现超时遵循 SDK；客户端没有对应的独立设置。

-----

<a id="further-reading"></a>
## 延伸阅读

- [MCP 包组](../../packages/mcp/README.zh.md) — 包入口。
- [MCP 资源](../../packages/mcp/mcp-resources/README.zh.md) — 共享工具与资源提供方语义。
- [资源可见性参考](../../packages/mcp/mcp-resources/README.zh.md) — profile 统一挂载及由已配置服务器决定的可见性。
- [第三方记忆服务器](../user/guide/mcp-memory.zh.md) — 产品配置指南。
- [协议协商参考](../../packages/mcp/mcp-client/README.zh.md) — SDK 职责与兼容性决策。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmcpapps--mcpappshost"></a>

### `ctx.mcpApps` — `McpAppsHost`

Stores MCP Apps documents from MCP tool results and runs the tool calls an app requests. An app can call only tools its own MCP server supplied and its Session's Agent can see; the Session's approval policy decides every call as for a model-issued call. Every forwarded call carries `origin: 'mcp-app'`, so `taint` (when loaded) asks a human before each sink or non-read call whatever the Session's taint level is. The host refuses to load without the `approval` service unless `allowUnapprovedCalls` is set, and refuses app calls while that service is absent. One app is bounded by `maxConcurrentCalls` and `maxCallsPerWindow`; refusals of the same app and code within `callWindowMs` share one Session record plus a closing summary, so a hostile app cannot flood the log.

```ts cordis-catalog
/**
 * Read the HTML document of one stored app.
 * @param request - Session, producing Tool call, and resource URI the Client received in the log.
 * @param signal - browser cancellation or Remote contribution withdrawal.
 * @returns the supplying server, the complete document, and the frame settings of this host.
 */
@Remote async resource(request: McpAppResourceRequest, signal: AbortSignal): Promise<McpAppResourceView>

/**
 * Run one tool an app asked for, through the Session's normal tool pipeline and approvals.
 * @param request - app identity and the tool name and JSON arguments the app supplied.
 * @param signal - browser cancellation or Remote contribution withdrawal.
 * @returns the tool result, or a typed refusal; every outcome is recorded in the Session log, and repeated refusals
 * of one app and code within `callWindowMs` are summarized by one closing record.
 */
@Remote async callTool(request: McpAppCallRequest, signal: AbortSignal): Promise<McpAppCallResult>
```

Types: [McpAppCallRequest](mcp.zh.md#mcp-apps) · [McpAppCallResult](mcp.zh.md#mcp-apps) · [McpAppResourceRequest](mcp.zh.md#mcp-apps) · [McpAppResourceView](mcp.zh.md#mcp-apps)

Source: [`packages/experimental/mcp-apps-host/src/index.ts`](../../packages/experimental/mcp-apps-host/src/index.ts)

<a id="ctxmcpplacement--mcpplacementprovider"></a>

### `ctx.mcpPlacement` — `McpPlacementProvider`

Service Definition of `ctx.mcpPlacement`, implemented by a package that knows environments.

```ts cordis-catalog
/**
 * Grant the execution world of the owner's bound environment.
 * @param request - owner, server name, and cancellation.
 * @returns the target; the caller closes it exactly once.
 * @throws when the owner has no usable environment.
 */
open(request: McpPlacementRequest): Promise<McpPlacementTarget>
```

Source: [`packages/mcp/mcp-client/src/placement.ts`](../../packages/mcp/mcp-client/src/placement.ts)

<a id="ctxmcpresources--mcpresourceruntime"></a>

### `ctx.mcpResources` — `McpResourceRuntime`

Scoped resource access plus three tools shared by configured MCP servers.

```ts cordis-catalog
/**
 * Register one server and expose resource tools while that scope has providers.
 * @param server - configured server name, unique in this scope.
 * @param provider - connection-owned resource operations.
 * @returns the effect disposer for this exact registration.
 */
register(server: string, provider: McpResourceProvider): () => void

/**
 * List the servers a scope can see, with each connection's state.
 * @param scope - the viewing scope (the agent); omitted lists the global view.
 * @returns servers in name order.
 */
list(scope?: ScopeKey): McpServerListing[]

/**
 * Read the sign-in operations of one server as the viewing scope sees it.
 * @param server - configured server name.
 * @param scope - the viewing scope (the agent); omitted uses the global view.
 * @returns the server's OAuth operations.
 * @throws {Error} when the server is unavailable in the scope or is not configured with OAuth.
 */
oauth(server: string, scope?: ScopeKey): McpServerOAuth

/**
 * Register the single connection prober used by connector pages before a server is added.
 * @param prober - connects with a draft configuration and reports what it found.
 * @returns the disposer that withdraws the offer.
 * @throws {Error} when another prober is already registered.
 */
registerProber(prober: McpProber): () => void

/**
 * Test a draft server configuration with the registered prober.
 * @param config - the MCP client plugin configuration to try; the prober validates it.
 * @returns the prober's result.
 * @throws {Error} when no MCP client plugin is loaded to answer.
 */
async test(config: unknown): Promise<JsonValue>

/**
 * Reconnect one server as the viewing scope sees it.
 * @param server - configured server name.
 * @param scope - the viewing scope (the agent); omitted uses the global view.
 * @throws {Error} when the server is unavailable in the scope or its provider cannot reconnect.
 */
async reconnect(server: string, scope?: ScopeKey): Promise<void>
```

Types: [ScopeKey](scope.zh.md)

Source: [`packages/mcp/mcp-resources/src/index.ts`](../../packages/mcp/mcp-resources/src/index.ts)

<a id="mcp-events"></a>

### `mcp/*` events

<a id="mcptask-input--waterfall"></a>

#### `mcp/task-input` — waterfall

Route an MCP task's mid-task input request in an unattended turn to an inbox provider with a single-shot continuation. Return `{ kind: 'queued' }` once an inbox item owns the continuation, or call `next()` to delegate. Scope-filtered dispatch (`@moonweaveai/orsus-scope`): agent-scoped listeners receive only that agent.

```ts cordis-catalog
/**
 * Route an MCP task's mid-task input request in an unattended turn to an
 * inbox provider with a single-shot continuation. Return `{ kind: 'queued' }`
 * once an inbox item owns the continuation, or call `next()` to delegate.
 * Scope-filtered dispatch (`@moonweaveai/orsus-scope`): agent-scoped listeners
 * receive only that agent.
 * @param request - mid-task input request carrying questions, signal, and continuation.
 * @mode waterfall
 */
'mcp/task-input'( this: Scoped<Agent>, request: McpTaskInputRequest, next: () => Promise<McpTaskInputClaim>, ): Promise<McpTaskInputClaim>
```

Types: [Agent](core.zh.md) · [Scoped](scope.zh.md)

Source: [`packages/mcp/mcp-client/src/task-input.ts`](../../packages/mcp/mcp-client/src/task-input.ts)
<!-- END GENERATED cordis-surface -->
