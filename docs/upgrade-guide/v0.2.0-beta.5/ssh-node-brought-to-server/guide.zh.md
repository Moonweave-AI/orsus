---
kind: upgrade-guide
description: "SSH 服务器没有合适版本时，Orsus 现在会把 Node.js 复制到服务器的 ~/.cache/orsus。"
---

# Node.js 可能会被复制到 SSH 服务器

[English](guide.md) | 中文

## 变更

过去，没有合适 Node.js（22.14 及以上，23 系列为 23.7 及以上）的 SSH 服务器只能读写文件。现在，Orsus 找不到时，会由你的电脑从 nodejs.org 下载 Node.js 24.24.0，校验 SHA-256，再经 SSH 把程序和许可证发送到 `~/.cache/orsus/node-24.24.0`。无需管理员权限。无法运行它的服务器（musl、早于 2.28 的 glibc、早于 13.5 的 macOS、其他处理器、空间不足、`noexec`）仍只提供文件访问；配置视图在 `limit` 中说明原因，智能体在执行第一条命令前通过 `environment/bound` 和 `environment/changed` 事件的 `notice` 字段得知。

## 迁移

1. 若不允许向服务器复制软件，请在连接前自行在服务器安装合适的 Node.js。
2. 允许你的电脑访问 `https://nodejs.org/dist/`。
3. 删除服务器上的 `~/.cache/orsus` 即可移除副本。
4. 连接后在工作目录中运行一条命令进行验证。
