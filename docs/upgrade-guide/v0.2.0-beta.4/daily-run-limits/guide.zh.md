---
kind: upgrade-guide
description: "自动化运行和代理唤醒的默认每日上限大幅提高。"
---

# 设置自己的每日运行上限

[English](guide.md) | 中文

## 变更

职责插件的默认值提高了：`automationRunsPerDay` 由每个代理每天 100 次提高到 1440 次，`globalDailyActivationCap` 由每天 400 次提高到 2000 次。当天计数现在从职责账本读取，重启后仍然保留。依靠默认值限制模型费用的部署可能花费多得多。

## 迁移

1. 若要保留原上限，在 `@moonweaveai/orsus-experimental-duty` 的 `cordis.yml` 条目或覆盖层中设置 `automationRunsPerDay: 100` 和 `globalDailyActivationCap: 400`。
2. 重启 Orsus。
3. 在自动化页面验证，页面显示其代理当天用量和上限。
