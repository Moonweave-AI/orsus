---
kind: upgrade-guide
description: "常驻账户跟随章程费用限额（生效限额可能提高），记录的职责用量使每日 token 上限与花费速率熔断开始生效。"
---

# 常驻智能体的花费与 token 限额开始生效

[English](guide.md) | 中文

## 变更

- 常驻账户跟随章程的 `dailyCostLimitUsd`（加载时亦然）。**升级后生效限额可能提高：**比章程更严格的已存日限额（例如用 `createAccount` 设置的值）会被章程值替换，由它推导的月限额或熔断速率也随之提高。
- 旧日限额推导不出的月限额或熔断速率会作为上限保存在账户新的 `ceilings` 字段中。之后的日限额修改绝不让该限额超过它，且没有任何操作能提高该上限。
- 当前章程未指定限额时，每项限额取已存值与最近一个指定了限额的修订所推出的值中较低者。这可能收紧较宽松的账户。
- Duty 记录工作线程轮次的 token 用量与提供方报告的费用。当 UTC 当日已记录 token 达到章程 `dailyTokenLimit` 时，触发和私信以 `token-cap` 丢弃。看门狗的 `spending-rate-breaker` 现在可以暂停常驻智能体的准入。此前版本两者均未执行。升级前的用量没有记录。
- `ResidentService` 新增 `lastNamedDailyCostLimitUsd`，`DutyService` 新增 `usageSince`。

## 迁移

1. 升级前比较各常驻账户限额与其章程。要保留更严格的日限额，请经批准的修订降低章程的 `dailyCostLimitUsd`。
2. 复查各章程的 `dailyTokenLimit` 与 `dailyCostLimitUsd`，以及看门狗的 `breakerWindowMinutes`。
3. 如果你实现了 `ResidentService` 或 `DutyService`，请添加新方法。
4. 启动新版本，确认各常驻账户显示预期限额。
