---
kind: upgrade-guide
description: "在工作区中重命名和上传时，除非调用方要求，否则不再覆盖已有文件。"
---

# 重命名和上传会保留已有文件

[English](guide.md) | 中文

## 变更

- 目标已存在时，`workspaceFiles.renameEntry` 以 `workspace-file/already-exists` 拒绝。仅更改名称大小写仍然可行。
- 文件已存在时，`workspaceFiles.uploadBytes` 以同一代码拒绝。其载荷接受 `replace: true` 以覆盖该文件。
- 聊天旁的“文件”标签页会询问如何处理名称已被占用的文件：替换、以编号名称保留两者，或取消。

## 迁移

1. 有意覆盖已有文件的客户端在上传时发送 `replace: true`。其他客户端提示 `workspace-file/already-exists` 或改用其他名称。
2. 要重命名到已有路径的客户端先删除旧文件。
