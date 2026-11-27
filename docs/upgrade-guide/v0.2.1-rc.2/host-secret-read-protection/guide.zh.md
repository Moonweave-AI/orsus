---
kind: upgrade-guide
description: "代理不再能通过文件工具，或经 macOS Seatbelt、bubblewrap 约束的 Shell 读写 Harness 的机密与状态文件。"
---

# 所有代理都无法接触 Harness 机密与状态

[English](guide.md) | 中文

## 变更

没有常驻限制的会话现在获得 [Host 机密保护](../../../../packages/sandbox/sandbox-policy/README.zh.md#understand-the-implementation)。常驻限制保持不变。受保护路径为 Harness 主目录、凭据存储及其临时文件与锁文件、以及 Harness 主目录中的 `.env`。这些会话仍可读取 Host 工作目录中的 `.env`（包括其中保存的模型密钥）；常驻限制仍覆盖该文件。`dsh-runtimes`、`skills`、`AGENTS.md`、`attachments`、`cache/attachments` 以及严格位于主目录内部的工作区仍可读取。

- 在所有模式和所有操作系统上，文件工具无法读取、搜索或写入受保护路径，包括设置、补丁、配置档、会话日志和存储。在 macOS 和 Linux 上还拒绝 `/proc`、`/dev/fd` 等进程状态路径。
- 直接放在 Harness 主目录中的符号链接，其目标同样受保护，因此以符号链接形式存在的 `skills` 目录将无法读取。
- 在受 `read-only` 或 `workspace-write` 约束的 macOS Shell 与终端中，无法访问受保护路径；受保护路径及其祖先目录无法重命名或删除；`open`、Apple events（`osascript` 自动化）和 launchd 作业创建会失败；`ps`、`lsof` 等检查其他进程的工具，以及读取未列出 sysctl 名称的工具会失败。
- 在 bubblewrap Shell 中，受保护路径被隐藏，`/run/user/<uid>` 也被隐藏，依赖其中套接字访问的代理与服务会失效。

在 `danger-full-access`、Landlock、Windows ACL 运行器、自定义 `runnerCommand`、SSH、无约束执行器下，或当 bubblewrap 无法隐藏自定义凭据目录时，Shell 在没有保护的情况下运行。模型会被告知；`bash` 与 `pwsh` 卡片显示提示。

## 迁移

1. 将代理需要读取或编辑的文件移出 Harness 主目录，或把直接放在其中的符号链接替换为真实目录。
2. 不要把不应让代理读取的模型密钥放在项目 `.env` 中；改用凭据存储或 Harness 主目录中的 `.env`。
3. 对于需要被阻止的 macOS 或 bubblewrap 能力的工作，批准一次 `danger-full-access` 运行，该运行没有保护。
4. 确认对 `$DSH_HOME/.credentials.yaml` 的 `read` 被拒绝，且工作区读取成功。
