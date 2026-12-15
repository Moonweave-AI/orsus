---
kind: upgrade-guide
description: "InMemoryStorageAdapter 现在使用 SQLite 索引、存储校验和唯一的模型运行标识。"
---

# Orsus Memory 内存存储

[English](guide.md) | 中文

## 变更

`new InMemoryStorageAdapter()` 现在打开隔离的进程内 SQLite 数据库。直接调用 SDK 时会收到内置存储返回的错误。词法检索使用 SQLite FTS5 排序。稠密检索只对有限的候选项排序，返回的结果可能更少。模型运行在同一租户内按运行标识保持唯一，重复记录同一次运行会覆盖其审计记录。

## 迁移

1. 继续使用原有构造函数，并在使用结束时调用 `close()`。用文件型 SQLite 测试重新打开数据库或备份。
2. 更新 SDK 错误处理逻辑以匹配内置存储的错误码，并检查依赖具体分数或同分顺序的测试。写入测试数据时使用租户范围内有效的来源和图记录。
3. 为每次独立的模型调用分配新运行标识。确认 `listModelRuns(tenantId, limit)` 只返回该租户最近的指定数量记录，按插入顺序排列。
