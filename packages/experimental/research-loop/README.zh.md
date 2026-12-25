---
description: "研究循环状态图、转换算子、手稿打磨流水线与发布打包：持久 `campaign` 存储域、Space 镜像、框架转向、消融实验、定向文献探针、撤回级联、人类检查点、时间截断点、基于声明的 LaTeX 宏、七大期刊会议技能、打磨循环、arXiv/复现仓库/RO-Crate 1.2 打包与审批受控上传。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-research-loop

[English](README.md) | 中文

## 概述

将长期科学研究建模为 `campaign` 存储域（`campaigns`、`campaign_nodes`、`campaign_edges`）中的持久状态图，并支持可选的 Space 项目镜像。通过 `ctx.researchLoop` 提供非线性算子（`pivot_framing`、`spawn_ablation_from_manuscript`、`targeted_literature_probe`、`retract`）、分支隔离实验、人类收件箱检查点、`frame.asOf` 时间截断点钩子（`CUTOFF_VIOLATION`）与 `campaign` 工具。内置基于声明的 LaTeX 手稿流水线（七个会议技能与四审稿人打磨循环）以及需人类审批的发布打包能力，生成经卫生扫描的 arXiv 源码包、洁净复现仓库与 RO-Crate 1.2 描述文件，并以所有者显式授权凭据受控上传至 arXiv、GitHub、Hugging Face Hub、OpenReview 与 Zenodo。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当研究流程需要在不重复提出已证伪路径的前提下转向问题框架、挂起手稿章节直到经过验证的基线与消融实验结果落地、在任意节点挂载定向文献探针、撤回被替代实验并自动级联标记下游章节为过期、在工具调用上强制执行严格的 `frame.asOf` 时间截断点、使用内置会议风格技能运行基于声明校验的 LaTeX 手稿打磨循环，或在严格的人类发布审批与所有者授权凭据约束下组装并上传经卫生扫描的 arXiv 源码包、洁净复现仓库与 RO-Crate 1.2 发布包时，选择本包。加载本插件前需先挂载 `@moonweaveai/orsus-storage-domain`；当 `@moonweaveai/orsus-experimental-evidence`、`@moonweaveai/orsus-experimental-verify`、`@moonweaveai/orsus-experimental-render`、`@moonweaveai/orsus-skill`、`@moonweaveai/orsus-experimental-deep-research`、`@moonweaveai/orsus-experimental-scholar`、`@moonweaveai/orsus-experimental-human-inbox`、`@moonweaveai/orsus-experimental-autonomy`、`@moonweaveai/orsus-experimental-workspace-domain`、`@moonweaveai/orsus-credentials`、`@moonweaveai/orsus-fs`、`@moonweaveai/orsus-subprocess`、`@moonweaveai/orsus-subagent`、`@moonweaveai/orsus-jobs` 和 `@moonweaveai/orsus-tools` 挂载时会自动集成。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-research-loop'
  config:
    maxNodesPerCampaign: 500
    maxEdgesPerCampaign: 2000
    maxActiveExperiments: 4
    experimentTimeoutMs: 300000
    probeMaxSources: 8
    probeTimeoutMs: 120000
    checkpointTtlMinutes: 1440
    checkpointInboxSection: research-checkpoint
    latexCompiler: ['latexmk', '-pdf', '-interaction=nonstopmode', '-halt-on-error']
    polishMaxRounds: 4
    minReviewScore: 0.8
    overfullBoundPt: 5
    manuscriptGeneratedDir: generated
    arxivTexImage: texlive/texlive:TL2023-historic
    arxivCompilerCommand: ['pdflatex', '-interaction=nonstopmode', '-halt-on-error']
    allowedUploadTargets: ['arxiv', 'github', 'huggingface', 'openreview', 'zenodo']
    packageTimeoutMs: 300000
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
| `latexCompiler` | `['latexmk', '-pdf', '-interaction=nonstopmode', '-halt-on-error']` | 每轮手稿构建在环境内执行的 LaTeX 编译器参数前缀（`latexmk` 或 `tectonic`）。 |
| `latexCompileTimeoutMs` | `120000` | 单次 LaTeX 编译步骤的协作超时预算（毫秒）。 |
| `polishMaxRounds` | `4` | 未通过全部阈值时手稿打磨循环允许执行的最大轮次。 |
| `minReviewScore` | `0.8` | 四位审稿人子代理各自通过所需的最低评分（`[0, 1]`）。 |
| `overfullBoundPt` | `5` | `latex-compile-log` 允许的溢出盒子最大点数阈值。 |
| `manuscriptGeneratedDir` | `generated` | 生成基于声明的宏与表格 `.tex` 文件的工作区相对目录。 |
| `reviewerSubagentProvider` | `spawn` | 用于启动四位手稿审稿人子代理的已注册子代理提供者名称。 |
| `reviewerTimeoutMs` | `120000` | 单次审稿人子代理调用的协作超时预算（毫秒）。 |
| `reviewerRoutes` | `{}` | 面向 `novelty-positioning`、`methodology-statistics`、`proofs-equations`、`prose-clarity` 的按角色 `{ provider, model }` 模型路由覆盖。 |
| `arxivTexImage` | `texlive/texlive:TL2023-historic` | 提供 arXiv 兼容 TeX Live 环境的容器镜像标签或摘要。 |
| `arxivCompilerCommand` | `['pdflatex', '-interaction=nonstopmode', '-halt-on-error']` | 在 arXiv 兼容 TeX Live 环境内执行的编译器参数前缀。 |
| `reproExcludedGlobs` | `*.ckpt`、`*.pt`、`*.safetensors`、`checkpoints/**`、`wandb/**`、`tmp/**`、`*.log`、`.env*` 等 | 组装洁净复现仓库时严格排除的通配符模式列表。 |
| `allowedUploadTargets` | `['arxiv', 'github', 'huggingface', 'openreview', 'zenodo']` | 在人类发布审批与所有者授权凭据校验通过后允许上传的外部目标列表。 |
| `packageTimeoutMs` | `300000` | 发布打包编译与上传操作的协作超时预算（毫秒）。 |

