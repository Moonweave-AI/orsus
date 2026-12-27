---
kind: upgrade-guide
description: "wslSetupTimeoutMs 现在限制无进展的时间而不是整个 WSL 搭建，失败步骤会给出问题代码。"
---

# 检查 WSL 搭建时限

[English](guide.md) | 中文

## 变更

过去，`wslSetupTimeoutMs`（默认 1800000）限制 Windows 上一次完整的托管引擎搭建（含下载）。现在它是某一步可以没有任何进展的最长时间；持续输出的下载没有时限。运行时就绪信息的 `setup` 条目新增 `detail` 和 `problem`：`wsl-missing`、`wsl-declined`、`wsl-install`、`virtualization`、`distribution-create`、`distribution-broken`、`proxy-unreachable`、`engine-install`、`engine-start`、`image-download` 或 `setup-stalled`。

## 迁移

1. 如果你在 `@moonweaveai/orsus-experimental-environment-docker` 的 `config` 中用 `wslSetupTimeoutMs` 限制整个搭建，请重新考虑该值：它现在只限制无进展时间。
2. 读取 `setup` 的程序：`failed` 为 true 时显示 `problem` 和 `detail`。
3. 在 Windows 上通过设置 › 电脑操作中的“设置”进行验证。
