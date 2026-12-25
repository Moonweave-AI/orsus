---
kind: upgrade-guide
description: "MCP 客户端现在也能连接使用旧版 initialize 握手的服务器；只有显式设置 protocolVersion 时仍会拒绝它们。"
---

# 接受使用旧版握手的 MCP 服务器

[English](guide.md) | 中文

## 变更

`@moonweaveai/orsus-mcp-client` 此前只接受 MCP 2026-07-28 版本，因此仅应答 `initialize` 的服务器无法连接。现在客户端先尝试 2026-07-28，服务器没有该版本时改用 `initialize` 握手连接。支持 2026-07-28 的服务器行为不变。

`mcp-client` 配置中的 `protocolVersion` 不再默认为 `2026-07-28`。设置它即可对该服务器保持原来的严格行为。`testMcpServer` 现在可以以 `protocolEra: 'legacy'` 成功返回，它和连接状态都会报告 `protocolVersion`。

此前连接失败的服务器现在会连接成功，其工具无需其他操作即被注册。

## 迁移

1. 若要继续拒绝旧版服务器，请在 `cordis.yml`、overlay 和 patch 中的每个 `mcp-client` 条目添加 `protocolVersion: '2026-07-28'`。
2. 否则无需操作。
3. 验证方法：打开连接器详情查看 MCP 规范版本。
