---
kind: upgrade-guide
description: "ctx.memory 的按时点召回与 compile 会隐藏在时点之后记录的事实与 episode，memory-sqlite 迁移到 schema 4，旧 episode 读作 untrusted。"
---

# 记忆知识截止时刻与 schema 4

[English](guide.md) | 中文

## 变更

`recall` 与 `compile` 增加可选的知识截止参数 `recordedBy`，默认等于 `asOf`。在截止之后记录的事实或 episode 即使 `validFrom` 更早也会被隐藏，在截止之后记录的失效会被忽略。此前 `asOf` 只选取有效时间，因此过去的 `asOf` 会返回后来才得知的事实。`memory_recall` 工具沿用新的默认值。

`memory-sqlite` 打开文件时迁移到 schema 4，且无法降级。迁移把所有已有 episode 标为 `untrusted`，因为更早的摘要包含工具结果；召回其中之一会把本轮标记为不可信并降低 `trustFloor`。可信等级低于目标的 `supersedes` 写入现在以 `MEMORY_FORBIDDEN` 失败。已有终点的事实在被回溯写入矛盾时保留该终点。事实在每个 `decayIntervalHours`（默认 20）内至多衰减一次，此前每次整合都会衰减。`consolidationMode: external` 在加载时记录警告。

## 迁移

1. 备份记忆数据库文件，然后启动新版本一次；迁移在打开时执行。
2. 若需要按有效时间读取，在传入过去 `asOf` 的 `recall` 或 `compile` 调用中同时传入当前时刻作为 `recordedBy`。
3. 把可信等级较低的 `supersedes` 写入改为单独写入加显式失效。
4. 设置 `consolidationMode: external` 时，由调度方运行 `maintain`。
5. 用一次 `compile` 调用确认升级前的 episode 显示 `untrustedMarker: true`。参见[包 README](../../../../packages/experimental/memory-sqlite/README.zh.md)。
