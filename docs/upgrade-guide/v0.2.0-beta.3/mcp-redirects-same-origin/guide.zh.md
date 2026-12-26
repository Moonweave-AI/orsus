---
kind: upgrade-guide
description: "MCP 客户端不再跟随指向其他协议、主机或端口的 HTTP 重定向；请将条目的 url 设为最终地址。"
---

# 重定向到其他地址的 MCP 服务器不再能连接

[English](guide.md) | 中文

## 变更

`@moonweaveai/orsus-mcp-client` 此前会跟随 streamable HTTP 服务器及其登录端点的所有重定向，因此请求头和令牌可能被发送到其他主机。现在仅当协议、主机和端口保持不变，或同一主机从 80 端口的 `http` 变为 443 端口的 `https` 时，才会跟随重定向。`POST` 请求仅在状态码为 307 和 308 时跟随。其他重定向会使连接失败，并给出类似 `Redirect to <地址> not followed` 的消息，该服务器的工具不会被注册。

不使用重定向的服务器行为不变。

## 迁移

1. 打开无法连接的服务器的详情，读取消息中的地址。
2. 如果信任该地址，请在“自定义”页面或在 `cordis.yml`、overlay 和 patch 中将对应 `mcp-client` 条目的 `url` 设为该地址。
3. 重新连接该服务器并确认其工具已列出。如果它使用 OAuth，请重新登录。
