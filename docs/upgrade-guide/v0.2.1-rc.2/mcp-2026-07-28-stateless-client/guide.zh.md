---
kind: upgrade-guide
description: "MCP 客户端固定使用规范版本 2026-07-28，不再回退到会话握手协议，仍要求 `initialize` 的服务器将无法连接。"
---

# MCP 客户端固定为 2026-07-28 版本

[English](guide.md) | 中文

## 变更

`@moonweaveai/cantilune-mcp-client` 现在只使用 MCP 2026-07-28：每个请求都携带协议版本与客户端能力，不再初始化会话。此前客户端会探测服务器，并回退到 2025-11-25 的 `initialize` 握手。仅应答 `initialize` 的服务器现在会使连接（以及 `testMcpServer`）以 SDK 的协商错误失败。

客户端只声明 elicitation 能力与 Tasks 扩展。Elicitation 请求会被拒绝。Roots、Sampling 与 Logging 不再提供，因此服务器通过多轮往返请求索取它们时，该次调用失败。

新增三个配置字段：`protocolVersion`（默认且唯一接受的值为 `2026-07-28`）、`maxInputRounds`（默认 10）与 `oauth.clientMetadataUrl`（客户端标识元数据文档的 HTTPS URL，授权服务器支持时用作客户端标识）。其他 `protocolVersion` 值会在加载时失败。

## 迁移

1. 将所运行的每个 MCP 服务器升级到支持 MCP 2026-07-28 的版本（无状态请求与 `server/discover`）。基于当前官方 TypeScript SDK 的服务器已经支持。
2. 从 `cordis.yml`、覆盖层与补丁的 `mcp-client` 条目中移除不等于 `2026-07-28` 的 `protocolVersion` 值。
3. 对于授权服务器支持客户端标识元数据文档的远程服务器，通过 HTTPS 发布该文档，并将 `oauth.clientMetadataUrl` 设为其 URL，以跳过动态注册。
4. 用连接器页面的连接测试检查每个服务器，或确认启动后其工具出现。协商失败会记录在 `mcp-client(<serverName>)` 日志中。
