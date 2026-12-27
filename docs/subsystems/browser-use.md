# Browser use

English | [中文](browser-use.zh.md)

Browser use lets a model inspect and operate web pages through a configured backend. Orsus owns the task loop; the provider supplies browser operations and keeps browser state across turns of one live Session.

## Choose a provider

Mount [`orsus-browser-use`](../../packages/browser-use/browser-use/README.md) and one provider in the same composition. The providers are experimental public npm packages and require explicit activation. Their initial browser engine is Chromium.

| Provider | Integration |
|---|---|
| [Playwright MCP](../../packages/experimental/browser-use-playwright-mcp/README.md) | Playwright's browser-control MCP tools |
| [Chrome DevTools MCP](../../packages/experimental/browser-use-chrome-devtools-mcp/README.md) | Chrome DevTools inspection and control through MCP |
| [Stagehand](../../packages/experimental/browser-use-stagehand-native/README.md) | Native browser operations with AI-assisted actions, observation, and extraction |

The shared service registers only a name and rejects any second provider, including another instance with the same name. It has no common browser-operation methods, browser resources, or model-controlled selector. Provider configuration in a profile or preset selects launch or attachment for that activation.

## Session ownership

A launched browser belongs to the exact live Agent and Session that uses it. Calls across turns reuse that browser. Disposing the Session runtime closes its launched resources; reloading or forking a Session starts fresh browser state. Browser profiles and login state are not restored from the Session log.

An attached browser remains externally owned. The provider reserves it for one Session within that provider instance, preserves its existing browser state, and rejects simultaneous attachment by another Session. Teardown disconnects and leaves the external browser running. Separate Orsus processes and other clients remain outside this reservation.

Provider shutdown stops tool admission and waits for owned work and resource cleanup before releasing the shared provider registration. Cancellation cannot undo a browser action already delivered.

## Environment browser

[`browser-use-env`](../../packages/experimental/browser-use-env/README.md) runs Chromium inside the environment bound to an Agent, with one browser per environment, one context per Agent, and a managed profile policy that saves no cards, addresses, or passwords. Providers in attach mode connect to the per-Agent loopback endpoint it serves; it does not register in `ctx.browserUse`, so the one-provider rule is unchanged. During a takeover it also records the URLs visited, the cookie names and domains set, and the workspace files changed, and returns them as the bounded `summary` of the `returned` record; it never records cookie values.

## MCP initialization

An MCP provider initializes one client for each live Agent created after the provider loads. The existing serial `agent/created` event awaits connection and discovery before creation or resume completes and queued input runs. The client remains with the Session across turns. Startup failure or cancellation rejects creation or resume and triggers client cleanup.

If an attachment is busy, that activation continues without the browser and does not retry on later turns. After release, a newly created or resumed activation can acquire it. Loading or reloading the provider does not adopt already active Sessions; the [shared runtime](../../packages/experimental/browser-use-runtime/README.md) owns these initialization rules.

## Tools and recorded results

Provider tools use the normal Orsus execution pipeline and Session log. The providers own their tool schemas, result rendering, image support, configuration, and upstream limitations; the shared service adds no model-visible content. Stagehand's AI-assisted operations use its explicitly configured native model while Orsus retains the task loop. Orsus model routing, credential reuse, underlying inference request/response capture, and integration into Session usage accounting are deferred; returned SDK data and metadata remain ordinary logged tool results.

Browser MCP connections also expose [resources and server instructions](mcp.md). Resource calls addressed to a browser server use its Session queue and reject other Sessions; server instructions are assembled only for its owning Session.

The [decision record](../../.agents/notes/implemented/architecture/2026-09-12-browser-use-provider-registration.md) explains the registration-only service and per-Session ownership.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Agent](core.md)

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

Types: [Agent](core.md)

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
