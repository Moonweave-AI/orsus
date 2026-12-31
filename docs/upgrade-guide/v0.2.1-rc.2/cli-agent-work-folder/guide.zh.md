---
kind: upgrade-guide
description: "从对话启动的命令行智能体只在该对话的文件夹中工作。"
---

# 命令行智能体使用对话的文件夹

[English](guide.md) | 中文

## 变更

- `fan_out_harnesses` 工具不再有 `cwd` 参数。对于属于某个对话的运行，`HarnessScheduler.dispatch` 与 `fanOut` 会忽略请求的 `cwd`，并在每一轮开始前使用该对话的文件夹。
- 位于 SSH 主机或智能体电脑上的对话会拒绝本机的命令行智能体。
- 如果 Space 的主链接文件夹在本机，新的常驻成员线程会在该文件夹中工作，而不是 `$ORSUS_HOME/workspaces/<space>`。已有线程保留原来的文件夹。
- `assertUsableCwd(prefix, cwd)` 不再有标签参数，并抛出 `UnusableFolderError`。由文件夹导致的启动失败使用 `folder` 或 `folder-remote` 类别，而不是 `configuration`。

## 迁移

1. 要在其他文件夹中启动命令行智能体，请更改对话的文件夹。
2. 如果你的代码读取失败类别，请处理 `folder` 与 `folder-remote`。
3. 从 `assertUsableCwd` 的调用中移除标签参数。
