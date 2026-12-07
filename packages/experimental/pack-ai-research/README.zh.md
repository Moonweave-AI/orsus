---
description: "AI 研究领域包：基于 /cache 的 PyTorch CPU/CUDA 与可选 JAX 工具链、TeX Live/latexmk/Tectonic/Quarto 镜像层、消融网格规划器、实验报告与手稿验证器集成、publish 安全分类器、四项技能、模板与评测套件。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-ai-research

[English](README.md) | 中文

## 概述

领域包 `ai-research`（旗舰包 #1）：面向 AI/ML 研究的声明式组合，把支持 `VARIANT=cpu|cuda` 的 TeX Live、`latexmk`、Tectonic 与 Quarto 镜像层和基于 `/cache` 的 `pixi` 工具链（PyTorch CPU/CUDA、可选 JAX、MLflow、Optuna、DVC、Ray 客户端、Hugging Face CLI、Jupyter）结合在一起。`pack-ai-research` 插件挂载 `ctx.aiResearchPack`，提供基线加消融网格规划、MLflow/DVC 可复现性校验、基于宏的实验报告、手稿验证、针对外部发布和他人仓库 PR 的人工审批 `publish` 分类器、四项 Agent Skills、角色职责模板及无密钥评测套件。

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

### 何时选用

适用于复现 AI/ML 论文、规划并运行多种子消融实验、生成带证据的实验报告和 LaTeX 宏、校验手稿或准备发布包的智能体。把 `cordis.patch.yml` 应用到智能体配置，挂载共享 `/cache` 卷，并在 `@moonweaveai/cantilune-experimental-bench` 的 `suites` 中列出 `@moonweaveai/cantilune-experimental-pack-ai-research/suite` 以运行评测。

### 能力表

| 能力 | 位置 | 状态 |
|---|---|---|
| 原子能力、MCP 服务器与编码子智能体 | `cordis.patch.yml` | 挂载 `evidence`、`scholar`、`verify`、`research-loop`、`evolve`、`pack-ai-research` 及 `scholar`、Hugging Face Hub、GitHub、MLflow MCP 客户端；通过 `subagent-*` 组合编码子智能体 |
| 系统工具与 TeX/Quarto 镜像层 | `image/Dockerfile` | `FROM ${PARENT_IMAGE}`，支持 `ARG VARIANT=cpu\|cuda`，安装 TeX Live 会议样式、`latexmk`、`tectonic`、`quarto`、`git-lfs`、构建工具及 `/cache` 目录 |
| 机器学习 Python 工具链 | `pixi.toml` | 在 `/cache` 上声明 PyTorch（`cpu` 与 `cuda` 环境）、可选 JAX（`jax` 与 `cuda-jax`）、MLflow、Optuna、DVC、Ray 客户端、Hugging Face CLI 与 JupyterLab |
| 消融网格规划器与矩阵桥接 | `src/ablation.ts` | 按种子数组及运行/美元预算上限展开受控 `baseline` + `ablation` 因子网格，并桥接到 `ctx.researchLoop`（`ExperimentSpec[]`、`spawnAblationFromManuscript`）和 `ctx.evidence` 的 `Run` 元组 |
| 实验报告与手稿验证 | `src/report.ts` | 校验 MLflow/DVC 可复现元组、生成关联已验证主张的报告与 `\newcommand` LaTeX 宏，并计算 `latex-claim-consistency` 与 `latex-compile-log` 通过率 |
| 动作类别安全分类器 | `src/safety.ts` | 在 `ctx.autonomy` 上将外部发布（arXiv、Hugging Face Hub、OpenReview、Zenodo、GitHub Release、`campaign` `package`）以及目标不在 `ownedRepositories` 内的 PR/推送分类为人工审批 `publish` |
| 内置 Agent Skills | `skills/*/SKILL.md` | `reproduce-a-paper`、`run-ablation-grid`、`write-experiment-report`、`prepare-submission` |
| 角色与职责模板 | `src/templates.ts` | 三个角色（`ml-researcher`、`reproducibility-engineer`、`submission-chair`）与三项常驻职责（`literature-scout`、`ablation-sweep`、`manuscript-preflight`） |
| 评测套件 | `eval/manifest.json`、`eval/tasks.json`、`src/suite.ts` | 同步加载器（无顶层 `await`），提供面向 PaperBench 代码开发、MLE-bench lite、ScienceAgentBench 与手稿验证器通过率夹具的无密钥评分 |

