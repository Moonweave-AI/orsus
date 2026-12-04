---
kind: upgrade-guide
description: "Duty webhook 规则现在以 CloudEvents 1.0 信封作为触发事件 payload，并按 `[type, source, id]` 去重，且 `connector` 加入不受信任的触发源类型。"
---

# Duty webhook 触发事件携带 CloudEvents 信封

[English](guide.md) | 中文

## 变更

`createDutyWebhookRule` 以前把原始提供方事件作为触发事件 payload，并以 `[kind, source, deliveryId]` 去重。现在它通过 `createCloudEventParser` 规范化每次投递，并投递序列化后的 CloudEvents 1.0 信封：

- 提供方事件移入信封的 `data` 属性。信封新增 `source`（`cantilune:webhook/<instance>`）、`type`（`ai.moonweave.cantilune.webhook.<kind>`）、`subject`、`time`、`trust` 标签，以及 `dedupkey` 与 `clusterkey` 扩展。
- `TriggerEvent.dedupeKey` 为 `[type, source, id]` 的 JSON，因此升级前记录的键不再匹配重复投递的事件。
- `DutyWebhookRuleOptions` 新增可选的 `subject(event)`，用于指明一次投递所关于的对象；默认为投递 id。
- 信封被拒绝的投递抛出带稳定 `code` 的 `CloudEventError`；超大投递仍抛出 `DutyWebhookEventTooLargeError`。
- `TriggerSourceKind` 新增 `connector`，准入与 `webhook`、`feed`、`channel`、`page` 一样将其视为 `untrusted`。

读取 webhook 触发事件 `payload_json`、匹配其 `dedupe_key_json`，或对 `TriggerSourceKind` 做穷尽 switch 的 duty 与扩展会受影响。

## 迁移

1. 在解析 webhook 触发事件 payload 的代码和 duty 指令中，从信封的 `data` 属性读取提供方事件。
2. 不再匹配旧的 `[kind, source, deliveryId]` 去重键；使用 `dedupkey` 或 `TriggerEvent.dedupeKey`。
3. 当来自多个源、关于同一对象的事件需要共享 `clusterkey` 时，向 `createDutyWebhookRule` 传入 `subject`。
4. 为对 `TriggerSourceKind` 的穷尽 switch 添加 `connector` 分支。
5. 确认 webhook 触发轮次的 `payload_json` 含有 `specversion`、`type` 与 `data`，且其 `[DUTY TRIGGER]` 块中仍出现 `trust: untrusted`。
