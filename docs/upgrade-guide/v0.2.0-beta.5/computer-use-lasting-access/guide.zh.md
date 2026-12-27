---
kind: upgrade-guide
description: "命令行、终端和解释器不能再被永久允许用于电脑操作，拒绝现在持续到有人发言为止。"
---

# 检查电脑操作的长期授权

[English](guide.md) | 中文

## 变更

对能运行其他程序的程序（命令行、终端、Python、Node.js、Java、Electron、文件资源管理器等），任何系统上都不再提供“始终允许”。为这类程序保存的 `allowedApps` 条目不再生效，Orsus 会重新询问。Windows 和 Linux 上，身份可验证的应用现在可以永久允许。新条目带有 `grantedAt`（毫秒时间戳）。

“拒绝”现在持续到有人在被询问的对话中发言为止；新的自动任务或智能体消息不再解除它。设置 › 电脑操作列出已保存的应用并可移除。设置快照新增 `allowedApps`，更新补丁接受 `removeAllowedApp`，仅限本机所有者。批准问题带有 `intent.kind: "app-access"` 以及 `app`、`path`、`allApps` 和 `delegate`。

## 迁移

1. 不要依赖为命令行或解释器保存的条目；按任务逐次允许。
2. 回答问题的程序：继续发送选项标签；可读取 `intent` 来组织问题文字。
3. 让智能体使用此类程序进行验证：不会出现“始终允许”选项。
