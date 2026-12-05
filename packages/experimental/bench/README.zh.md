---
description: "基准运行器：固定的任务套件通过绑定到每个环境的智能体在全新的临时环境中运行，结果按运行、任务、模型和包版本存储，成本上限与回归闸门守护夜间运行。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-bench

[English](README.md) | 中文

## 概述

针对固定的任务套件度量某个智能体预设，并拒绝悄悄超支或悄悄退化。`ctx.bench` 持有套件，套件声明任务、环境镜像、setup 脚本、智能体预设、评分器和成本估算。`run` 通过绑定到该环境的智能体在全新的临时环境中执行每个任务，并把评分后的结果连同成本与时长按运行、任务、模型和包版本存储。估算超过剩余成本上限时运行拒绝启动，`gate` 则让通过率相对已存基线下降超过 `regressionTolerance` 的运行不通过。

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

用于夜间或合并前的度量：同一套件在同一个模型和包版本上运行，并与同一套件和模型的基线运行比较。先挂载 `@moonweaveai/dsh-experimental-environment`（带容器提供方及其存储域）。本包不注册模型工具。默认运行器还需要宿主的智能体注册表、智能体预设、环境绑定、会话查询和 remote-helper 服务，以及其 helper 打开进程流的环境提供方（见已知限制）。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-bench'
  config:
    costCapUsd: 25
    capWindowHours: 24
    regressionTolerance: 0.03
    providers: [docker]
    suites:
      - '@moonweaveai/dsh-experimental-bench-suite-example'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `costCapUsd` | 必填 | 主人账本允许基准运行在一个上限窗口内花费的美元数。 |
| `capWindowHours` | `24` | 已完成任务的成本计入上限的小时数。 |
| `regressionTolerance` | `0.03` | 通过率相对基线允许的最大下降，绝对值。 |
| `taskTimeoutSeconds` | `3600` | 一个任务从创建环境到评分允许持续的秒数。 |
| `providers` | 环境服务的提供方 | 任务环境的隔离提供方类型；拒绝 `host`。 |
| `network` | `disabled` | 任务环境的网络姿态：`disabled`、`strict` 或 `balanced`。 |
| `workspacePath` | `/workspace` | 任务工作区卷的绝对 POSIX 路径。 |
| `suites` | `[]` | 默认导出为套件的模块说明符，在插件启动时加载。 |
| `datasets` | `{}` | 按套件 id 给出本地数据集副本的宿主绝对目录；每个 id 必须对应一个已加载的套件，每个目录必须存在，套件的 `loadTasks` 以 `dataset` 接收它。 |
| `runner` | `bound-session` | `bound-session` 在宿主上为每个任务运行一个绑定到任务环境的智能体；`external` 期望由 `registerRunner` 或插件选项提供运行器。 |
| `agentPreset` | 注册表默认值 | 任务智能体挂载的宿主 `agentPresets` 注册表中的智能体预设。 |
| `artifactDirectory` | 使用 `bound-session` 时必填 | 保存每个任务的会话日志和已声明文件的宿主绝对目录。 |
| `artifactMaxBytes` | `8388608` | 保留的已声明文件的最大字节数。 |
| `execOutputMaxBytes` | `1048576` | 环境中一个进程每个输出流保留的字节数；更长的流返回其尾部并加以标记。 |
| `execGraceSeconds` | `5` | 被终止的进程在 helper 停止等待之前退出所允许的秒数。 |
| `traces` | 段 | 轨迹评分器的阈值；见评分轨迹。 |

[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-bench)列出每个可接受的字段。未知键、缺少 `costCapUsd`、`host` 提供方、相对工作区路径、使用 `bound-session` 却没有绝对 `artifactDirectory`、重复的套件模块，以及无法加载或无效的套件模块，都会在加载时、`ctx.bench` 挂载之前失败。

### 声明套件

```ts
import { defineSuite, type BenchTask } from '@moonweaveai/dsh-experimental-bench'

declare function readTasks(limit: number | undefined): Promise<readonly BenchTask[]>

export default defineSuite({
  id: 'string-tools',
  version: '1',
  image: 'registry.example/bench-string-tools@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  setup: 'git init -q',
  preset: { id: 'headless-default', model: 'provider/model', packVersion: 'pack-1', patches: [] },
  loadTasks: ({ limit }) => readTasks(limit),
  grade: ({ context, transcript }) => {
    const passed = transcript.answer.trim() === context.task.data?.['expected']
    return Promise.resolve({ passed, score: passed ? 1 : 0 })
  },
  estimateCostUsd: tasks => tasks.length * 0.4,
})
```

