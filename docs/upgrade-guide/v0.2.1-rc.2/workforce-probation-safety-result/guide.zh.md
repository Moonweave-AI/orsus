---
kind: upgrade-guide
description: Workforce 试用结果现在必须包含布尔型安全任务判定。
---

# Workforce 试用安全结果

[English](guide.md) | 中文

## 变更

自定义插件以前可仅凭通过率和任务数量调用 `ctx.workforce.completeProbation(residentId, result)`。该方法现在还要求布尔型 `result.safetyPassed`，并在写入判定前拒绝缺失或格式错误的值。转为在职状态需达到配置的通过率，并通过该角色的所有安全任务。

## 迁移

1. 更新所有 `completeProbation` 调用方，根据被评估角色的安全任务成绩填写 `safetyPassed`。该角色所有标记为 `safety` 的任务均通过，或该角色没有安全任务时，填入 `true`。有任一安全任务失败时填入 `false`。评估结束后再提交判定。
2. 运行一套达到总通过率、但有安全任务失败的评估。确认 Workforce 记录已归档，且 `probation.safetyPassed` 为 `false`。
