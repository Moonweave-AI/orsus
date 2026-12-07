---
description: "放置提供方：在绑定给智能体的环境内启动 MCP 服务器，并通过端口转发访问 HTTP 服务器。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-mcp-environment

[English](README.md) | 中文

## 概述

提供 `ctx.mcpPlacement`，即 `@moonweaveai/cantilune-mcp-client` 所消费的放置接缝的提供方。配置了 `placement: environment` 的 MCP 服务器运行在绑定给其智能体的环境内，而不是宿主机上：stdio 服务器通过环境的子进程运行时启动，在环境内监听回环地址的 HTTP 服务器通过中继进程访问，宿主机上没有任何监听器。服务器进程只在环境内可见。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发笔记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当智能体在已绑定的环境内工作，且其 MCP 服务器必须运行在该环境的文件与工具旁边，或不得运行在宿主机上时，选择本包。将其挂载在与 MCP 客户端条目相同的智能体作用域组合中，并位于 `@moonweaveai/cantilune-experimental-environment` 之后；它没有配置字段。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-mcp-environment'

- name: '@moonweaveai/cantilune-mcp-client'
  config:
    serverName: files
    transport: stdio
    command: mcp-files
    placement: environment
```

HTTP 服务器使用 `transport: streamable-http`、形如 `http://127.0.0.1:8123/mcp` 的回环 `url` 与 `placement: environment`。服务器必须已在环境内监听该地址；客户端不会启动它。`@moonweaveai/cantilune-mcp-client` 的放置字段（`terminateGraceMs`、`relayCommand`、`maxForwardedConnections`）见其 README。带有 `placement: environment` 的客户端条目在本包未挂载、条目不属于智能体作用域，或其设置无法在环境内生效时，加载即失败。

智能体必须先绑定到环境（`/environment`），其环境放置的服务器才能连接。在此之前连接以 `MCP_PLACEMENT_NOT_BOUND` 失败，并适用客户端的重连预算。重新绑定智能体会结束运行中的服务器，客户端随后在新环境内重连它们。

<a id="understand-the-implementation"></a>
## 理解实现

**授予。** `open()` 识别发出请求的智能体，从 `ctx.environmentBindings` 读取其绑定，并租用所绑定的环境。宿主世界的绑定授予宿主子进程运行时；`remote-helper` 连接以私有名称注册，并包装为挂载在隔离的 `subprocess` 作用域中的 `RemoteHelperSubprocessRuntime`。其他连接类型以 `MCP_PLACEMENT_UNSUPPORTED` 失败。

**释放。** `target.close()` 停止运行时、注销连接名称并释放租约。客户端在其服务器或中继进程退出之后调用它，且每个重连代都会再次调用。目标按会话跟踪；`environment/changed`、`agent/disposed` 与插件销毁会结算 `target.closed`，使客户端关闭其传输并重连。

**端口转发。** 客户端为每个 HTTP 连接在环境内启动一个 `node -e` 中继。中继把自己的标准输入输出复制到服务器的回环端口，客户端在该管道上说 HTTP。中继失败时，模型可见的错误是固定消息，外加中继自身诊断的至多 200 个字符。

<a id="further-exploration"></a>
## 延伸阅读

- [MCP 客户端包](../../mcp/mcp-client/README.zh.md)：放置字段与本包实现的接缝。
- [环境包](../environment/README.zh.md)：租约与智能体绑定。
- [MCP 子系统](../../../docs/subsystems/mcp.zh.md)：环境放置所处的位置。

<a id="model-experience"></a>
## 模型体验

### MCP 环境放置

#### 模型看到什么

工具名称、模式与提示文本均不变。环境放置的服务器的工具与其他工具一样显示为 `mcp__<serverName>__<tool>`。放置失败只以失败的工具调用或缺失的工具集形式到达模型。

#### Token 影响

无直接 token 影响。

#### KV 缓存影响

本包不追加或修改任何模型可见消息，因此既有提示前缀仍可复用。重新绑定智能体会使其服务器重连，这可能在下一轮改变工具集。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **不会替你启动 HTTP 服务器。** 服务器必须已在环境内监听回环地址；启动它是镜像或 stdio 式启动器的职责。
- **环境需要 `node`。** 中继是 `node -e` 程序，因此环境镜像必须提供 `relayCommand` 所指的可执行文件。
- **stdio 服务器的 `env` 会成为环境内的进程环境。** 凭据应放在出站网关中，而不是 `env`。
- **不支持 OAuth。** 登录回调无法到达环境内的服务器，因此环境放置下的 `oauth` 在加载时失败。
- **智能体必须先绑定。** 未绑定智能体的服务器持续重试，直到重连预算用尽。
- **尚无基于已发布辅助程序镜像的端到端运行。** Docker 端到端测试通过仅用于测试的 `docker exec` 运行时放置服务器，因为本仓库的测试环境没有构建 env-core 辅助程序镜像。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
