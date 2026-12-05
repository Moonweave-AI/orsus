---
description: "Chromium inside the environment bound to an Agent, with one browser context per Agent behind a Host loopback CDP endpoint for the browser-use providers."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-browser-use-env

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

Choose this package when an Agent is bound to a container, VM, or remote environment whose image contains Chromium (`env-gui`), and its web pages and cookies must stay inside that environment instead of on the Host. Mount it in the Host composition after `@moonweaveai/dsh-experimental-environment`, its Agent bindings, and `@moonweaveai/dsh-remote-helper`. It does not register in `ctx.browserUse`; the one browser-use provider of the deployment stays a separate plugin.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-browser-use-env'
  config:
    cdpPort: 9222
```

Every field has a default that matches the `env-gui` image layout. The fields are `chromiumCommand`, `relayCommand`, `profileDir` (`/workspace/.chromium-profile`), `policyDir` (must be `/etc/chromium/policies/managed`), `policyFileName`, `cdpPort`, `display` (absent runs Chromium headless), `chromiumSandbox` (`false` passes `--no-sandbox`, because the container is the isolation boundary), `listenPort`, `startTimeoutMs`, `pollIntervalMs`, `stopGraceMs`, `maxRelays`, `maxConnections`, `maxMessageBytes`, and the takeover summary limits `summaryMaxChars`, `summaryMaxUrls`, `summaryMaxCookieDomains`, `summaryMaxNamesPerDomain`, `summaryMaxFiles`, `summaryMaxScanEntries`, `summaryScanDepth`, `summaryIgnoredDirectories`, and `summaryRequestTimeoutMs`. Paths, the display, and the policy file name are checked at load.

The consumer asks for an endpoint per Agent:

```ts
import type { Agent } from '@moonweaveai/dsh-agent'
import type { Context } from '@moonweaveai/cordis'
import type { BrowserEndpoint } from '@moonweaveai/dsh-experimental-browser-use-env'

declare const ctx: Context
declare const agent: Agent

const browser: BrowserEndpoint = await ctx.browserEnvironment.open(agent)
// Attach a DevTools client to the full browser.endpoint URL to start Chromium on first use.
const { contextId } = await browser.ready()
```

`open()` fails with `BROWSER_ENV_NOT_BOUND` when the Agent has no environment binding and `BROWSER_ENV_UNSUPPORTED` when it is bound to the Host's own world. `run(agent, signal, operation)` runs operations of one Agent in order while other Agents proceed. Pass the full private `browser.endpoint` URL to an attach client and keep it out of logs and tool output.

<a id="understand-the-implementation"></a>
## Understand the implementation

**One browser per environment.** The first `ready()` or connection of any Agent leases the environment, mounts a remote-helper subprocess runtime over its connection, checks the profile policy, and starts Chromium with `--remote-debugging-port` on the environment's loopback. Readiness requires a valid debugging URL before `startTimeoutMs`. Cancellation, process exit, or timeout interrupts an outstanding discovery request. Agents bound to the same environment share the process through a reference count. When the last Agent leaves, the runtime stops Chromium and its relays and releases the lease. A crashed Chromium is replaced on the next use.

**Profile policy.** The image carries the root-owned policy file `policyFileName` in the Chromium distribution's managed directory. Before every start the runtime reads that file and requires `PasswordManagerEnabled`, `AutofillCreditCardEnabled`, `AutofillAddressEnabled`, and `PaymentMethodQueryEnabled` to be `false`, `BrowserSignin` to be `0`, and `SyncDisabled` to be `true` (`PROFILE_POLICY`). An unusable file or a different `policyDir` fails with `BROWSER_ENV_POLICY`.

**One context per Agent.** Each session creates a browser context in the shared browser. The Host gateway bridges each DevTools WebSocket through a relay process in the environment. Target creation, storage, and permission calls use the assigned context. The gateway checks context, target, and session IDs on both browser-level and attached-session requests. It filters target lists and events, and resumes and detaches foreign targets that Chromium auto-attaches.

**Endpoint hardening.** Discovery and WebSocket upgrades on `127.0.0.1` require the private path segment and a loopback `Host` header. Requests carrying an `Origin` header are refused. Pending upgrades count toward `maxConnections`. The gateway checks CDP frames against `maxMessageBytes` and closes the affected client on an invalid envelope or failed relay.

**Takeover summary.** While the environment view's takeover service is mounted, the runtime registers a start listener and a summarizer with it. When a human takes over the `browser` surface, the recorder attaches a read-only DevTools probe to the Agent's own endpoint, reads the context's cookies, and lists the workspace through `ctx.environmentBindings.filesystemOf`. When control returns, it reads both again and renders one bounded text: page addresses visited (scheme, host and path, with query, fragment, user information and long opaque path segments removed), cookie names grouped by domain for cookies that appeared or changed, and workspace-relative paths created, changed or removed. Cookie values are compared by digest in memory and never leave the probe; the workspace listing skips `.git`, `node_modules`, and the browser profile directory. A probe, cookie or listing failure leaves that part out and is logged on the Host. Takeovers of other surfaces get no summary from this package.

**Lifecycle.** Acquisition and release of one Agent's session are serialized by the shared `SessionResources` of `@moonweaveai/dsh-experimental-browser-use-runtime`. Rebinding the Agent (`environment/changed`) closes its connections, disposes its previous context, and rejects readiness for the previous binding with `BROWSER_ENV_REBOUND`. Disposing the Agent also disposes a context created while its teardown was pending.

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

Nothing changes in tool names, schemas, or prompt text: the mounted provider keeps its own tool names, for example `browser_navigate` from Playwright MCP. Its browser tools operate on pages that live inside the Agent's environment; their results are ordinary tool results. After a human takes over the browser and returns control, the summary this package produces is logged in the `returned` record of `environment/takeover` and shown to the next step by the environment view.

#### Token effect

No effect on a request without a takeover. A returned takeover adds at most `summaryMaxChars` characters (2000 by default) to the steps of one turn.

#### KV Cache effect

This package appends or modifies no model-visible messages itself; the environment view shows the summary as request context, which changes the context block once at the return and once when the turn ends.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Providers attach from the Host.** The existing browser-use providers start their MCP servers on the Host, so they reach the environment browser through the loopback endpoint of this package. Running the MCP servers themselves inside the environment needs a placement option in `@moonweaveai/dsh-experimental-browser-use-runtime` and an MCP server installed in the image.
- **Static attach configuration meets one Agent.** A provider's `attach` endpoint is fixed at load. The private URL of each live Agent endpoint is available through `open()`.
- **Shared environment and browser profile.** A process running in the environment can access the raw Chromium listener. Gateway filtering applies to connections through the Host endpoint. Agent-specific cookies and storage end when the Agent's context closes.
- **The image must carry the policy file.** An image without `policyDir/policyFileName` (the `env-gui` image has it) fails every start with `BROWSER_ENV_POLICY`; the runtime does not install one. Chromium runs with `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` under `profileDir`, which must lie on a writable volume: the default `/workspace/.chromium-profile` needs the workspace volume of the Docker provider.
- **The `env-gui` display and `browser` services are separate.** This runtime starts Chromium itself; use `display` for a headed browser on an existing virtual display, and do not start the image's own `browser` service on the same profile.
- **The Host environment is refused.** A Host-bound Agent keeps the providers' own launch mode.
- **The package's own end-to-end test uses a test-only runtime.** `browser-environment.e2e.ts` starts a Chromium image through `docker exec`; the real-binding run is the four-resident probe in `packages/experimental/environment/tests/gate-s1`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
