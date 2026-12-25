---
description: "Desktop Host 通过 Electron 的私有 Node IPC 通道启动和关闭。"
---

# Desktop Host

[English](README.md) | 中文

Desktop Host 在 Electron 所属的 Node 进程中运行 Desktop 配置。Electron 通过私有 IPC 通道发送 `shutdown`。Host 释放配置资源，发送 `shutdown-complete`，随后关闭通道。

如果 Electron 先断开连接，Host 会等待配置启动完成，并执行一次配置资源释放。释放成功后，Host 主动以状态码 `0` 退出。如果启动或释放失败，则以状态码 `1` 退出。Host 检测到断开连接时开始固定的五秒倒计时。到期后，Host 以状态码 `1` 退出，并放弃尚未完成的清理。如果 Electron 已请求关闭，正在进行的配置关闭仍可能在其原有时限到期时提前退出。
