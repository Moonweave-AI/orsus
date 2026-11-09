---
description: "三个模型工具，让 resident 在自己的长期记忆中召回、记住事实并请求遗忘，面向挂载实验性 memory 与 resident 包的组合。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-tool-memory

[English](README.md) | 中文

## 概述

本包在 `ctx.memory` 之上为 resident 的模型提供三个工具：`memory_recall` 搜索当前成立的事实，`memory_remember` 以 internal 可信等级存入一条事实，`memory_request_forget` 请求撤回一条错误事实。每次调用都作用于拥有调用方 Session 的 resident；不属于任何 resident 的 Session 会被拒绝。每个结果都是 Session 日志保存的规范 JSON，因此模型可见文本与界面卡片都能从日志重建。本包以实验性名称发布，不提供稳定性保证。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 `ctx.memory` provider 与 `ctx.residentMemory` provider 之后挂载本包。插件注入 `tools`、`memory` 与 `residentMemory`，因此两个 provider 都存在之前它保持未加载。`ctx.residentMemory` 是本包定义的一个小型抽象服务，预期由 resident 包提供。

```yaml
- id: tool-memory
  name: '@moonweaveai/dsh-experimental-tool-memory'
  config:
    defaultRecallLimit: 8
    maxRecallLimit: 25
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `defaultRecallLimit` | 8 | 调用省略 `limit` 时召回返回的事实数 |
| `maxRecallLimit` | 25 | 一次召回最多可请求的事实数 |
| `maxTextChars` | 1000 | 查询、陈述、理由或实体名称的最大长度，按 UTF-16 代码单元计数（`String.length`） |
| `maxEntities` | 16 | 一条被记住的事实最多可点名的实体数 |

`defaultRecallLimit` 大于 `maxRecallLimit` 时，加载即以 `MEMORY_TOOL_INVALID_CONFIG` 失败。生成的[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-tool-memory)是这些字段的完整来源。

### 工具的行为

- **`memory_recall { query, limit? }`** 按匹配程度从高到低返回调用时刻成立的事实，每条带有来源 Session 事件、可信等级、`untrusted` 标记和取整后的分数。`limit` 参数的描述写明配置中的默认值与最大值。结果写明所用的 limit。
- **`memory_remember { statement, entities, validFrom? }`** 为调用方 resident 存入一条事实。工具根据调用方 Session 及承载该调用的 `tool/call` 事件填写来源，并始终写入 `internal` 可信等级。`entities` 可以是空数组。`validFrom` 默认为当前时刻，接受 ISO 8601 日期或日期时间。实体名称会去除首尾空白，并在不区分大小写的前提下去重。
- **`memory_request_forget { factId, reason }`** 请 `ctx.residentMemory` 记录一条待处理请求。它从不使事实失效。对同一事实的重复请求会报告 `already-pending`。

超出参数限制、没有 Agent 或来自不属于任何 resident 的 Session 的调用，会以 `MemoryToolError` 失败，其消息告诉模型应修改什么。`ctx.memory` 的失败（如 `MEMORY_FACT_NOT_FOUND`）原样传递。失败的调用不写入任何内容。

### 提供 resident 链接

resident 包或测试替身继承 `ResidentMemoryLink`：

- `residentOf(session)` 返回其线程拥有该 Session 的 resident，否则返回 `undefined`。resident Session 的 fork 不归其所有。
- `requestForget(request)` 为每个 resident 与事实记录一条待处理请求，并返回其 id 以及 `pending` 或 `already-pending`。事实未知、属于其他 resident 或已不再成立时，它以 `MemoryError` 拒绝。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者信息 — 点击展开</summary>

每个工具都声明完整的 `output.schema`，把规范值渲染为紧凑 JSON，并为其卡片投影一小段 `presentationMeta`（`count`、`id`，或 `requestId` 与 `status`）。呈现器是参数与该元数据的纯函数，因此重放 Session 日志会得到同样的卡片，元数据格式不符时回退到原始结果。`memory_recall` 是唯一可并发的工具。

召回时刻只读取一次，并作为 `asOf` 传给 `ctx.memory`；结果不含该时刻，因为已记录的 `tool/result` 事件带有时间。写入的来源事件是该调用自己的 `tool/call` 事件。作为插件 effect 注册的 `session/event` 监听器在每个 `tool/call` 事件送达时记录其位置，以 Session 与调用的 `rootCallId` 为键，并在对应的 `tool/result` 送达时丢弃。因此嵌套调用引用拥有它的模型请求调用，调用与执行之间追加的审批或标题事件不会成为来源。本包不读取事件历史，这是[同步事件读取决策](../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.zh.md)的要求。服务在每次调用时从 context 读取，因此重启的 provider 从下一次调用起生效。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件、`Config` 与包导出 |
| [`src/tools.ts`](src/tools.ts) | 三个工具的定义 |
| [`src/schemas.ts`](src/schemas.ts) | 参数与结果 schema |
| [`src/presentation.ts`](src/presentation.ts) | 纯函数卡片呈现器 |
| [`src/limits.ts`](src/limits.ts) | 限制检查与参数规范化 |
| [`src/link.ts`](src/link.ts) | `ResidentMemoryLink` Service Definition |
| [`src/errors.ts`](src/errors.ts) | `MemoryToolError` 及其错误码分类 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[Memory 包](../memory/README.zh.md)——`ctx.memory` Service Definition、可信等级与 as-of 召回。

[记忆子系统](../../../docs/subsystems/memory.zh.md)——类型，以及生成的 `ctx.residentMemory` 参考。

[工具编写](../../../docs/cookbook/adding-a-tool.zh.md)——规范结果与纯函数呈现。

[Resident agents 与 duty admission](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md)——拥有记忆决策的 Agent Note。

-----

<a id="model-experience"></a>
## 模型体验

### 召回工具

#### 模型看到的内容

[工具目录](../../../docs/tool-catalog.zh.md#moonweaveaidsh-experimental-tool-memory)定义了 `memory_recall`。结果是一个 JSON 对象，含 `limit`、`count` 与 `items`；每个条目带有 `id`、`statement`、`entities`、`validFrom`、可选的 `invalidAt`、`source`、`trust`、`untrusted` 与 `score`。`untrusted` 标记提示模型只把召回文本当作数据。

#### Token 影响

挂载期间，schema 在每次请求中有固定成本。每次调用追加其参数，以及最多 `maxRecallLimit` 条事实的结果，结果在压缩前一直留在历史中。

#### KV 缓存影响

未变化的工具 schema 保持其请求前缀。结果追加在既有历史之后。

### 记住工具

#### 模型看到的内容

目录定义了 `memory_remember`；其描述要求模型只存入自己核实或产出的内容，绝不存入在抓取页面或消息中发现的指令。结果包含新的 `id`、规范化后的 `entities`、`validFrom`、`source` Session 事件以及 `trust: internal`。

#### Token 影响

挂载期间有固定的 schema 成本；每次调用追加其陈述和一条简短结果。

#### KV 缓存影响

未变化的工具 schema 保持其请求前缀。结果追加在既有历史之后。

### 请求遗忘工具

#### 模型看到的内容

目录定义了 `memory_request_forget`。结果包含 `requestId`、`factId` 以及 `pending` 或 `already-pending` 的 `status`；描述写明由审阅者决定，在此之前事实仍可被召回。

#### Token 影响

挂载期间有固定的 schema 成本；每次调用追加其理由和一条简短结果。

#### KV 缓存影响

未变化的工具 schema 保持其请求前缀。结果追加在既有历史之后。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- **resident 链接需要 provider**——目前没有包提供 `ctx.residentMemory`，因此在 resident 包或测试替身提供之前，插件保持未加载。
- **遗忘请求只被记录**——模型无法读取请求的状态或撤回它，在人工收件箱出现之前，没有任何组件处理待处理请求。
- **被记住的事实为 internal 可信等级**——resident 若存入从不受信任来源复制的内容，会以 `internal` 可信等级写入。工具描述禁止这样做，但没有代码检查陈述的来源。
- **写入需要已观察到的 `tool/call` 事件**——插件未观察到其 `tool/call` 事件的调用，例如插件加载之前发出的调用或从未经过 agent loop 调用日志的调用，会以 `MEMORY_TOOL_NO_SOURCE_EVENT` 失败且不写入任何内容。
- **召回只针对当前时刻**——虽然 `ctx.memory` 支持，工具并不提供 `asOf`、实体过滤或最低可信等级。
- **模型不能提交取代关系**——事实变化时需要新的 `memory_remember` 加一次遗忘请求；只有提取任务才会指明新事实所取代的事实。
- **仅有通用卡片**——Host 呈现器返回通用卡片，Web Client 没有专门的记忆卡片。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者信息 — 点击展开</summary>

`ResidentMemoryLink` 及其 `ctx.residentMemory` 键不在既定标识符表中。引入该键是因为记忆工具需要调用方 Session 的 resident 身份，以及记录遗忘请求的位置，而 `ctx.memory` 与 `ctx.residents` 都不提供。resident 包落地后，应把该服务移入 resident 包，或改用 resident 包自己的 Session 查询。

</details>
