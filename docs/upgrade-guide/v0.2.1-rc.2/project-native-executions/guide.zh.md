---
kind: upgrade-guide
description: "项目任务与验收执行改用原生子智能体提供者，不再创建普通根 Session。"
---

# 原生项目执行

[English](guide.md) | 中文

## 变更

项目任务与独立验收使用原生可接续子智能体。挂载 Space Controller 的自定义组合需要原生运行时及选用的进程内提供者，随产品交付的组合已包含这些插件。任务派发支持新的 `spawn` 上下文或已完成上下文的 `fork`；明确选择的兼容会话保留原身份。既有 Session 头和历史证据不变。

内部执行记录不再作为独立根对话逐条显示。已授权的搜索、任务历史和原生子智能体导航仍可访问它们。被复用于工作的已有用户会话仍保留普通对话入口。项目归属保存在独立的 `project_execution_sessions` 存储域中。

## 迁移

后台项目派发现在需要可调用模型的项目协调会话登记执行方式。若默认的 120000 毫秒不适合部署模型，可在 Space Controller 中配置 `dispatchDecisionTimeoutMs`。决定缺失会阻塞项目，不再回退到 `spawn`。已保留的原生祖先会在配置的深度与活跃数量限制内，通过原所有者自动恢复。

1. 自定义 `cordis.yml` 应挂载 `@moonweaveai/cantilune-subagent`、设置 `providerName: spawn` 的 `@moonweaveai/cantilune-subagent-spawn-in-process`，以及提供分支功能时设置 `providerName: fork` 的 `@moonweaveai/cantilune-subagent-fork-in-process`。保留现有委派限制与权限配置。
2. 通过现有原生子智能体 API 接续原生子会话。普通 Session 的提示词和恢复 API 会拒绝子会话归属，不要修改 Session 头来绕过检查。
3. 派发任务，检查原生父子关系与项目历史，并接续同一个子智能体。重复派发同一次尝试必须返回保留的身份。创建结果不确定时应检查该身份，而不是启动替代对话。
