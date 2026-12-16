---
kind: upgrade-guide
description: "记忆页精简为五个面向任务的视图，同时将存储后端、PostgreSQL 与本地模型包配置迁入“设置 -> 记忆”。"
---

# 记忆页精简与“设置 -> 记忆”迁移

[English](guide.md) | 中文

## 变更

记忆页（`@moonweaveai/orsus-experimental-client-ui-knowledge`）现按五个聚焦视图组织记忆管理（`Facts`、`Entities`、`Procedures`、`History` 与 `Health`），并与 `pipeline.v9` 记忆引擎直接对齐。学习得到的计算机使用流程集中在 `Procedures` 中展示环境指纹与审批操作，`History` 支持按时间点（`asOf`）回溯查询，`Health` 提供健康诊断、备份创建与墓碑安全恢复。

存储后端切换（内置 SQLite 与可选 PostgreSQL）、连接测试以及本地模型包下载（`Off` / `Eco` / `Balanced`）现统一迁入 **设置 -> 记忆**，不再混杂在主记忆浏览页签中。对话里的 `Remembered` 与 `Recalled` 芯片可直接跳转到记忆页对应的事实详情面板。

依赖旧记忆页内嵌存储设置页签的自定义文档书签、自动化 UI 选择器，或指向旧记忆设置路由的本地覆盖配置会受到影响。

## 迁移

1. 前往 **设置 -> 记忆** 配置内置 SQLite 或 PostgreSQL（切换前先执行 **测试连接**），并管理本地向量与重排模型包。
2. 在记忆页的五个视图（`Facts`、`Entities`、`Procedures`、`History`、`Health`）中完成日常浏览、事实更正、带闭包回执的遗忘删除、流程审批以及备份健康检查。
3. 若自定义 UI 自动化脚本或文档链接仍指向旧记忆页内的存储设置页签，请更新为跳转到 **设置 -> 记忆**。