若配置中出现未知键、非正整数限制、越界评分或溢出阈值、空白收件箱分区、无效编译器命令或 `arxivTexImage`、`manuscriptGeneratedDir` 路径越界、未知审稿人角色或上传目标、格式错误的归档 URL 前缀或重复列表项，加载阶段会在打开存储域和注册钩子之前以 `RESEARCH_LOOP_CONFIG_INVALID` 明确失败。

### 驱动研究活动

```ts
import type { Context } from '@moonweaveai/cordis'
import { EvidenceActorId } from '@moonweaveai/orsus-experimental-evidence'
import { SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-experimental-research-loop'

declare const ctx: Context

const created = await ctx.researchLoop.createCampaign({
  title: 'Sparse Routing Scaling',
  question: 'Does sparse top-2 routing outperform dense scaling under a 1B FLOP budget?',
  asOf: '2024-06-30',
  createdBy: { kind: 'resident', id: EvidenceActorId('researcher-1') },
  session: SessionId('session-1'),
})

const next = ctx.researchLoop.selectNextCandidate(created.campaign.id)
const neurips = ctx.researchLoop.venueTemplates.neurips
```

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

**持久状态图与 Space 镜像。** `schema.ts` 在 `campaign` 存储域（`CAMPAIGN_SCHEMA_VERSION = 1`）中声明三张经 Zod 校验的表（`campaigns`、`campaign_nodes`、`campaign_edges`），使用带品牌的 `CampaignId`、`CampaignNodeId`、`CampaignEdgeId`、`CheckpointId` 及规范化的 `PathFingerprint`。所有写操作通过有序队列串行化并在 `domain.transaction()` 内提交。挂载 `ctx.workspaceDomain`（或注入自定义 `SpaceMirrorPort`）后，带有 `spaceId` 的研究活动每次提交后，都会通过 Space 自身的操作更新一个 Space 项目、一个世界模型页面以及节点与边各一个数据库，因此访问规则与活动日志照常生效。页面中的“Research state”部分以及带有节点或边 id 的行归镜像所有；其他文字和行从不改动，被人移除的部分也不会重新创建。被拒绝、失败或等待审批的调用记录在 `spaceMirror.failures` 中，在研究活动使该调用发生变化之前不会重复。没有 Space 服务的宿主会记录 `unavailable`。

