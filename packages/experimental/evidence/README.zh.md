---
description: "内容寻址的主张与来源、约束结果主张的运行可复现元组，以及 PROV-O、RO-Crate 1.2、BibTeX 与 CSL JSON 导出的主张账本。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-evidence

[English](README.md) | 中文

## 概述

记录每条主张的来历。主张与来源按内容寻址，同一内容记录两次只存储一份。`result` 主张必须引用一个 `experiment-run` 来源，且该运行持有完整的可复现元组，否则被拒绝。账本从同一份存储状态导出 PROV-O JSON-LD、RO-Crate 1.2 元数据文档、BibTeX 与 CSL JSON。当智能体报告的数字、引文或实验结果需要读者能够追溯和复现时，选用本包。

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

当主张需要持久的来源记录时选择本包：带页码与图的文献主张、带数据的测量数字，或带产出运行的结果。加载插件前需先挂载 `@moonweaveai/dsh-storage-domain`。本包不注册模型工具；后续工作包会添加调用 `ctx.evidence` 的工具。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-evidence'
  config:
    maxClaimTextChars: 2000
    maxExcerptChars: 4000
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxClaimTextChars` | `2000` | 可接受的主张文本最大长度，按 UTF-16 码元计。 |
| `maxExcerptChars` | `4000` | 可接受的来源摘录最大长度，按 UTF-16 码元计。 |

[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-evidence)列出所有接受的字段。非正数或小数的上限以及未知键会在 `ctx.evidence` 挂载前加载失败。

### 记录结果并导出

```ts
import type { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/dsh-session'
import { hashContent } from '@moonweaveai/dsh-experimental-evidence'
import type {} from '@moonweaveai/dsh-experimental-evidence'

declare const ctx: Context

const run = await ctx.evidence.recordRun({ command: 'python train.py --seed 7', seed: '7' })
await ctx.evidence.updateRun(run.id, {
  commit: 'a'.repeat(40),
  imageDigest: `sha256:${'b'.repeat(64)}`,
  lockfileHash: hashContent('uv.lock'),
  datasetHash: hashContent('dataset'),
  metricsHash: hashContent('metrics.json'),
  startedAt: 1_700_000_000_000,
  endedAt: 1_700_000_060_000,
})
const runSource = await ctx.evidence.addSource({ kind: 'experiment-run', locator: run.id, contentHash: hashContent('metrics.json') })
const claim = await ctx.evidence.addClaim({
  text: 'Accuracy is 90.8 on the held-out set.',
  kind: 'result',
  confidence: 0.95,
  createdBy: { kind: 'resident', id: 'researcher-1' },
  session: SessionId('session-1'),
  seq: 12,
  sources: [{ sourceId: runSource.id }],
})

const prov = ctx.evidence.exportProvJsonLd({ claimIds: [claim.id] })
const crate = ctx.evidence.exportRoCrate({
  name: 'Held-out accuracy',
  description: 'The run behind one reported number.',
  license: { id: 'https://creativecommons.org/licenses/by/4.0/', name: 'CC BY 4.0' },
})
```

运行缺少任何元组字段时，`addClaim` 会以 `EVIDENCE_RUN_TUPLE_INCOMPLETE` 失败，错误在 `missingFields` 中列出这些字段。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部机制——点击展开</summary>

**内容寻址。** 主张 id 是 `(kind, 去除首尾空白的 text)` 的 SHA-256，来源 id 是 `(kind, 规范化的 locator, contentHash, excerpt, page, section, figure)` 的 SHA-256；`retrievedAt` 不参与计算。地址已存在时，`addClaim` 与 `addSource` 返回已存储的记录，`addClaim` 仍会添加新的关联。主张的状态、置信度、创建者与产生它的事件从不改变 id。`url` 定位符被规范化为不含凭据的绝对 `http` 或 `https` URL，`doi` 定位符去掉 `doi:` 或 `doi.org` 前缀并转为小写，`arxiv` 定位符去掉 `arXiv:` 前缀。

**运行与元组规则。** 运行是一次事件，因此其 id 在 `recordRun` 存储时生成。字段随实验推进陆续到达：`updateRun` 填充缺失字段、接受相同的值，并以 `EVIDENCE_RUN_FIELD_SET` 拒绝不同的值。元组为 `commit`、`imageDigest`、`lockfileHash`、`seed`、`command`、`datasetHash`、`metricsHash`、`startedAt` 与 `endedAt`；`patchHash` 可选。`result` 主张的 `addClaim` 在写入主张的同一事务中检查所引用的、支持该主张的 `experiment-run` 来源。任一被引用的运行完整即接受；未引用任何运行来源时以 `EVIDENCE_RUN_SOURCE_REQUIRED` 失败；否则针对第一个被引用的运行以 `EVIDENCE_RUN_TUPLE_INCOMPLETE` 失败。运行从不删除，因此完整的运行始终完整。检查在主张创建时执行；对已存储主张重复调用 `addClaim` 只添加关联。

**存储与持久性。** `evidence` 存储域（版本 1）包含 `claims`、`sources`、`claim_sources`（键为 `<claim id>|<source id>|<relation>`）与 `runs` 四张表。多条记录的写入使用同一个原子域事务。卸载后再调用会以 `EVIDENCE_CLOSED` 拒绝，并最后关闭存储域。已存储的来源或关联所指向的运行行或来源行缺失时，读取它的操作以 `EVIDENCE_RUN_NOT_FOUND` 或 `EVIDENCE_SOURCE_NOT_FOUND` 失败。

**导出。** 每次导出读取同一份快照：范围内的主张（全部，或 `claimIds`）、它们的关联、被引用的来源，以及这些来源指向的运行，各自按 id 排序，因此相同的账本导出相同的文档。

| 导出 | 结果 |
|---|---|
| `exportProvJsonLd` | 带内联上下文的 PROV-O JSON-LD：主张与来源是实体，运行是活动，创建者是代理。支持关联为 `wasDerivedFrom`，反驳关联为 `ev:contradictedBy`。上下文不引用任何远程文档。 |
| `exportRoCrate` | RO-Crate 1.2 的 `ro-crate-metadata.json`：描述符、根数据集（名称、描述、`datePublished`、许可）、引用其支持来源的 `CreativeWork` 主张实体、作为 `CreateAction` 的运行，以及承载状态、置信度与元组字段的 `PropertyValue` 实体。 |
| `exportBibTeX`、`exportCslJson` | 每个 `doi`、`arxiv`、`url` 或 `dataset` 来源对应一条 `@misc` 条目或 CSL 项，键取自来源 id 前缀。账本不存储文献元数据，因此标题回退为定位符。 |

| 源文件 | 职责 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.evidence`：记录、元组规则、关联、状态、快照 |
| [`src/ids.ts`](src/ids.ts) | 品牌化 id、内容地址、类型词表 |
| [`src/locator.ts`](src/locator.ts) | 各来源类型的定位符语法 |
| [`src/run-tuple.ts`](src/run-tuple.ts) | 运行缺失字段检查 |
| [`src/prov.ts`](src/prov.ts)、[`src/ro-crate.ts`](src/ro-crate.ts)、[`src/bibliography.ts`](src/bibliography.ts) | 各导出投影 |
| [`src/schema.ts`](src/schema.ts) | 持久化模式与 `evidence` 域 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [证据子系统](../../../docs/subsystems/evidence.zh.md)：记录类型、元组规则、导出，以及生成的 `ctx.evidence` Cordis API 参考。

<a id="model-experience"></a>
## 模型体验

### 证据账本

#### 模型看到什么

本包不注册任何提示文本或模型工具。向模型呈现账本拒绝信息的调用方使用结构化错误：稳定的 `code`（如 `EVIDENCE_RUN_TUPLE_INCOMPLETE`）、只含字段与 id 而不含宿主机路径或定位符的消息，以及运行不完整时的 `missingFields` 列表。

#### Token 影响

对提示词与工具模式无直接 token 影响。拒绝仅在失败工具结果中增加其错误文本。

#### KV 缓存影响

本包不追加或修改任何系统提示词或既有会话消息，因此已有提示词前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **尚无模型工具。** `evidence_add`、`evidence_link`、`evidence_verify` 与 `evidence_query` 属于独立工作。在它们落地之前，只有同进程调用方写入账本，且账本写入不会记录到会话；产生它的事件通过 `session` 与 `seq` 引用。
- **没有文献元数据。** 来源只存储定位符、哈希与定位到的段落，不存标题或作者。在学术元数据来源补全之前，BibTeX 与 CSL 条目以定位符作为标题。
- **RO-Crate 输出只有元数据文档。** 导出把来源与运行列为带网络标识或片段标识的上下文实体，不写出任何数据文件。
- **没有覆盖 RO-Crate 1.2 的 JavaScript 校验器。** 测试直接检查 1.2 文档规则，并在一个定义了导出所用全部术语的替代上下文上展开 JSON-LD；该术语列表未与已发布的 1.2 上下文逐项比对。
- **记录只追加。** 账本不删除任何主张、来源、关联或运行；撤回通过 `retracted` 状态表示。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
