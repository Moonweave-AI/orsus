---
kind: upgrade-guide
description: "挂载 ctx.memoryEngine 时，记忆工具通过完整 Orsus Memory 引擎执行召回、写入与经批准的闭包遗忘，并扩展了工具 schema 与持久化结果元数据。"
---

# 接入 Orsus Memory 引擎的记忆工具

[English](guide.md) | 中文

## 变更

挂载 `ctx.memoryEngine`（`OrsusMemoryEngineService`）时，`@moonweaveai/orsus-experimental-tool-memory` 将 `memory_recall`、`memory_remember` 与 `memory_request_forget` 路由至完整的 Orsus Memory 引擎，同时保持原有的可信等级、污点与人工确认规则不变。

`memory_recall` 的 `asOf` 参数现同时接受 ISO 8601 时间戳字符串或双时态 `{ validAt?, recordedAt? }` 对象，并新增 `withGaps: boolean` 参数。在 `ctx.memoryEngine` 上，带 `asOf` 的调用经由 `queryFactsAsOf` 执行，常规组合召回或 `withGaps` 调用经由 `searchWithEvidenceGaps` 执行，返回组合上下文、来源凭据与 `unresolvedGaps`。持久化的 `tool/result.meta` 现包含 `recalledFactIds`、`recalledFacts`、`sourceReceiptCount`、`unresolvedGapCount` 及可选的 `asOf` 与 `unresolvedGaps`。

`memory_remember` 在 `ctx.memoryEngine.retainFact` 可用时通过引擎写入，并在返回 `id`、`source` 与 `trust`（未经人工确认仍不高于 `internal`）的同时返回结构化的 `retainReceipt`。持久化的 `tool/result.meta` 现亦携带 `factId`、`statement` 及可选的 `observationId` 与 `retainReceipt`。

在挂载 `ctx.memoryEngine` 时，`memory_request_forget` 通过 `freshApproval: true` 接入 `ctx.approval`（包含针对 resident 的人工收件箱路由）。人工批准后，工具执行 `ctx.memoryEngine.forgetWithClosure`，并在工具结果与 `tool/result.meta` 中返回 `status: "forgotten"` 与结构化的 `deletionReceipt`。审批被拒、取消或无可用审批者时，工具按默认拒绝策略以 `MEMORY_TOOL_FORGET_DENIED` 或 `MEMORY_TOOL_APPROVAL_UNAVAILABLE` 失败且不删除记忆；未挂载 `ctx.approval` 的 resident 仍保持待处理遗忘请求行为。

## 迁移

1. 若调用方或测试对 `memory_recall` 进行严格 schema 校验，请允许 `asOf` 为字符串或 `{ validAt?, recordedAt? }`、接受可选的 `withGaps`，以及新的 `asOf` 与 `unresolvedGaps` 输出字段。
2. 若调用方检查 `memory_remember` 输出或 `tool/result.meta`，请允许可选的 `retainReceipt`、`factId`、`observationId` 与 `statement` 字段。
3. 更新 `memory_request_forget` 消费方与审批处理程序以接受 `status: "forgotten"` 和 `deletionReceipt`，并在启用 `ctx.memoryEngine` 时处理 `MEMORY_TOOL_FORGET_DENIED` 与 `MEMORY_TOOL_APPROVAL_UNAVAILABLE`。使用 `ctx.memoryEngine` 的普通 Work Session 若需允许闭包遗忘，请挂载审批服务（`ctx.approval`）。
4. 仅挂载 `ctx.memory` 而未挂载 `ctx.memoryEngine` 的配置可无需修改继续使用 `memory_recall` 与 `memory_remember`。
