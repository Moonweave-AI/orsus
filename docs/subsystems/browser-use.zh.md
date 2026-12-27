# 浏览器操作

[English](browser-use.md) | 中文

浏览器操作让模型通过配置的后端检查与操作网页。Orsus 拥有任务循环；提供方提供浏览器操作，并在一个实时 Session 的多个轮次之间保留浏览器状态。

## 选择提供方

在同一组合中挂载 [`orsus-browser-use`](../../packages/browser-use/browser-use/README.zh.md) 和一个提供方。这些提供方是实验性公共 npm 包，需要显式激活。它们最初支持的浏览器引擎是 Chromium。

| 提供方 | 集成方式 |
|---|---|
| [Playwright MCP](../../packages/experimental/browser-use-playwright-mcp/README.zh.md) | Playwright 的浏览器控制 MCP 工具 |
| [Chrome DevTools MCP](../../packages/experimental/browser-use-chrome-devtools-mcp/README.zh.md) | 通过 MCP 进行 Chrome DevTools 检查与控制 |
| [Stagehand](../../packages/experimental/browser-use-stagehand-native/README.zh.md) | 原生浏览器操作，支持 AI（人工智能）辅助的动作、观测与提取 |

共享服务只注册名称，并拒绝任何第二次提供方注册，包括同名实例。它不包含通用浏览器操作方法、浏览器资源或模型控制的选择器。Profile 或 preset 中的提供方配置为此次激活选择启动或附加模式。

## Session 所有权

启动的浏览器属于使用它的确切实时 Agent 与 Session。跨轮次的调用复用该浏览器。Session 运行时释放时关闭其启动的资源；重新加载或 fork Session 时创建全新浏览器状态。浏览器 profile 和登录状态不会从 Session 日志恢复。

附加的浏览器仍归外部所有。提供方在该提供方实例内将浏览器保留给一个 Session，保留现有浏览器状态，并拒绝另一个 Session 同时附加。清理会断开连接并保持外部浏览器运行。独立 Orsus 进程与其他客户端不受此保留约束。

提供方关闭时先停止接收工具调用，并等待自有工作与资源清理完成，再释放共享提供方注册。取消无法撤销已交付的浏览器操作。

## 环境浏览器

[`browser-use-env`](../../packages/experimental/browser-use-env/README.zh.md)在 Agent 绑定的环境内运行 Chromium，每个环境一个浏览器、每个 Agent 一个上下文，并通过托管 profile 策略禁止保存银行卡、地址和密码。附加模式的提供方连接它为每个 Agent 提供的本机回环端点；它不注册到 `ctx.browserUse`，因此单一提供方规则不变。接管期间它还会记录访问的 URL、设置的 Cookie 名称和域名以及变更的工作区文件，并作为 `returned` 记录中有界的 `summary` 返回；从不记录 Cookie 值。

## MCP 初始化

MCP 提供方为其加载后创建的每个活动 Agent 初始化一个客户端。现有的串行 `agent/created` 事件等待连接和发现结束后，创建或恢复才完成，排队输入才开始运行。客户端跨轮次归 Session 所有。启动失败或取消会拒绝创建或恢复，并触发客户端清理。

如果附加连接已被占用，本次激活不使用浏览器，但继续运行，后续轮次不会重试。连接释放后，新创建或恢复的激活可以获取它。加载或重新加载提供方不会接管已经活动的 Session；[共享运行时](../../packages/experimental/browser-use-runtime/README.zh.md)拥有这些初始化规则。

## 工具与记录结果

提供方工具使用常规 Orsus 执行管线与 Session 日志。提供方拥有自己的工具 schema、结果渲染、图像支持、配置和上游限制；共享服务不添加模型可见内容。Stagehand 的 AI 辅助操作使用其显式配置的原生模型，Orsus 保留任务循环。Orsus 模型路由、凭据复用、底层推理请求/响应捕获，以及与 Session 用量计量的集成均属暂缓工作；返回的 SDK 数据和元数据仍作为普通工具结果记录。

浏览器 MCP 连接还提供[资源和服务器指令](mcp.zh.md)。发往浏览器服务器的资源调用使用其 Session 队列，并拒绝其他 Session 的请求；服务器指令只会组装到所属 Session 的提示词中。

[决策记录](../../.agents/notes/implemented/architecture/2026-09-12-browser-use-provider-registration.zh.md)解释只注册名称的服务与按 Session 管理的所有权。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxagentbrowsertabs--agentbrowsertabsservice"></a>

### `ctx.agentBrowserTabs` — `AgentBrowserTabsService`

Service Definition of `ctx.agentBrowserTabs`.

