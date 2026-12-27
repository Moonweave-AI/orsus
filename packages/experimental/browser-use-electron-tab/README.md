---
description: "Agent-owned Electron WebContentsView browser tabs behind a bearer-authenticated, single-target loopback CDP relay with visibility-gated screencast control."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-browser-use-electron-tab

English | [中文](README.zh.md)

## Summary

Provides `ctx.agentBrowserTabs`, the browser tab runtime for Agents running inside the Orsus Desktop shell. Each Agent receives an isolated Electron `WebContentsView` backed by a deterministic `persist:agent-<hash>` partition, housed in a hidden offscreen host window while collapsed, and exposed on `127.0.0.1:0` through a bearer-authenticated single-target CDP relay without enabling Chromium's global `--remote-debugging-port`.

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

Choose this package in the Desktop Host when each Agent needs its own isolated Electron browser tab with workspace-scoped downloads, default-deny browser permissions, strict single-target CDP scoping, and 0-fps collapsed screencast gating. Mount it after `@moonweaveai/orsus-agent` and `@moonweaveai/orsus-browser-use`. It claims the exclusive `ctx.browserUse` provider slot as `browser-use-electron-tab`.

### Minimal configuration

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

Every setting has a validated default resolved through `resolveConfig()`. Configurable fields are `listenPort` (`0` for ephemeral loopback port), `requireBearerAuth` (`true`), `maxConnections` (`8`), `maxMessageBytes` (`67108864`), `commandTimeoutMs` (`30000`), `screencastMaxFps` (`8`), `screencastQuality` (`70`), `screencastMaxWidth` (`1280`), `screencastMaxHeight` (`800`), `screencastFormat` (`jpeg`), and `sitePolicy` (`mode`, `allow`, `deny`).

Callers open and manage per-Agent tabs through `ctx.agentBrowserTabs`:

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

Pass `tab.endpoint` with `Authorization: Bearer ${tab.bearerSecret}` to header-capable CDP clients, or `tab.tokenizedEndpoint` (`/cdp/<secret>`) to URL-only attach clients such as Playwright MCP. Keep bearer secrets out of logs and tool output.

A bound resident retains its partition across workspace changes. Unbound sessions have separate partitions. Only the authorized dock owner may call `sendDockInput`. Site policy applies to direct and history navigation. The toolbar uses `subscribePage` to refresh the URL, title, `canGoBack` and `canGoForward` even on static pages. `onClosed` signals the viewer to disconnect. During sign-in only the native view accepts input. Closing the dock hides that view and keeps the tab locked until hand-back. Returning control restores the preview if still visible. Frame pacing keeps the latest pending frame and discards it on collapse. Storage cleanup requires Desktop confirmation.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Isolated Electron tabs.** Desktop main manages each tab in `DesktopAgentTabViews` using partition `persist:agent-${sha256(partitionKey).slice(0, 24)}`, strictly disjoint from Sidebar webview guests (`orsus-sidebar-browser-*`) and Electron's default session. Unseen tabs live inside a hidden offscreen host `BrowserWindow` with `backgroundThrottling: false`, `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and `webviewTag: false` so pages keep rendering while collapsed. Partition sessions configure default-deny permissions, disable spellcheck/NTLM/payment/credential prompts, confine downloads to `<workspaceDir>/downloads/` while rejecting `..` traversal, and block `chrome://`, `devtools://`, `file://`, `javascript:`, and the Orsus Host origin under every loopback name that the [proxy library](../../util/http-proxy/README.md) recognizes.

