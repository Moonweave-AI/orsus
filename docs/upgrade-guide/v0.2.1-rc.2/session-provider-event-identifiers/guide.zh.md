---
kind: upgrade-guide
description: "新的提供方会话事件使用 Cantilune 标识符，较早的读取方可能拒绝读取。"
---

# 提供方会话事件标识符

[English](guide.md) | 中文

## 变更

会话日志上传器写入 `session-log-cantilune/delivery-accepted`，网页搜索写入 `web/cantilune-search-llm-request`。较早版本使用对应的 `session-log-deepseek/delivery-accepted` 与 `web/deepseek-search-llm-request` 标识符。当前读取方保留两种标识符、保持历史载荷，并将两种交付标记折叠到同一会话与格式代的上传水位。已存储的历史事件标识符不会改名。

新事件在读取时属于必需事件。不认识这些标识符的较早读取方会在修改世代文件前拒绝包含它们的日志。会话格式号保持不变；这并不承诺降级支持。参见[兼容性确认记录](../../../persistence-changes/2026-11-07-native-context-cost-and-provider-events.zh.md)。

## 迁移

1. 一起升级读取同一会话存储的所有进程。保留已有会话目录与世代文件；不要改名事件字符串或重新生成历史日志。
2. 更新自定义事件消费者，使其同时识别新旧标识符。仅当交付标记的会话 id 与格式代匹配上传来源时，才将两种标记视为同一水位。
3. 使用升级后的读取方打开已有会话并恢复正常使用。确认已记录的消息仍可查看。如果升级后使用较早可执行文件时报告不支持的必需事件，请改用升级后的可执行文件继续；不要删除记录来强迫较早读取方打开日志。
