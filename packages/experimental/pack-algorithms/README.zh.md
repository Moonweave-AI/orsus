---
description: "领域包 algorithms：基于硬件计数器的 C++23 与 Rust 优化、面向 evolve 与 verify 的差分预言机与属性测试框架、面向 render 的复杂度缩放图、SAT/SMT/MIP 求解器工具、技能、模板与评测套件。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-algorithms

[English](README.md) | 中文

## 概述

算法领域包（`ctx.algorithmsPack`）。该插件将基于计数器的算法优化与形式化验证接入 `@moonweaveai/cantilune-experimental-evolve`、`@moonweaveai/cantilune-experimental-verify` 和 `@moonweaveai/cantilune-experimental-render`。它负责构建确定性差分预言机与属性测试驱动、为 `ctx.evolve` 构造基于 `perf stat` 指令数与 cgroup 峰值 RSS 的评估方案、为 `ctx.render` 生成 Vega-Lite 与 SVG 复杂度缩放图、校验并解析 SAT/SMT/LP-MIP 求解器模型与输出、在 `ctx.verifiers` 注册 `solver-model` 验证器、附带三项内置智能体技能、导出经过校验的角色与职责模板，并提供覆盖 LiveCodeBench、ALE-Bench、指令数优化和求解器建模任务的同步无密钥评测套件。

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

适用于实现算法、使用硬件计数器优化 C++23 或 Rust 热点路径，或使用 SAT、SMT、LP/MIP 建模组合优化问题的智能体。把 `cordis.patch.yml` 加入智能体配置即可一并挂载 `verify`、`evolve`、`render` 与 `pack-algorithms`；`skills` 与 `verifiers` 在宿主挂载时自动附着。在 `@moonweaveai/cantilune-experimental-bench` 的 `suites` 中列出 `@moonweaveai/cantilune-experimental-pack-algorithms/suite` 即可运行评测集。

### 能力表

| 能力 | 位置 | 状态 |
|---|---|---|
| 领域包服务 `ctx.algorithmsPack` | `src/index.ts`, `src/config.ts` | 通过 `ctx.effect()` 挂载，严格校验配置，按需自动附着 `ctx.skills` 与 `ctx.verifiers` |
| 差分预言机与属性测试框架 | `src/harness.ts` | 面向 C++23（ASan/UBSan/TSan）、Rust、Python 与 Node 的 `buildDifferentialHarness`，输出可执行驱动脚本与 `executable` 验证器工件 |
| 指令数评估方案构造器 | `src/harness.ts` | `buildInstructionCountEvaluator` 为 `ctx.evolve` 生成 `EvaluatorSpec` 与 `MeasureConfig`（`perf stat` 加 cgroup/`/usr/bin/time` 峰值 RSS，拒绝单独使用墙钟时间） |
| 复杂度缩放图生成器 | `src/complexity-plot.ts` | `buildComplexityPlotSpec` 生成带校准 `O(n)`、`O(n log n)`、`O(n^2)` 理论参考曲线及对数拟合的 Vega-Lite v5 与净化 SVG `RenderRequest` |
| SAT、SMT 与 LP/MIP 求解器工具 | `src/solvers.ts`, `src/verifier.ts` | DIMACS CNF、SMT-LIB2 与 CPLEX LP 校验器，Kissat/CaDiCaL/Z3/HiGHS/SCIP/OR-Tools 输出解析器，独立 CNF 子句验证，以及 `solver-model` 验证器 |
| 内置智能体技能 | `skills/` | `implement-and-prove-algorithm`、`optimize-hot-path-counters` 与 `model-mip-sat-smt` |
| 角色与职责模板 | `src/templates.ts` | 三个角色模板（`algorithm-engineer`、`performance-optimizer`、`combinatorial-modeler`）与三个职责模板（`correctness-audit`、`hotpath-evolution`、`solver-verification`） |
| 配置叠加层 | `cordis.patch.yml` | 挂载 `@moonweaveai/cantilune-experimental-verify`、`@moonweaveai/cantilune-experimental-evolve`、`@moonweaveai/cantilune-experimental-render` 与 `@moonweaveai/cantilune-experimental-pack-algorithms` |
| 系统镜像层 | `image/Dockerfile` | C++23（带 ASan/UBSan/TSan 的 `g++`/`clang++`）、Rust（`rustc`/`cargo`/`criterion` 缓存）、`linux-perf`、FlameGraph、Valgrind/Cachegrind、Z3、Kissat、CaDiCaL、HiGHS、SCIP |
| Python 工具链 | `pixi.toml` | 通过共享 `/cache` 解析 `ortools`、`highspy`、`pyscipopt`、`z3-solver`、`scipy`、`numpy` 与 `matplotlib` |
| 评测套件 | `eval/`, `src/suite.ts` | 同步清单加载器（无顶层 `await`）及覆盖 LiveCodeBench、ALE-Bench、指令数优化和求解器建模的确定性无密钥评分器 |

### 配置

