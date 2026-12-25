---
kind: upgrade-guide
description: "日历上的智能体计划运行会自动启动，orderTasks 保存队列顺序，setDocMeta 拒绝未知的项目和目标。"
---

# 智能体计划运行自动启动

[English](guide.md) | 中文

## 变更

日历上类型为 `run` 的条目现在会在计划时间启动其智能体。此前它只是计划，需要有人点击“立即运行”。在此版本之前保存、时间尚未到来的计划条目同样会启动。未能启动，或时间在 Orsus 关闭期间已过的运行，会在计划者的收件箱中报告。

日历页面拒绝时间已过的新 `run` 条目。`startRun` 接受 `block`，对已有运行的条目返回 `run.already-started`，对已暂停或已归档的智能体返回 `run.agent-unavailable`。

`setDocMeta` 拒绝空间中不存在的项目或目标。此前它会保存未知的 id。

## 迁移

1. 查看日历上的智能体计划运行，删除不应启动的条目。
2. 若只想安排工作而不启动，请使用带截止日期的任务，或类型为 `focus` 的条目。
3. 若要调整允许的最大延迟，请设置 `@moonweaveai/orsus-experimental-workspace-work` 的 `plannedRunLateMinutes`，默认值为 30。
4. 向 `setDocMeta` 传入已存在的项目和目标的 id。
