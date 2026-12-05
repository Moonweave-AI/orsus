---
description: "研究循环状态图与转换算子：持久 `campaign` 存储域、Space 镜像、带路径排除的框架转向、手稿驱动消融实验、定向文献探针、带过期级联的声明撤回、最佳优先实验选择、一次性人类检查点、时间截断点钩子以及 `campaign` 模型工具。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-research-loop

[English](README.md) | 中文

## 摘要

将长期科学和实证研究建模为 `campaign` 存储域（`campaigns`、`campaign_nodes`、`campaign_edges`）中的持久状态图，并支持可选的 Space 项目镜像。通过 `ctx.researchLoop` 提供四个非线性研究算子（`pivot_framing`、`spawn_ablation_from_manuscript`、`targeted_literature_probe`、`retract`）、带最佳优先候选选择的分支隔离实验套件、带一次性续接的人类收件箱检查点、跨工具钩子的 `frame.asOf` 时间截断点强制执行（`CUTOFF_VIOLATION`），以及 `campaign` 模型工具。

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

当研究流程需要在不重复提出已证伪路径的前提下转向问题框架、挂起手稿章节直到经过验证的基线与消融实验结果落地、在任意节点挂载定向文献探针、撤回被替代实验并自动级联标记下游章节为过期，或在工具调用上强制执行严格的 `frame.asOf` 时间截断点时，选择本包。加载本插件前需先挂载 `@moonweaveai/dsh-storage-domain`；当 `@moonweaveai/dsh-experimental-evidence`、`@moonweaveai/dsh-experimental-deep-research`、`@moonweaveai/dsh-experimental-scholar`、`@moonweaveai/dsh-experimental-human-inbox`、`@moonweaveai/dsh-experimental-autonomy`、`@moonweaveai/dsh-experimental-workspace-domain`、`@moonweaveai/dsh-jobs` 和 `@moonweaveai/dsh-tools` 挂载时会自动集成。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-research-loop'
  config:
    maxNodesPerCampaign: 500
    maxEdgesPerCampaign: 2000
    maxActiveExperiments: 4
    experimentTimeoutMs: 300000
    probeMaxSources: 8
    probeTimeoutMs: 120000
    checkpointTtlMinutes: 1440
    checkpointInboxSection: research-checkpoint
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxNodesPerCampaign` | `500` | 单个研究活动状态图允许存储的最大节点数。 |
| `maxEdgesPerCampaign` | `2000` | 单个研究活动状态图允许存储的最大有向边数。 |
| `maxActiveExperiments` | `4` | 每个实验套件批次允许并发执行的实验上限。 |
| `experimentTimeoutMs` | `300000` | 单次实验执行的协作超时预算（毫秒）。 |
| `probeMaxSources` | `8` | 单次 `targeted_literature_probe` 最多检查的来源数。 |
| `probeTimeoutMs` | `120000` | 单次定向文献探针的协作超时预算（毫秒）。 |
| `checkpointTtlMinutes` | `1440` | 未答复的检查点收件箱条目过期前的分钟数。 |
| `defaultFallbackApprovers` | `[]` | 当检查点未指定接收者时使用的兜底人类审批主体列表。 |
| `checkpointInboxSection` | `research-checkpoint` | 投递检查点条目时使用的收件箱分区名。 |
| `maxStatusNodes` | `50` | 单次 `campaign` `status` 工具响应最多返回的节点摘要数。 |
| `archiveUrlPrefixes` | Wayback 与 archive.is/ph/today 前缀 | `frame.asOf` 生效期间 `web_fetch` 允许访问的网页归档 URL 前缀列表。 |
| `marketDataToolPrefixes` | `market_`、`finance_`、`edgar_`、`fred_` 等 | 在 `frame.asOf` 下按行情/金融数据工具处理的工具名前缀（不区分大小写）。 |
| `scholarToolPrefixes` | `scholar`、`literature_` | 在 `frame.asOf` 下按学术检索工具处理的工具名前缀（不区分大小写）。 |
| `memoryToolNames` | `['memory_recall']` | 在 `frame.asOf` 下按记忆召回工具处理的工具名列表。 |

若配置中出现未知键、非正整数限制、空白收件箱分区、格式错误的归档 URL 前缀或重复前缀，加载阶段会在打开存储域和注册钩子之前以 `RESEARCH_LOOP_CONFIG_INVALID` 明确失败。

### 驱动研究活动

```ts
import type { Context } from '@moonweaveai/cordis'
import { EvidenceActorId } from '@moonweaveai/dsh-experimental-evidence'
import { SessionId } from '@moonweaveai/dsh-session'
import type {} from '@moonweaveai/dsh-experimental-research-loop'

