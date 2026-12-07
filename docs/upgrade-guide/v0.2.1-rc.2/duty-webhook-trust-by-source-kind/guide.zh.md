---
kind: upgrade-guide
description: "Duty webhook 源不再接受 `verified`，`TriggerEvent.principal` 改为品牌类型 `TriggerPrincipalId`，且准入会校验有效所有者身份并对内部源设上限。"
---

# Duty 准入按事件源类型分配信任

[English](guide.md) | 中文

## 变更

Duty webhook 源以前可以配置 `verified` 使事件带有 `verified` 信任，且 `TriggerEvent.principal` 接受裸 `string` 而不校验所有者身份。现在 `verified` webhook 选项已移除，`TriggerEvent.principal` 改为品牌类型 `TriggerPrincipalId`，准入按事件源类型和经校验的身份分配每个触发事件的信任，且生产者的声明只能降低它：

- `webhook`、`feed`、`channel`、`connector`、`page` 与未知类型为 `untrusted`。
- `heartbeat`、`schedule`、`space-event` 与 `automation` 事件上限为 `internal`（`verified` 降为 `internal`；`untrusted` 保持 `untrusted`）。
- 携带 `TriggerPrincipalId` 的 `owner` 或 `chat` 项只有在通过已挂载的 Host 服务（`spaceRegistry`、`resolveLocalSpaceOwner` 或 `org`）或 `DutyServiceOptions.isOwnerPrincipal` 通过有效所有者校验时，才保留不超过其声明的信任（含 `verified`）；否则失败关闭为 `untrusted`。
- 不含 `principal`、但携带活跃且未归档同侪常驻智能体 `authorResident` 的 `chat` 项上限为 `internal`；其他 `chat` 项为 `untrusted`。

因此常驻智能体收到的 webhook 内容是不受信任的输入，适用自治服务对不受信任输入的上限。向 `createDutyWebhookRule` 传入 `verified`、向 `TriggerEvent.principal` 传入裸 `string`，或未配置所有者校验就构造 `DutyService` 的 Host 和代码会受影响。

## 迁移

1. 从 Host 代码和配置的 webhook 规则选项中移除 `verified`。
2. 发出 `owner` 或 `chat` 触发事件时，用 `@moonweaveai/cantilune-experimental-duty/types` 导出的 `TriggerPrincipalId(...)` 包装已认证的人类主体。
3. 确保 Host 挂载 `spaceRegistry`、`resolveLocalSpaceOwner` 或 `org`，或通过 `DutyServiceOptions`／`createDutyPlugin` 提供 `isOwnerPrincipal`，避免所有者触发事件因缺少校验而失败关闭为 `untrusted`。
4. 不要依赖 webhook 事件以 `verified` 或 `internal` 到达常驻智能体；需要所有者权限的操作应通过经校验的所有者触发事件路由，需要获得最高 `internal` 信任的同侪常驻智能体 `chat` 触发事件应传入 `authorResident`。
5. 确认 webhook 触发轮次的 `[DUTY TRIGGER]` 块中出现 `trust: untrusted`，且经校验的所有者触发轮次中出现 `trust: verified`。
