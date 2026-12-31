---
description: "Chromium inside the environment bound to an Agent, with one browser context per Agent behind a Host loopback CDP endpoint for the browser-use providers."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-browser-use-env

English | [中文](README.zh.md)

## Summary

Provides `ctx.browserEnvironment`, the browser runtime for Agents that work inside an isolated environment. Chromium starts inside the environment on the first browser use, keeps one persistent profile, and runs under a managed policy that saves no cards, payment addresses, or passwords. An environment has one browser; each Agent bound to it gets its own browser context and a Host loopback DevTools endpoint confined to that context, which the browser-use providers attach to.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package when an Agent is bound to a container, VM, or remote environment whose image contains Chromium (`env-gui`), and its web pages and cookies must stay inside that environment instead of on the Host. Mount it in the Host composition after `@moonweaveai/orsus-experimental-environment`, its Agent bindings, and `@moonweaveai/orsus-remote-helper`. It does not register in `ctx.browserUse`; the one browser-use provider of the deployment stays a separate plugin.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-browser-use-env'
  config:
    cdpPort: 9222
```

Every field has a default that matches the `env-gui` image layout. The fields are `chromiumCommand`, `relayCommand`, `profileDir` (`/workspace/.chromium-profile`), `policyDir` (must be `/etc/chromium/policies/managed`), `policyFileName`, `cdpPort`, `display` (absent runs Chromium headless), `chromiumSandbox` (`false` passes `--no-sandbox`, because the container is the isolation boundary), `listenPort`, `startTimeoutMs`, `pollIntervalMs`, `stopGraceMs`, `maxRelays`, `maxConnections`, `maxMessageBytes`, and the takeover summary limits `summaryMaxChars`, `summaryMaxUrls`, `summaryMaxCookieDomains`, `summaryMaxNamesPerDomain`, `summaryMaxFiles`, `summaryMaxScanEntries`, `summaryScanDepth`, `summaryIgnoredDirectories`, and `summaryRequestTimeoutMs`. Paths, the display, and the policy file name are checked at load.

The consumer asks for an endpoint per Agent:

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

`open()` reports `BROWSER_ENV_NOT_BOUND` for missing bindings. Host bindings require `allowHostWorld`. On Desktop, enabling `useAgentTabForHost` selects the Agent’s isolated tab through `agentBrowserTabs`. If the service is unavailable, the request fails. Switching browser modes cancels outstanding Host commands. Containers and remote environments retain their own Chromium instances. `hostTabReady(sessionId)` says whether that Session's live Agent would drive a Desktop tab; the [Sidebar Browser](../../client/ui-sidebar-browser/README.md) offers tab sharing only then.

`run(agent, signal, operation)` serializes operations per Agent. With `requireBearerAuth`, clients must send the bearer credential in the Authorization header. Keep endpoints and credentials out of logs and tool results.

<a id="understand-the-implementation"></a>
## Understand the implementation

**One browser per environment.** The first `ready()` or connection of any Agent leases the environment, mounts a remote-helper subprocess runtime over its connection, checks the profile policy, and starts Chromium with `--remote-debugging-port` on the environment's loopback. Readiness requires a valid debugging URL before `startTimeoutMs`. Cancellation, process exit, or timeout interrupts an outstanding discovery request. Agents bound to the same environment share the process through a reference count. When the last Agent leaves, the runtime stops Chromium and its relays and releases the lease. A crashed Chromium is replaced on the next use.

**Profile policy.** The image carries the root-owned policy file `policyFileName` in the Chromium distribution's managed directory. Before every start the runtime reads that file and requires `PasswordManagerEnabled`, `AutofillCreditCardEnabled`, `AutofillAddressEnabled`, and `PaymentMethodQueryEnabled` to be `false`, `BrowserSignin` to be `0`, and `SyncDisabled` to be `true` (`PROFILE_POLICY`). An unusable file or a different `policyDir` fails with `BROWSER_ENV_POLICY`. The start command also turns encrypted server names off in the profile (`withClearServerNames()` of `environment`), so HTTPS pages pass the egress proxy.

**One context per Agent.** Each session creates a browser context in the shared browser. The Host gateway bridges each DevTools WebSocket through a relay process in the environment. Target creation, storage, and permission calls use the assigned context. The gateway checks context, target, and attachment IDs on both browser-level and attached-session requests. `Page.screencastFrameAck` carries a numeric frame ID in `params.sessionId` and requires an admitted page session. The gateway filters target lists and events, and resumes and detaches foreign targets that Chromium auto-attaches.

**Endpoint hardening.** Discovery and WebSocket upgrades on `127.0.0.1` require the private path segment and a loopback `Host` header. Requests carrying an `Origin` header are refused. Pending upgrades count toward `maxConnections`. The gateway checks CDP frames against `maxMessageBytes` and closes the affected client on an invalid envelope or failed relay.

**Takeover summary.** The recorder takes a cookie and workspace baseline before the browser view accepts human input. On Return it lists HTTP origins visited, cookie names that appeared or changed by domain, and confirmed workspace-relative file changes. Origins omit URL paths, query strings, fragments, and user information. Cookie values are compared by digest in memory. The recorder skips the browser profile and configured directories. After a binding change it marks workspace changes as unknown. Missing or incomplete observations are identified in the summary, and recorder warnings omit private diagnostics.

**Lifecycle.** Acquisition and release of one Agent's session are serialized by the shared `SessionResources` of `@moonweaveai/orsus-experimental-browser-use-runtime`. Rebinding the Agent (`environment/changed`) closes its connections, disposes its previous context, and rejects readiness for the previous binding with `BROWSER_ENV_REBOUND`. If the session closes or rebinds while context creation is pending, rollback uses the creation relay, so it needs no additional slot under `maxRelays`.

<a id="further-exploration"></a>
## Further Exploration

- [Browser use subsystem](../../../docs/subsystems/browser-use.md): providers, ownership, and the environment runtime.
- [Environment package](../environment/README.md): leases and Agent bindings.
- [MCP environment package](../mcp-environment/README.md): how MCP servers run inside the same environment.
- [Environment images package](../environment-images/README.md): the `env-gui` image that contains Chromium.

<a id="model-experience"></a>
## Model Experience

### Environment browser

#### What the model sees

With `registerTools`, `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_scroll` and `browser_press_key` return the page address without query or fragment, title and visible text. Navigation waits for document commit and DOM readiness. Typing refuses sensitive fields and requests human sign-in on a built-in tab. During takeover the Agent waits for the user to return control. The `returned` record of `computer/takeover` carries the summary. When the environment view is mounted and the browser is not a Desktop Agent tab, a `browser_navigate` that lands on a page with a visible password field, or a `browser_type` into a sensitive field, starts a `signin` takeover: the person signs in through the view and hands the browser back, and `browser_navigate` then returns the page that follows. A pending `browser_click` or `browser_type` publishes its target as `cua/activity`, which the view marks while the call waits for approval.

#### Token effect

Page summaries contain up to 12,000 characters per tool result. A returned takeover adds up to `summaryMaxChars` characters (2000 by default).

#### KV Cache effect

Tool results append to the session. The environment view adds the takeover summary to request context on return and removes it at turn end.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Providers attach from the Host.** The existing browser-use providers start their MCP servers on the Host, so they reach the environment browser through the loopback endpoint of this package. Running the MCP servers themselves inside the environment needs a placement option in `@moonweaveai/orsus-experimental-browser-use-runtime` and an MCP server installed in the image.
- **Static attach configuration meets one Agent.** A provider's `attach` endpoint is fixed at load. The private URL of each live Agent endpoint is available through `open()`.
- **Shared environment and browser profile.** A process running in the environment can access the raw Chromium listener. Gateway filtering applies to connections through the Host endpoint. Agent-specific cookies and storage end when the Agent's context closes.
- **The image must carry the policy file.** An image without `policyDir/policyFileName` (the `env-gui` image has it) fails every start with `BROWSER_ENV_POLICY`; the runtime does not install one. Chromium runs with `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` under `profileDir`, which must lie on a writable volume: the default `/workspace/.chromium-profile` needs the workspace volume of the Docker provider.
- **The `env-gui` display and `browser` services are separate.** This runtime starts Chromium itself; use `display` for a headed browser on an existing virtual display, and do not start the image's own `browser` service on the same profile.
- **The package's own end-to-end test uses a test-only runtime.** `browser-environment.e2e.ts` starts a Chromium image through `docker exec`; the real-binding run is the four-resident probe in `packages/experimental/environment/tests/gate-s1`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
