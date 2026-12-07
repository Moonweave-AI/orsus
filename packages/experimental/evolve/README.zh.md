---
description: "评估器引导的程序演化引擎，包含持久化在环境中的 MAP-Elites 种群存储、确定性 perf stat 与 cgroup RSS 测量、多样性选择及证据谱系主张。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-evolve

[English](README.md) | 中文

## 概述

在会话环境内运行评估器引导的程序搜索（`ctx.evolve`）。种子产物在受限代数内通过模型提出的补丁、持久化在环境中的 MAP-Elites 与多岛种群存储、确定性正确性检查（性质测试与暴力差分预言机）以及确定性性能测量（跨多次重复运行的 `perf stat` 指令计数与 cgroup `memory.peak` 或 `/usr/bin/time` 峰值 RSS——绝不单独使用墙钟时间）进行演化。每次候选评估、谱系关系和最终改进结论都会作为证据主张写入 `ctx.evidence`，并在挂载时通过 `ctx.verifiers` 记录验证结论。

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

当算法或计算核需要由可复现证据支撑的自动化迭代优化，而非临时计时基准时选用本包。加载本插件前先挂载 `@moonweaveai/cantilune-experimental-evidence`（及其存储域）；同时挂载 `@moonweaveai/cantilune-experimental-verify` 可自动注册 `evolve-stability` 验证器。所有命令与文件读写均通过 `ctx.subprocess` 和 `ctx.fs` 执行，因此由绑定的环境负责运行，不存在仅主机回退。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-evolve'
  config:
    maxGenerations: 10
    maxEvaluations: 50
    maxCostUsd: 5
    populationPath: '.evolve/population.json'
    proposerProvider: coder-provider
    proposerModel: coder-model
    measure:
      repetitions: 3
      instructionToleranceRatio: 0.02
      rssToleranceRatio: 0.05
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxGenerations` | `10` | 单次运行的演化代数硬上限。 |
| `maxEvaluations` | `50` | 单次运行的候选评估总次数硬上限（含种子）。 |
| `maxCostUsd` | `5` | 单次运行的累计提议开销硬上限（美元）。 |
| `populationPath` | `.evolve/population.json` | 环境中持久化种群存储 JSON 的相对 POSIX 路径。 |
| `islandCount` | `4` | MAP-Elites 多样性归档中的岛屿数量。 |
| `elitesPerNiche` | `1` | 每个岛屿与特征生态位保留的最大精英数。 |
| `maxPopulationSize` | `200` | 持久化历史中保留的最大候选数（种子、当前精英及其祖先始终保留）。 |
| `proposalsPerGeneration` | `3` | 每代尝试的候选提议数量。 |
| `migrationInterval` | `3` | 父代选择中跨岛共享精英的间隔代数。 |
| `measure.perfCommand` | `[perf, stat, -x,, -e, instructions]` | 包裹基准执行以采集指令计数的命令前缀。 |
| `measure.cgroupMemoryPeakPath` | `/sys/fs/cgroup/memory.peak` | 在环境中读取 cgroup v2 峰值内存字节数的路径；空字符串表示跳过直接读取。 |
| `measure.timeCommand` | `[/usr/bin/time, -v]` | 当 cgroup `memory.peak` 不可用时的峰值 RSS 回退包装命令。 |
| `measure.repetitions` | `3` | 用于方差检查的单候选重复基准执行次数（至少为 `2`）。 |
| `measure.instructionToleranceRatio` | `0.02` | 指令计数允许的最大相对离散度 `(max - min) / median`。 |
| `measure.rssToleranceRatio` | `0.05` | 峰值 RSS 字节数允许的最大相对离散度 `(max - min) / median`。 |
| `measure.instructionWeight` | `1` | 综合评分中归一化指令计数的正权重。 |
| `measure.rssWeight` | `0.25` | 综合评分中归一化峰值 RSS 的非负权重。 |
| `measure.wallClockWeight` | `0` | 墙钟时间的可选非负辅助权重；绝不单独使用。 |
| `processTimeoutMs` | `120000` | 评估子进程被终止前的超时毫秒数。 |
| `processGraceMs` | `5000` | 被终止子进程干净退出的宽限毫秒数。 |
| `maxOutputBytes` | `262144` | 每个输出流从尾部保留的字节数。 |
| `maxFileBytes` | `8388608` | 从环境读取的最大文件字节数。 |
| `maxDiffBytes` | `262144` | 接受的最大候选补丁字节数。 |
| `subagentProvider` | `spawn` | 在本进程内运行模型提议器的子智能体提供者。 |
| `proposerProvider`、`proposerModel` | 空 | 补丁提议器的模型路由；必须同时设置或同时留空。 |

未知的顶层或 `measure.*` 键、只配了一半的提议器路由、越界路径（`..`）、`measure.repetitions < 2`、`measure.instructionWeight <= 0` 以及非正预算上限，都会在 `ctx.evolve` 挂载之前于加载时直接失败。

### 运行演化循环

```ts
import type { Context } from '@moonweaveai/cordis'
import { EvidenceActorId } from '@moonweaveai/cantilune-experimental-evidence'
import { SessionId } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-experimental-evolve'

