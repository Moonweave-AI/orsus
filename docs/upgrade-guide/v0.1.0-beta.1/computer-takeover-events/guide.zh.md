---
kind: upgrade-guide
description: "人类接管改为记录 `computer/takeover` 事件以替代 `environment/takeover`，并将输入租约泛化至宿主机、环境与标签页目标。"
---

# 计算机接管事件与泛化输入租约

[English](guide.md) | 中文

## 变更

新增接管写入现统一通过 `computer/takeover` 会话事件与 Cordis 事件发出，覆盖 `EnvironmentTakeover`、`takeoverSummaryProjection` 以及 TypeScript 和 Python SDK 的事件投影。V4 会话读取器仍在 `SessionEventMap`、`KNOWN_SESSION_EVENT_TYPES` 与 `takeoverSummaryProjection` 中保留 `'environment/takeover'`，确保既有 V4 会话日志继续可读并正常折叠。

每条 `computer/takeover` 载荷现在包含 `target`（`'host' | 'environment' | 'tab'`）、获取原因 `reason`（`'mouse' | 'keyboard' | 'manual' | 'signin'`）、`startedAt`、可选 `surface`（`'browser' | 'desktop'`）以及可选 `environmentId`（当 `target` 为 `'environment'` 时存在）。每条 `returned` 载荷还包含归还原因 `returnReason`（`'human' | 'timeout' | 'released'`）、`endedAt`、`durationMs` 以及可选 `summary`。此前的 `environment/takeover` 在 `returned.reason` 中存放归还原因，不包含 `target`、`startedAt` 和 `endedAt`。`@moonweaveai/orsus-experimental-client-ui-environment-view` 新增 `ComputerTakeoverData`、`ComputerTakeoverStartedData`、`ComputerTakeoverReturnedData` 与 `ComputerTakeoverReturnReason`，同时保留历史 V4 所需的 `EnvironmentTakeover*` 类型导出，并将 `takeoverSummaryProjection` 的 `stateVersion` 从 `2` 升级为 `3`。

`@moonweaveai/orsus-experimental-environment` 中的 `InputLeaseController` 和 `ctx.environments` 现已将独占输入租约泛化至 `{ kind: 'host', displayId? }`、`{ kind: 'environment', environmentId }` 和 `{ kind: 'tab', tabId }` 目标，并新增 `pin(pinned: boolean)`、`renew(autoReleaseAfterMs?)`、`release(returnReason?)`、`autoReleaseAfterMs`、`onRelease` 与 `waitForTargetInputAvailable`。原有的按 `EnvironmentId` 作用域辅助方法（`acquireInputLease`、`beginExclusiveInput`、`endExclusiveInput`、`isInputBlocked`、`activeInputCount`）仍保留可用。

任何订阅 `ctx.on('environment/takeover', ...)`、过滤实时会话或 SDK `session.event` 新接管通知，或消费接管载荷的调用方均受影响；既有含 `environment/takeover` 的 V4 会话日志无需迁移即可继续读取。

## 迁移

1. 将 Cordis 监听器、会话事件消费方和 SDK 过滤器中的 `'environment/takeover'` 更新为 `'computer/takeover'`，通过 `data.returnReason` 读取归还原因（`'human' | 'timeout' | 'released'`），通过 `data.reason` 读取接管触发原因（`'mouse' | 'keyboard' | 'manual' | 'signin'`）。
2. 将从 `@moonweaveai/orsus-experimental-client-ui-environment-view` 导入的 `EnvironmentTakeoverData`、`EnvironmentTakeoverStartedData`、`EnvironmentTakeoverReturnedData` 和 `EnvironmentTakeoverReturnReason` 替换为对应的 `ComputerTakeover*` 类型，并在 `target` 为 `'host'` 或 `'tab'` 时处理可选的 `environmentId` 与 `surface`。
3. 如需控制宿主机或浏览器标签页的独占输入，请调用 `ctx.environments` 或 `InputLeaseController` 上的 `beginTargetExclusiveInput`、`pinTargetExclusiveInput`、`renewTargetExclusiveInput`、`endTargetExclusiveInput` 与 `waitForTargetInputAvailable`（或调用返回的 `ComputerInputLease` 上的 `pin`、`renew` 与 `release`）。
4. 运行接管快照与双 SDK 测试以确认迁移完成：执行 `./node_modules/.bin/vitest run --config vitest.snapshot.config.ts -t environment-takeover-summary`、`./node_modules/.bin/vitest run packages/sdk/client/tests/takeover-projection.spec.ts` 以及 `(cd python/sdk && uv run --frozen --group test pytest tests/test_takeover_projection.py)`。