### 运行、过闸门与导出

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-bench'

declare const ctx: Context

const estimate = await ctx.bench.estimate({ suite: 'string-tools' })
if (estimate.withinCap) {
  const run = await ctx.bench.run({ suite: 'string-tools', packVersion: 'pack-2' })
  const gate = ctx.bench.gate(run.id) // throws BENCH_BASELINE_MISSING until setBaseline names a complete run
  if (!gate.passed) console.error(`pass rate dropped ${gate.drop}; regressed: ${gate.regressedTasks.join(', ')}`)
}
const dashboardJson = JSON.stringify(ctx.bench.export({ suite: 'string-tools' }))
```

估算超过剩余上限时，`run` 抛出 `BenchError` `BENCH_CAP_EXCEEDED` 且不启动任何内容。任务失败是已存储的 `error` 结果，而不是异常；无法销毁的环境会终止运行。

### 评分轨迹

`ctx.bench.traceReport(runId)` 对一次运行中每个任务所记录的 Session 评分，返回每个任务的发现、每个评分器的计数，以及同样的发现所构成的负样本轨迹。它通过 `ctx.sessionQuery` 读取每个 Session，因此需要该服务。无法读取的 Session 会连同其错误码列出，不会中断其余评分。六个确定性评分器不调用模型，所有阈值都是插件 `traces` 段的字段。

| 评分器 | 标记 | 字段（默认值） |
|---|---|---|
| `loop` | 同一工具调用带相同参数连续重复，或 2 到 `cycleMaxLength` 个不同调用组成的循环连续重复 | `loopRepeatThreshold`（4）、`cycleMaxLength`（6）、`cycleRepetitions`（3） |
| `repeated-failure` | 同一工具连续失败且其间没有该工具的成功调用 | `failureRepeatThreshold`（3） |
| `cost` | 已记录的模型 `costUsd` 加上 `ctx.media` 开销超过上限 | `maxCostUsd`（5） |
| `approvals` | `approval/asked` 事件在整个 Session 或某个动作类别内超过上限 | `maxApprovalsPerTask`（10）、`maxApprovalsPerClass`（5） |
| `interruption` | 已送达的 `notify` 调用，其通知被人类以所列裁决评价 | `interruptionVerdicts`（`dismiss`、`not-useful`）、`notificationLookupLimit`（1000） |
| `silent-ticks` | 以 `nothing-to-report` 结束的 `heartbeat/tick` 事件占比高于或低于界限，从 `minTicksForRatio` 个 tick 起评判 | `maxSilentTickRatio`（0.95）、`minSilentTickRatio`（0）、`minTicksForRatio`（5） |

每条发现都带有 `sessionId`、一句 `summary` 和 `refs`：它所依据事件的 Session id 与 `seq`，至多 `maxEventRefs`（20）条。审批按工具名分组，除非插件选项 `classifyApproval` 给出动作类别。`notify` 的结果不含通知 id，因此一次送达匹配标题与正文相同且决定时间最接近的已送达记录。

没有标准答案的输出使用评分细则：由 `parseRubric` 校验的数据（带权重的评分项和 `passScore`）。`defineRubricSuite` 构建的套件，其评分器通过 `GradeInput.judge` 把细则、任务和答案发给评审模型。评审是已注册运行器在被评分任务的环境中运行的一个任务，其 id 为 `<task>~judge-<rubric>`。它用一个 JSON 对象回复，对每个评分项给出 0 到 1 的分数，加权得分达到 `passScore` 即通过。空答案不经调用即判失败；回复没有恰好给出各评分项分数时，任务以 `BENCH_JUDGE_UNREADABLE` 记为 `error`。评审的成本与 Session 计入该任务和上限。套件作者给出 `pricing` 和 `agentCostPerTaskUsd`；估算对每个任务加上 `estimateRubricItemUsd`，因此 `run` 在任何调用之前以 `BENCH_CAP_EXCEEDED` 拒绝超预算的细则评分运行。

`traceReport(...).negativeTraces` 是版本 1 的 `dsh-negative-traces` 文档。`traces` 的每个条目包含 `sessionId`、`grader`、`finding`（评分器的字段）、`refs` 和 `origin`（运行、套件和任务）。`parseNegativeTraces` 校验从文件或进程读入的文档，遇到未知字段或其他版本时抛出 `BENCH_NEGATIVE_TRACES_INVALID`。Harness 学习读取它；本包不存储它。

```ts
import type { Context } from '@moonweaveai/cordis'
import { serializeNegativeTraces, type BenchRunId } from '@moonweaveai/dsh-experimental-bench'

