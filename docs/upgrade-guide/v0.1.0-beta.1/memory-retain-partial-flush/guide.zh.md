---
kind: upgrade-guide
description: "Orsus Memory 将普通观察记录的派生交给持久任务，并分别报告派生失败与原文接收。"
---

# Orsus Memory 的 Retain 部分结果

[English](guide.md) | 中文

## 变更

`POST /v1/sessions:flush` 返回已经完成的前段。模型工作使某个区间仍待处理时，结果还包含 `derivation_failure`。缺少模型路由时仍返回 HTTP 503 及该回执。其他模型失败和已完成的部分结果返回 HTTP 200。检查 `retain_projection.status`，其值为 `complete`、`partial` 或 `unknown`。原因区分派生失败、未解决更替、未解决来源、不受支持来源、仅保留来源及缺少来源核对记录。Cordis 通过 `retainProjection` 提供相应状态。

普通观察记录写入原先在累计窗口达到目标时同步运行 Retain。现在同一事务提交原文、词法索引和派生任务。新记录返回 HTTP 202，原样重试返回 200。显式同步指令仍会尝试运行 Retain，并报告 `fast_path_status` 及可用的 `derivation_failure`。批量写入分别统计已接收原文和派生未完成的条目。

## 迁移

1. 将写入成功状态视为原始内容已持久化的确认。对于同步指令，先检查 `fast_path_status`，再报告派生记忆处理完成。
2. 从流水线覆盖配置中删除 `retain.session_hint_page_size`。使用 `retain.worker_observation_page_size` 配置后台服务为每个新窗口读取的最大观察记录数。
3. 为使用自定义租户或作用域授权的独立宿主配置 `retainWorkerPrincipals`。新回执中的 `derivation_scheduling: "worker_unavailable"` 表示原文已可检索，该作用域仍需要后台授权或获准的手动批处理。通过 `GET /v1/jobs/{id}` 查询回执中的任务 ID，查看持久进度。
4. 读取批处理响应的 `retain_projection.reason` 和 `derivation_failure`。将当次未解决窗口与累计计数和[来源回执](../memory-retain-source-receipts/guide.zh.md)分开处理。验证缺少模型路由时，已接收的原文仍可搜索，批处理明确报告未完成。
