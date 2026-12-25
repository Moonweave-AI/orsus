---
kind: upgrade-guide
description: "记忆页面的提问只检索选定范围；追溯请求接受 scopeId。"
---

# 记忆页面提问限定于选定范围

[English](guide.md) | 中文

## 变更

此前在记忆页面选定某个智能体或范围时，**提问**仍检索整个层级。现在只检索该范围。`knowledgePage` 追溯请求接受可选的 `scopeId`，须与 `all` 以外的 `layer` 同时给出；调用方无权读取的范围按未找到拒绝。

## 迁移

无需操作。需要限定检索的客户端传入 `scopeId`。
