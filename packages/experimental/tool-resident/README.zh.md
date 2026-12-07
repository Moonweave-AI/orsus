---
description: "让常驻 Agent 读取当前生效章程的工具。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-tool-resident

[English](README.md) | 中文

## 概述

为常驻 Agent 提供读取当前章程的工具，以及创建、配置、退役和恢复智能体的工具。调用 Session 必须绑定到未归档的常驻 Agent。章程工具不修改任何内容。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

将此工具包与[常驻 Agent 注册表](../resident/README.zh.md)和工具注册表一起挂载。章程工具使用 `ctx.residentCharters`。四个生命周期工具仅在 `ctx.autonomy` 与 `ctx.agentLifecycle`（来自[常驻档案控制器](../resident-profile-controller/README.zh.md)）都已挂载时存在。此包无需配置。

```yaml
- id: tool-resident
  name: '@moonweaveai/cantilune-experimental-tool-resident'
```

<a id="understand-the-implementation"></a>
## 了解实现

工具参数不含常驻 Agent id。注册表使用调用 Agent 的 Session id 查询持久化线程，拒绝未绑定的 Session 和已归档的常驻 Agent。该工具将紧凑的 JSON 写入日志结果。生命周期工具是 `ctx.agentLifecycle` 的薄封装，以本包的插件 id 证明为 `write`，因此智能体需要对该插件拥有 `ask` 或 `write` 才能使用。自治将其归类为 `workforce`：L2 时由成员批准该调用，L3 时调用直接运行并被报告。

<a id="further-exploration"></a>
## 延伸阅读

[常驻 Agent 子系统](../../../docs/subsystems/resident.zh.md)介绍持久化的常驻 Agent 和线程记录。

<a id="model-experience"></a>
## 模型体验

### 读取章程

#### 模型可见内容

`resident_charter_read {}` 返回生效章程，包括版本、职责、范围和自治限制。

#### Token 影响

结果包含完整的当前章程，大小取决于章程字段。

#### KV 缓存影响

结果追加到 Session，已有消息保持原样。

### 创建、配置、退役和恢复智能体

#### 模型可见内容

`agent_create`、`agent_configure`、`agent_retire` 与 `agent_restore` 都带有 `requestId`。创建和配置以 `{ id, permission }` 条目列出 `plugins`，其权限不得超过调用者自己的权限，请求不携带角色、自主级别或预算。`agent_retire` 返回被撤销的内容，`agent_restore` 返回必须重新授予的内容。 挂载自主级别服务时，插件还会把 `classifyCantiluneCall` 注册为 Cantilune `canti_*`、项目与数据工具的分类器，因此读取为 `read`，每个变更操作采用其[操作目录](../../workspace/cantilune-tools/README.zh.md)行的动作类别。

#### Token 影响

每个结果是紧凑的 JSON；退役或恢复会列出少量条目。

#### KV Cache 影响

每个结果追加到 Session，不改变已有消息。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **没有提案工具。** 常驻 Agent 无法通过工具请求修改章程。所有者通过常驻档案控制器编辑智能体。

<a id="dev-note"></a>
### 开发备注

注册表负责章程验证和已存储的修订。读取工具持有效果证明，使自治策略可将其归类为读取。
