---
kind: upgrade-guide
description: "Orsus 记忆验证流水线配置版本，并按原版本恢复已有的 Retain 计划。"
---

# Orsus 记忆配置版本

[English](guide.md) | 中文

## 变更

Orsus Memory V8 的算法标识为 `pipeline.v8`，配置模式版本为 `schema_version: memory-system.v3`。固定为更早算法标识的覆盖配置需要更新。

记忆配置和 `resolvePipelineConfig` 过去会忽略显式提供的 `schema_version` 和 `pipeline_version`。现在，这些值与运行中的引擎版本不同时会返回 `VALIDATION_FAILED`。

内置和自定义写入端口都使用 `retain_window.v15`，新工作保存为 `retain-plan.v7`。从自定义适配器中移除 `retain_writer_protocol`。按 [Retain 来源回执指南](../memory-retain-source-receipts/guide.zh.md)，将 V14 的 `claims` 与 `blocked` 更新为数值片段引用。`retain-plan.v1` 到 `retain-plan.v6` 的既有计划按原有行为恢复，并保留原操作键和回执。

从 `retain` 移除 `related_facts_top_k`、`single_obs_split_min_chars`、`single_obs_max_text_split_depth` 和 `session_hint_page_size`。worker 扫描使用 `worker_observation_page_size`。V8 移除独立的观察日志预算和生成式召回核验。从 `recall` 移除 `observation_log_context_tokens`、`observation_log_max_segments`、`max_recall_rounds`、`evidence_gap_state_enabled`、`verifier_max_candidates`、`verifier_max_item_tokens`、`verifier_max_gaps`、`verifier_max_focus_entities`、`verifier_max_time_ranges`、`verifier_max_adjacent_ids`、`max_follow_up_queries`、`follow_up_query_max_tokens` 和 `max_consecutive_reflects`。移除 `runtime.recall_max_output_tokens`。已移除提示导出 `buildRecallVerifierPrompt` 和 `PROMPT_VERSIONS.recall_verifier`。仍可针对已签发的上下文包显式验证答案。

就绪响应还移除了固定的旧 `profile` 字段和对应的导出类型 `AlgorithmProfileId`。

## 迁移

1. 从 `cordis.yml` 的 `config.pipeline` 和程序化覆盖参数中省略 `schema_version` 与 `pipeline_version`。如集成必须固定版本，请使用 `schema_version: memory-system.v3` 和 `pipeline_version: pipeline.v8`。解析过的版本值仅传给版本相同的引擎。
2. 使用 `recall.max_context_tokens` 控制呈现后的记忆内容，使用 `recall.max_retrieval_model_tokens` 控制检索模型开销。两者的默认值均为 48,000 token。搜索请求可分别通过 `budget.memory_tokens` 和 `budget.retrieval_model_tokens` 覆盖。将 `recall.adjacent_memcell_radius` 改为 `recall.source_neighbor_radius`。设为 `0` 可关闭相邻来源扩展。启动 profile 并确认记忆服务报告就绪。
3. 从 `GET /v1/health/ready` 返回的 `pipeline_version` 确认当前算法版本为 `pipeline.v8`。此版本的验证应使用新的运行 ID。公开就绪响应包含组件可用性和耗时。存储与模型提供方的诊断详情可在宿主诊断界面查看。
4. 保留已有的 Retain 检查点和回执，由升级后的引擎按已保存的计划版本恢复。自定义存储适配器必须遵守 `new_fact_id` 与 `on_equivalent_exists: "create_distinct"`，并返回该预留标识对应的已提交事实。恢复已准备的批次时，确认已提交操作复用原回执。
5. 自定义存储适配器必须处理普通单值受支持断言的 `commitRetainFallback(input, "assertion")` 调用。持有写入锁时检查已占用的槽位，并返回已提交或已延期的回执。在断言模式下，已核实且仍有效的同作用域观察记录若内容为空或非文本，可用零长度引用。省略第二个参数时，更替操作必须提供有效的引文区间。
6. 启用场景时，自定义模型端口应返回 `reflect_scene_memberships.v3` 的场景分组。每组列出新的 MemCell 成员及其来源线索标识，并为后续导航选取线索标识。同一单元分配的原始区间互不重叠时，可以加入多个分组。
