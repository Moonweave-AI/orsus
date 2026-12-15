---
kind: upgrade-guide
description: "Orsus 记忆流水线的自定义存储必须实现引擎所需的全部存储操作。"
---

# 为 Orsus 记忆流水线提供完整存储

[English](guide.md) | 中文

## 变更

`MemoryPipeline` 构造函数和 Cordis 的 `storageFactory` 现在都要求 `CompleteMemoryStoragePort`。启用相应功能后，引擎会调用该接口要求的段落、MemCell、轨迹、关系图和心智模型操作。内置 SQLite 和 PostgreSQL 适配器已实现此类型。直接调用存储的代码仍可使用范围更小的存储接口。

## 迁移

1. 若使用自定义适配器，请实现 `@moonweaveai/orsus-experimental-memory-pipeline` 导出的 `CompleteMemoryStoragePort`。按接口要求实现各项操作，包括原子提交 MemCell 和按条件写入心智模型。
2. 对集成执行类型检查，再摄取并刷新一个测试会话。确认召回能够返回已存储的证据。
