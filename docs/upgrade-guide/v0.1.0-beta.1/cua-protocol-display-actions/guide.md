---
kind: upgrade-guide
description: "CUA protocol adds fullDisplay capability, committing intent, non-acting annotate marks, persisted step metadata, and the cua/before-action waterfall."
---

# CUA protocol display actions, intent, annotate, and guard hook

English | [中文](guide.zh.md)

## Change

`CapabilitiesResult` returned by `cua` `getCapabilities` now requires a boolean `fullDisplay` field. When a provider sets `fullDisplay: true`, `screenshot`, `click`, `drag`, `scroll`, `typeText`, and `pressKey` accept display-scoped parameters without an `appHandle` (preserving `relative: true` 0–1000 coordinates). Providers with `fullDisplay: false` reject display-scoped calls with `NativeError('FULL_DISPLAY_UNSUPPORTED', ...)`.

`NativeScreenshotResult` and `ScreenshotResult` make `windowId` optional and add optional `displayId` and `scaleFactor` fields for display captures, while `NativeScreenshotResult.coordinateSpace` accepts `'window-points'` or `'display-points'`.

Input methods (`click`, `typeText`, `pressKey`, `setValue`, `paste`, `drag`, `performSecondaryAction`) accept an optional `intent` (`'send' | 'submit' | 'delete' | 'publish' | 'pay' | 'none'`) that the Host strips before native wire dispatch. The new `annotate` method accepts `{ marks: [{ x, y, w, h, label, n }] }`, emits `cua/activity` with `marks`, dispatches no OS input, and echoes `marks`.

`cua` now registers `output.presentationMeta` (`projectCuaPresentationMeta`), persisting `CuaResultMeta` (`method`, `marks`, `tier`, `intent`, `frameAttachmentId`) on `tool/result` and `tool/ptc-dispatch` events while `renderResult` strips `meta` from model-visible text.

Before every OS input dispatch, `cua` runs the `cua/before-action` Cordis waterfall (`CuaBeforeAction` → `CuaBeforeActionResult`), defaulting to `{ kind: 'allow' }`, throwing `NativeError` on `refuse`, and routing `ask` through `ctx.approval` (failing closed when unavailable or rejected).

## Migration

1. Update custom CUA providers and native helpers to return `fullDisplay: boolean` from `getCapabilities` and pass `fullDisplay` on `CuaBackend` when installing via `installCua`.
2. Narrow `windowId` before assuming a window screenshot in consumers of `NativeScreenshotResult`, `ScreenshotResult`, and `CuaScreenshot`, and handle display-scoped variants without `appHandle` or reject them with `FULL_DISPLAY_UNSUPPORTED`.
3. Update custom CUA executors to handle `annotate` without dispatching OS input, invoke `enforceCuaBeforeAction` before OS input dispatch, and attach `buildCuaResultMeta` with `projectCuaPresentationMeta` on the `cua` tool output.
4. Ensure every `cua/before-action` Cordis listener either returns a `CuaBeforeActionResult` or calls `next()` to delegate.
