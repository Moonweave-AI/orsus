---
kind: upgrade-guide
description: "挂载 ctx.memoryEngine 时，记忆工具通过完整 Orsus Memory 引擎执行召回、写入与经批准的闭包遗忘，并扩展了工具 schema 与持久化结果元数据。"
---

# 接入 Orsus Memory 引擎的记忆工具

[English](guide.md) | 中文

## 变更

挂载 `ctx.memoryEngine`（`OrsusMemoryEngineService`）时，`@moonweaveai/orsus-experimental-tool-memory` 将 `memory_recall`、`memory_remember` 与 `memory_request_forget` 路由至完整的 Orsus Memory 引擎，同时保持原有的可信等级、污点与人工确认规则不变。

`memory_recall` 的 `asOf` 可以是 ISO 8601 时间戳或 `{ validAt?, recordedAt? }`。指定 `entities`、`kinds` 或 `minTrust` 时，由 `ctx.memory.compile` 在返回证据前应用约束。常规历史查询使用 `queryFactsAsOf`，同时指定 `withGaps` 时只调用一次 `searchWithEvidenceGaps`。即使没有分项评分，聊天卡片也能显示 `tool/result.meta` 中的 `recalledFacts`、`sourceEvidenceCount` 和 `unresolvedGaps`。

`memory_remember` 在 `ctx.memoryEngine.retainFact` 可用时通过引擎写入，并在返回 `id`、`source` 与 `trust`（未经人工确认仍不高于 `internal`）的同时返回结构化的 `retainReceipt`。持久化的 `tool/result.meta` 现亦携带 `factId`、`statement` 及可选的 `observationId` 与 `retainReceipt`。

挂载 `ctx.memoryEngine` 时，`memory_request_forget` 会发起新一轮审批，在删除前再次检查所有者与目标版本。删除成功时返回 `status: "forgotten"` 和 `deletionReceipt`，`requestId` 等于 `deletionReceipt.deletionReceiptId`。已挂载审批服务时不会重复留下待办。没有审批服务时，resident 仍可提交待处理请求。

## 迁移

1. 若调用方或测试对 `memory_recall` 进行严格 schema 校验，请允许 `asOf` 为字符串或 `{ validAt?, recordedAt? }`、接受可选的 `withGaps`，以及新的 `asOf` 与 `unresolvedGaps` 输出字段。
2. 若调用方检查 `memory_remember` 输出或 `tool/result.meta`，请允许可选的 `retainReceipt`、`factId`、`observationId` 与 `statement` 字段。
3. 更新 `memory_request_forget` 消费方与审批处理程序以接受 `status: "forgotten"` 和 `deletionReceipt`，并在启用 `ctx.memoryEngine` 时处理 `MEMORY_TOOL_FORGET_DENIED` 与 `MEMORY_TOOL_APPROVAL_UNAVAILABLE`。使用 `ctx.memoryEngine` 的普通 Work Session 若需允许闭包遗忘，请挂载审批服务（`ctx.approval`）。
4. 仅挂载 `ctx.memory` 而未挂载 `ctx.memoryEngine` 的配置可无需修改继续使用 `memory_recall` 与 `memory_remember`。
5. 将调用 Session 绑定至所属 Space。写入与晋升目标必须与主机为所选层级绑定的作用域一致。省略 `scopeId` 即可自动使用对应的 ID。
6. 在服务器配置 MCP 身份与授权范围。每次调用都可以进一步缩小层级范围。服务器会检查每次调用的客户端权限，暂停与归档操作也受约束。挂载 `storageDomain` 后可以持久化权限更新。调用 `add_memory` 时传入 `internal` 或 `untrusted`，需要验证时另行申请人工确认。
