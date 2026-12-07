---
description: "供调用方常驻智能体发送、读取和列出 agent-bus 线程的模型工具。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-tool-agent-bus

[English](README.md) | 中文

## 概述

此包注册 `bus_send`、`bus_thread_read` 和 `bus_list_threads`。每次调用都使用拥有当前会话的常驻智能体。总线填写发送者、跳数和原因。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

将此包与 [agent-bus](../agent-bus/README.zh.md) 和提供 `ctx.residentBindings` 的常驻智能体包一起挂载。

```yaml
- id: tool-agent-bus
  name: '@moonweaveai/cantilune-experimental-tool-agent-bus'
```

此包没有配置字段。

### 工具

- **`bus_send { to, act, content, refs?, deadline?, priority? }`** 发送一封信封。`to` 是 `{ kind, id }`，`kind` 为 `agent`、`human` 或 `circle`。正在回复总线信封的会话留在该线程上。否则工具会打开一个线程。
- **`bus_thread_read { threadId }`** 为参与者返回线程及其信封。
- **`bus_list_threads {}`** 列出调用者的线程，最新的在前。

`from`、`hop` 和 `causedBy` 不是参数。不属于任何常驻智能体的会话会被拒绝。

<a id="understand-the-implementation"></a>
## 理解实现

本包以插件标识 `@moonweaveai/cantilune-experimental-tool-agent-bus` 声明各工具的作用：`bus_send` 为写入，另外两个工具为读取。常驻智能体插件目录会列出该标识，常驻智能体的插件权限约束这些调用。

挂载了自治矩阵时，`bus_thread_read` 和 `bus_list_threads` 是 `read`。发给人的 `bus_send` 是 `message-human`。发给智能体或圈子的发送是 `message-agent`。插件停止时这些声明会被移除。挂载污点包时，`bus_send` 是 `external-send` 出口，`bus_thread_read` 与 `bus_list_threads` 为 `routine`，结果按其携带的内容打标签：`bus_list_threads` 为 `untrusted`，因为主题由发送方选择；`bus_thread_read` 只有在线程至少包含一封信封且每封信封都带有总线写入的 `internal` 标记时才是 `internal`。

<a id="further-exploration"></a>
## 进一步探索

- [智能体总线](../agent-bus/README.zh.md) — 信封、限制和投递。
- [智能体总线子系统](../../../docs/subsystems/agent-bus.zh.md) — 服务参考。

<a id="model-experience"></a>
## 模型体验

### 发送工具

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#moonweaveaidsh-experimental-tool-agent-bus)定义 `bus_send`。结果包含 `disposition`、`threadId`、`envelopeId`、`hop` 和 `act`。被升级的发送还会返回 `target`。

#### Token 影响

工具挂载期间，模式是请求的一部分。每次调用追加其参数和一条短 JSON 结果。

#### KV Cache 影响

未改变的模式保持请求前缀。结果追加在更早的历史之后。

### 读取工具

#### 模型看到什么

目录定义 `bus_thread_read`。结果包含线程的 `id`、`topic`、`state`、`tokensUsed` 和 `participants`，以及每封信封的 `id`、`from`、`act`、`content`、`hop`、`createdAt` 和 `trust`（总线未写入标记时为 `untrusted`）。

#### Token 影响

工具挂载期间，模式是请求的一部分。结果随线程中的信封数量增长。

#### KV Cache 影响

未改变的模式保持请求前缀。结果追加在更早的历史之后。

### 列表工具

#### 模型看到什么

目录定义 `bus_list_threads`。结果是 `id`、`topic`、`state` 和 `tokensUsed` 的数组。

#### Token 影响

工具挂载期间，模式是请求的一部分。结果随线程数量增长。

#### KV Cache 影响

未改变的模式保持请求前缀。结果追加在更早的历史之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限常驻智能体。** 不属于任何常驻智能体的会话不能调用这些工具。
- **不能指定发送者。** 模型不能设置 `from`、`hop` 或 `causedBy`。
- **升级之后是新线程。** 最近一条总线消息是 `escalate` 信封的会话，下一次发送会开始一个新线程。
- **圈子类别。** 发给圈子的发送是 `message-agent`，即使圈子里有人。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
