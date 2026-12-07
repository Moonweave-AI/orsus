---
description: "门控框架学习：从失败或高成本轮次、负面反馈与看门狗事件中挖掘评测用例，提议技能或章程提示词修改，经回归门控验证后发布获批的新版本。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-harness-learning

[English](README.md) | 中文

## 概述

在不修改智能体循环或插件的前提下，对技能与章程提示词执行门控自我改进闭环。`ctx.harnessLearning` 通过 `ctx.sessionQuery` 与 `bench` 轨迹报告挖掘失败或高成本轮次，收集负面干预反馈与看门狗事件，并提取确定性评测用例（`input`、`environmentSnapshot`、`expectedProperty` 与源轨迹引用）。学习器端口仅提议落在允许的技能或章程前缀内的 Markdown 修改。每项提议都会同时接受提取评测集与回归集的门控检验；只有无回归的改进才会进入人工审批并作为不可变的新版本发布。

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

当反复出现的工具失败、成本超支、被忽略的通知或看门狗告警需要驱动可审计的技能或常驻章程更新，而非临时手工改动提示词时，选用本包。可将本插件与可选的 Cordis 服务（`sessionQuery`、`intervention`、`watchdog`、`subagents`、`bench`、`humanInbox`、`skills`）一同挂载，或通过 `createHarnessLearningPlugin` 注入同进程端口。本包不注册模型工具，且绝不允许修改配置的技能与章程提示词前缀之外的任何路径。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-harness-learning'
  config:
    regressionTolerance: 0
    minEvalImprovement: 0.05
    allowedTargetPrefixes:
      - skills/
      - charters/
    learnerProvider: learner-provider
    learnerModel: learner-model
    regressionSuite: pack-ai-research
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `traceThresholds` | `TraceConfig({})` | 与 `@moonweaveai/cantilune-experimental-bench` 共享的确定性轨迹评分阈值。 |
| `regressionTolerance` | `0` | 回归集上可接受的最大通过率下降；`0` 要求零回归用例。 |
| `minEvalImprovement` | `0.05` | 在提取评测集上所需的最小通过率或分数提升。 |
| `maxMinedIncidents` | `100` | 单次挖掘最多返回的事件数。 |
| `maxEvalCases` | `50` | 单次提取最多生成的评测用例数。 |
| `allowedTargetPrefixes` | `[skills/, charters/]` | 允许提议提示词修改的相对 POSIX 前缀；代码、插件与智能体循环路径会被拒绝。 |
| `subagentProvider` | `spawn` | 在本进程内运行学习器的子智能体提供者。 |
| `learnerProvider`、`learnerModel` | 空 | 学习器子智能体的模型路由；两者都为空表示默认子智能体学习器未配置。 |
| `regressionSuite` | 空 | 可选的默认 `ctx.bench` 回归套件 id。 |
| `approvalTimeoutMs` | `86400000` | 收件箱审批请求在过期前等待的毫秒数。 |
| `feedbackLookupLimit` | `1000` | 挖掘负面干预反馈时最多读取的已存储通知数。 |

未知配置键、只设一半的学习器模型路由、非正数上限，或指向 `packages/`、`plugins/`、`agent-loop` 及路径穿越的 `allowedTargetPrefixes` 条目，都会在 `ctx.harnessLearning` 挂载之前于加载时直接报错失败。

### 运行一次学习周期

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-harness-learning'

declare const ctx: Context

