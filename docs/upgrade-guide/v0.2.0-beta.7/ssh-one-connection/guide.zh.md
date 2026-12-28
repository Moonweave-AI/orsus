---
kind: upgrade-guide
description: "Orsus 对每台主机只使用一个 SSH 连接，并保持五分钟；不再需要 ControlMaster 或流转发。"
---

# 让 SSH 主机只使用一个连接

[English](guide.md) | 中文

## 变更

以前在 Windows 上每个步骤和每个终端都单独登录 SSH，在其他系统上则需要共享连接（`ControlMaster`）和转发（`-L`、流转发）。现在所有系统都通过一个已登录的连接完成全部工作。连接在最后一次使用后保持 300 秒（`idleConnectionSeconds`），并且每 5 秒而不是每 10 秒检查一次服务器是否仍有响应。

现在可以从 Orsus 的列表中移除主机。你的 `~/.ssh/config` 不会被修改：来自该文件的主机只会隐藏，并可重新显示。

面向开发者：移除 `HelperChannel.streamResetHint`，新增 `HelperChannel.started`。

## 迁移

1. 移除只为 Orsus 添加的服务器设置，例如 `AllowStreamLocalForwarding yes`；它们不再需要。
2. 若要在使用后立即关闭连接，请在 SSH 环境插件上设置 `idleConnectionSeconds: 0`。
3. 打开主机并运行连接测试；它会显示一次往返的时间。
