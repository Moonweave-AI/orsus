# Computer use

English | [中文](computer-use.zh.md)

Orsus routes computer actions to the desktop associated with the calling Agent. Cua Driver names the optional upstream integrations.


The [`macOS CUA provider`](../../packages/experimental/cua-macos/README.md) uses the [shared CUA objects and executor](../../packages/experimental/cua/README.md), which enforce application consent through User Questions and profile configuration.

## Choose a provider

Mount the [computer-use registry](../../packages/computer-use/computer-use/README.md) with providers for the required environments. Both upstream Cua Driver integrations require explicit activation.

| Provider | Runtime |
|---|---|
| [Cua Driver MCP](../../packages/experimental/computer-use-cua-driver-mcp/README.md) | An already installed `cua-driver` executable connected through MCP |
| [Cua Driver native](../../packages/experimental/computer-use-cua-driver-native/README.md) | The platform-native runtime installed with the npm dependency |
| [Environment desktop](../../packages/experimental/computer-use-env/README.md) | A virtual Linux desktop inside the environment bound to the Agent |
| [Host screen](../../packages/experimental/computer-use-host-screen/README.md) | Supported local display with operating system permission and user takeover |

`ctx.computerUse.resolveFor` selects the highest-priority provider for the Agent's isolation mode. Host and isolated providers can coexist. An `any` registration is exclusive. Duplicate names and priority ties within a scope are rejected. Only one provider publishes the shared `cua` tool at a time. An isolated target without an executor cannot send actions to the Host.

## Lifetime and desktop sharing

A provider retains its registration while it shuts down its tools and owned resources. Startup failure releases the attempted registration. The MCP provider keeps its registration during reconnects.

A [screen session](../../packages/experimental/screen-session/README.md) pauses dispatch for human takeover and pending approvals. Stopping cancels pending work. Input already delivered to the operating system cannot be undone. The [agent browser tab](../../packages/experimental/browser-use-electron-tab/README.md) uses a separate partition and locks agent input during manual sign-in.

## Results and platform requirements

Tools use the normal execution pipeline and Session log. Image-capable model routes with an attachment store receive durable screenshots; unsupported image routes receive the existing MCP image diagnostic. Provider READMEs own installation, permission, and platform limitations.

## Environment desktop

[`computer-use-env`](../../packages/experimental/computer-use-env/README.md) gives an Agent bound to an isolated environment a virtual desktop inside that environment instead of the Host's screen. The first `cua` call starts Xvfb with XFCE (or a headless Wayland compositor) and a VNC server on the environment loopback; the desktop stops after a configured idle time and starts again on the next call. Screenshots, AT-SPI accessibility trees, and `xdotool` or `ydotool` input run through the remote helper, and screenshots use the same image resizing and offload rules as the macOS provider. It registers as the one `ctx.computerUse` provider and reuses the shared `cua` request schema and object API. Agents without an environment binding, or bound to the Host's own world, are refused.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcomputeruse--computeruseregistry"></a>

### `ctx.computerUse` — `ComputerUseRegistry`

Owns one optional provider registration in the shared computer-use service.

```ts cordis-catalog
/**
 * Reserve the sole provider slot until the contribution is disposed.
 * A second registration fails even when it repeats the current name. Providers
 * must stop their tools and await owned work before releasing this registration.
 * @param name - provider-owned name used in registration diagnostics.
 * @returns the effect disposer for this exact registration.
 */
register(name: ComputerUseProviderName): () => Promise<void>
```

Source: [`packages/computer-use/computer-use/src/index.ts`](../../packages/computer-use/computer-use/src/index.ts)
<!-- END GENERATED cordis-surface -->
