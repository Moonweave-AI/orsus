---
description: "深度研究工作流引擎与引用验证器：子问题规划、广度优先网页与学术检索、多通道阅读、基于证据账本的主张提取、独立来源验证、矛盾标注与带引用报告生成。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-deep-research

[English](README.md) | 中文

## 概述

在 `ctx.web`、`ctx.scholar`、浏览器阅读器与 S2-10 文档解析器之上执行结构化深度研究，将每条主张及其原文摘录写入 `ctx.evidence`，按配置的独立来源数量核验主张，显式标注来源矛盾，并在 `ctx.verifiers` 中注册 `'citation'` 验证器。本包还提供面向 `ctx.workflowEngine` 的可复用工作流模板与内部带引用报告评分表。当开放性问题需要多来源交叉验证、显式披露分歧，并拒绝原文不支持的引用时选用本包。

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

### 何时选用

当研究结论必须由原文摘录支撑、经过多个独立来源交叉验证，并在呈现前通过引用验证器检查时选用本包。加载本插件前需先挂载 `@moonweaveai/cantilune-experimental-evidence`；按需挂载 `@moonweaveai/cantilune-experimental-verify`、`@moonweaveai/cantilune-web` 与 `@moonweaveai/cantilune-experimental-scholar`，以便 `ctx.deepResearch` 使用在线检索、抓取与验证器注册。无论 `ctx.verifiers` 在本插件之前还是之后挂载，`'citation'` 验证器都会自动注册并在卸载时干净移除。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-deep-research'
  config:
    maxSubQuestions: 6
    maxDepth: 2
    maxBreadth: 4
    minIndependentSources: 2
    timeoutMs: 300000
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxSubQuestions` | `6` | 单次研究在所有广度优先层级下规划的最大子问题数。 |
| `maxDepth` | `2` | 广度优先扩展的最大深度（`1` 仅运行初始子问题；`2` 增加一层跟进扩展）。 |
| `maxBreadth` | `4` | 每个子问题在每个检索后端检查的最大候选结果数。 |
| `maxSourcesPerRun` | `24` | 单次研究去重后读取来源的总上限。 |
| `minIndependentSources` | `2` | 将主张标记为 `supported` 所需的最少不同独立来源数。 |
| `maxClaimsPerSource` | `8` | 从单个已读来源提取的最大主张数。 |
| `maxExcerptChars` | `1000` | 记录在主张来源上的最长原文摘录字符数。 |
| `maxDocumentChars` | `200000` | 从单个抓取页面、浏览器渲染或解析文档保留的最大字符数。 |
| `timeoutMs` | `300000` | 单次研究的协作超时预算（毫秒）。 |
| `scholarSources` | `[openalex, semantic-scholar, arxiv]` | 当 `ctx.scholar` 已挂载时参与检索的学术后端列表。 |
| `citationSupportThreshold` | `0.45` | 确定性引用匹配认定摘录支持引用句所需的最小关键词覆盖分。 |
| `citationMinKeywordLength` | `3` | 确定性引用匹配考虑的最小词元长度。 |
| `rubricPassScore` | `0.75` | 通过内部带引用报告评分表所需的最小加权得分。 |
| `workflowMaxTotalAgents` | `12` | 工作流模板中声明的子智能体数量上限。 |
| `subagentProvider` | `spawn` | 工作流模板中声明的子智能体提供者名称。 |

未知配置键、非正数限制、重复或不支持检索的 `scholarSources` 项，或 `minIndependentSources > maxSourcesPerRun`，都会在 `ctx.deepResearch` 挂载之前于加载阶段直接失败。

### 运行深度研究

```ts
import type { Context } from '@moonweaveai/cordis'
import { EvidenceActorId } from '@moonweaveai/cantilune-experimental-evidence'
import { SessionId } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-experimental-deep-research'

declare const ctx: Context

const report = await ctx.deepResearch.run({
  query: 'What efficiency did perovskite-silicon tandem cells achieve and how stable are they?',
  createdBy: { kind: 'resident', id: EvidenceActorId('researcher-1') },
  session: SessionId('session-1'),
  seq: 4,
  cwd: '/workspace',
  asOf: '2025-01-01',
})