```ts cordis-catalog
/**
 * Read an Agent's already-open browser tab handle synchronously without opening a new tab.
 * @param agent - Exact live Agent to inspect.
 * @returns The open handle, or `undefined` when no tab is currently open.
 */
inspect(agent: Agent): AgentBrowserTabHandle | undefined

/**
 * Open (or reuse) one live Agent's isolated Electron browser tab and bearer-authenticated loopback CDP relay.
 * @param agent - Exact live Agent that owns the tab.
 * @param signal - Optional cancellation for this wait.
 * @returns The Agent's live {@link AgentBrowserTabHandle}.
 */
open(agent: Agent, signal?: AbortSignal): Promise<AgentBrowserTabHandle>

/**
 * Run one operation against the Agent's browser tab serialized after earlier operations on the same Agent.
 * @param agent - Exact live Agent that owns the tab.
 * @param signal - Cancellation for this operation.
 * @param operation - Callback using the opened tab handle.
 * @returns The operation's result.
 */
run<R>( agent: Agent, signal: AbortSignal, operation: (tab: AgentBrowserTabHandle, signal: AbortSignal) => Promise<R>, ): Promise<R>

/**
 * Set dock visibility for an Agent's open browser tab (immediately stopping screencast to 0 fps when collapsed).
 * @param agent - Exact live Agent whose tab visibility is changing.
 * @param visible - Whether the dock preview is expanded.
 * @param bounds - Optional logical viewport bounds.
 * @returns Completion once the visibility change settles (no-op when the Agent has no open tab).
 */
setScreencastVisibility(agent: Agent, visible: boolean, bounds?: ElectronTabBounds): Promise<void>

/**
 * Begin human sign-in handoff on an Agent's open browser tab.
 * @param agent - Exact live Agent owning the tab.
 * @param options - Optional detection metadata, dock bounds, and cancellation signal.
 * @returns Active sign-in handoff state.
 */
beginSignInHandoff(agent: Agent, options?: BeginSignInHandoffOptions): Promise<AgentTabSignInHandoffState>

/**
 * Complete human sign-in handoff and return control of the browser tab to the Agent.
 * @param agent - Exact live Agent owning the tab.
 * @param options - Optional return reason and cancellation signal.
 * @returns Completion result with elapsed duration.
 */
completeSignInHandoff(agent: Agent, options?: CompleteSignInHandoffOptions): Promise<CompleteSignInHandoffResult>

/**
 * Read the current runtime site policy applied to newly opened agent browser tabs.
 * @returns Current site navigation policy snapshot.
 */
getSitePolicy(): SitePolicyConfig

/**
 * Update the runtime site policy applied to newly opened agent browser tabs.
 * @param policy - Partial or full site policy update.
 * @returns Validated effective site policy.
 */
updateSitePolicy(policy: SitePolicyConfigInput): SitePolicyConfig

/**
 * Close matching tabs and require confirmation from the injected cleanup hook or Desktop main.
 * @param partitionKey - Agent or resident partition key to reset.
 * @returns Completion once tabs closed and storage cleared.
 */
clearPartition(partitionKey: string): Promise<void>

/**
 * Close an Agent's open browser tab, screencast controller, and loopback CDP gateway immediately.
 * @param agent - Exact live Agent whose tab should close.
 * @returns Completion once teardown finishes (idempotent when no tab is open).
 */
close(agent: Agent): Promise<void>
```

Types: [Agent](core.zh.md)

Source: [`packages/experimental/browser-use-electron-tab/src/index.ts`](../../packages/experimental/browser-use-electron-tab/src/index.ts)

<a id="ctxbrowserenvironment--browserenvironmentservice"></a>

### `ctx.browserEnvironment` — `BrowserEnvironmentService`

Service Definition of `ctx.browserEnvironment`.

```ts cordis-catalog
/**
 * Read the current browser choice for authorized Host bindings.
 * @returns the active mode shared by the Dock and tools.
 */
hostBrowserMode?(): HostBrowserMode

/**
 * List the browser choices this Host can carry out.
 * @returns `builtin-tab` only where Desktop provides Agent tabs.
 */
hostBrowserModes?(): readonly HostBrowserMode[]

/**
 * Change the browser used for subsequent Host operations and cancel outstanding Host commands.
 * @param mode - explicit user choice.
 * @throws BrowserEnvironmentError when Desktop tabs are unavailable or disabled.
 */
setHostBrowserMode?(mode: HostBrowserMode): void

/**
 * Whether a Session's live Agent would drive a Desktop tab, so that sharing the person's tab has an effect.
 * @param sessionId - Session that shows the tab.
 * @returns false without a live Agent bound to this computer in built-in browser mode.
 */
hostTabReady?(sessionId: string): boolean

/**
 * Open the Agent's current browser endpoint. An authorized Host binding may use a Desktop tab.
 * @param agent - exact live Agent that owns the endpoint.
 * @param signal - stops this caller waiting; the endpoint stays Agent-owned.
 * @returns the endpoint for this binding and browser mode.
 * @throws BrowserEnvironmentError `BROWSER_ENV_NOT_BOUND` or `BROWSER_ENV_UNSUPPORTED` when the Agent has no isolated environment.
 */
open(agent: Agent, signal?: AbortSignal): Promise<BrowserEndpoint>

/**
 * Run an operation on the Agent's endpoint after its earlier operations settle; other Agents proceed independently.
 * @param agent - exact live Agent that owns the endpoint.
 * @param signal - cancels this operation.
 * @param operation - work that uses the endpoint; it must keep ownership until it settles.
 * @returns the operation's result.
 */
run<R>(agent: Agent, signal: AbortSignal, operation: (endpoint: BrowserEndpoint, signal: AbortSignal) => Promise<R>): Promise<R>
```

Types: [Agent](core.zh.md)

Source: [`packages/experimental/browser-use-env/src/index.ts`](../../packages/experimental/browser-use-env/src/index.ts)

<a id="ctxbrowseruse--browseruseregistry"></a>

### `ctx.browserUse` — `BrowserUseRegistry`

Owns one optional provider registration in the shared browser-use service.

```ts cordis-catalog
/**
 * Reserve the sole provider slot until the contribution is disposed.
 * A second registration fails even when it repeats the current name. Providers
 * must stop their tools and await owned work before releasing this registration.
 * @param name - provider-owned name used in registration diagnostics.
 * @returns the effect disposer for this exact registration.
 */
register(name: BrowserUseProviderName): () => Promise<void>
```

Source: [`packages/browser-use/browser-use/src/index.ts`](../../packages/browser-use/browser-use/src/index.ts)
<!-- END GENERATED cordis-surface -->
