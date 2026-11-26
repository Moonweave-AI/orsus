---
kind: upgrade-guide
description: "人发的私信现在无需提及即可到达对方智能体，聊天页每对成员一个会话。"
---

# 私信无需提及即可到达智能体

[English](guide.md) | 中文

## 变更

人在与智能体的私信中发的消息，现在无需提及即以该智能体为目标。挂载 duties 时，它走新的 duty 私信路由：不需要 `respond` 职责，并施加常驻智能体状态、员工准入、暂停、冻结、线程和速率检查；职责冷却、分流和试验分配不适用，静默时段会拒绝它且不重试。投递结果还可能以 `unavailable` 记为 `skipped`，静默时段的结果用 `until` 携带以纪元毫秒表示的结束时间。

`ctx.duties` 新增 `deliverDirectMessage` 和 `directMessagesPerDay` 设置（默认 200）。该路由的账本决定带 `route: 'direct-message'` 且没有 `dutyId`；只有设置 `directMessages: true` 时 `ledger()` 才返回它们，看门狗查询和首页放行计数会设置它。`duty_ledger` 存储升到版本 3，可打开版本 1 和 2 的存储；早期版本无法打开版本 3 的存储。

`ctx.spaceChat` 新增 `openDirect` 和 `directs`；`SpaceChatService` 的其他实现必须提供两者。通过 `chatPage/createChannel` 请求 `dm` 频道时，返回这对成员的当前会话，而不再新建。已有的重复会话会保留，最新消息所在的会话为当前会话。`chatPage` 新增 `openDirect` 和 `workContext`，频道列表新增 `contacts` 且每个会话带 `kind`，聊天插件新增 `workContextMessages` 和 `workContextMaxChars`。

## 迁移

如果某个智能体处理私信时依赖 `respond` 职责的冷却、分流或流程，现在它会直接收到每条消息。`DutyService` 的其他实现必须添加 `deliverDirectMessage`，读取 `ledger` 决定的代码必须接受缺少 `dutyId`。客户端允许列表需加入 `chatPage/openDirect` 和 `chatPage/workContext`。已存数据在新版本打开时完成转换。