// report.markdown cites recorded ClaimIds; report.contradictions marks disagreements;
// report.citationVerification and report.rubric report verification status.
```

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

**六阶段流水线。** `DeepResearchServiceImpl.run()` 先根据部署上限校验输入与单次限额，然后在统一取消信号（调用方中止、协作超时与服务释放）下依次执行六个有界阶段：子问题规划、面向 `web_search` 与 `ctx.scholar` 的广度优先检索与跨后端去重、多通道阅读（面向文件/PDF 的 `document-parser`、带 `browser` 回退的 `web_fetch` 以及学术 `abstract` 回退）、写入 `ctx.evidence` 的原文主张提取、独立来源数量验证与矛盾标注，以及带引用验证与评分表评估的结构化报告生成。

**独立来源与矛盾检测。** `deriveOriginKey` 会把同一域名下的多个 URL 归一为同一个来源键、按注册前缀归并 DOI 并规范化 arXiv 版本号，因此同一站点上的多篇文章不会误满足 `minIndependentSources`。当关联来源在极性、方向反义词或数值断言上相互冲突时，系统会建立 `contradicts` 链接，在 `ctx.evidence` 中将主张状态更新为 `contradicted`，并在 `report.contradictions` 与 Markdown 的 `## Contradictions` 节中显式呈现。

**引用验证器。** 通过 `ctx.inject(['verifiers'], ...)` 以 `'citation'` 类型挂载，验证器检查每个被引用的 `ClaimId` 存在且未撤回、每个被引用的 `SourceId` 已关联、摘录非空且在提供 `sourceText` 时原文存在、句子断言的数值与摘录一致、极性与方向词不冲突，且内容词覆盖度达到 `citationSupportThreshold`。可注入可选的 `CitationJudgePort` 在确定性检查之上叠加模型语义蕴含评审。

| 源文件 | 作用 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.deepResearch`：六阶段流水线、生命周期释放与报告生成 |
| [`src/citation-verifier.ts`](src/citation-verifier.ts) | 注册到 `ctx.verifiers` 的 `'citation'` 验证器及直接验证辅助函数 |
| [`src/ports.ts`](src/ports.ts) | 基于 Cordis 服务与可注入端口的检索、`web_fetch`、浏览器与 S2-10 文档解析适配 |
| [`src/planner.ts`](src/planner.ts) | 确定性子问题规划器、BFS 扩展器、定位符规范化与来源独立键推导 |
| [`src/extractor.ts`](src/extractor.ts) | 原文主张提取器、跨来源聚类与矛盾检测器 |
| [`src/rubric.ts`](src/rubric.ts) | 内部带引用报告评分表评估器 |
| [`src/workflow-template.ts`](src/workflow-template.ts) | 面向 `ctx.workflowEngine` 的可复用 `WorkflowMeta` 与脚本模板 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [证据账本子系统](../../../docs/subsystems/evidence.zh.md)：`ctx.deepResearch` 写入的主张、来源、关联与状态历史。
- [验证器注册表子系统](../../../docs/subsystems/verify.zh.md)：`'citation'` 结论如何通过 `ctx.verifiers` 记录。

<a id="model-experience"></a>
## 模型体验

### 深度研究服务与引用验证器

#### 模型看到什么

本包不注册系统提示词文本，也不注册独立的模型工具。当调用方通过 `ctx.workflowEngine` 启动 `buildWorkflowStartRequest()` 生成的工作流时，子智能体会收到受配置上限约束（`maxSubQuestions`、`minIndependentSources`、可选 `asOf` 截止日期）的阶段提示词与结构化 JSON 模式。失败以带稳定错误码的 `DeepResearchError`（`DEEP_RESEARCH_TIMEOUT`、`DEEP_RESEARCH_ABORTED`、`DEEP_RESEARCH_BUDGET_EXCEEDED`、`DEEP_RESEARCH_CITATION_FAILED`）抛出，消息不包含凭据或主机路径。

#### Token 影响

对系统提示词与工具模式没有直接的 token 影响。在 `ctx.workflowEngine` 上执行工作流模板会派生受 `workflowMaxTotalAgents` 约束的子会话；直接调用默认确定性规划器与提取器的 `ctx.deepResearch.run()` 不增加模型 token。

#### KV 缓存影响

本包不追加或修改系统提示词或先前的会话消息，因此现有提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **默认规划器与提取器为确定性实现。** 内置的 `QueryPlannerPort` 与 `ClaimExtractorPort` 采用词法规则且不调用模型，以保证单元测试与离线语料评测完全确定；需要模型驱动综合的部署可注入自定义端口，或通过 `ctx.workflowEngine` 执行 `workflowTemplate`。
- **浏览器与 S2-10 文档解析端口采用注入方式。** `ctx.deepResearch` 自动连接 `ctx.web` 与 `ctx.scholar`，同时接受 `BrowserReadPort` 与 `DocumentParserPort` 覆盖以对接浏览器与 `env-docparse-*` MCP 服务。
- **确定性引用检查基于词法与数值规则。** 数值、极性、反义词与词干覆盖检查可在无模型条件下稳定拦截无依据摘录、数值篡改与结论反转，但细微语义蕴含仍需配置 `CitationJudgePort`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