`Config` 字段控制 `perfCommand`、`cgroupMemoryPeakPath`、`timeCommand`、`defaultRepetitions`、`instructionToleranceRatio`、`rssToleranceRatio`、`instructionWeight`、`rssWeight`、`wallClockWeight`、`defaultTimeoutMs`、`defaultOracleSeed`、`defaultOracleCases`、`defaultPlotWidth`、`defaultPlotHeight` 与 `maxSolverInputBytes`。`resolveConfig` 会在任何服务注册前以 `ALGORITHMS_CONFIG_INVALID` 拒绝未知键、非正 `instructionWeight`、`defaultRepetitions < 2` 或相对 cgroup 路径。

### 评测与最新结果

`eval/manifest.json` 声明 `pack-algorithms` 套件（`minPassRate: 0.8`、`maxCostUsd: 2`、`costPerTaskUsd: 0.15`），包含 `eval/tasks.json` 中的六项确定性任务，覆盖 LiveCodeBench（`lcb-inversion-count`、`lcb-weighted-interval-scheduling`）、ALE-Bench（`ale-bin-packing-ffd`）、内部指令数优化（`opt-two-sum-pairs-instructions`、`opt-range-distinct-instructions`）及 SAT 建模（`solver-sat-3sat-witness`）。无密钥集成测试验证了全部六项评分器，并证实 `ctx.evolve` 能把种子二次逆序数算法（`4.8M` 条退休指令）演进为 `O(n log n)` 归并排序实现（`380k` 条退休指令，综合得分 `> 3.6`，通过差分预言机，拒绝错误的常数时间变异，并将复杂度曲线拟合为 `O(n^2)` 对比 `O(n log n)`）。目前尚未记录在线模型评测战役结果。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`src/harness.ts` 构建使用 Mulberry32 伪随机数种子的独立确定性 Node 驱动脚本，先执行显式边界用例，再执行固定种子的随机用例以对比候选实现与暴力参考预言机，并在首个反例处输出种子、期望输出、实际输出与输入。`buildInstructionCountEvaluator` 将这些命令与 `perf stat -x, -e instructions` 及 cgroup `memory.peak`（或 `/usr/bin/time -v` 回退）配置组合，可直接供 `ctx.evolve` 使用。

`src/complexity-plot.ts` 将理论参考曲线（`O(1)`、`O(log n)`、`O(n)`、`O(n log n)`、`O(n^2)`、`O(n^3)`）锚定到最小实测 `(n, value)` 点，计算对数空间最小二乘斜率与最优复杂度类别拟合，并同时输出 Vega-Lite v5 JSON 规范和通过 `ctx.render` SVG 净化器零裁剪校验的无脚本 SVG 图表。

`src/solvers.ts` 在 `maxSolverInputBytes` 上限内校验 DIMACS CNF、SMT-LIB2 和 CPLEX LP 公式，将 Kissat、CaDiCaL、Z3、HiGHS、SCIP 与 OR-Tools 的输出解析为类型化结果，并通过 `verifyDimacsModel` 独立验证 CNF 子句可满足性。`src/verifier.ts` 将这些检查注册为 `ctx.verifiers` 中的 `solver-model` 验证器。

`src/suite.ts` 通过 `readFileSync` 与 Zod 校验同步加载 `eval/manifest.json`（无顶层 `await`），校验 `BenchTask` 记录，并在无需网络与模型密钥的条件下对四类任务进行确定性评分。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包布局与生命周期规则。
- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、阈值与成本上限。
- [`@moonweaveai/cantilune-experimental-evolve`](../evolve/README.zh.md)：基于计数器的程序演进与种群存储。
- [`@moonweaveai/cantilune-experimental-verify`](../verify/README.zh.md)：验证器注册表与证据记录。
- [`@moonweaveai/cantilune-experimental-render`](../render/README.zh.md)：环境内的 Vega-Lite 与 SVG 渲染。

<a id="model-experience"></a>
## 模型体验

### 算法包技能与配置叠加

#### 模型看到什么

当与 `ctx.skills` 一同挂载时，本包向技能目录添加三项内置技能（`implement-and-prove-algorithm`、`optimize-hot-path-counters` 与 `model-mip-sat-smt`）。应用 `cordis.patch.yml` 后，模型还会看到 `verify`、`evolve` 与 `render` 贡献的工具与服务；本包自身不注册额外的模型工具。

#### Token 影响

三项技能摘要大约向技能目录增加 120 个 token；完整技能正文仅在模型按需选中某项技能时加载。

#### KV 缓存影响

技能在插件加载时注册并在会话期间保持静态，因此现有提示前缀在多轮对话中仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **镜像摘要为占位值。** `eval/manifest.json` 中的 `cantilune/pack-algorithms` 摘要目前为全零，直到镜像通过镜像目录构建并发布。
- **尚未提交 `pixi.lock`。** 构建生产领域包镜像前，需在目标 Linux 平台上运行 `pixi lock`。
- **尚无在线模型基准基线。** 当前验证覆盖确定性无密钥单元测试、评分器测试和 `ctx.evolve` 集成测试；完整 LiveCodeBench 与 ALE-Bench 子集的在线模型评测排在旗舰战役阶段执行。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

`tsdown.config.ts` 将 `lib/index.js` 和 `lib/suite.js` 作为两个独立的单入口产物构建，确保两个入口均不依赖 `package.json` 已发布 `files` 列表之外的共享分块文件。

</details>
