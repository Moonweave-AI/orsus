---
kind: upgrade-guide
description: "命令行智能体启动失败时现在报告具体类别和错误输出末尾，并受启动时限约束。"
---

# 处理带类别的委派启动失败

[English](guide.md) | 中文

## 变更

过去，被委派的命令行智能体启动失败大多是 `category: unknown`。现在 Codex、Claude Code 和 ACP 报告 `not-installed`、`too-old`、`sign-in`、`process-start`（带 `code`）或更具体的既有类别，后附最多八行、已替换密钥的 `Error output:` 段落。父模型能看到它，因此记录在父会话中。Codex 和 ACP 在 `startTimeoutMs`（默认 120000）内未启动线程或会话时，以 `time-limit` 失败。

## 迁移

1. 解析诊断信息的程序：读取第一行的 `category`，并允许后续行。
2. 首次启动较慢时，在 `@moonweaveai/orsus-subagent-codex` 或 `@moonweaveai/orsus-subagent-acp` 的 `config` 中调大 `startTimeoutMs`。
3. 委派给未登录的程序进行验证：失败信息说明了问题。