**算子与不变量。** `pivotFraming` 创建新的活跃 `frame` 并以 `supersedes` 边指向旧框架，将已证伪分支转换为 `negative-result` 节点，并写入 `excludes` 边；`proposeCandidates`、`addNode` 与 `selectNextCandidate` 都会检查排除边，确保已排除路径不会再被提出或选中。`spawnAblationFromManuscript` 强制要求同时具备 `baseline` 与 `ablation` 角色，将目标 `manuscript-section` 置为 `suspended` 并挂接阻塞实验；`resumeManuscriptSection`（及 `runExperimentSuite` 的自动恢复）仅在全部阻塞实验完成且关联声明均已验证为 `supported` 后才恢复该章节。`targetedLiteratureProbe` 可在任意节点下挂接 `survey` 子节点，在 `frame.asOf` 约束下执行检索并将结果写回父节点。`retract` 通过 `ctx.evidence` 撤回关联声明、将运行与节点标记为 `retracted`，并沿依赖图将所有受影响的 `manuscript-section` 和下游节点级联标记为 `stale`。

**一次性检查点与时间截断点。** `createCheckpoint` 暂停活动并向 `ctx.humanInbox`（或注入的 `CheckpointInboxPort`）投递携带一次性续接令牌的条目。`decideCheckpoint` 在串行变更队列内校验 `status === 'open'`、`consumedAt === undefined` 与 `resumedCount === 0`，对任何重复或并发二次批准均抛出 `RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED`，确保恢复监听器至多触发一次。`cutoff.ts` 在每次激活时通过 `agent.inject()` 注入 `frame.asOf` 上下文（仅复用现有 Session 事件，不新增 Session 事件类型），并注册 `tools/pre-execute` 与 `tools/post-execute` 瀑布流钩子：对未归档或超期请求返回 `CUTOFF_VIOLATION`，并从工具返回列表中丢弃无日期或超期条目（包括 `web_search` 的 `sources` 数组以及未标注日期的提供商综合 `content` 字段）。

**手稿流水线、会议风格技能与打磨循环。** `manuscript/macros.ts` 从 `ctx.evidence` 中状态为 `supported` 的声明确定性地生成 `generated/*.tex` 宏定义和表格片段，为每条宏标注 `ClaimId` 与 `RunId`，并明确拒绝缺失、未验证、相矛盾或已撤回的声明。`manuscript/venues.ts` 导出强类型的 `VENUE_TEMPLATES` 注册表（页数上限、单双栏模式、样式文件、引用宏），并在 `ctx.skills` 挂载时加载并注册全部七个内置 `skills/venue-*/SKILL.md` 技能（`venue-neurips`、`venue-icml`、`venue-iclr`、`venue-acl`、`venue-cvpr`、`venue-ieee`、`venue-acm`）。`manuscript/pipeline.ts` 每轮都在环境内经由 `ctx.subprocess` 调用 `latexmk` 或 `tectonic` 编译，通过 `ctx.verifiers` 运行 `latex-compile-log` 与 `latex-claim-consistency`，对每一页 PDF 调用 `ctx.render.render({ kind: 'pdf-page', ... })` 与 `ctx.render.look(...)` 检查视觉缺陷，并在 `manuscript/reviewers.ts` 中按配置的 `reviewerRoutes` 并发调度四位审稿人子代理（`novelty-positioning`、`methodology-statistics`、`proofs-equations`、`prose-clarity`），将各阶段发现持久化为活动图中的 `review` 节点，一旦通过全部阈值或达到 `polishMaxRounds` 立即停止。