**Single-target CDP relay.** Desktop main attaches `webContents.debugger.attach('1.3')` per tab and relays `agentTab.cdpCommand` and `agentTab.cdpEvent` over the typed Desktop Host IPC protocol without ever enabling `--remote-debugging-port`. On the Host side, `AgentTabCdpGateway` binds `127.0.0.1:listenPort`, enforces loopback `Host` headers, rejects `Origin` headers with `403`, rejects missing or wrong bearer tokens with `401`, and serves `/json/version`, `/json/list`, and `/devtools/page/<targetId>` strictly for that tab. `CdpTabScope` refuses `Browser.close`, `Browser.crash`, `Target.createBrowserContext`, `Target.disposeBrowserContext`, `Target.createTarget`, foreign `Target.attachToTarget` and `Target.closeTarget`, foreign-origin `Storage.getCookies`, and blocked `Page.navigate` targets.

**Visibility-gated screencast.** On macOS, a hidden window can stop painting. After one missing frame interval with a visible subscriber, the controller requests a repaint at the current viewport size. Only regular screencast frames reach the preview. Collapse, sign-in and final unsubscribe stop the requests. `ScreencastController` defaults to collapsed (`visible: false`, `0 fps`). Expanding the dock invokes `Page.startScreencast` with configured quality and dimensions and paces delivered frames in memory up to `screencastMaxFps`. Collapsing immediately invokes `Page.stopScreencast` and drops any trailing frames after acknowledging them, guaranteeing zero frames emitted while collapsed and zero frame files written to disk.

**Lifecycle, sign-in handoff, and reparenting.** Per-Agent tab ownership is serialized by `SessionResources` from `@moonweaveai/orsus-experimental-browser-use-runtime`. Agent disposal, explicit `close(agent)`, or plugin teardown stops screencasts, closes the loopback gateway, closes the Electron tab, and releases `ctx.browserUse` only after owned resources finish closing. `inspectAuthSurface()` inspects DOM metadata and CDP accessibility roles (`input[type=password]`, `autocomplete="current-password"`, `one-time-code`, WebAuthn, and SSO cues) without reading or logging typed credential values. `beginSignInHandoff(bounds)` reparents the live `WebContentsView` into the primary window dock rect (`'dock'`), locks out agent CDP input (`Input.*`, `Runtime.evaluate`, `Runtime.callFunctionOn`, and DOM mutation/focus methods return `AGENT_TAB_TAKEOVER_ACTIVE`) in both the Host gateway and Desktop main process, and focuses the view for native IME, passkeys, and password managers. `completeSignInHandoff()` detaches the view back offscreen (`'hidden'`) and re-enables agent CDP input. `getSitePolicy()`, `updateSitePolicy()`, and `clearPartition()` manage live site rules and per-Agent browser storage resets.

<a id="further-exploration"></a>
## Further Exploration

- [Browser use subsystem](../../../docs/subsystems/browser-use.md): exclusive provider registration and browser runtime ownership.
- [Environment browser package](../browser-use-env/README.md): container-side Chromium runtime for isolated environments.

<a id="model-experience"></a>
## Model Experience

### Electron agent browser tab

#### What the model sees

This package registers `ctx.agentBrowserTabs` and reserves `ctx.browserUse` without adding model-facing tools or system prompt text of its own. Attached browser-use clients keep their own tool names and schemas while operating exclusively inside the Agent's isolated `persist:agent-<hash>` Electron tab.

#### Token effect

None. This package adds zero tokens to model prompts or session history.

#### KV Cache effect

None. This package does not modify system prompts, request context, or tool schemas.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Desktop-only default bridge.** `HostIpcElectronTabBridge` requires the Electron Desktop Host IPC channel (`process.send`). Headless or standalone Web runs must supply an alternate `ElectronTabBridge` or choose another browser-use provider.
- **Interactive sign-in controls.** The takeover service or the tab runtime records `computer/takeover` in the session. `beginSignInHandoff`, `completeSignInHandoff`, and `agentTab.reparent` (`'dock'` and `'hidden'`) own main-process reparenting and CDP input lockout, while the Computer Dock banner and bounds sync live in `@moonweaveai/orsus-experimental-client-ui-environment-view`.
- **Single page target per tab.** Popups and `Target.createTarget` are denied by design so each Agent tab stays confined to one auditable `WebContentsView`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
