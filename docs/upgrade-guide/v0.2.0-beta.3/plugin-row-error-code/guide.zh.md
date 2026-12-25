---
kind: upgrade-guide
description: "工作区 `plugin` 实体现在在 `error` 中放拒绝代码，插件管理器的说明文字放在新增的 `errorDetail` 字段。"
---

# 插件行以代码加说明的形式报告加载失败

[English](guide.md) | 中文

## 变更

此前，加载失败的 `plugin` 工作区实体 bundle 行会把 `error` 设为插件管理器的诊断文字，没有文字时才设为拒绝代码。现在 `error` 一律是拒绝代码，例如 `not-bundle` 或 `operation-error`，诊断文字放在可选字段 `errorDetail` 中。受影响的是读取 `plugin` 行的一方，包括查询这些行的智能体和自定义客户端。

只有 Space 的所有者或管理员在读取时收到 `errorDetail`，其中的凭据已隐藏，主目录写作 `~`。成员、访客、智能体以及所有补丁只携带 `error`，因此需要这段文字的一方应以管理者身份读取该行。MCP 连接器列表同样隐藏 `lastError` 中的凭据。

## 迁移

1. 若原先把 `error` 当作消息直接显示，请改为翻译代码，并把 `errorDetail` 作为补充文字显示。
2. 若原先在 `error` 中匹配诊断文字，请改为匹配 `errorDetail`。