declare const ctx: Context

const result = await ctx.evolve.run({
  objective: 'Reduce instruction count of solver.js while preserving exact outputs',
  cwd: '/workspace/project',
  targetPath: 'src/solver.js',
  evaluator: {
    propertyTestCommand: ['node', 'tests/properties.mjs'],
    differentialOracleCommand: ['node', 'tests/oracle.mjs'],
    benchmarkCommand: ['node', 'bench/run.mjs'],
  },
  evidence: {
    createdBy: { kind: 'resident', id: EvidenceActorId('optimizer-1') },
    session: SessionId('session-1'),
    seq: 4,
  },
})
```

`ctx.evolve.measure(evaluator, options)` 直接运行确定性正确性与重复测量装置而不修改种群存储。`ctx.evolve.loadPopulation(cwd)` 从环境读取并校验已持久化的种群快照。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

**确定性测量。** `measureCandidate` 要求至少提供 `propertyTestCommand` 或 `differentialOracleCommand` 之一，并在性能基准之前先执行正确性检查；失败的候选会被立即拒绝，即使其指令数更少。基准在环境中重复执行 `measure.repetitions` 次。`parsePerfStatOutput` 从 `perf stat -x,` CSV、可读文本输出或结构化指标中解析指令计数，并拒绝 `<not counted>` 或 `<not supported>`。峰值 RSS 依次从 cgroup 输出、`measure.cgroupMemoryPeakPath` 或 `measure.timeCommand` 回退（`/usr/bin/time -v` 或 `-l`）获取。缺少指令计数或峰值 RSS 会抛出 `EVOLVE_MEASUREMENT_UNPARSEABLE`。`checkStability` 校验两项指标的相对离散度均在容忍范围内后才允许候选入选。

**MAP-Elites 种群存储。** `PopulationStore` 通过 `FilePort` 将带版本号的 JSON（`version: 1`）持久化到环境中，并在每次加载时使用 Zod 严格校验；格式损坏或归档引用了不存在的候选会抛出 `EVOLVE_STORE_CORRUPT`。被接受的候选依据调用方提供的 `featureExtractor` 或内置的内存比率、代码规模分桶与策略标签描述符，放入 `islandCount` 个岛屿下带品牌的 `NicheKey` 生态位中。父代选择按岛屿轮转不同生态位，并每 `migrationInterval` 代进行一次跨岛迁移；历史裁剪始终保留种子、当前活跃精英及其完整谱系祖先。

**证据与清理。** 每次评估都会在 `ctx.evidence` 中记录完整的 `EvidenceRunRecord` 可复现元组与 `experiment-run` 来源，并关联至 `result` 主张（通过时为 `supported`）或 `fact` 主张（正确性失败为 `contradicted`，测量不稳定为 `unverified`）。当 `ctx.verifiers` 已挂载时，插件在 `ctx.effect()` 内注册 `evolve-stability` 并通过它记录验证主张。无论正常结束、预算耗尽还是被中止，最佳已接受候选都会写回 `targetPath`，确保工作区不会残留被拒绝的改动。

| 源文件 | 作用 |
|---|---|
| [`src/ids.ts`](src/ids.ts) | 带品牌的 `CandidateId`、`EvolutionRunId` 与 `NicheKey` 构造器 |
| [`src/errors.ts`](src/errors.ts) | 结构化 `EvolveError` 与机器可路由错误码 |
| [`src/settings.ts`](src/settings.ts) | 加载期强失败配置解析与环境相对路径校验 |
| [`src/ports.ts`](src/ports.ts) | 基于 `ctx.subprocess`、`ctx.fs` 与 `ctx.subagents` 的进程、文件与提议器端口 |
| [`src/measure.ts`](src/measure.ts) | 正确性执行、`perf stat` 与 cgroup/time RSS 解析器、稳定性检查与综合评分 |
| [`src/patch.ts`](src/patch.ts) | 有界统一差异补丁与整文件替换应用器 |
| [`src/population.ts`](src/population.ts) | 持久化在环境中的 MAP-Elites 与多岛多样性种群存储 |
| [`src/evidence-recorder.ts`](src/evidence-recorder.ts) | `ctx.evidence` 运行/主张记录器与 `evolve-stability` 验证器 |
| [`src/service.ts`](src/service.ts) | `ctx.evolve` 演化循环、硬预算执行与中止/释放生命周期 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [证据账本子系统](../../../docs/subsystems/evidence.zh.md)：`ctx.evolve` 记录的主张、来源与可复现元组。
- [验证器注册表子系统](../../../docs/subsystems/verify.zh.md)：`evolve-stability` 如何与 `ctx.verifiers` 集成。

<a id="model-experience"></a>
## 模型体验

### 演化引擎

#### 模型看到什么

本包不注册提示文本，也不注册模型工具。运行内置子智能体提议器时，每次变异请求发送一条提示，包含优化目标、目标文件路径、父代指标、当前归档精英、近期拒绝反馈、剩余预算，以及用 `<<<SOURCE` 与 `SOURCE>>>` 围起并标明为数据的父代源码。提议器返回经模式校验的 JSON 对象（`patch`、`patchKind`、`rationale`，以及可选的 `costUsd` 与 `strategyTag`）。失败以结构化 `EvolveError` 错误码呈现，消息经脱敏处理，不含主机路径或凭据。

#### Token 影响

对提示与工具模式没有直接的 token 影响。每次模型提议的变异都会作为调用方 `parentAgent` 的一个子会话运行，并受 `maxGenerations`、`maxEvaluations` 与 `maxCostUsd` 约束。

#### KV 缓存影响

本包不修改系统提示或先前的会话消息，因此现有提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **尚无模型工具表面。** `ctx.evolve` 是同进程服务；面向模型的工具与工作流算子位于独立工作包中。
- **测量工具必须存在于环境中。** 本包不安装 `perf`、cgroup v2 `memory.peak` 或 `/usr/bin/time`；缺失程序会以 `EVOLVE_TOOL_UNAVAILABLE` 失败。
- **单次运行针对单个目标文件。** 每次 `run` 修改 `cwd` 内的一个相对 `targetPath`；多文件补丁集需要外部协调器或包装脚本。
- **单次运行的预算覆盖只能收紧。** `request.budget` 可将 `maxGenerations`、`maxEvaluations` 或 `maxCostUsd` 调低于部署配置上限，绝不允许放宽。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
