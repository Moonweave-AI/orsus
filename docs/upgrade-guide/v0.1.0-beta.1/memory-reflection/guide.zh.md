---
kind: upgrade-guide
description: "Orsus 记忆从反思配置中移除旧的事实数量阈值和相似度阈值。"
---

# Orsus 记忆反思设置

[English](guide.md) | 中文

## 变更

流水线的反思配置移除 `min_new_facts`、`entity_min_facts`、`memscene_similarity_threshold` 和 `memscene_min_memcells`。反思功能根据来源变动刷新已有视图。新增主题场景按会话分组。之前存储的主题场景和原始片段仍可读取。新的实体模型和环境模型键使用完整标识的哈希值。生成环境视图需要来源观察记录包含显式的 `environment_id` 元数据。如果合成期间目标模型或证据的版本发生变化，反思会推迟写入。

## 迁移

1. 从配置档案或覆盖配置中流水线的 `reflect` 配置里移除上述四个键。
2. 如需停用新会话场景的生成，将 `reflect.session_scenes_enabled` 设为 `false`。
3. 通过 `listMentalModels` 刷新已保存的实体或环境模型键。需要环境视图时，在来源观察记录上提供 `environment_id`。
4. 自定义存储适配器需要实现 `upsertMentalModelIfCurrent` 才能发布反思模型。该方法在写入事务中比较目标模型和证据的版本。
5. 写入并完成一个测试会话，再运行反思，确认生成的主题场景引用该会话的原始片段。
