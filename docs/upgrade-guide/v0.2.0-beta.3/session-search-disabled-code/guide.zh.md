---
kind: upgrade-guide
description: "部署未启用全文索引时，`session/search` 返回 `session/search-disabled`，不再返回 `gateway/internal`。"
---

# 会话搜索以专用代码说明缺少索引

[English](guide.md) | 中文

## 变更

随附的配置不保留消息全文索引（`session-query-sqlite` 上的 `openAt: never`）。此前，这种情况下 `session/search` 以 `gateway/internal` 失败，而该代码表示真正的故障。现在它以 `session/search-disabled` 失败。因其他原因失败的搜索仍返回 `gateway/internal`。受影响的是调用 `session/search` 的自定义客户端。

## 迁移

1. 若客户端在搜索失败时显示错误，请把 `session/search-disabled` 视为“没有内容匹配项”，并保留标题匹配项。
2. 若需搜索消息文字，请在后续补丁层中把 `session-query-sqlite` 的 `openAt` 设为 `first-search`。
