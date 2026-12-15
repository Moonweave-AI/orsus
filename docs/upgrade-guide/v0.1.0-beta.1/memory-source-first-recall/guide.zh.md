---
kind: upgrade-guide
description: "Orsus Memory 搜索默认返回逐字来源证据，调用方需区分已排序的候选项和实际呈现给读取方的证据。"
---

# 优先检索来源证据

[English](guide.md) | 中文

## 变更

`POST /v1/memory:search` 默认使用 `evidence_mode: "source"`。来源模式对原始段落排序，包括已经接收、尚未生成事实的观察记录中符合条件的文本。直接查询派生事实版本时，使用 `evidence_mode: "fact"`。原始观察记录与段落候选包含 `epistemic_kind: "source_record"` 和 `epistemic_status: "unassessed"`。这些标记表示实际保存的原文。原文中陈述的真伪须另行评估。

即使没有设置单独的 `episodeExtraction`，原生提供方捕捉的 Resident 工作也会为标准 V8 派生流程提供已授权的来源片段。

搜索对候选项排序。上下文包的 `reader_presented_ids` 列出实际呈现的证据，并移除原有的 `retrieved_ids` 别名。HTTP 回执保留标识、时间、作用域世代及已呈现标识。`presented_source_spans` 记录实际呈现的来源观察记录、准确区间和摘要。HTTP 的 `source_observation_ids` 来自这些已呈现片段。提交反馈时使用 `reader_presented_ids`。`supporting_navigation_ids` 记录检索来源。

V8 搜索只返回一个 `candidates` 列表。`execution.stop_reason` 和 `execution.remaining_budget` 记录实际资源结果。`plan.required_evidence` 保留调用方要求的证据。搜索已移除重复的 `evidence_state` 和语义充分性判定。

## 迁移

1. 提供 `valid_time` 或 `budget` 时传入 JSON 对象。使用支持的时间关系和有限的数字限制。请将 `valid_time.anchor_fact_id` 替换为相应的显式时间字段 `at_utc`、`from_utc` 或 `to_utc`。遇到 `VALIDATION_FAILED` 时修正对应字段。
2. 移除 `intent`、`task_family`、`preconditions`、`environment_id`、`rewrites`、`bypass_fsrs_activation` 和预算中的 `max_rounds` 与 `stall_limit`。将 `retrieval_mode` 设为 `hybrid`、`bm25_only` 或 `dense_only`。兼容的 `channels` 别名为 `bm25`、`dense` 和 `graph_ppr`。
3. 消费方需要事实版本时，在搜索请求中传入 `evidence_mode: "fact"`。普通读取上下文沿用来源模式，并配置原生求解模型路由。召回先检查该路由，再检索证据，检索过程不发起生成请求。
4. 向 `POST /v1/context:build` 发送搜索返回的 `query_id`、命名空间和读取预算。展示、引用与反馈使用返回的呈现文本和 `reader_presented_ids`。权限、来源及预算检查都可能使结果列表缩短。
5. 观察记录刚被接收且 Retain 批次尚未处理完成时，在限定作用域内查询其中的文本。来源模式可以返回对应的逐字存储片段，事实模式要求存在符合条件的派生事实。
6. 将对 `renderCleanContextSection` 和 `renderObservationLog` 的直接调用改为 `MemoryPipeline.buildContext()`。使用已签发包的渲染文本和回执，以应用请求的作用域、时间和预算。
7. 从 MCP `trace_memory` 的 `structuredContent` 读取元数据。提供方已渲染上下文包时，文本部分包含该上下文包。旧提供方仍可返回 JSON 文本。
8. 从自定义 `MemoryModelPort` 实现中移除 `nli`，并删除通过该接口发起的调用。需要显式执行自然语言推断时，使用已配置的网关调用 `ModelGateway.nliTriage(request)`。
9. 通过关联的事实或情节查看较早由桥接层生成的观察记录。来源不明确的旧桥接记录保留已存标识及关联，并从原文段落排名中排除。