### 最新评测结果

确定性夹具套件（`pack-ai-research` v1，共 5 个任务，覆盖 PaperBench 代码开发、MLE-bench lite、ScienceAgentBench、缺陷手稿审计与洁净宏驱动手稿审计；阈值 `minPassRate: 1`、`maxCostUsd: 2`，估算成本 `1.25 USD`）。无密钥单元测试、安全分类器、消融规划、报告生成、手稿验证器及套件评分器测试已在本地全部通过；真实模型旗舰战役基线尚未记录。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`resolveAiResearchConfig` 在任何服务或副作用注册前校验所有部署参数（`defaultVariant`、`cacheRoot`、`ownedRepositories`、`publishHosts`、`shellTools`、`commandArguments`、`defaultSeeds`、`maxAblationRuns`、`maxExperimentCostUsd`、`defaultBranchMode`、`mlflowTrackingUri`、`overfullBoundPt`、`requiredVenueStyleFiles`、`maxManuscriptPages`、`allowUnverifiedMacros`、`minManuscriptPassRate`、`codingSubagentProvider`）。`planAblationGrid` 基于必填基线与独立消融变体展开单因子或全因子矩阵，先检查运行数、美元上限与命令模板占位符，再桥接到 `ctx.researchLoop.spawnAblationFromManuscript()` 和 `ctx.evidence.recordRun()`。`generateExperimentReport` 在计算种子统计和 LaTeX 宏定义前剔除已撤回、矛盾、未验证或元组不完整的运行，`verifyManuscript` 与 `checkManuscriptOffline` 则相对 `minManuscriptPassRate` 评估 `latex-claim-consistency` 和 `latex-compile-log`。`evaluateAiResearchCallSafety` 从 MCP 参数及 `gh`/`git` 命令中规范化目标 `owner/repo`，把非自有仓库的 PR/推送及外部发布在 `ctx.autonomy` 上归为 `publish`。`src/suite.ts` 通过 `readFileSync` 同步加载 `eval/manifest.json`，不包含顶层 `await`。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包的布局，以及如何扩展领域包。
- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、阈值和成本上限。
- [证据子系统](../evidence/README.zh.md)：主张账本、可复现元组与 RO-Crate 导出。
- [验证子系统](../verify/README.zh.md)：`latex-claim-consistency`、`latex-compile-log` 与自定义验证器。

<a id="model-experience"></a>
## 模型体验

### ai-research 包

#### 模型看到什么

通过 `cordis.patch.yml` 挂载后，模型会获得四项内置 Agent Skills（`reproduce-a-paper`、`run-ablation-grid`、`write-experiment-report`、`prepare-submission`），`campaign`、`evidence_*`、`scholar` 与 `verify` 能力，面向外部发布与非自有仓库 PR/推送的人工审批 `publish` 闸门，以及在启用对应环境变量后挂载的 `scholar`、`huggingface-hub`、`github` 与 `mlflow` MCP 服务器。

#### Token 影响

挂载 `ctx.skills` 后四项技能摘要会进入技能目录；启用各个可选 MCP 服务器会将其工具模式加入会话工具目录。

#### KV 缓存影响

本包不追加每轮系统提示词，也不修改此前的会话消息，因此现有提示前缀保持可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **镜像固定值是占位。** 在构建 CPU/CUDA 镜像并记录真实摘要之前，`eval/manifest.json` 使用全零摘要引用 `cantilune/pack-ai-research`。
- **尚未提交 `pixi.lock`。** 在发布固定的生产环境镜像前，请在目标 Linux 构建环境中运行 `pixi lock`。
- **外部发布始终需要人工审批。** 向 arXiv、Hugging Face Hub、OpenReview、Zenodo、GitHub 发布产物，以及向 `ownedRepositories` 之外的仓库发起 PR 或推送，都需要通过 `ctx.autonomy` 获得明确人工批准。
- **模型训练截止日期披露。** 带有 `asOf` 截止日期的报告会强制执行时点检索，但仍必须显式声明截止日期，因为模型权重可能包含更晚的知识。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

在 `cordis.patch.yml` 或配置叠加层中以精确 `owner/repo` 或通配 `owner/*` 配置 `ownedRepositories`，即可让面向自有仓库的 PR 与推送按默认自治规则流转，同时保持对上游他人仓库的 `publish` 审批闸门。

</details>
