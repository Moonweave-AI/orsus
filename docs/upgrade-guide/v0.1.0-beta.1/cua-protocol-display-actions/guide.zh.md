---
kind: upgrade-guide
description: "CUA 协议新增 fullDisplay 能力、提交意图 intent、无输入 annotate 标记、持久化步骤元数据与 cua/before-action 瀑布流。"
---

# CUA 协议显示器操作、意图、标注与动作前拦截钩子

[English](guide.md) | 中文

## 变更

`cua` 的 `getCapabilities` 返回的 `CapabilitiesResult` 现在要求包含布尔字段 `fullDisplay`。当提供方将 `fullDisplay` 设为 `true` 时，`screenshot`、`click`、`drag`、`scroll`、`typeText` 和 `pressKey` 接受不含 `appHandle` 的显示器级参数（保留 `relative: true` 的 0～1000 坐标）。`fullDisplay` 为 `false` 的提供方会以 `NativeError('FULL_DISPLAY_UNSUPPORTED', ...)` 拒绝显示器级调用。

`NativeScreenshotResult` 和 `ScreenshotResult` 将 `windowId` 改为可选，并为显示器截图新增可选字段 `displayId` 和 `scaleFactor`；`NativeScreenshotResult.coordinateSpace` 同时接受 `'window-points'` 和 `'display-points'`。

输入方法（`click`、`typeText`、`pressKey`、`setValue`、`paste`、`drag`、`performSecondaryAction`）接受可选字段 `intent`（`'send' | 'submit' | 'delete' | 'publish' | 'pay' | 'none'`），由 Host 在原生协议分派前剥离。新增的 `annotate` 方法接受 `{ marks: [{ x, y, w, h, label, n }] }`，通过 `cua/activity` 广播 `marks`，不发送操作系统输入，并原样返回 `marks`。

`cua` 现在通过 `output.presentationMeta`（`projectCuaPresentationMeta`）在 `tool/result` 和 `tool/ptc-dispatch` 事件上持久化 `CuaResultMeta`（`method`、`marks`、`tier`、`intent`、`frameAttachmentId`），同时 `renderResult` 会从模型可见文本中移除 `meta`。

每次操作系统输入分派前，`cua` 执行 `cua/before-action` Cordis 瀑布流（`CuaBeforeAction` → `CuaBeforeActionResult`），默认返回 `{ kind: 'allow' }`，`refuse` 抛出 `NativeError`，`ask` 经由 `ctx.approval` 处理并在审批不可用或被拒时失败关闭。

## 迁移

1. 更新自定义 CUA 提供方与原生辅助程序，使其在 `getCapabilities` 中返回 `fullDisplay: boolean`，并在调用 `installCua` 时于 `CuaBackend` 中声明 `fullDisplay`。
2. 在消费 `NativeScreenshotResult`、`ScreenshotResult` 和 `CuaScreenshot` 时先收窄 `windowId` 再按窗口截图处理，并对不含 `appHandle` 的显示器级请求提供支持或以 `FULL_DISPLAY_UNSUPPORTED` 拒绝。
3. 更新自定义 CUA 执行器：处理 `annotate` 时不发送操作系统输入，在操作系统输入分派前调用 `enforceCuaBeforeAction`，并在 `cua` 工具输出上配合 `projectCuaPresentationMeta` 附加 `buildCuaResultMeta`。
4. 确保每个 `cua/before-action` Cordis 监听器都返回 `CuaBeforeActionResult` 或调用 `next()` 继续委派。
