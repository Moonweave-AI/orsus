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
    maxLocatorChars: 2048
    maxFieldChars: 2000
    agentPathPrefixes: ['/workspace']
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxClaimTextChars` | `2000` | 可接受的主张文本最大长度，按 UTF-16 码元计。 |
| `maxExcerptChars` | `4000` | 可接受的来源摘录最大长度，按 UTF-16 码元计。 |
| `maxLocatorChars` | `2048` | 可接受的来源定位符最大长度，按 UTF-16 码元计。 |
| `maxFieldChars` | `2000` | 可接受的 `section`、`figure`、`seed` 或 `command` 文本最大长度，按 UTF-16 码元计。 |
| `agentPathPrefixes` | `['/workspace']` | `file` 或 `dataset` 定位符可以使用的绝对 POSIX 路径前缀，它们表示智能体环境内的路径。其他绝对路径一律作为宿主机路径被拒绝。 |
| `sensitiveParams` | `access_token`、`api_key`、`apikey`、`auth`、`authorization`、`client_secret`、`id_token`、`key`、`passwd`、`password`、`refresh_token`、`secret`、`sig`、`signature`、`token`、`x-amz-credential`、`x-amz-security-token`、`x-amz-signature` | URL 查询与片段参数名（不区分大小写）；出现其中任一个即拒绝该定位符。 |

[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-evidence)列出所有接受的字段。非正数或小数的上限、不是绝对路径或含有 `..` 段的 `agentPathPrefixes` 条目以及未知键会在 `ctx.evidence` 挂载前加载失败。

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

支持性运行缺少任何元组字段时，`addClaim` 与 `linkSource` 会以 `EVIDENCE_RUN_TUPLE_INCOMPLETE` 失败，错误在 `missingFields` 中列出这些字段。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部机制——点击展开</summary>

**内容寻址。** 主张 id 是 `(kind, 去除首尾空白的 text)` 的 SHA-256，来源 id 是 `(kind, 规范化的 locator, contentHash, excerpt, page, section, figure)` 的 SHA-256；`retrievedAt` 不参与计算。地址已存在时，`addClaim` 与 `addSource` 返回已存储的记录，`addClaim` 仍会添加新的关联。主张的状态、置信度、创建者与产生它的事件从不改变 id。`url` 定位符被规范化为不含凭据、也不含类凭据查询或片段参数的绝对 `http` 或 `https` URL，`doi` 定位符去掉 `doi:` 或 `doi.org` 前缀并转为小写，`arxiv` 定位符去掉 `arXiv:` 前缀。`file` 定位符与路径形式的 `dataset` 定位符必须是工作区相对路径，或以某个 `agentPathPrefixes` 条目开头；它们使用 `/` 分隔符，宿主机路径（`/Users/...`、`C:\...`、`~`、`file:`）与含 `..` 段的路径会被拒绝。以 URI 书写的 `dataset` 定位符保持原形，仅去掉凭据。

**运行与元组规则。** 运行是一次事件，因此其 id 在 `recordRun` 存储时生成。字段随实验推进陆续到达：`updateRun` 填充缺失字段、接受相同的值，并以 `EVIDENCE_RUN_FIELD_SET` 拒绝不同的值。元组为 `commit`、`imageDigest`、`lockfileHash`、`seed`、`command`、`datasetHash`、`metricsHash`、`startedAt` 与 `endedAt`；`patchHash` 可选。从 `experiment-run` 来源指向 `result` 主张的每条 `supports` 关联，都在写入它的事务中检查，由 `addClaim`（新主张或已存储主张）与 `linkSource` 执行。新的 `result` 主张还至少需要一条这样的关联，否则以 `EVIDENCE_RUN_SOURCE_REQUIRED` 失败。被引用的运行不完整时以 `EVIDENCE_RUN_TUPLE_INCOMPLETE` 失败，并带上该运行的 `missingFields`；`contradicts` 关联不受限制。运行从不删除、字段只会被补全，因此完整的运行始终完整。

**存储与持久性。** `evidence` 存储域（版本 1）包含 `claims`、`sources`、`claim_sources`（键为 `<claim id>|<source id>|<relation>`）与 `runs` 四张表。多条记录的写入使用同一个原子域事务。卸载后再调用会以 `EVIDENCE_CLOSED` 拒绝，并最后关闭存储域。每条记录在写入前都按其表的持久化模式解析，因此空白的 `verifier`、创建者 id 或 `session` 会使该调用以 `EVIDENCE_INPUT_INVALID` 失败，而不是让存储域在下次加载时无法读取。已存储的来源或关联所指向的运行行或来源行缺失时，读取它的操作以 `EVIDENCE_RUN_NOT_FOUND` 或 `EVIDENCE_SOURCE_NOT_FOUND` 失败。

**导出。** 每次导出读取同一份快照：范围内的主张（全部，或 `claimIds`）、它们的关联、被引用的来源，以及这些来源指向的运行，各自按 id 排序，因此相同的账本导出相同的文档。

| 导出 | 结果 |
|---|---|
| `exportProvJsonLd` | 带内联上下文的 PROV-O JSON-LD：主张与来源是实体，运行是活动，创建者是代理。支持关联为 `wasDerivedFrom`，反驳关联为 `ev:contradictedBy`。上下文不引用任何远程文档。 |
| `exportRoCrate` | RO-Crate 1.2 的 `ro-crate-metadata.json`：描述符、根数据集（名称、描述、`datePublished`、许可）、引用其支持来源的 `CreativeWork` 主张实体、作为 `CreateAction` 的运行、创建者（人类为 `Person`，其他为 `Thing`），以及承载状态、置信度与元组字段的 `PropertyValue` 实体。实体名称按存储原样携带定位符与运行命令。 |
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
- **RO-Crate 校验覆盖 REQUIRED 级别。** 无需密钥的测试在固定的已发布 1.2 上下文上展开导出。可选的 e2e `tests/ro-crate-validator.e2e.ts` 通过 `uvx` 运行 `roc-validator` 0.14.0（`rocrate-validator`，配置 `ro-crate-1.2`），缺少 `uvx` 时跳过；校验器首次使用需要网络。RECOMMENDED 级别的发现（根 `publisher`、许可描述、`Person` 的 ORCID `@id`）未处理。
- **主张保留首个写入者。** 主张 id 是类型与文本的内容地址，因此第二个常驻智能体或会话记录相同文本时得到的是第一条主张，只会新增关联；它自己的产生事件不被存储，关联也不带行为者。`setStatus` 不保留历史，未给出 `verifier` 时会丢弃之前的验证者。在证据工具（S4-4）加入按关联记录的行为者或常驻智能体范围之前，会话日志就是历史。
- **运行命令按存储原样导出。** 账本拒绝定位符中的宿主机路径与类凭据参数，但不会扫描运行的 `command` 或定位到的 `excerpt`；接收它们的工具必须在调用账本前自行脱敏。
- **记录只追加。** 账本不删除任何主张、来源、关联或运行；撤回通过 `retracted` 状态表示。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
