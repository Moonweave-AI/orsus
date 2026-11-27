---
kind: upgrade-guide
description: "常驻会话不再能读取 Harness 的机密与状态文件，在无法执行该限制的环境中其 Shell 会被拒绝。"
---

# 常驻会话无法读取 Harness 机密或状态

[English](guide.md) | 中文

## 变更

常驻会话及其后代会话不再能通过文件工具或 Shell 命令读取 Harness 主目录或凭据与 `.env` 文件。`dsh-runtimes`、`skills`、`AGENTS.md` 以及严格位于主目录内部的工作区仍可读取。在 Windows、没有 bubblewrap 的 Linux、SSH、自定义 `runnerCommand` 或无约束执行器以及 `danger-full-access`（包括已批准的提权）下，常驻代理的 Shell 命令现在以 `SANDBOX_UNAVAILABLE` 失败。在 macOS 和 Linux 上，常驻 Shell 中检查其他进程或通过系统服务启动进程的工具可能失败。组织配置设置了新的常驻代理键 `requireReadIsolation: true`：没有沙箱策略执行隔离时拒绝常驻工具调用。限制说明见[常驻代理文档](../../../../packages/experimental/resident/README.zh.md#use-this-package)。

## 迁移

1. 将常驻代理需要的文件从 Harness 主目录移到其工作区。
2. 在 macOS 或 bubblewrap 可用的 Linux 上，以 `read-only` 或 `workspace-write` 模式运行常驻 Shell 任务。
3. 设置了 `requireReadIsolation: true` 的自定义组合需保持挂载 `@moonweaveai/dsh-sandbox-policy`。
4. 确认常驻代理对 `$DSH_HOME/.credentials.yaml` 的 `read` 被拒绝，而工作区内读取成功。