declare const ctx: Context
declare const runId: BenchRunId

const report = await ctx.bench.traceReport(runId)
console.log(report.counts)
const exported = serializeNegativeTraces(report.negativeTraces)
```

### 评测领域包

领域包把套件放在 `eval/manifest.json` 和 `eval/tasks.json` 中，并导出一个调用 `loadPackSuite({ manifest, grade })` 的套件模块。清单给出套件、镜像、预设、阈值（`minPassRate`、`maxCostUsd`）以及单个任务的成本上限。`evaluatePack(ctx.bench, suite)` 运行已注册的套件，并返回该运行和由 `checkThresholds` 给出的结论；未完成、低于 `minPassRate` 或成本高于 `maxCostUsd` 的运行不通过。`exactAnswerGrade` 是面向带 `expected` 答案的任务的现成评分器。完整的领域包布局见[编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)。

<a id="proactive-evaluation"></a>

### 主动性评测

三类套件度量驻留智能体何时应当打断其人类。它们对 `notify-now`、`digest` 和 `silent` 三种决定评分：`notify-now` 的精确率与召回率、混淆矩阵，以及退出标准 X7 是否成立（精确率至少 0.8，召回率至少 0.6）。

| `@moonweaveai/dsh-experimental-bench/suites/` 下的套件模块 | 谁来决定 | 成本 |
|---|---|---|
| `proactive-internal-policy` | 干预策略，不调用模型 | 0 USD |
| `proactive-internal` | 通过已配置运行器扮演驻留智能体的模型 | 每个场景最多 `PROACTIVE_COST_PER_TASK_USD`（0.05 USD） |
| `proagentbench`、`pi-bench` | 模型，基于本地数据集副本的各行 | 每行同样的上限 |

内部集是 `data/proactive-internal/*.json` 中的 66 个场景：紧急变化、常规进展、低价值噪声、静默时段、重复告警和用户边界，每个场景带有正确动作和一行理由。`loadScenarios` 校验每个文件（严格字段、唯一的 kebab-case id），无效文件以 `BENCH_DATASET_INVALID` 拒绝。

`pnpm exec tsx scripts/bench-proactive-policy.ts` 用默认干预策略运行该集并打印报告。若要通过 `ctx.bench` 运行，列出 `suites/proactive-internal-policy` 并注册 `suites/proactive-suite` 的 `createProactiveRunner()`；同一个评分器给它评分，同一进程内套件模块的 `ledger` 返回某次运行的 X7 得分。

模型运行列出 `suites/proactive-internal`，保留 `bound-session` 运行器，并先调用 `ctx.bench.estimate({ suite: 'proactive-internal' })`（66 个场景，最多 3.30 USD）；剩余上限更小时 `run` 拒绝它。模型看到发现内容和人类的处境，看不到驻留智能体自己的信号或标签，并以一个单词作答。

`proagentbench` 和 `pi-bench` 从 `datasets.<套件 id>` 指定的目录读取 `proagentbench.jsonl` 和 `pi-bench.jsonl`，每行一条经校验的记录（字段列表见模块头部说明）。ProAgentBench 的“何时协助”标签映射为 `notify-now` 和 `silent`；Pi-Bench 的行把 `act`、`defer`、`wait` 分别映射到三种动作。不下载任何内容。ProAgentBench 的发布采用禁止商用和重新识别个人的仅限研究许可，Pi-Bench 的仓库为 Apache-2.0 而其数据集许可在此未核实，因此只提交加载器和合成夹具。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

**套件。** `register` 校验套件（kebab-case id、版本、按摘要固定的镜像、预设字段、三个函数）并返回释放函数。插件的 `suites` 条目通过插件的模块加载器（默认动态 `import()`）导入，并注册为效果。加载器的结果按外部数据校验：任务 id 不含空白和 `|`、提示非空、id 唯一、至少一个任务。

**任务。** 每个任务用套件镜像、配置的 `network` 和一个 `workspace` 卷解析出 `EnvironmentSpec`，用 `openEphemeral` 打开（所有者为 `session`，id 为 `<运行 id>:<任务序号>`），运行已注册的 `TaskRunner`，调用套件的 `grade`，并总是调用 `end()`，使环境及其卷被销毁。`taskTimeoutSeconds` 的截止时间覆盖创建环境、运行器与评分器。`TaskContext` 带有租约和绑定到它的 `exec`。

**绑定会话运行器。** `createBoundSessionRunner(ctx, options)` 是默认的 `runner`。它通过 `TaskContext.exec` 用 `sh -c` 运行 setup 脚本，为全新的会话创建宿主智能体，挂载配置的智能体预设，并用环境自己的所有者通过 `ctx.environmentBindings` 把智能体绑定到任务环境，因此该智能体的每个工具、终端和工作目录都在该环境中运行，释放绑定也绝不会销毁环境。它把任务 `prompt` 作为唯一的用户消息发送，等待智能体及其子智能体空闲，在任务中止时取消智能体，刷新会话，用 `ctx.sessionQuery` 读取，并汇总已提交助手消息的输入（含缓存读写）、输出和 `costUsd`。会话日志和每个已声明文件（套件的 `artifacts`）在环境销毁之前复制到 `artifactDirectory`；缺失的已声明文件被跳过，更大的文件使任务以 `BENCH_ARTIFACT_FAILED` 失败。绑定了错误的环境、回合未完成，或模型没有写成 `<provider>/<model>`，会使任务以 `BENCH_AGENT_FAILED` 或 `BENCH_MODEL_INVALID` 失败；列出覆盖 `patches` 的套件会在任何环境存在之前被拒绝，因为宿主会话的组成来自智能体预设。

**Exec 端口。** `createEnvironmentExecPort` 是默认的 `exec`。对每个租约，它以私有名称注册 helper 连接，并在其上挂载隔离的 remote-helper 子进程运行时，即环境绑定智能体所用的提供方，因此没有进程在宿主上运行，宿主世界的租约会被拒绝。它以 `execOutputMaxBytes` 为上限收集输出，用任务信号执行请求超时，取消时抛出 `BENCH_ABORTED`，环境的 helper 打不开进程流时抛出 `BENCH_EXEC_UNAVAILABLE`，其他 helper 失败抛出 `BENCH_EXEC_FAILED`。服务在销毁环境之前释放该租约的运行时，其余由拆除释放。

**无头运行器。** `headlessRunner(options)` 在工作区中通过 `TaskContext.exec` 运行 `sh -c <setup>`，再运行 `<command> --profile headless --json [--patch <overlay>]... <prompt>`，读取流中的 `session` 与 `final` 事件（其他行，包括被输出上限截断的行，都被忽略），然后在环境仍然存在时调用 `readUsage` 与 `keepSession`。setup 或智能体失败会抛出 `BENCH_SETUP_FAILED` 或 `BENCH_AGENT_FAILED`，消息中不含进程输出。

**存储。** `bench_run`（`bench_runs`、`bench_baselines`）与 `bench_result`（`bench_results`）作为两个独立的存储域打开，因此结果先于统计它们的运行行写入。上一进程遗留为 `running` 的运行会在加载时变为 `interrupted`。

**上限与闸门。** 花费是 `capWindowHours` 内完成的结果的 `costUsd` 之和。估算检查发生在任何环境存在之前；运行期间，一旦花费超过上限，运行就以 `capped` 结束。`gate` 比较舍入到 1e-9 的通过率，因此恰好等于容差的下降可以通过。

| 源文件 | 作用 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.bench`：注册表、运行循环、上限、结果、基线、闸门、导出 |
| [`src/bound-session.ts`](src/bound-session.ts) | 默认任务运行器：绑定到任务环境的宿主智能体 |
| [`src/exec.ts`](src/exec.ts) | 基于环境 helper 连接的默认 exec 端口 |
| [`src/setup.ts`](src/setup.ts) | 两个任务运行器共用的 setup 脚本步骤 |
| [`src/artifacts.ts`](src/artifacts.ts) | 产物存储，以及从环境读取已声明文件 |
| [`src/headless.ts`](src/headless.ts) | 可选的任务运行器，在镜像内运行 `dsh --profile headless --json` |
| [`src/schema.ts`](src/schema.ts) | 存储域 `bench_run` 与 `bench_result` |
| [`src/settings.ts`](src/settings.ts) | 解析为服务设置的配置 |
| [`src/pack.ts`](src/pack.ts) | 领域包评测清单、阈值和 `evaluatePack` |
| [`src/suites/`](src/suites/) | 主动性评测：场景文件、评分器、策略运行和数据集加载器 |
| [`src/traces/`](src/traces/) | 轨迹评分器、细则评分器、负样本轨迹导出与运行报告 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、环境、存储、成本上限、闸门、导出，以及生成的 `ctx.bench` Cordis API 参考。
- [环境子系统](../../../docs/subsystems/environments.zh.md)：每个任务所运行的临时环境。

<a id="model-experience"></a>
## 模型体验

### 基准运行器

#### 模型看到什么

本包不注册模型工具。每个任务启动一次智能体运行，其唯一的用户消息是套件提供的任务 `prompt`；细则评分器对每个被评分项再增加一次评审运行，其唯一的用户消息是评审提示（细则、任务，以及位于 answer 标签之间并被当作数据的答案），并记录为自己的会话；智能体的工具在任务环境中运行，该运行记录自己的会话，因此模型看到的一切都在该会话日志中，运行器把它保存为产物。任务环境中的智能体永远看不到套件的评分器、基线或成本上限。送达调用方的错误是带稳定 `code` 的 `BenchError`，其消息只写 id 与金额，绝不含进程输出、主机路径或凭据。

#### Token 影响

对其他任何会话的提示与工具模式没有直接的 token 影响。每个任务增加一个完整的智能体会话，每个按细则评分的任务再为评审增加一个；结果记录其成本，上限对其约束。轨迹评分器不调用模型。

#### KV 缓存影响

本包不追加或修改系统提示或先前的会话消息，因此现有提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **进程需要能打开进程流的 helper。** exec 端口和智能体的工具使用 helper 的数据流。位于虚拟机后端宿主（Colima、Docker Desktop、OrbStack）上的 Docker 引擎或无根引擎以 `admin-only` 模式运行，其中每个数据流是对 helper `stream-bridge` 模式的一次额外引擎 exec；helper 没有该模式的镜像会使每个任务以 `BENCH_EXEC_UNAVAILABLE` 失败。环境提供方的管理通道没有进程操作。
- **宿主会话忽略覆盖补丁。** `bound-session` 运行器挂载宿主的智能体预设；列出 `preset.patches` 的套件会被拒绝。`headlessRunner` 仍然应用它们，但需要带有 `dsh` 的镜像。
- **用量是提供方报告的值。** 运行器统计已提交助手消息的 `costUsd` 与 token；不报告费用的提供方计为零，在消息提交之前失败的回合不增加任何内容。
- **只保留已声明的文件。** 只保留会话日志和套件声明的文件；环境中的其他文件随环境一起销毁。
- **`notify` 的结果不含通知 id。** `interruption` 评分器按标题、正文和最接近的决定时间把一次送达匹配到已存储记录，因此几乎同一时刻决定的两条相同消息可能共用一个评价。
- **评审是一次完整的 Agent 运行。** 细则评分器的评审通过已注册运行器运行，因此在 `bound-session` 下评审 Agent 拥有任务环境的工具；提示要求它用一个 JSON 对象回答，回复无法读取时任务记为 `error`。
- **负样本轨迹不被存储。** 导出的是一个值；保存它以及 Harness 学习如何使用它，由调用方负责。
- **提供的套件很少。** 目前只有主动性套件；其他具名基准（SWE-bench Verified、OSWorld-Verified 等）将在后续工作中以子路径套件模块的形式到来。
- **数据集的行是规范化导出。** ProAgentBench 和 Pi-Bench 加载器读取由各自发布版本派生的 JSONL；转换器未随附，加载器在没有任一发布版本副本的情况下编写。
- **内部集由一人标注。** 66 个场景的标签和信号只有一位作者，因此度量的是与该判断的一致程度，而不是与评审小组的一致程度。
- **任务顺序执行。** 一次运行内同一时间只运行一个任务；两次运行可以重叠，各自只在启动时和任务之间检查上限。
- **上限只统计基准结果。** 任务的 `costUsd` 是运行器报告的值；主人账本在别处记录的支出不会被读取，因此请把 `costCapUsd` 设为账本允许基准使用的份额。
- **只看通过率。** 闸门比较通过率并列出退化的任务；分数、成本和时长会被存储与导出，但不参与闸门。
- **环境镜像是套件的职责。** 套件指定一个按摘要固定的镜像，它必须已带有 `dsh`、`sh` 和任务所需的工具；运行器不构建镜像。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
