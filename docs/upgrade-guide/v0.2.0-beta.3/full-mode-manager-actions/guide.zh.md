---
kind: upgrade-guide
description: "在 Full Session 中，代理处理 Space owner 或 admin 本人的提示时，执行仅限管理者的操作不再等待批准。"
---

# Full 模式下管理者的 Session 直接执行仅限管理者的操作

[English](guide.md) | 中文

## 变更

- 在处于 Full 访问模式的 Session 中，若本轮提示由本 Space 的 owner 或 admin 在本机输入，代理立即执行仅限管理者的操作，活动记录此人与原因。
- 其他情况下代理仍需等待，由其他成员、房间、定时任务或上级代理发起的工作也不例外。污点规则或计算机操作强制提出的问题照常询问。

## 迁移

1. 如需保留等待，请使用 Full 以外的访问模式。