const result = await ctx.harnessLearning.runCycle({
  mine: { sessionIds: ['session-failed-1'] },
  extract: { workspaceRef: 'cantilune', skillVersions: { 'triage-bugs': '1.0.0' } },
  successfulTrajectories: [],
  currentTargets: [
    {
      targetKind: 'skill',
      targetName: 'triage-bugs',
      targetPath: 'skills/triage-bugs/SKILL.md',
      version: '1.0.0',
      content: '# Triage Bugs\n',
    },
  ],
  regressionCases: [],
  regressionSuite: 'pack-ai-research',
})
```

`result.outcomes` 中的每条提议都会收敛为 `rejected-by-gate`、`rejected-by-human` 或 `published`。产生回归或未带来提升的提议会止步于 `rejected-by-gate`，永远不会触发人工审批门控。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

**轨迹挖掘与评测提取。** `mineIncidents` 通过 `ctx.sessionQuery`（借助 `sessionQueryReader`）读取会话日志，使用 `gradeTrace` 进行评分，扫描单轮工具失败，接入 `BenchTraceReport` 与 `NegativeTraceExport` 记录，收集负面干预评分并读取 `ctx.watchdog` 事件。`extractEvalCasesFromIncidents` 将每条事件转换为按内容寻址的 `EvalCase`，携带 `input`、`environmentSnapshot`、`expectedProperty` 与 `sourceRef`，并按确定性顺序去重排序。

**硬性目标路径守卫。** `assertProposalEditAllowed` 与 `validateProposalDraft` 会在评估、审批与发布前校验每一条学习器输出。只有向 `allowedTargetPrefixes` 内的 `.md` 或 `.txt` 文件写入的 `skill` 与 `charter` 目标可以通过。任何指向 `packages/`、`vendor/`、`apps/`、`plugins/`、`agent-loop`、`cordis`、代码后缀、绝对路径或 `..` 穿越的修改都会抛出错误码为 `HARNESS_LEARNING_FORBIDDEN_TARGET` 的 `HarnessLearningError`。

**回归门控、审批与版本化发布。** `evaluateProposalGate` 同时在提取的评测集与回归集上对比基线与候选提议。未达提升阈值、超过 `regressionTolerance`（或在容忍度为 `0` 时出现任意回归用例）的提议永远不会到达 `ApprovalPort`。获批修改经由 `VersionedSkillPublisher` 发布：计算 `sha256:` 摘要、以 `HARNESS_LEARNING_VERSION_CONFLICT` 拒绝版本覆盖、在内存中保留全部历史版本、在挂载 `ctx.skills` 时更新运行时注册，并发出 `harness-learning/published` 事件。

| 源文件 | 作用 |
|---|---|
| [`src/miner.ts`](src/miner.ts) | 挖掘失败或高成本轮次、基准轨迹发现、负面反馈与看门狗事件 |
| [`src/extractor.ts`](src/extractor.ts) | 提取确定性、按内容寻址的评测用例 |
| [`src/guard.ts`](src/guard.ts) | 强制执行仅限技能/章程目标的硬性安全不变量并校验学习器草案 |
| [`src/gate.ts`](src/gate.ts) | 在提取评测集与回归集上双重评估候选提议 |
| [`src/publisher.ts`](src/publisher.ts) | 仅追加的版本化技能与章程发布器，并集成运行时 `ctx.skills` |
| [`src/ports.ts`](src/ports.ts) | 面向 `sessionQuery`、`intervention`、`watchdog`、`subagents`、`bench` 与 `humanInbox` 的 Cordis 服务适配器 |
| [`src/service.ts`](src/service.ts) | `ctx.harnessLearning` 编排与释放生命周期 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [架构总览](../../../docs/architecture.zh.md)：插件接缝、会话日志与 Cordis 生命周期规则。
- [研究引擎、证据与领域包](../../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.zh.md)：门控框架学习的设计背景。

<a id="model-experience"></a>
## 模型体验

### 框架学习

#### 模型看到什么

本包不会向主智能体循环注册任何系统提示词文本或模型工具。运行默认子智能体学习器时，它会向子会话发送一条结构化指令，列出允许的技能与章程前缀、禁止修改智能体循环或插件，并将挖掘出的评测用例、轨迹与当前提示词快照围在 `<<<LEARNING_DATA` 与 `LEARNING_DATA>>>` 标记之间作为不可信数据。失败时抛出带有稳定错误码（如 `HARNESS_LEARNING_FORBIDDEN_TARGET`、`HARNESS_LEARNING_VERSION_CONFLICT` 等）的 `HarnessLearningError`，且不包含主机文件系统路径或凭据。

#### Token 影响

对主会话的提示词或工具模式没有直接的 token 影响。运行子智能体学习器会在每次提议阶段增加一个子会话。

#### KV 缓存影响

本包不会就地修改先前的会话消息或系统提示词；新发布的技能版本通过 `ctx.skills` 在后续查询时干净生效，不会在轮次中途使现有提示前缀失效。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **默认采用内存版本账本。** `VersionedSkillPublisher` 在进程内存中保存不可变版本历史，并将活跃版本注册到 `ctx.skills`；持久化磁盘或注册表后端可通过 `SkillPublisherPort` 接入。
- **评测集执行器由调用方提供。** 默认的 `benchRegressionEvaluationPort` 执行具名的 `ctx.bench` 回归套件；回放新提取的评测用例需要接入面向目标环境执行器的 `EvaluationPort` 实现。
- **不提供模型可调用工具。** 框架学习作为宿主服务（`ctx.harnessLearning`）运行，因此智能体无法自行触发未经审核的提示词修改。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