declare const ctx: Context

const created = await ctx.researchLoop.createCampaign({
  title: 'Sparse Routing Scaling',
  question: 'Does sparse top-2 routing outperform dense scaling under a 1B FLOP budget?',
  asOf: '2024-06-30',
  createdBy: { kind: 'resident', id: EvidenceActorId('researcher-1') },
  session: SessionId('session-1'),
})

const next = ctx.researchLoop.selectNextCandidate(created.campaign.id)
```

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

**持久状态图与 Space 镜像。** `schema.ts` 在 `campaign` 存储域（`CAMPAIGN_SCHEMA_VERSION = 1`）中声明三张经 Zod 校验的表（`campaigns`、`campaign_nodes`、`campaign_edges`），使用带品牌的 `CampaignId`、`CampaignNodeId`、`CampaignEdgeId`、`CheckpointId` 及规范化的 `PathFingerprint`。所有写操作通过有序队列串行化并在 `domain.transaction()` 内提交。挂载 `ctx.workspaceDomain`（或注入自定义 `SpaceMirrorPort`）后，每次提交都会将活动同步到 Space 项目、世界模型页面及节点/边数据库；无头单测环境未挂载 Space 时自动退化为 `noopSpaceMirror`。

**算子与不变量。** `pivotFraming` 创建新的活跃 `frame` 并以 `supersedes` 边指向旧框架，将已证伪分支转换为 `negative-result` 节点，并写入 `excludes` 边；`proposeCandidates`、`addNode` 与 `selectNextCandidate` 都会检查排除边，确保已排除路径不会再被提出或选中。`spawnAblationFromManuscript` 强制要求同时具备 `baseline` 与 `ablation` 角色，将目标 `manuscript-section` 置为 `suspended` 并挂接阻塞实验；`resumeManuscriptSection`（及 `runExperimentSuite` 的自动恢复）仅在全部阻塞实验完成且关联声明均已验证为 `supported` 后才恢复该章节。`targetedLiteratureProbe` 可在任意节点下挂接 `survey` 子节点，在 `frame.asOf` 约束下执行检索并将结果写回父节点。`retract` 通过 `ctx.evidence` 撤回关联声明、将运行与节点标记为 `retracted`，并沿依赖图将所有受影响的 `manuscript-section` 和下游节点级联标记为 `stale`。

**一次性检查点与时间截断点。** `createCheckpoint` 暂停活动并向 `ctx.humanInbox`（或注入的 `CheckpointInboxPort`）投递携带一次性续接令牌的条目。`decideCheckpoint` 在串行变更队列内校验 `status === 'open'`、`consumedAt === undefined` 与 `resumedCount === 0`，对任何重复或并发二次批准均抛出 `RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED`，确保恢复监听器至多触发一次。`cutoff.ts` 在每次激活时通过 `agent.inject()` 注入 `frame.asOf` 上下文（仅复用现有 Session 事件，不新增 Session 事件类型），并注册 `tools/pre-execute` 与 `tools/post-execute` 瀑布流钩子：对未归档或超期请求返回 `CUTOFF_VIOLATION`，并从工具返回列表中丢弃无日期或超期条目。

| 源文件 | 职责 |
|---|---|
| [`src/ids.ts`](src/ids.ts) | 带品牌标识符、规范路径指纹及封闭枚举集合 |
| [`src/errors.ts`](src/errors.ts) | 结构化 `ResearchLoopError` 与 `CUTOFF_VIOLATION` 错误码 |
| [`src/config.ts`](src/config.ts) | 经校验的 schemastery `Config` 与加载期校验 `resolveResearchLoopSettings` |
| [`src/schema.ts`](src/schema.ts) | `campaign` 存储域（`campaigns`、`campaign_nodes`、`campaign_edges`） |
| [`src/service.ts`](src/service.ts) | `ResearchLoopServiceImpl`：图变更、算子、实验套件、检查点与打包 |
| [`src/cutoff.ts`](src/cutoff.ts) | `frame.asOf` 日历校验、归档日期提取、`agent.inject()` 与工具瀑布流钩子 |
| [`src/mirror.ts`](src/mirror.ts) | 可选 `ctx.workspaceDomain` Space 项目/页面/数据库镜像适配器 |
| [`src/tool.ts`](src/tool.ts) | `campaign` 模型工具、副作用证明及 `ctx.autonomy` `publish` 动作分类 |
| [`src/presentation.ts`](src/presentation.ts) | `campaign` 工具卡片的纯函数实时与重放呈现器 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [证据账本子系统](../../../docs/subsystems/evidence.zh.md)：`ctx.researchLoop` 写入与撤回的声明、来源、复现元组及状态历史。
- [存储域](../../storage/storage-domain/README.zh.md)：支撑 `campaign` 数据表的事务型 KV 存储域生命周期。

<a id="model-experience"></a>
## 模型体验

### `campaign` 工具与时间截断点钩子

#### 模型可见内容

挂载 `ctx.tools` 后，模型可见单个名为 `campaign` 的工具，支持 `status`、`transition`（`advance`、`pivot_framing`、`spawn_ablation_from_manuscript`、`targeted_literature_probe`、`retract`）、`checkpoint` 与 `package` 四类操作。绑定到设置了 `frame.asOf` 的研究活动的会话在每次激活时会通过 `agent.inject()` 收到一条带截断日期和披露说明的记录上下文，违规工具调用会返回结构化的 `CUTOFF_VIOLATION` 错误。挂载 `ctx.autonomy` 后，`action: 'package'` 会被分类为敏感的 `publish` 动作类别并要求人类审批。

#### Token 影响

注册 `campaign` 仅向模型工具目录增加一个紧凑工具 schema。设置 `frame.asOf` 的会话在每次激活时追加一条四行截断提示；未设置 `frame.asOf` 的活动不增加任何额外消息。

#### KV Cache 影响

`campaign` 工具 schema 在各轮之间保持静态，不破坏系统提示词与工具前缀缓存。时间截断点说明通过标准 `agent.inject()` 用户消息追加，不修改系统提示词或历史轮次。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **发布产物的具体打包器可插拔。** `packageCampaign` 会排除已撤回声明并生成带 `frame.asOf` 披露说明的结构化清单；面向特定会议的 LaTeX 展开、注释清理与 TeX Live 编译通过 `ReleasePackagerPort` 委托给发布打包工作包实现。
- **时间截断点无法消除模型预训练记忆。** 工具钩子在外部检索与记忆工具上严格执行 `frame.asOf`，但报告仍必须保留自动生成的披露说明，因为模型权重中仍可能包含截断日之后的事实。
- **实验执行依赖可注入端口。** 默认分支环境适配器生成确定性的 worktree/snapshot 描述并在存在作业控制器时挂载 `ctx.jobs` 记录；生产环境可通过 `BranchEnvironmentPort` 与 `ExperimentRunnerPort` 接入容器或 worktree 执行器。

<a id="dev-note"></a>
### 开发笔记

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
