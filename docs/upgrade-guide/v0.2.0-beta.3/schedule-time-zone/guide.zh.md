---
kind: upgrade-guide
description: "新建和编辑过的定时任务按保存的时区运行而不再按 UTC，无法识别的执行时间以单独的键拒绝，复制出的自动化默认暂停。"
---

# 定时任务按保存的时区运行

[English](guide.md) | 中文

## 变更

- 按周、按天、按月或 cron 的定时任务现在保存 IANA 时区 `timeZone`，并跟随该时区的夏令时。成员在应用中保存定时任务时提供自己的时区。智能体或 API 调用创建时未给出时区的任务，使用 `@moonweaveai/orsus-experimental-automations` 的 `scheduleTimeZone`，默认是 Host 系统时区。此前“每天 09:00”在 UTC 09:00 运行。
- 本版本之前保存的定时任务保持原有计时，直到其执行时间被编辑：在应用中保存会套用该成员的时区，在别处修改执行时间会套用 Host 时区。非零的 `utcOffsetMinutes` 原样保留。
- 复制旧任务得到的是一条新规则，因此使用 Host 时区。
- 夏令时切换中重复的本地时间只触发一次，被跳过的本地时间当天不触发。
- 无法识别的执行时间以 `automation.schedule-unparsed` 拒绝，不再是 `automation.invalid`。
- 在应用中复制定时任务或自动化会得到暂停的副本。此前，复制已启用的规则得到的副本也是启用的。
- 更早的版本无法读取带 `timeZone` 的已保存规则。

## 迁移

1. 如需让未指定时区的任务按 Host 以外的时区运行，在 `automations` 条目上设置 `scheduleTimeZone`，例如 `Europe/Paris`。设为 `UTC` 可让智能体和 API 创建的任务继续按 UTC 运行。
2. 打开希望按本地时间运行的旧任务并保存。
3. 更新按 `automation.invalid` 匹配执行时间错误的 API 客户端。
4. 恢复需要运行的复制规则。
5. 确认方法：新建一个“每天 09:00”的任务，检查下次运行在你的时区显示为 09:00。
