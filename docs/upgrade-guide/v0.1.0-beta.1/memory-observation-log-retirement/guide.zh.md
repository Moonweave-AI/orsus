---
kind: upgrade-guide
description: "Orsus Memory 移除生成式观察日志与时间线折叠，同时保留历史记录和来源原文片段。"
---

# 生成式观察日志与时间线

[English](guide.md) | 中文

## 变更

V8 Retain 使用来源原文片段，并停止运行并行观察器。Reflect 刷新作用域画像、实体、环境模型和主题场景。标准 Reflect 停止折叠观察日志，也停止创建新的时间线模型。

已存储的时间线模型仍可在授权范围内浏览。较早已准备的 Retain 计划会继续已记录的工作，并可重放此前准备的观察日志写入。撤销来源仍会移除受影响的内容。

## 迁移

1. 从 Cordis 配置及覆盖文件的 `config.pipeline.retain` 移除 `observation_log_enabled`、`observer_prior_log_max_tokens`、`observer_prior_log_max_segments`、`observer_coreference_turns` 和 `observer_tool_result_max_tokens`。
2. 从 `config.pipeline.reflect` 移除 `timeline_max_tokens`、`timeline_fold_max_input_tokens`、`observation_log_max_tokens` 和 `timeline_fold_max_attempts`。从 `config.pipeline.runtime` 移除 `observe_max_output_tokens`。
3. 移除对 `buildObserveWindowPrompt` 和 `buildReflectTimelineFoldPrompt` 的自定义调用。相应的 `observe_window` 和 `reflect_timeline_fold` 提示模式已停用。使用[优先检索来源证据](../memory-source-first-recall/guide.zh.md)构建读取上下文。
4. 保留现有观察记录、模型、已准备的计划、回执和墓碑。通过已授权的历史和模型视图查看较早记录。
