---
description: "内容寻址的主张与来源、约束结果主张的运行可复现元组，以及 PROV-O、RO-Crate 1.2、BibTeX 与 CSL JSON 导出的主张账本。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-evidence

[English](README.md) | 中文

## 概述

记录每条主张的来历。主张与来源按内容寻址，同一内容记录两次只存储一份。`result` 主张必须引用一个 `experiment-run` 来源，且该运行持有完整的可复现元组，否则被拒绝。账本从同一份存储状态导出 PROV-O JSON-LD、RO-Crate 1.2 元数据文档、BibTeX 与 CSL JSON。四个模型工具 `evidence_add`、`evidence_link`、`evidence_verify` 与 `evidence_query` 让智能体记录主张、关联来源、重新核对来源并撤回主张。当智能体报告的数字、引文或实验结果需要读者能够追溯和复现时，选用本包。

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

当主张需要持久的来源记录时选择本包：带页码与图的文献主张、带数据的测量数字，或带产出运行的结果。加载插件前需先挂载 `@moonweaveai/orsus-storage-domain`。挂载 `ctx.tools` 时，插件还会注册[模型工具与核验](#model-tools-and-verification)中描述的四个证据工具。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-evidence'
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
| `sensitiveParams` | `access_token`、`api_key`、`apikey`、`auth`、`authorization`、`client_secret`、`id_token`、`key`、`passwd`、`password`、`refresh_token`、`secret`、`sig`、`signature`、`token`、`x-amz-credential`、`x-amz-security-token`、`x-amz-signature` | URL 查询与片段参数名（不区分大小写）；出现其中任一个即拒绝该定位符。同名的 `NAME=value` 赋值与运行命令中的 `--name value` 参数，其值会被替换为 `[REDACTED]`。 |
| `defaultQueryLimit` | `20` | 调用省略 `limit` 时 `evidence_query` 列出的主张数。 |
| `maxQueryLimit` | `50` | 一次 `evidence_query` 最多列出的主张数，不得小于 `defaultQueryLimit`。 |
| `queryTextChars` | `300` | `evidence_query` 为每条列出的主张显示的主张文本字符数。 |
| `maxToolSources` | `8` | 一次 `evidence_add` 最多引用、一次 `evidence_verify` 最多核对的来源数。 |
| `verifyTimeoutMs` | `600000` | 一次 `evidence_verify` 的协作式时间预算，单位毫秒。 |
| `maxVerifyBytes` | `4000000` | `evidence_verify` 读取的最大文件，单位字节。 |
| `maxVerifyChars` | `400000` | `evidence_verify` 从一个已获取页面转换的最大字符数。 |

[配置目录](../../../docs/config-catalog.zh.md#moonweaveaiorsus-experimental-evidence)列出所有接受的字段。非正数或小数的上限、高于 `maxQueryLimit` 的 `defaultQueryLimit`、不是绝对路径或含有 `..` 段的 `agentPathPrefixes` 条目以及未知键会在 `ctx.evidence` 挂载前加载失败。

### 记录结果并导出

```ts
import type { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/orsus-session'
import { EvidenceActorId, hashContent } from '@moonweaveai/orsus-experimental-evidence'
import type {} from '@moonweaveai/orsus-experimental-evidence'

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
  createdBy: { kind: 'resident', id: EvidenceActorId('researcher-1') },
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

支持性运行缺少任何元组字段时，`addClaim` 与 `linkSource` 会以 `EVIDENCE_RUN_TUPLE_INCOMPLETE` 失败，错误在 `missingFields` 中列出这些字段。`linkSource` 接收 `{ claimId, sourceId, actor }` 并把 `actor` 记为该关联的 `linkedBy`；`setStatus(claimId, status, { actor, verifier?, confidence?, note? })` 向 `statusHistory(claimId)` 追加一条记录。

<a id="model-tools-and-verification"></a>
### 模型工具与核验

| 工具 | 作用 |
|---|---|
| `evidence_add` | 记录一条主张，最多附 `maxToolSources` 个来源。`file` 或 `url` 来源携带 `evidence_verify` 之后会核对的逐字摘录。`experiment-run` 来源指明一条已记录的运行，或用 `run` 描述一条。 |
| `evidence_link` | 把已存储或新的来源以 `supports` 或 `contradicts` 关联到主张。 |
| `evidence_verify` | 对照来源核对主张并记录裁决；带 `retract` 与 `reason` 时撤回主张。 |
| `evidence_query` | 按文本、类型、状态或会话列出主张，或返回一条主张及其来源、运行与状态历史。 |

每个工具代表一个行为者：挂载 `ctx.residentMemory` 时为拥有调用会话的常驻智能体，否则为会话本身。该行为者被存为主张的创建者、每个关联的 `linkedBy` 以及每次状态变更的 `changedBy`。由工具产生的主张引用产生它的已记录 `tool/call` 事件。

`evidence_verify` 通过 `ctx.web` 重新获取每个关联的 `url` 来源，通过 `ctx.fs` 与会话工作目录重新读取每个 `file` 来源，并检查已存储的摘录是否仍然存在（忽略空白差异）；只有内容哈希的来源按哈希比较。它通过 `ctx.evidenceRerunner` 重新运行 `experiment-run` 来源，并把重跑的 metrics 哈希与已存储的哈希比较。裁决由这些检查得出：被确认的 `contradicts` 来源或 metrics 哈希不同的重跑把主张标记为 `contradicted`；否则，摘录已消失的 `supports` 来源把它标记为 `unverified`，被确认的 `supports` 来源把它标记为 `supported`。无法获取的来源报告为 `unchecked`，不参与裁决；没有任何检查能裁决时，不记录状态变更。每次记录的变更保存核验者（`evidence_verify:` 加所用方法）、置信度、行为者、时间和先前状态。不会删除任何内容：被反驳或被撤回的主张保留其来源与历史，被撤回的主张不再被核验。

来源所需的服务未挂载时，调用以 `EVIDENCE_VERIFY_UNAVAILABLE` 失败，`service` 字段指明 `web`、`fs` 或 `evidenceRerunner`。本仓库目前没有任何包提供 `ctx.evidenceRerunner`，因为分支环境尚不可用，所以在提供方出现之前无法核对 `experiment-run` 来源。已存储命令被脱敏的运行以 `EVIDENCE_VERIFY_COMMAND_REDACTED` 失败，而不是重复一条不同的命令。

**命令脱敏。** 账本存储运行的 `command` 时把类凭据的值替换为 `[REDACTED]`，因此导出、查询和工具结果都不会带有它们。它替换 URL 用户信息、`Bearer` 与 `Basic` 凭据、已公布的令牌格式（`sk-`、`ghp_`、`github_pat_`、`xox`、`AKIA` 前缀），以及名称匹配 `sensitiveParams` 的 `NAME=value` 赋值与 `--name value` 参数。请通过环境变量而不是命令行把机密传给运行，因为被脱敏的命令无法重跑。定位到的 `excerpt` 不做脱敏；它是读者核对的文本，所以智能体不得把机密复制进去。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部机制——点击展开</summary>

**内容寻址。** 主张 id 是 `(kind, 去除首尾空白的 text)` 的 SHA-256，来源 id 是 `(kind, 规范化的 locator, contentHash, excerpt, page, section, figure)` 的 SHA-256；`retrievedAt` 不参与计算。地址已存在时，`addClaim` 与 `addSource` 返回已存储的记录，`addClaim` 仍会添加新的关联。主张的状态、置信度、创建者与产生它的事件从不改变 id。`url` 定位符被规范化为不含凭据、也不含类凭据查询或片段参数的绝对 `http` 或 `https` URL，`doi` 定位符去掉 `doi:` 或 `doi.org` 前缀并转为小写，`arxiv` 定位符去掉 `arXiv:` 前缀。`file` 定位符与路径形式的 `dataset` 定位符必须是工作区相对路径，或以某个 `agentPathPrefixes` 条目开头；它们使用 `/` 分隔符，宿主机路径（`/Users/...`、`C:\...`、`~`、`file:`）与含 `..` 段的路径会被拒绝。以 URI 书写的 `dataset` 定位符保持原形，仅去掉凭据。

**运行与元组规则。** 运行是一次事件，因此其 id 在 `recordRun` 存储时生成。字段随实验推进陆续到达：`updateRun` 填充缺失字段、接受相同的值，并以 `EVIDENCE_RUN_FIELD_SET` 拒绝不同的值。元组为 `commit`、`imageDigest`、`lockfileHash`、`seed`、`command`、`datasetHash`、`metricsHash`、`startedAt` 与 `endedAt`；`patchHash` 可选。从 `experiment-run` 来源指向 `result` 主张的每条 `supports` 关联，都在写入它的事务中检查，由 `addClaim`（新主张或已存储主张）与 `linkSource` 执行。新的 `result` 主张还至少需要一条这样的关联，否则以 `EVIDENCE_RUN_SOURCE_REQUIRED` 失败。被引用的运行不完整时以 `EVIDENCE_RUN_TUPLE_INCOMPLETE` 失败，并带上该运行的 `missingFields`；`contradicts` 关联不受限制。运行从不删除、字段只会被补全，因此完整的运行始终完整。

**存储与持久性。** `evidence` 存储域（版本 1）包含 `claims`、`sources`、`claim_sources`（键为 `<claim id>|<source id>|<relation>`）、`claim_status_changes`（键为 `<claim id>|<index>`）与 `runs` 五张表。关联行存储 `linkedBy`。`addClaim` 写入状态为 `unverified` 的第一条历史记录，`setStatus` 在同一事务中写入主张更新和下一条历史记录。多条记录的写入使用同一个原子域事务。卸载后再调用会以 `EVIDENCE_CLOSED` 拒绝，并最后关闭存储域。每条记录在写入前都按其表的持久化模式解析，因此空白的 `verifier`、创建者 id 或 `session` 会使该调用以 `EVIDENCE_INPUT_INVALID` 失败，而不是让存储域在下次加载时无法读取。已存储的来源或关联所指向的运行行或来源行缺失时，读取它的操作以 `EVIDENCE_RUN_NOT_FOUND` 或 `EVIDENCE_SOURCE_NOT_FOUND` 失败。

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
| [`src/verify-routine.ts`](src/verify-routine.ts)、[`src/redact.ts`](src/redact.ts) | 来源核对与裁决、命令脱敏 |
| [`src/tools.ts`](src/tools.ts)、[`src/tool-plugin.ts`](src/tool-plugin.ts)、[`src/presentation.ts`](src/presentation.ts) | 四个工具、其注册与行为者，以及它们的 UI 呈现 |
| [`src/claim-reports.ts`](src/claim-reports.ts) | 供 `present` 工具使用的 `ctx.claimReports` |
| [`src/read-only-http.ts`](src/read-only-http.ts) | `ReadOnlyHttpClient`：金融和科学连接器共用的只读 HTTP 客户端，带大小限制、速率限制和重试 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [证据子系统](../../../docs/subsystems/evidence.zh.md)：记录类型、元组规则、导出、核验流程，以及生成的 `ctx.evidence` Cordis API 参考。
- [工具包 present](../../deliverables/tool-present/README.zh.md)：随已交付报告展示主张。

<a id="model-experience"></a>
## 模型体验

### 证据工具

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#moonweaveaiorsus-experimental-evidence)定义了 `evidence_add`、`evidence_link`、`evidence_verify` 与 `evidence_query`。schema 告知模型：把支持性段落逐字复制到 `excerpt`；实测结果需要带完整运行的支持性 `experiment-run` 来源；`evidence_verify` 重新获取来源，并在不删除任何内容的前提下把主张标记为 `contradicted` 或 `unverified`；`retract` 撤回主张。结果为 JSON 文本：`evidence_add` 返回主张 id、状态和带 id 的已关联来源；`evidence_verify` 返回先前与新的状态，以及每个来源一条检查（含结果与简短说明）；`evidence_query` 返回主张摘要，或一条带来源、运行与状态历史的主张。被拒绝的调用返回结构化错误：稳定的 `code`（如 `EVIDENCE_RUN_TUPLE_INCOMPLETE` 或 `EVIDENCE_VERIFY_UNAVAILABLE`）、只含字段与缺失服务而不含宿主机路径或定位符的消息，以及运行不完整时的 `missingFields`。运行命令中类凭据的值显示为 `[REDACTED]`。

#### Token 影响

工具挂载期间，四个 schema 为每个请求增加约 8,500 个字符，约 2,100 个 token。一次调用增加其参数和一个 JSON 结果；`evidence_query` 最多显示 `maxQueryLimit` 条主张，每条 `queryTextChars` 个字符，`evidence_verify` 最多核对 `maxToolSources` 个来源。

#### KV 缓存影响

schema 在挂载期间保持静态，也不追加系统提示文本，因此已有前缀仍可复用。结果追加在既有历史之后。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **没有可供重跑的分支环境。** 没有任何包提供 `ctx.evidenceRerunner`，因为分支或派生设施尚不存在。因此 `evidence_verify` 对 `experiment-run` 来源以 `EVIDENCE_VERIFY_UNAVAILABLE` 失败（失败即关闭），在提供方于新分支中重复运行并返回 metrics 哈希之前，结果主张无法重新核验。
- **核验是机械的。** 它检查已存储的摘录是否仍然存在，以及重跑是否复现 metrics 哈希。它不判断摘录是否支持主张，因此摘录完好而周围含义改变时仍会通过。渲染后的网页和解析后的文档可能拆分或重排摘录，使读者仍能找到的文本被报告为 `changed`；摘录应为一个简短的句子。
- **被脱敏的命令无法重跑。** 脱敏基于模式。它会漏掉没有匹配名称或令牌格式的机密，所以不要把机密放进命令行。
- **摘录按给定内容存储。** 账本对运行命令脱敏，但不对定位到的 `excerpt` 脱敏。
- **没有文献元数据。** 来源只存储定位符、哈希与定位到的段落，不存标题或作者。在学术元数据来源补全之前，BibTeX 与 CSL 条目以定位符作为标题。
- **RO-Crate 输出只有元数据文档。** 导出把来源与运行列为带网络标识或片段标识的上下文实体，不写出任何数据文件。
- **RO-Crate 校验覆盖 REQUIRED 级别。** 无需密钥的测试在固定的已发布 1.2 上下文上展开导出。可选的 e2e `tests/ro-crate-validator.e2e.ts` 通过 `uvx` 运行 `roc-validator` 0.14.0（`rocrate-validator`，配置 `ro-crate-1.2`），缺少 `uvx` 时跳过；校验器首次使用需要网络。RECOMMENDED 级别的发现（根 `publisher`、许可描述、`Person` 的 ORCID `@id`）未处理。
- **主张保留首个写入者。** 主张 id 是类型与文本的内容地址，因此第二个常驻智能体或会话记录相同文本时得到的是第一条主张，只会新增关联。每个关联和状态变更都记录各自的行为者，所以其他写入者在历史中仍然可见。
- **记录只追加。** 账本不删除任何主张、来源、关联、运行或状态变更；撤回通过 `retracted` 状态表示。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
