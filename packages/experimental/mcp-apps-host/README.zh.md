---
description: "在沙箱框架中呈现 MCP 工具返回的交互式 MCP Apps，并执行其请求的工具调用。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-mcp-apps-host

[English](README.md) | 中文

## 概述

当 MCP 工具结果携带交互式应用时将其显示出来。应用显示在接收它的 Turn 之下，运行于无法访问页面的沙箱框架中，并可请求 Session 调用工具。应用请求的每次调用都遵循 Session 的审批策略，且应用永远无法调用其 Session 所没有的工具。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在同时挂载 MCP 客户端和普通 GUI 的 Web 或桌面组合中挂载本插件。没有已发布的 profile 挂载它。配置字段为 `servers`（`'*'` 或非空的 MCP 服务器名称列表，仅存储这些服务器的应用）、`maxResourceBytes`、`maxResourcesPerCall` 和 `maxCallResultBytes`；完整 schema 见生成的[配置目录](../../../docs/config-catalog.zh.md)。

当 MCP 工具结果嵌入媒体类型为 `text/html;profile=mcp-app` 的 `ui://` 资源时，聊天在该 Turn 完成后显示应用。应用可请求工具调用。审批提示、钩子和策略的适用方式与模型发起的调用相同。挂载 [taint](../taint/README.zh.md) 插件后，应用对出口工具或任何未被证明为只读的工具发起的调用，即使人的消息已清除 Session 的污点，每次运行前仍要询问人，因为应用的请求是其 MCP 服务器控制的内容；调用仅在获批后运行，且任何应用调用的结果都会降低 Session 的信任。审批只能在 Turn 打开期间询问，因此在 Turn 之间发起的此类调用会失败且不会运行。被拒绝或失败的请求会向应用返回错误，并在 Session 中留下记录。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>维护者细节 — 点击展开</summary>

Host 监听 `tools/post-execute`，扫描 MCP 工具成功结果中嵌入的应用资源，通过 `ctx.attachments` 存储每个文档，并追加可忽略的 `mcp-apps/resource` Session 事件。`mcpApps` Session projection 按 Turn 为这些事件建立索引。Remote 服务 `ctx.mcpApps` 加载已存储的文档，并通过 `ctx.tools.execute` 以 Session 的 Agent 运行请求的调用。每个转发的调用都带有 `origin: 'mcp-app'`，污点闸门在任何 Session 污点级别下都将其视为不可信输入。仅当工具对该 Agent 可见且由该应用自己的 MCP 服务器提供时才接受调用；每个结果都会追加不含参数和结果的 `mcp-apps/call` 事件。

Client 注册一个对话节点和一个 `conversation.chat.turnTail` 条目。该节点在 iframe 中渲染文档，其 `sandbox` 仅为 `allow-scripts`，并带有阻止网络、框架、表单和导航的 CSP meta 元素。桥接层通过 `postMessage` 使用 MCP Apps JSON-RPC 协议，仅当消息来源是该框架的 `contentWindow` 且 origin 为 `null` 时才接受。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [MCP 子系统](../../../docs/subsystems/mcp.zh.md#mcp-apps) — Apps 流程和拒绝代码。
- [MCP 客户端](../../mcp/mcp-client/README.zh.md) — MCP 服务器的工具定义。

-----

<a id="model-experience"></a>
## 模型体验

间接通过 MCP 客户端：工具结果保持其普通的模型可见形式，本包不添加提示词或工具 schema。

#### KV Cache 效果

独立。已存储的文档和审计事件是可忽略的 Session 事件，不会进入模型请求；应用请求的调用与模型发起的调用一样经过工具管线，并留下相同的工具结果。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 仅读取嵌入的 `resource` 块；工具 `_meta.ui.resourceUri` 和 `resource_link` 间接引用需要 MCP 客户端提供钩子。
- 聊天在 Turn 完成后才渲染应用。
- 在 PTC 模式下，模型不能直接调用非 `run_code` 工具，因此应用请求调用此类工具会被拒绝。
- Host 不限制单个应用的并发调用数。
- 框架沙箱行为通过属性、CSP 和桥接测试验证；jsdom 不强制执行沙箱。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

无。

</details>
