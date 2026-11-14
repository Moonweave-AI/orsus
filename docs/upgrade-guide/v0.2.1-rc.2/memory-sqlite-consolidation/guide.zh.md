---
kind: upgrade-guide
description: "memory-sqlite 将数据库升级到 schema 3，并将未使用事实的衰减默认值由 30 天改为 60 天。"
---

# memory-sqlite schema 3 与 60 天衰减

[English](guide.md) | 中文

## 变更

`memory-sqlite` 打开 schema 2 的现有记忆数据库时会将其迁移到 schema 3，为 `facts` 增加可空的 `entity` 与 `predicate` 列。写入 schema 3 后无法降级：旧版本会拒绝存储版本更大的文件。

`decayAfterDays` 的默认值由 30 改为 60。未设置该项的部署会让未使用的事实多保留 30 天的完整召回权重。夜间整合还会使共享 `entity` 与 `predicate` 的冲突事实失效，居民记录可携带可选的 `selfSummary`。

## 迁移

1. 启动新版本前备份记忆数据库文件。
2. 启动新版本一次；迁移在打开时执行，无需手动步骤。
3. 若要保持原有衰减时机，在 `cordis.yml` 的 `memory-sqlite` 插件 `config` 中设置 `decayAfterDays: 30`。
4. 运行一次整合并确认 `decayed` 计数符合预期。参见[包 README](../../../../packages/experimental/memory-sqlite/README.zh.md)。