**发布打包与受控上传。** `release/arxiv.ts` 展开 `\input`/`\include` 指令（支持内置确定性展开器与 `latexpand` 端口），清除 `%` 注释并保留转义 `\%` 与逐字环境（支持内置清理器与 `arxiv_latex_cleaner`/`ALC-NG` 端口），仅保留 `.bbl` 与实际引用的图表和本地样式文件，在配置的 arXiv TeX Live 环境中编译验证，并运行 `scanArxivPackage`：若发现任何残留 `%` 注释、`.git`/`.DS_Store`/`\pdfinfo`/XMP/EXIF 元数据或未引用文件，立即以 `RESEARCH_LOOP_PACKAGE_DIRTY` 明确失败。`release/repro.ts` 构建洁净复现仓库，严格排除检查点、溢出日志与本地凭据文件，并校验锁文件或 `Dockerfile`、复现脚本、`LICENSE` 及模型/数据集卡片（缺失则以 `RESEARCH_LOOP_REPRO_INCOMPLETE` 失败）。`release/ro-crate.ts` 复用 `ctx.evidence.exportRoCrate` 构造并校验 RO-Crate 1.2 描述文件（`ro-crate-metadata.json`），内嵌活动谱系、`frame.asOf` 截断披露与各发布产物的 SHA-256 摘要。`release/upload.ts` 将面向 `arxiv`、`github`、`huggingface`、`openreview` 与 `zenodo` 的上传严格置于绑定精确包摘要的人类 `publish` 审批（`RESEARCH_LOOP_PUBLISH_UNAPPROVED`）和经 `ctx.credentials` 解析的所有者显式授权非环境凭据（`RESEARCH_LOOP_CREDENTIAL_DENIED`）之后，仅在 `release-package` 节点上持久化不含密钥的上传回执。

| 源文件 | 职责 |
|---|---|
| [`src/ids.ts`](src/ids.ts) | 带品牌标识符、规范路径指纹及封闭枚举集合 |
| [`src/errors.ts`](src/errors.ts) | 结构化 `ResearchLoopError`、发布打包/上传拒绝错误码与 `CUTOFF_VIOLATION` |
| [`src/config.ts`](src/config.ts) | 经校验的 schemastery `Config` 与加载期校验 `resolveResearchLoopSettings` |
| [`src/schema.ts`](src/schema.ts) | `campaign` 存储域（`campaigns`、`campaign_nodes`、`campaign_edges`） |
| [`src/service.ts`](src/service.ts) | `ResearchLoopServiceImpl`：图变更、算子、实验、检查点、打包、上传与手稿接口 |
| [`src/cutoff.ts`](src/cutoff.ts) | `frame.asOf` 日历校验、归档日期提取、`agent.inject()` 与工具瀑布流钩子 |
| [`src/mirror.ts`](src/mirror.ts) | 可选 `ctx.workspaceDomain` Space 项目/页面/数据库镜像适配器 |
| [`src/tool.ts`](src/tool.ts) | `campaign` 模型工具、副作用证明及 `ctx.autonomy` `publish` 动作分类 |
| [`src/presentation.ts`](src/presentation.ts) | `campaign` 工具卡片的纯函数实时与重放呈现器 |
| [`src/manuscript/venues.ts`](src/manuscript/venues.ts) | 强类型会议模板注册表（`VENUE_TEMPLATES`）及七个内置 `skills/venue-*/SKILL.md` 加载器 |
| [`src/manuscript/macros.ts`](src/manuscript/macros.ts) | 带 `ClaimId`/`RunId` 标记的 `generated/*.tex` 声明宏与表格片段生成器 |
| [`src/manuscript/reviewers.ts`](src/manuscript/reviewers.ts) | 按 `reviewerRoutes` 分发的四位独立手稿审稿人子代理 |
| [`src/manuscript/pipeline.ts`](src/manuscript/pipeline.ts) | 环境内编译、`latex-compile-log`、`latex-claim-consistency`、`render(pdf-page)` + `look` 与打磨循环 |
| [`src/release/arxiv.ts`](src/release/arxiv.ts) | arXiv 源码包构建器、LaTeX 展开/清理端口、arXiv TeX Live 编译端口与 `scanArxivPackage` |
| [`src/release/repro.ts`](src/release/repro.ts) | 排除临时产物并校验必备发布文件的洁净复现仓库构建器 |
| [`src/release/ro-crate.ts`](src/release/ro-crate.ts) | 结合 `ctx.evidence`、活动谱系、`frame.asOf` 与 SHA-256 摘要的 RO-Crate 1.2 构建与校验器 |
| [`src/release/upload.ts`](src/release/upload.ts) | 面向 arXiv、GitHub、Hugging Face Hub、OpenReview 与 Zenodo 的审批与凭据门控上传引擎 |
| [`src/release/packager.ts`](src/release/packager.ts) | 将 arXiv、复现仓库与 RO-Crate 1.2 组装接入 `ctx.researchLoop` 的 `DefaultReleasePackager` |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [证据账本子系统](../../../docs/subsystems/evidence.zh.md)：`ctx.researchLoop` 写入与撤回的声明、来源、复现元组、RO-Crate 1.2 导出及状态历史。
- [存储域](../../storage/storage-domain/README.zh.md)：支撑 `campaign` 数据表的事务型 KV 存储域生命周期。
- [凭据接缝](../../credentials/credentials/README.zh.md)：受控发布上传所使用的所有者托管凭据引用与插件凭据记录。

