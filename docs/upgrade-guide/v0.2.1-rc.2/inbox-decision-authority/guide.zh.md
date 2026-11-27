---
kind: upgrade-guide
description: "收件箱决定现在要求当前角色或页面权限，并返回新的 role-required 拒绝代码。"
---

# 收件箱决定要求当前权限

[English](guide.md) | 中文

## 变更

此前任何活跃接收人都能批准或拒绝事项。现在审批、草稿、提议和编制申请要求作出决定时拥有空间所有者角色，AI 成员的请求还要求其人设页面位于该空间。批准自动化请求要求当前授权人对规则范围页面拥有写权限；授权人或该页面所在空间的所有者可以拒绝。决定所属空间的现任所有者现在会被加入未决条目，包括启动时已存储的条目。这同样适用于常驻代理章程升级链或 `fallbackApprovers` 中指定的非所有者人员：他们仍会收到事项，但无法作出决定。`inbox.decide` 返回 `failed[].code: 'role-required'`。参见[收件箱](../../../../packages/experimental/client-ui-home-inbox/README.zh.md#use-this-package)。

## 迁移

1. 在自定义收件箱消费方中处理新增的收件人和 `rerouted` 变更。自定义 `HumanInboxService` 提供方需实现 `registerRecipientRouter` 和 `post` 的 `admit` 参数；自定义自动化空间端口需实现 `owners`。
2. 在 `inbox.decide` 的自定义客户端中处理 `role-required`。
3. 确认所有者可以批准待处理的工具调用，而被降级成员会被拒绝。
