---
kind: upgrade-guide
description: "会话 turn/end 新增 step-cap 原因和 blocked 代码，工具结果携带效果类型，上下文分解投影拆出文件 token。"
---

# 会话轮次细节

[English](guide.md) | 中文

## 变更

- `turn/end` 的 `blocked` 原因可携带 `code`，新增原因 `step-cap` 携带结束该轮的 `limit`。两者是同版本新增；读取方必须处理未知原因。
- 声明了效果的工具，其 `tool/result` 事件可携带 `effectKind`（`read`、`search`、`write` 或 `run`）。
- `contextBreakdown` 投影升至状态版本 7，新增 `filesTokens`。
- agent-loop 配置项 `maxStepsPerTurn`（默认未设置）限制每轮的模型请求数。SDK 使用方把 `step-cap` 映射为各自的停止原因：ACP 报告 `max_turn_requests`。
- `GET /api/profile.export` 将所有可见会话下载为一个 ZIP。

## 迁移

1. 在所有对 `turn/end` 原因的穷举 switch 中加入 `step-cap`。
2. 从 `contextBreakdown` 读取 `filesTokens`，不要再从工具结果推算文件 token。
3. 如需限制步数，在 `cordis.yml` 中为 agent-loop 插件设置 `maxStepsPerTurn`。
