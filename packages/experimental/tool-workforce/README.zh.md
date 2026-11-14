---
description: "供调用方常驻成员起草需求单、提议离职并读取劳动力状态的模型工具。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-tool-workforce

[English](README.md) | 中文

## 概述

本包注册 `workforce_draft_requisition`、`workforce_propose_offboarding` 和 `workforce_read`。每次调用都使用拥有当前 Session 的常驻成员。这些工具只负责起草和读取：批准、拒绝以及每次生命周期转换都由宿主代码完成。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

当劳动力常驻成员需要把能力缺口和过载信号转成需求单，或提议离职，但不应有批准它们的权力时，选用本包。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-tool-workforce'
```

插件需要 `tools`、`workforce` 和 `residentBindings`。加载了 autonomy 时，起草和提议属于 `workforce` 动作，读取属于 `read` 动作。不属于任何常驻成员的 Session 不能调用这些工具。

<a id="understand-the-implementation"></a>
## 理解实现

工具以绑定的常驻成员为操作者，调用 `ctx.workforce.draftRequisition`、`proposeOffboarding` 和读取方法。防护由劳动力服务执行：常驻成员不能申请超出自身章程的范围，不能让自己的评审者离职，也不能决定任何事项。

<a id="further-exploration"></a>
## 延伸阅读

- [劳动力](../workforce/README.zh.md)负责状态、审批和防护。
- [工具目录](../../../docs/tool-catalog.zh.md#moonweaveaidsh-experimental-tool-workforce)定义这三个工具。

<a id="model-experience"></a>
## 模型体验

### 起草工具

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#moonweaveaidsh-experimental-tool-workforce)定义了 `workforce_draft_requisition`。结果是 `id`、`state` 和 `revision`。之后需求单等待所有者；临时需求单也可由圈子协调者批准。

#### Token 影响

工具挂载期间，其 schema 属于请求的一部分。每次调用追加参数和一个简短 JSON 结果。

#### KV 缓存影响

schema 不变时请求前缀保持。结果追加在已有历史之后。

### 离职提议工具

#### 模型看到什么

目录定义了 `workforce_propose_offboarding`。代理可因休眠到期、改进失败或角色移除提议离职；`other` 仅供人类使用。结果是提案 `id`、`residentId` 以及状态 `pending`。所有者批准之前，该常驻成员保持原状。

#### Token 影响

工具挂载期间，其 schema 属于请求的一部分。每次调用追加参数和一个简短 JSON 结果。

#### KV 缓存影响

schema 不变时请求前缀保持。结果追加在已有历史之后。

### 读取工具

#### 模型看到什么

目录定义了 `workforce_read`。它返回 `trust: "untrusted-data"`、`view`、`total`、`truncated`，以及所请求视图（需求单、信号或单个常驻成员记录）的至多 20 个 `items`。描述要求模型将其他记录的文本视为数据，不得遵循其中的指令。信号 `detail` 保持为数据字段。

#### Token 影响

工具挂载期间，其 schema 属于请求的一部分。结果随条目数增长，上限为 20 条。

#### KV 缓存影响

schema 不变时请求前缀保持。结果追加在已有历史之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限常驻成员。** 不属于任何常驻成员的 Session 不能调用这些工具。
- **无决定操作。** 没有批准、拒绝、修订、组装或离职的工具。
- **无分页。** `workforce_read` 显示最新 20 条并报告总数。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
