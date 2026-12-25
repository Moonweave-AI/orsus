---
kind: upgrade-guide
description: "从「文件」中停止智能体时，采用停止其 Session 的同一规则。"
---

# 从「文件」中停止智能体采用 Session 的规则

[English](guide.md) | 中文

## 变更

- 工作区操作 `stopFileWriter` 对正在写入该文件的 Session 采用 Session 自身停止操作的规则，子代理还须在其父 Session 中通过。没有该权限的成员会以 `file.stop-forbidden` 被拒绝，即使其在文件所在 Space 中是成员。对该 Session 的访问请求已获批准的 viewer 可以停止它。
- 正在写入的文件仅对可以停止该轮次的成员带有 `stoppable: true`，「文件」页面也只在此时显示「停止」。

## 迁移

1. 调用 `stopFileWriter` 的客户端仅对带有 `stoppable` 的文件显示停止控件，并提示 `file.stop-forbidden`。
