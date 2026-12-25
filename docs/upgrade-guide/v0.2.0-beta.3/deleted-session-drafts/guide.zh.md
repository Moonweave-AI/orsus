---
kind: upgrade-guide
description: "删除 Session 与归档分开记录，其未发送内容会被丢弃。"
---

# 删除 Session 时丢弃其草稿

[English](guide.md) | 中文

## 变更

此前删除 Session 只是归档，未发送的输入内容和未保存的文件编辑仍留在浏览器中。现在 Workspace 状态以 `deletedSessionIds` 记录删除，只要存在已删除的 Session，Workspace 订阅流就带有该字段，每个窗口都会丢弃这些草稿，之后才打开的窗口也一样。归档保留草稿。取消归档会移除记录，已丢弃的草稿不会恢复。

本版本之前删除的 Session 没有记录，其草稿保留。

## 迁移

1. 无需任何操作。
2. 读取 Workspace 订阅流的客户端可将缺省的 `deletedSessionIds` 视为空。
