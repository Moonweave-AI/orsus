---
kind: upgrade-guide
description: "收件箱决定现在要求当前角色或页面权限，并返回新的 role-required 拒绝代码。"
---

# 收件箱决定要求当前权限

[English](guide.md) | 中文

## 变更

此前任何活跃接收人都能批准或拒绝事项。现在审批、草稿、提议和编制申请要求作出决定时拥有空间所有者角色，AI 成员的请求还要求其人设页面位于该空间。自动化审批要求当前授权人对规则范围页面拥有写权限。这同样适用于常驻代理章程升级链或 `fallbackApprovers` 中指定的非所有者人员：他们仍会收到事项，但无法作出决定。`inbox.decide` 返回 `failed[].code: 'role-required'`。参见[收件箱](../../../../packages/experimental/client-ui-home-inbox/README.zh.md#use-this-package)。

## 迁移

1. 在每个常驻代理章程的 `escalation` 以及 `fallbackApprovers` 中指定空间所有者。
2. 在 `inbox.decide` 的自定义客户端中处理 `role-required`。
3. 确认所有者可以批准待处理的工具调用，而被降级成员会被拒绝。
