---
kind: upgrade-guide
description: "Orsus 记忆移除未使用的事实提案响应字段及其旧流水线类型。"
---

# Orsus 记忆事实提案回执

[English](guide.md) | 中文

## 变更

`POST /v1/facts:propose`、`POST /v1/memories:correct` 及对应的 TypeScript 方法返回 `committed_facts`、`deferred_actions`、`noop_count` 和 `protocol: 'inductive'`。旧的 `episode_id`、`prediction`、`rejected_actions` 和 `model_run_ids` 字段始终为空。流水线包还移除未使用的旧类型、`sliceByCodePoints` 辅助函数和适配器上的独立工作状态写入方法。

## 迁移

1. 成功时读取已提交的事实与暂缓的操作。批次无效时处理 HTTP 错误或带类型的 TypeScript 错误。例如，`SOURCE_REVOKED` 表示被引用的观察记录不可用。
2. 移除对 `AcceptGatesResult`、`ConsolidationProtocol`、`PredictionRecord` 和 `FsrsGateCheckResult` 的导入。用 `ConsolidationResult` 表示成功回执，使用 `memory-math` 包执行 FSRS 计算。移除对未使用的 `IngestReceipt.write_policy_salience` 字段的读取。
3. 直接维护 SQLite 时，使用 `EmbeddedMemoryStorage.saveWorkingState()`。自行切分文本时，用 `codePointLength` 验证 Unicode 码位偏移，再对 `Array.from(text)` 得到的码位数组切片。对集成代码执行类型检查，再分别提交一条有效和一条无效的事实提案，确认两条路径。
