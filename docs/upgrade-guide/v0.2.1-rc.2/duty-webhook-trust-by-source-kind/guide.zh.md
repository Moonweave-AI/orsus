---
kind: upgrade-guide
description: "Duty webhook 源不再接受 `verified` 信任选项；准入按事件源类型分配信任。"
---

# Duty 准入按事件源类型分配信任

[English](guide.md) | 中文

## 变更

Duty webhook 源以前可以配置 `verified`，使其事件带有 `verified` 信任。该选项已移除。准入现在按事件源类型为每个触发事件分配信任，生产者的声明只能降低它：

- `webhook`、`feed`、`channel` 和 `page` 事件为 `untrusted`。
- `heartbeat`、`schedule` 和 `space-event` 事件为 `internal`。
- 只有带有已认证 `principal` 的、由所有者撰写的 `chat` 或 `owner` 项才可能是 `verified`；没有 `principal` 时为 `untrusted`。

因此常驻智能体收到的 webhook 内容是不受信任的输入，适用自治服务对不受信任输入的上限。向 `createDutyWebhookRule` 选项传入 `verified` 的 Host 和代码会受影响。

## 迁移

1. 从 Host 代码和配置的 webhook 规则选项中移除 `verified`。
2. 不要依赖 webhook 事件以 `verified` 或 `internal` 到达常驻智能体。需要所有者权限的操作，请通过带 `principal` 的所有者撰写项路由。
3. 在由 webhook 触发的轮次的 `[DUTY TRIGGER]` 块中确认出现 `trust: untrusted`。
