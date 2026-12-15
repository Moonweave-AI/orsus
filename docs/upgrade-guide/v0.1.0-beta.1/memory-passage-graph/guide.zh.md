---
kind: upgrade-guide
description: "Orsus Memory 移除旧的 PageRank 设置，并使用关联来源的图路径召回指定时点的记忆。"
---

# Orsus Memory 段落图

[English](guide.md) | 中文

## 变更

召回从稠密检索匹配且在查询时点可见的事实出发，在各个已授权命名空间内通过精确的主题标识拓展关联。学习到的边连接重启实体与同一命名空间内获准来源段落中的有限近邻。这些边仅用作召回提示，不会生成别名或事实。指定显式有效时点的查询使用在所请求的记录时间截止点可见的事实。时间范围和仅指定记录时间的查询使用其余召回通道。V8 使用获准的稠密得分与来源链接构成重启权重，并在整个图上统一归一化。已移除 `ppr_passage_weight` 覆盖设置。

## 迁移

1. 在 `cordis.yml` 及其补丁中，从 memory-pipeline 条目的 `config.pipeline.recall` 移除 `ppr_mode`、`ppr_seed_count`、`ppr_synonymy_min_similarity`、`ppr_synonymy_batch_size` 和 `ppr_passage_weight`。将 `ppr_synonymy_max_neighbors` 设为 `0` 可关闭学习近邻。用 `ppr_synonymy_max_entities` 限制单次请求中的名称嵌入数。
2. 加载配置并查询一条关联另一段落的已保存事实。确认搜索结果通过图召回的段落带有 `channel_ranks.graph_ppr` 值。在单次搜索中传入 `graph_expansion: false` 可关闭图扩展。
