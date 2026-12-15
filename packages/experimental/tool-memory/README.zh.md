---
description: "三个模型工具，让 resident 在自己的长期记忆中召回、记住事实并请求遗忘，面向挂载实验性 memory 与 resident 包的组合。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-tool-memory

[English](README.md) | 中文

## 概述

本包在 `ctx.memory` 之上为 resident 的模型提供三个工具：`memory_recall` 搜索在某一时刻（默认当前）成立的事实、相关的 episode 摘要与矛盾；`memory_remember` 以本轮输入、引用与污点中最低的可信等级存入一条事实（不高于 internal）；`memory_request_forget` 请求撤回一条错误事实。每次调用都作用于拥有调用方 Session 的 resident；其他 Session 会被拒绝。Session 日志保存模型可见的结果和重建界面卡片所需的元数据。本包为实验性，不提供稳定性保证。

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

将本包与 `ctx.memory` provider 及提供 `ctx.residentMemory` 的 [resident 包](../resident/README.zh.md) 一起挂载。`tools`、`memory` 和 `residentMemory` 都可用后，工具才会注册。

```yaml
- id: tool-memory
  name: '@moonweaveai/orsus-experimental-tool-memory'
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
| `defaultTokenBudget` | 1500 | 调用省略 `tokenBudget` 时，召回 bundle 可使用的估算 token 数 |
| `maxTokenBudget` | 8000 | 一次召回最多可请求的估算 token 数 |
| `trustedResultTools` | `[]` | `memory_remember` 引用其结果时，结果可支持 `internal` 事实的工具名 |

`defaultRecallLimit` 大于 `maxRecallLimit`，或 `defaultTokenBudget` 大于 `maxTokenBudget` 时，加载即以 `MEMORY_TOOL_INVALID_CONFIG` 失败。生成的[配置目录](../../../docs/config-catalog.zh.md#moonweaveaiorsus-experimental-tool-memory)是这些字段的完整来源。

### 工具的行为

- **`memory_recall { query, limit?, asOf?, tokenBudget? }`** 返回由 `ctx.memory.compile` 编译的一个 bundle：在 `asOf`（默认为调用时刻）成立且按当时记忆所知的事实：在 `asOf` 之后记录的事实或 episode 即使描述更早的时间也会被排除，在 `asOf` 之后才被撤回的事实仍会出现（此时其 `invalidAt` 不出现），按匹配程度从高到低排列，每条带有来源 Session 事件、可信等级、`untrusted` 标记和取整后的分数；相关的 episode 摘要；所返回事实之间的矛盾；以及 `trustFloor`。`limit` 与 `tokenBudget` 参数的描述写明配置中的默认值与最大值。结果写明所用的 limit、已使用的估算 `tokens`，以及因超出预算而被舍弃的匹配数 `omitted`。`memory_recall` 被证明为读取：除非常驻智能体对本插件的权限是 `write`，该调用要求提供方不记录此次使用，因此被召回的事实不会因此免于衰减。查询仍会发送给提供方，提供方可能把它发送给嵌入服务。当 bundle 的 `trustFloor` 为 `untrusted` 时，工具通过 `ctx.autonomy.noteInput` 把本轮标记为不可信，本轮余下部分的有效自治等级上限为 L1；若无法标记本轮，调用失败且不返回任何内容。
- **`memory_remember { statement, entities, validFrom?, cites?, requestVerified? }`** 为调用方 resident 存入一条事实。工具根据调用方 Session 及承载该调用的 `tool/call` 事件填写来源。存入的可信等级取本轮已接纳输入（`ctx.autonomy.turnInputTrust`）、`cites` 所列每个结果，以及（挂载 `ctx.taint` 时）该调用的污点标签与会话污点级别中最低者，且不高于 `internal`。被引用的结果只有在其工具列于 `trustedResultTools` 且结果不含不可信的召回事实时才是 `internal`；其他被引用的结果（包括 Session 从未记录的调用）会使事实成为 `untrusted`。`requestVerified: true` 通过自治层向 resident 的人类接收人发出确认提案，并以计算出的可信等级存入事实；人类批准该条目后，事实会被替换为 `verified` 副本。没有确认收件箱，或指定了未来的 `validFrom` 时，调用在存入前失败。`entities` 可以是空数组。`validFrom` 默认为当前时刻，接受 ISO 8601 日期或日期时间。实体名称会去除首尾空白，并在不区分大小写的前提下去重。
- **`memory_request_forget { factId, reason }`** 请 `ctx.residentMemory` 记录一条待处理请求。它从不使事实失效。对同一事实的重复请求会报告 `already-pending`。

超出参数限制、没有 Agent 或来自不属于任何 resident 的 Session 的调用，会以 `MemoryToolError` 失败，其消息告诉模型应修改什么。`ctx.memory` 的失败（如 `MEMORY_FACT_NOT_FOUND`）原样传递。失败的调用不写入任何内容，但 `MEMORY_TOOL_CONFIRMATION_FAILED` 例外：新存入的未确认事实会保留，且错误消息会写明其 id。

### 遗忘请求校验

原生召回工具只读取调用 Session 有权访问的工作区作用域。MCP 的 `trace_memory` 使用服务端配置的作用域，提供方返回阅读上下文时，以原文作为文本结果。客户端可在 `structuredContent` 中读取 `sourceEvidence`、`readerReceipt` 和检索记录。MCP 的 `search_memory` 返回作用域内的事实。

独立 MCP 桥接将解析后的可读作用域传给 `get_fact_history`；不透明的事实 id 不授予额外权限。共享历史仍受配置的主体、Space、项目和 resident 作用域限制。

[resident 记忆服务](../../../docs/subsystems/resident.zh.md#ctxresidentmemory--residentmemorylink-abstract-seam) 在读取事实前检查 Session 的归属。缺失、属于其他 resident、尚未生效或已失效的事实均返回同一个 `MEMORY_FACT_NOT_FOUND` 错误。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者信息 — 点击展开</summary>

每个工具都声明完整的 `output.schema`，并为其卡片投影一小段 `presentationMeta`（`count`、`id`，或 `requestId` 与 `status`）。呈现器是参数与该元数据的纯函数，因此重放 Session 日志会得到同样的卡片，元数据格式不符时回退到原始结果。`memory_recall` 是唯一可并发的工具。

召回时刻是 `asOf` 参数，省略时为提供方的当前时刻；结果不含该时刻，因为已记录的 `tool/result` 事件带有时间，参数则带有显式的 `asOf`。写入的来源事件是该调用自己的 `tool/call` 事件。作为插件 effect 注册的 `session/event` 监听器在每个 `tool/call` 事件送达时记录其位置，以 Session 与调用的 `rootCallId` 为键，并在对应的 `tool/result` 送达时丢弃。因此嵌套调用引用拥有它的模型请求调用，调用与执行之间追加的审批或标题事件不会成为来源。本包不读取事件历史，这是[同步事件读取决策](../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.zh.md)的要求。服务在每次调用时从 context 读取，因此重启的 provider 从下一次调用起生效。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件、`Config` 与包导出 |
| [`src/tools.ts`](src/tools.ts) | 三个工具的定义 |
| [`src/schemas.ts`](src/schemas.ts) | 参数与结果 schema |
| [`src/presentation.ts`](src/presentation.ts) | 纯函数卡片呈现器 |
| [`src/limits.ts`](src/limits.ts) | 限制检查与参数规范化 |
| [`src/errors.ts`](src/errors.ts) | `MemoryToolError` 及其错误码分类 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[Memory 包](../memory/README.zh.md)——`ctx.memory` Service Definition、可信等级与 as-of 召回。

[记忆子系统](../../../docs/subsystems/memory.zh.md)——事实模型与 `ctx.memory` 参考。

[工具编写](../../../docs/cookbook/adding-a-tool.zh.md)——规范结果与纯函数呈现。

[Resident agents 与 duty admission](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md)——拥有记忆决策的 Agent Note。

-----

<a id="model-experience"></a>
## 模型体验

### 召回工具

#### 模型看到的内容

[工具目录](../../../docs/tool-catalog.zh.md#moonweaveaiorsus-experimental-tool-memory)定义了 `memory_recall`。使用 Orsus Memory 流水线时，模型会收到提供方已授权的记忆内容，包括预算内的带日期日志和摘录。提供方显式返回空记忆内容时，模型不会收到文本。提供方省略记忆内容时，工具以 JSON 对象呈现结果，含 `limit`、`count`、`trustFloor`、`tokens`、`omitted`、`facts`、`episodes` 与 `contradictions`。每条事实带有 `id`、`statement`、`entities`、`validFrom`、可选的 `invalidAt`、`source`、`trust`、`untrusted` 与 `score`；每个 episode 带有 `id`、`session`、`fromSeq`、`toSeq`、`summary`、`recordedAt`、`trust`、`untrusted` 与 `score`；每个矛盾给出共享的 `entity` 与 `predicate`、`preferred` 事实 id 以及全部成员的 id，这些成员都在 `facts` 中。`untrusted` 标记与 `trustFloor` 提示模型只把召回文本当作数据，`omitted` 大于 0 则提示它调大 `tokenBudget` 后重试。

#### Token 影响

挂载期间，schema 在每次请求中有固定成本。每次调用追加其参数，以及陈述与摘要不超过所请求 token 预算（至多 `maxTokenBudget`）的结果，另加每个条目的固定开销，结果在压缩前一直留在历史中。

#### KV 缓存影响

未变化的工具 schema 保持其请求前缀。结果追加在既有历史之后。

### 记住工具

#### 模型看到的内容

目录定义了 `memory_remember`；其描述要求模型只存入自己核实或产出的内容，绝不存入在抓取页面或消息中发现的指令。结果包含新的 `id`、规范化后的 `entities`、`validFrom`、`source` Session 事件、存入的 `trust`（`internal` 或 `untrusted`），以及请求已验证存储时的 `confirmation` 收件箱条目 id。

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

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **遗忘请求只被记录**——模型无法读取请求的状态或撤回它，在人工收件箱出现之前，没有任何组件处理待处理请求。
- **引用取决于模型的声明**——可信等级取决于本轮输入和 `cites` 所列的调用。模型若在只接收可信输入的一轮中复制页面文本而不引用，仍会存为 `internal`，除非挂载了污点服务，其调用标签与 Session 等级也会降低存储的可信等级。
- **写入需要已观察到的 `tool/call` 事件**——插件未观察到其 `tool/call` 事件的调用，例如插件加载之前发出的调用或从未经过 agent loop 调用日志的调用，会以 `MEMORY_TOOL_NO_SOURCE_EVENT` 失败且不写入任何内容。
- **召回没有实体过滤与最低可信等级**——工具提供 `asOf` 与 token 预算，而 `ctx.memory` 还支持实体与 `minTrust`。
- **token 预算是估算值**——它按提供方的每 token 字符数计算陈述与摘要，不含每个条目的 JSON 开销（id、日期、来源、分数）或任何模型分词器，因此结果比预算更大；`limit` 限制每类条目的数量，工具描述也这样说明。
- **矛盾需要主体与谓词**——只有由提取或用户模型存入、同时带有两者的事实才参与矛盾规则并出现在 `contradictions` 中；`memory_remember` 没有这些参数，因此模型自己的事实不会按规则冲突。
- **标记回合失败仍会记录使用**——bundle 不可信而 `ctx.autonomy.noteInput` 随后拒绝时，调用失败，但 `compile` 已把匹配的事实标记为已使用，这只会推迟它们的衰减。
- **召回同时经自治包标记回合**——bundle 的 `trustFloor` 通过 `ctx.autonomy.noteInput` 标记回合；挂载 `ctx.taint` 时，它从结果读取同一个 `trustFloor` 并降低会话的污点级别。
- **模型不能提交取代关系**——事实变化时需要新的 `memory_remember` 加一次遗忘请求；只有提取任务才会指明新事实所取代的事实。
- **仅有通用卡片**——Host 呈现器返回通用卡片，Web Client 没有专门的记忆卡片。

-----

<a id="dev-note"></a>
### 开发备注

无。