<a id="model-experience"></a>
## 模型体验

### `campaign` 工具、时间截断点钩子与会议风格技能

#### 模型可见内容

挂载 `ctx.tools` 后，模型可见单个名为 `campaign` 的工具，支持 `status`、`create`、`transition`（`add_node`、`advance`、`pivot_framing`、`spawn_ablation_from_manuscript`、`targeted_literature_probe`、`retract`）、`checkpoint` 与 `package` 五类操作。`create` 会把研究活动关联到调用会话所在的 Space，并以该会话的居民或人员的名义写入；`status` 会给出 Space 项目以及所有未能写入的部分。挂载 `ctx.skills` 后，七个内置会议风格技能（`venue-neurips`、`venue-icml`、`venue-iclr`、`venue-acl`、`venue-cvpr`、`venue-ieee`、`venue-acm`）会出现在技能目录中供按需加载。绑定到设置了 `frame.asOf` 的研究活动的会话在每次激活时会通过 `agent.inject()` 收到一条带截断日期和披露说明的记录上下文，违规工具调用会返回结构化的 `CUTOFF_VIOLATION` 错误。挂载 `ctx.autonomy` 后，`action: 'package'` 会被分类为敏感的 `publish` 动作类别并要求人类审批。

#### Token 影响

注册 `campaign` 仅向模型工具目录增加一个紧凑工具 schema，七个会议风格技能在按需加载正文前仅在目录中呈现简短名称与路由说明。设置 `frame.asOf` 的会话在每次激活时追加一条四行截断提示；未设置 `frame.asOf` 的活动不增加任何额外消息。

#### KV Cache 影响

`campaign` 工具 schema 与七个会议风格技能目录条目在各轮之间保持静态，不破坏系统提示词与工具前缀缓存。时间截断点说明通过标准 `agent.inject()` 用户消息追加，不修改系统提示词或历史轮次。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **外部上传传输层通过端口注入。** `uploadReleasePackage` 强制执行目标白名单、绑定精确包摘要的人类 `publish` 审批以及通过 `ctx.credentials` 解析的非环境所有者授权凭据；面向 arXiv、GitHub、Hugging Face Hub、OpenReview 与 Zenodo 的站点 HTTP 上传传输通过 `ReleaseUploaderPort` 接入，自定义打包流程仍可通过 `ReleasePackagerPort` 覆盖 `DefaultReleasePackager`。
- **时间截断点无法消除模型预训练记忆。** 工具钩子在外部检索与记忆工具上严格执行 `frame.asOf`，但报告与 RO-Crate 1.2 产物仍必须保留自动生成的披露说明，因为模型权重中仍可能包含截断日之后的事实。
- **实验执行与视觉评判依赖可注入端口。** 默认分支环境适配器生成确定性的 worktree/snapshot 描述，默认编译与视觉渲染严格经由 `ctx.subprocess` 与 `ctx.render` 在环境内运行，生产环境可通过 `ManuscriptPageVisualJudgePort` 与 `ManuscriptReviserPort` 接入自定义视觉评审与自动修订器。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
