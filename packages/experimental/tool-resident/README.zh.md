---
description: "让常驻 Agent 读取当前章程并提交草案供人工审核的工具。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-tool-resident

[English](README.md) | 中文

## 概述

为常驻 Agent 提供读取当前章程和提交人工审核草案的两个工具。调用 Session 必须绑定到未归档的常驻 Agent。草案与已生效修订单独存储。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

将此工具包与[常驻 Agent 注册表](../resident/README.zh.md)和工具注册表一起挂载。工具使用 `ctx.residentCharters`。此包无需配置。

```yaml
- id: tool-resident
  name: '@moonweaveai/dsh-experimental-tool-resident'
```

<a id="understand-the-implementation"></a>
## 了解实现

工具参数不含常驻 Agent id。注册表使用调用 Agent 的 Session id 查询持久化线程，拒绝未绑定的 Session 和已归档的常驻 Agent。工具将紧凑的 JSON 写入日志结果。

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

### 提议修改章程

#### 模型可见内容

`resident_charter_propose { patch, reason }` 替换候选章程中指定的字段。结果包含提案 id、基础版本和状态 `draft`。生效章程保持当前版本。

#### Token 影响

结果为简短的回执，不含候选章程。

#### KV 缓存影响

结果追加到 Session，已有消息保持原样。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **草案生效需要人工审批。** Host 工作流提供审批。审批收件箱路由留待后续实现。
- **取消仅在事务暂存前生效。** 取消调用会在暂存草案写入前停止。已暂存的事务可以完成。

<a id="dev-note"></a>
### 开发备注

注册表负责章程验证和从提案到生效修订的转换。
