---
kind: upgrade-guide
description: "任务分配通知改为发给新负责人，收件箱把已读通知显示为已处理且不再截掉待决定事项，首页当日响应的到期字段发生变化。"
---

# 收件箱分配通知与到期任务

[English](guide.md) | 中文

## 变更

- 为人类负责人创建、交接或改派任务时，会保存一条发给该负责人的分配通知。此前创建任务只保存未指定收件人的 Space 通知，交接不保存通知。改派会归档前任负责人未处理的分配通知。写入指明操作者时，自己分配给自己不会通知。
- 收件箱列出发给当前成员的通知。已读或已归档的通知显示在“已处理”下；未读通知（包括旧通知）为未处理。
- 自动化运行失败会产生收件箱提醒。提醒未处理时，在 `automations` 配置的同一个 `failureAlertWindowMinutes` 时间窗内（默认 1440），规则修订版本和原因相同的后续失败不会新增提醒。
- `home.inboxScanLimit` 不再截掉未处理事项。它限制待决定事项之外的收件箱行（待决定事项全部返回），以及首页查找最新简报的范围。
- `home.getToday` 的 Remote 客户端收到 `due: { candidates, windowHours, limit }`，不再收到 `dueTasks` 和 `dueWeek`，需按自身时区应用时间窗。`inbox.list` 另返回 `viewer`，`inbox.decide` 接受该字段；当前登录成员不同时以 `inbox/identity-changed` 拒绝。

## 迁移

1. 如果有客户端读取 `home.getToday`，请根据 `due.candidates` 计算逾期、列出和本周到期的任务。规则见 `packages/experimental/client-ui-home-inbox/src/home/model.ts` 中的 `dueWork`：UTC 零点值表示查看者时区中的日期。
2. 如需调整同一条失败规则的提醒频率，请在 `automations` 插件配置中设置 `failureAlertWindowMinutes`。
3. 如果曾调低 `home.inboxScanLimit` 来限制未处理队列，请不再依赖该行为。已保存的数据无需转换。

验证方法：把任务分配给另一位成员，并以该成员登录：收件箱的“全部未处理”中列出该分配。
