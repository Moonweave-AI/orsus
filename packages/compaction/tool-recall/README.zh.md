---
description: "面向智能体开发者的模型侧 history_recall 工具说明：按稳定编号列出会话中被压缩的历史段，并读回某一段的原始消息。"
kind: "package-reference"
---

# @moonweaveai/orsus-tool-recall

[English](README.md) | 中文

## 概述

压缩会用摘要替换较早的消息，但会话日志仍保留原文。挂载本插件后，模型获得一个只读工具 `history_recall`：它按稳定编号列出会话中被压缩的历史段，并以分页转录的形式返回某一段的原始消息。每次召回都是普通的、已记录的工具调用与结果，因此回放和恢复会重现模型读到的完全相同的内容。挂载期间，每次请求多带一个固定的 schema。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当模型需要找回摘要丢掉的细节时，在压缩后端旁挂载本插件。它需要 `ctx.tools` 和 `ctx.sessionQuery`，只读取调用方 agent 自己的会话。随附的 `orsus` 基础配置没有挂载它。

### 最小可用组合

```yaml
- name: '@moonweaveai/orsus-tool-recall'
```

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `pageChars` | `12000` | 单次调用返回的转录最大字符数；更长的历史段通过 `offset` 继续 |
| `maxSegments` | `50` | 单次列表最多显示的历史段数，最新的在最后 |
| `previewChars` | `160` | 列表中每个历史段摘要显示的最大字符数 |

每个字段都必须是正的安全整数，否则插件在加载时失败。生成的[配置目录](../../../docs/config-catalog.zh.md#moonweaveaiorsus-tool-recall)是完整来源。

### 模型可以做什么

| 调用 | 结果 |
|---|---|
| `history_recall` | 每个被压缩的历史段一行：编号、被替换的事件范围、事件数、估计 token 数以及摘要开头 |
| 带 `id` 的 `history_recall` | 该历史段的原始消息，形如 `#<seq> <role>` 的条目，最多 `pageChars` 个字符 |
| 带 `id` 和 `offset` 的 `history_recall` | 下一页，使用上一页返回的 `nextOffset` |

历史段编号就是创建它的 `compaction/*` 事件的 `compactionId`，永不改变：之后的压缩即使遮蔽了较早的检查点，也只会新增一个历史段，较早的编号及其原始消息仍可召回。召回较晚的历史段时，显示的是较早检查点已记录的文本。

### 失败与恢复

不属于调用方会话的已提交压缩的编号会被 `RECALL_UNKNOWN_SEGMENT` 拒绝，无论它从未存在还是属于其他会话。落在转录之外、代理对内部或没有 `id` 的 `offset` 会被 `RECALL_INVALID_OFFSET` 拒绝。没有 agent 的调用方会被 `RECALL_MISSING_AGENT` 拒绝。无法读取会话日志时，模型收到固定消息的 `RECALL_READ_FAILED`，原因只写入内部日志。取消会原样保留。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

该工具是会话日志的纯函数。它通过 `ctx.sessionQuery.observeSession` 以异步读取取得调用方会话的精确切片，并在返回前释放租约；不使用[同步读取弃用](../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.zh.md)所禁止的同步读取方法。该切片暴露完整事件数组，每次调用都会扫描它来重建历史段索引，因为 `ctx.sessionQuery` 不提供只读取某一历史段事件的窗口读取，日志中也没有历史段投影；因此弃用说明中“每次读取只覆盖所请求窗口”的要求尚未满足（见已知限制）。该工具声明 `effect: 'read'`，其结果对 `orsus-experimental-taint` 而言是不可信输入，会在本轮余下部分降低会话信任度，因为被召回的片段可能包含抓取的网页、MCP 结果或其他外部内容。

当一个 `compaction/summary` 事件之后跟着携带相同 `compactionId` 的检查点 `user/message` 时，历史段才存在。替换从未落地的摘要没有替换任何内容，不会列出。转录按表层顺序渲染摘要 `shadowedSeqs` 中每个能派生出消息的事件：文本块原样输出，推理块为 `[reasoning] …`，工具调用为 `[tool-call <name>] <arguments>`，其他块只输出类型名。

召回的文本就是普通 `tool/result` 的内容。其持久化的 `meta` 记录调用种类、历史段编号、页偏移、返回长度和总长度，因此召回已被记录，UI 卡片只需日志即可派生。不新增事件类型，也不改变会话格式版本。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、工具定义与调用流程 |
| [`src/config.ts`](src/config.ts) | 配置 schema、默认值与加载时校验 |
| [`src/segments.ts`](src/segments.ts) | 历史段索引、转录渲染与按字符分页 |
| [`src/output.ts`](src/output.ts) | 规范结果 schema 与面向模型的文本 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [可召回压缩提案](../../../.agents/notes/proposed/feature/2026-07-06-recallable-compaction.zh.md)——完整设计，本包是其中的会话内召回步骤。
- [compaction 接缝](../compaction/README.zh.md)——本工具所暴露编号对应的 `compaction/*` 事件。
- [compaction-basic](../compaction-basic/README.zh.md)——产生历史段的后端。
- [压缩子系统参考](../../../docs/subsystems/compaction.zh.md#segment-recall)——召回词汇与结果。
- [生成的工具目录](../../../docs/tool-catalog.zh.md#moonweaveaiorsus-tool-recall)——模型看到的 schema。

-----

<a id="model-experience"></a>
## 模型体验

### 工具 schema

#### 模型看到什么

模型看到生成的 [`history_recall` schema](../../../docs/tool-catalog.zh.md#moonweaveaiorsus-tool-recall)：可选的 `id` 字符串和可选的 `offset` 整数。描述说明不带参数调用即列出被压缩的历史段。

#### Token 影响

插件挂载期间，每次请求发送一个固定的小型 schema。

#### KV Cache 影响

插件及其配置不变时，前缀保持稳定。

### 工具结果

#### 模型看到什么

列表每个历史段一行，较早的历史段被省略时以计数结尾。召回返回转录页；非末页以一行结尾，给出继续读取所用的 `id` 和 `offset`。

#### Token 影响

每次调用的输出受 `pageChars` 限制，并保留在已记录的历史中，直到之后的压缩将其遮蔽。

#### KV Cache 影响

结果追加在可复用的请求前缀之后，不会使更早的缓存条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **编号靠列表获知**——检查点文本尚未写明其历史段编号，模型通过列表调用获知编号。
- **没有搜索**——工具按编号读取一个历史段，不跨历史段搜索。
- **仅限原始事件**——召回渲染已记录的消息事件，忽略之后的图片省略选择。工具结果渲染时不带调用编号和错误标志，因此对同一工具的两个并行调用无法与各自的结果对应。
- **每次调用读取整份日志**——历史段索引在每次调用时由完整事件数组重建；窗口读取和历史段投影推迟到 `ctx.sessionQuery` 提供只读取选定事件的有界读取之后。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作背景——点击展开</summary>

本开发备注是非权威的工作背景。上面链接的提案还描述了检查点文本中的编号页脚和 `history_search` 工具，本包均未实现。

</details>
