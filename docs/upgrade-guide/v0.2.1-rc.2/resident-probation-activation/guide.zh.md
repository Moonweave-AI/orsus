---
kind: upgrade-guide
description: "编制试用通过并生效后，常驻成员的变更订阅会收到 activated 事件。"
---

# 常驻成员变更通知增加转正事件

[English](guide.md) | 中文

## 变更

试用通过会同时推进编制记录和常驻成员的运行状态。常驻成员注册表持久化 `active` 后发送 `activated` 变更。处理闭合联合类型 `ResidentChange` 的扩展会收到这一新分支。

## 迁移

1. 在通过 `ctx.residents.onChange` 注册的穷尽处理器中加入 `change.kind === 'activated'` 分支。使用 `change.resident` 刷新依赖运行状态的视图。
2. 如果扩展实现了 `ResidentService`，请按接口文档实现 `activateProbation(id, settledAt)` 的聘用周期和准入检查。
3. 结算一项通过的编制试用，确认订阅只收到一次 `activated`，其中成员为 `state: 'active'`。
