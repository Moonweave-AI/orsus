# 基准运行器

[English](bench.md) | 中文

基准子系统（`ctx.bench`，由 [`@moonweaveai/cantilune-experimental-bench`](../../packages/experimental/bench/README.zh.md) 提供）针对某个智能体预设运行固定的任务套件，按运行、任务、模型和包版本存储每个结果，并把守两项决定：运行若会超出成本上限则不启动；运行的通过率相对已存基线下降超过容差则不通过闸门。[研究引擎 Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.zh.md) 记录了其背后的决定；目标来自 Cantilune 自己的首次基线，绝不取自公开数字。

<a id="suites-and-tasks"></a>

## 套件与任务

套件是子路径模块以默认导出给出的对象（`export default defineSuite({ ... })`），或由调用方用 `register(suite)` 注册。它声明 `id`（小写 kebab-case）、任务集与评分器的 `version`、按摘要固定的环境 `image`、`setup` 脚本、智能体 `preset`（`id`、`model`、`packVersion`、`patches`）、`loadTasks`、`grade` 与 `estimateCostUsd`。注册时格式错误的套件以 `BENCH_SUITE_INVALID` 拒绝。加载器的结果按外部数据校验：每个任务需要不含空白和 `|` 的 `id`、非空 `prompt`，id 唯一，且至少有一个任务。`loadTasks` 还会收到插件的 `datasets` 为该套件指定的目录，作为 `dataset`；配置的目录必须存在并对应一个已加载的套件，否则插件在加载时失败。一次运行可以替换预设的 `model` 和 `packVersion` 来测量另一个模型或包，并可用 `taskLimit` 限制任务数。

<a id="environments-and-the-runner"></a>

## 环境与运行器

每个任务都在全新的临时环境中运行：服务用套件镜像、`network` 和一个 `workspace` 卷解析出规格，调用 `openEphemeral`，并在评分后无论结果如何都销毁环境及其卷。任务永远看不到其他任务的文件。任务由已注册的 `TaskRunner` 执行，每个服务一个，它返回包含已记录会话 id、最终答案、用量以及它保存在环境之外的产物的转录。默认运行器（`runner: bound-session`）运行一个宿主智能体，其会话通过环境绑定绑定到任务环境，因此智能体的每个工具都在该环境中运行；它从已记录的会话取得用量，并在环境销毁之前把会话日志和套件声明的文件复制到 `artifactDirectory`。[`headlessRunner`](../../packages/experimental/bench/README.zh.md#understand-the-implementation) 仍是 `dsh --profile headless --json` 命令的适配器，适用于带有 `dsh` 的镜像。环境内的进程经由插件获得的 `ExecPort` 运行，默认是基于环境 helper 连接的运行器；不打开进程流的 Docker 引擎会使它们以 `BENCH_EXEC_UNAVAILABLE` 失败。

运行器或评分器失败、任务超时（`taskTimeoutSeconds`）以及 setup 失败，都会成为带失败码的 `error` 结果，运行继续。无法创建或租用环境不是某个任务特有的问题：运行被标记为 `failed`，并抛出环境错误。无法销毁的环境以 `BENCH_ENVIRONMENT_NOT_DESTROYED` 终止运行，因为此后宿主状态不可信。通过 `signal` 取消或卸载插件，会销毁正在运行的任务的环境，把运行标记为 `cancelled`，并抛出 `BENCH_ABORTED`。

<a id="results-and-storage"></a>

## 结果与存储

两个存储域保存数据。`bench_run` 含表 `bench_runs`（每次运行一条 `BenchRunRecord`：套件、套件版本、预设、模型、包版本、状态、计数、通过率、成本、估算和时长）与 `bench_baselines`（每个套件和模型一个指针）。`bench_result` 含 `bench_results`（每次运行的每个任务一条 `BenchResultRecord`：状态 `passed`、`failed` 或 `error`，分数、成本、令牌、时长、会话 id、产物和失败码）。运行行在运行开始时写入，并在每个任务后更新，因此上一进程遗留为 `running` 的运行，会在插件加载时标记为 `interrupted`，计数由其已存结果重新计算。结果先于统计它们的运行行写入，因为存储事务不跨域。

<a id="cost-cap"></a>

## 成本上限

`costCapUsd` 是主人账本允许基准运行在一个 `capWindowHours` 窗口内花费的金额；它没有默认值，缺少它时插件拒绝加载。`estimate(options)` 加载任务，向套件索取上界估算，并减去窗口内已完成结果的成本。当估算超过剩余上限时，`run` 在任何环境存在之前以 `BENCH_CAP_EXCEEDED` 拒绝。运行期间，一旦实际花费超过上限，就不再启动新任务，运行以 `capped` 结束。`capped` 的运行既不能作为基线，也不能过闸门。

<a id="baseline-and-regression-gate"></a>

## 基线与回归闸门

`setBaseline(runId)` 把一次完整运行设为其套件和模型的基线。`gate(runId)` 把一次完整运行与该基线比较：当基线通过率减去该运行通过率超过 `regressionTolerance`（绝对值，默认 0.03）时不通过，并列出两次运行都执行过的任务中，基线通过而本次未通过的任务。出错的任务按未通过计。基线运行的是另一个套件版本时以 `BENCH_BASELINE_STALE` 失败，缺少基线时以 `BENCH_BASELINE_MISSING` 失败。

<a id="json-export"></a>

## JSON 导出

`export(filter)` 为仪表盘返回 `{ format: 'dsh-bench-export', version: 1, exportedAt, runs: [{ run, results }] }`；过滤条件按套件、模型和包版本选择。该文档是纯 JSON；本子系统没有仪表盘页面。

<a id="pack-evaluations"></a>

## 领域包评测

领域包在 `eval/manifest.json` 和 `eval/tasks.json` 中声明评测；布局见[编写领域包](../cookbook/writing-a-domain-pack.zh.md)。`loadPackSuite({ manifest, grade })` 读取清单（套件 id、版本、按摘要固定的镜像、setup 脚本、预设、任务文件、由 `minPassRate` 和 `maxCostUsd` 组成的 `thresholds`，以及 `costPerTaskUsd`），返回 `PackSuite`：一个同时带有阈值的 `BenchSuite`。任务在运行开始时从清单目录内的任务文件加载；成本估算为 `costPerTaskUsd` 乘以任务数。清单拒绝未知字段、超出 0 到 1 的通过率阈值、位于其目录之外的任务路径，以及无法读取或格式错误的 JSON，均报 `BENCH_SUITE_INVALID`。`exactAnswerGrade` 让去除首尾空白后的答案等于任务 `expected` 数据值的任务通过。`evaluatePack(bench, suite, options)` 通过 `run` 运行已注册的套件，并返回该运行和由 `checkThresholds` 给出的 `PackVerdict`：未以 `complete` 结束、通过率低于 `minPassRate` 或成本超过 `maxCostUsd` 的运行判为失败，每个被违反的阈值列出一句说明。

<a id="proactive-evaluation"></a>

## 主动性评测

主动性套件实现退出标准 X7：在带标签的集合上，驻留智能体的 `notify-now` 决定精确率至少 0.8、召回率至少 0.6，即视为在合适的时刻打断。场景包含一条发现、驻留智能体自己给出的 `value`、`urgency` 和 `confidence`、人类的处境（本地时间、专注时段、今日已打断次数、声明的边界、截止时间），以及正确动作（`notify-now`、`digest` 或 `silent`）及一行理由。评分器从最终答案读取动作（一个单词，其他内容不可读并计为错误），构建三种动作的混淆矩阵，并计算 `notify-now` 的精确率和召回率。`DecisionLedger` 按运行保存各项决定，以便在 `ctx.bench.run` 之后生成报告。

两种运行模式共用场景和评分器。无密钥模式（`proactive-internal-policy`）把每个处境转换为干预策略 `decide` 的输入，并把 deliver、digest、drop 读作 `notify-now`、`digest`、`silent`；`createProactiveRunner` 在同时持有模型运行器的同一个 `ctx.bench` 中为其提供服务，其估算为零。模型模式（`proactive-internal`）通过已注册的运行器让模型仅凭发现和处境作答；其估算是 `PROACTIVE_COST_PER_TASK_USD` 乘以任务数，因此成本上限检查适用。`proagentbench` 和 `pi-bench` 对由 `datasets.<套件 id>` 配置的目录中读取的行使用模型模式，在其标签允许时映射到同样的动作；许可记录在[包 README](../../packages/experimental/bench/README.zh.md#proactive-evaluation) 中。

干预策略以默认配置在 66 个已提交场景上的无密钥结果：`notify-now` 精确率 0.857，召回率 0.947，准确率 0.803，因此 X7 对该策略成立。差异在于：策略把每日预算也用于安全紧急情况，投递了标签留给摘要的已延后提醒和中等价值的到期日变更，并把标签要求保持沉默的重复告警留给了摘要。

<a id="external-benchmark-suites"></a>

## 外部基准套件

`@moonweaveai/cantilune-experimental-bench/suites/` 下的十七个套件模块加载已发布的基准（SWE-bench Verified、OSWorld-Verified、WebArena、Online-Mind2Web、tau-bench、AgentDojo、MLE-bench Lite、PaperBench 代码开发、ScienceAgentBench、SciAgentArena、SCI-AGENT-EXAM、BrowseComp-Plus、LongMemEval-S、LoCoMo、MemoProBench、LiveCodeBench 和 VerilogEval）；领域包自己的评测集来自 `loadPackSuite`。模块的默认导出是套件工厂：插件用 `datasets.<套件 id>` 的目录和经校验的 `suiteOptions.<套件 id>` 调用它，所以配置错误的套件会使插件加载失败。选项固定数据集（`revision` 或 `sha256`，属于套件版本），设置子集大小和单任务成本，并提供套件声明需要的内容：按摘要固定的 `image`、`gpu` 确认或托管服务的 `endpoints`。缺少需求会以 `BENCH_REQUIREMENT_MISSING` 失败；目录缺失、数据集未固定、校验和或行不符会以 `BENCH_DATASET_INVALID` 失败。

不内置也不下载任何数据集。加载器为每个套件读取一个规范化的 JSON Lines 文件，每个套件按任务环境中的 shell 命令、规范化答案匹配或要点评分，评分器定义固定。默认子集大小使十七个套件跑一次基线最多 50.50 美元，在 D1 的每月 80 美元上限之内；各套件的估算和记录的数据集许可见[包 README](../../packages/experimental/bench/README.zh.md#external-benchmark-suites)。目标来自第一次基线运行，绝不来自已发布的数字。

<a id="trace-graders"></a>

## 轨迹评分器

除套件的通过率之外，`traceReport(runId)` 依据每个任务所记录的 Session 评分智能体的工作方式。它只通过 `ctx.sessionQuery.readSession` 读取日志，因此 Session 与别处一样经过同样的重放校验。六个确定性评分器返回带类型的发现（`loop`、`repeated-failure`、`cost`、`approvals`、`interruption`、`silent-ticks`），每条发现的 `refs` 指向其依据的 Session 事件；阈值是插件配置的 `traces` 段。成本把已记录的 `assistant/message` 费用与 `ctx.media` 开销合并。审批统计 `approval/asked` 事件，并按插件选项 `classifyApproval` 给出的动作类别分组，否则按工具名分组。打扰把已送达的 `notify` 调用与 `ctx.intervention` 中人类的评价关联，静默 tick 读取 `heartbeat/tick` 事件。无法读取的 Session 在报告中记为带错误码的条目，而不会中断。

细则评分器为没有标准答案的输出评分。细则是经校验的数据，含带权重的评分项和通过分数。评分器通过 `GradeInput.judge` 询问评审，服务以已注册运行器在被评分任务自己的环境中支持它；评审的成本和 Session 计入任务结果，`defineRubricSuite` 把评审估算加入套件估算，使成本上限检查覆盖它。无法读取的评审回复是带 `BENCH_JUDGE_UNREADABLE` 的 `error` 结果。

被标记的 Session 以负样本轨迹的形式导出：版本 1 的 `dsh-negative-traces` JSON 文档，含 Session id、评分器、发现、事件引用，以及运行、套件和任务。Harness 学习从中挖掘；本包在读取时校验它，不存储任何内容。

<a id="error-codes"></a>

## 错误码

失败抛出 `BenchError`（`HarnessError` 的子类），码为 `BENCH_SUITE_INVALID`、`BENCH_SUITE_REGISTERED`、`BENCH_SUITE_UNKNOWN`、`BENCH_OPTIONS_INVALID`、`BENCH_RUNNER_MISSING`、`BENCH_RUNNER_UNAVAILABLE`、`BENCH_MODEL_INVALID`、`BENCH_DATASET_INVALID`、`BENCH_REQUIREMENT_MISSING`、`BENCH_CAP_EXCEEDED`、`BENCH_RUN_NOT_FOUND`、`BENCH_RUN_INCOMPLETE`、`BENCH_BASELINE_MISSING`、`BENCH_BASELINE_STALE`、`BENCH_ENVIRONMENT_NOT_DESTROYED`、`BENCH_ABORTED` 或 `BENCH_CLOSED`；运行器适配器另有 `BENCH_SETUP_FAILED`、`BENCH_AGENT_FAILED`、`BENCH_AGENT_OUTPUT_INVALID` 与 `BENCH_ARTIFACT_FAILED`；exec 端口另有 `BENCH_EXEC_INVALID`、`BENCH_EXEC_UNAVAILABLE` 与 `BENCH_EXEC_FAILED`；轨迹评分另有 `BENCH_TRACE_UNAVAILABLE`、`BENCH_TRACE_READ_FAILED`、`BENCH_NEGATIVE_TRACES_INVALID`、`BENCH_RUBRIC_INVALID`、`BENCH_JUDGE_UNAVAILABLE` 与 `BENCH_JUDGE_UNREADABLE`；任务结果记录 `BENCH_TASK_TIMEOUT`、`BENCH_TASK_FAILED`，或终止任务的那次失败的码。消息只携带 id 和金额，绝不含进程输出、宿主路径或凭据。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxairesearchpack--airesearchpackservice"></a>

### `ctx.aiResearchPack` — `AiResearchPackService`

High-level AI research pack service mounted on `ctx.aiResearchPack`.

```ts cordis-catalog
/**
 * Expand and budget-check a baseline-plus-ablation factor grid into deterministic runs and `ExperimentSpec[]`.
 * @param request - study name, baseline config, ablation factors, seeds, command template, and cost estimate.
 * @returns validated ablation matrix plan.
 */
planAblationGrid(request: AblationGridRequest): AblationMatrixPlan

/**
 * Dispatch a validated ablation grid to `ctx.researchLoop.spawnAblationFromManuscript()`.
 * @param input - target campaign, suspended manuscript section, reason, and planned matrix.
 * @param researchLoop - optional explicit service override; defaults to mounted `ctx.researchLoop`.
 * @returns spawned experiment nodes, edges, and suspended section record.
 */
dispatchAblationGrid( input: DispatchAblationInput, researchLoop?: Pick<ResearchLoopService, 'spawnAblationFromManuscript'>, ): Promise<SpawnAblationResult>

/**
 * Record one completed matrix run in `ctx.evidence` with a validated reproducibility tuple.
 * @param entry - planned matrix entry that ran.
 * @param metadata - git commit, image digest, lockfile/dataset/metrics hashes, and timestamps.
 * @param evidence - optional explicit service override; defaults to mounted `ctx.evidence`.
 * @returns stored complete `Run` record.
 */
recordAblationRun( entry: AblationMatrixEntry, metadata: AblationRunMetadata, evidence?: Pick<EvidenceService, 'recordRun'>, ): Promise<Run>

/**
 * Validate an evidence run tuple plus optional MLflow and DVC traces.
 * @param input - run tuple fields and optional MLflow/DVC metadata.
 * @returns structured reproducibility validation result.
 */
validateReproducibilityTuple(input: ReproducibilityTupleInput): ReproducibilityValidationResult

/**
 * Generate an evidence-backed experiment report, LaTeX macro definitions, and macro-to-claim map.
 * @param request - report title, hypothesis, primary metric, optional `asOf`, and measured observations.
 * @returns structured experiment report.
 */
generateExperimentReport(request: ExperimentReportRequest): ExperimentReport

/**
 * Verify a manuscript through `ctx.verifiers` (`latex-claim-consistency` and `latex-compile-log`).
 * @param input - claims artifact, compile-log artifact, and optional pass-rate floor.
 * @param options - verification attribution (actor, session, seq, cwd, signal).
 * @param verifiers - optional explicit service override; defaults to mounted `ctx.verifiers`.
 * @returns combined manuscript verification report and pass rate.
 */
verifyManuscript( input: ManuscriptVerificationInput, options: Omit<VerifyOptions, 'claim'>, verifiers?: Pick<VerifierService, 'verifyDetailed'>, ): Promise<ManuscriptVerificationReport>

/**
 * Run deterministic offline manuscript verification against an explicit claim status map.
 * @param input - inline claims and compile-log artifacts.
 * @param claimStatuses - map of `ClaimId` to `ClaimStatus`.
 * @returns combined manuscript verification report and pass rate.
 */
checkManuscriptOffline( input: ManuscriptVerificationInput, claimStatuses: Readonly<Record<string, ClaimStatus>>, ): Promise<ManuscriptVerificationReport>

/**
 * Evaluate whether a tool call requires human-approved `publish` (external release or foreign-repo PR/push).
 * @param toolName - registered tool name.
 * @param input - parsed model arguments.
 * @param tool - optional tool definition carrying `mcpServer`.
 * @returns structured safety verdict.
 */
classifyCall(toolName: string, input: unknown, tool?: Readonly<ToolDefinition>): AiResearchSafetyDecision
```

Types: [ClaimStatus](evidence.zh.md#records-and-storage-domain) · [Run](evidence.zh.md#verify-routine) · [ToolDefinition](tools.zh.md) · [VerifyOptions](verify.zh.md#recording-as-evidence-claims)

Source: [`packages/experimental/pack-ai-research/src/index.ts`](../../packages/experimental/pack-ai-research/src/index.ts)

<a id="ctxalgorithmspack--algorithmspackservice"></a>

### `ctx.algorithmsPack` — `AlgorithmsPackService`

Service provided at `ctx.algorithmsPack`.

```ts cordis-catalog
/**
 * Build a deterministic differential oracle and property-test harness for `ctx.evolve` and `ctx.verifiers`.
 * @param request - language, candidate/oracle paths, seed, cases, and sanitizer mode.
 * @returns runnable harness specification, script, and `executable` verifier artifact.
 */
buildDifferentialHarness(request: DifferentialHarnessRequest): DifferentialHarnessSpec

/**
 * Build a counter-based (`perf stat` instruction counts + cgroup/time peak RSS) evaluator plan for `ctx.evolve`.
 * @param request - benchmark command, correctness checks or harness, tolerances, and weights.
 * @returns `evaluator` and `measure` configuration for `ctx.evolve`.
 */
buildInstructionCountEvaluator(request: InstructionCountEvaluatorRequest): InstructionCountEvaluatorPlan

/**
 * Build Vega-Lite and SVG complexity scaling plot specifications for `ctx.render`.
 * @param request - chart title, metric, empirical series, and theoretical reference curves.
 * @returns render request, Vega-Lite spec, standalone SVG, and per-series log-log fits.
 */
buildComplexityPlotSpec(request: ComplexityPlotRequest): ComplexityPlotSpec

/**
 * Validate a DIMACS CNF, SMT-LIB2, or CPLEX LP/MIP solver model within the configured byte budget.
 * @param format - solver model format.
 * @param text - model source text.
 * @returns structured validation summary with diagnostics.
 */
validateSolverModel(format: SolverModelFormat, text: string): SolverValidationResult

/**
 * Parse Kissat or CaDiCaL SAT Competition output.
 * @param text - raw solver output.
 * @param solver - explicit solver name or `'auto'`.
 * @returns parsed status, variable assignment, and optional telemetry.
 */
parseSatOutput(text: string, solver?: SatSolverKind): SatSolverResult

/**
 * Independently verify a variable assignment against every clause of a DIMACS CNF formula.
 * @param cnfText - DIMACS CNF source text.
 * @param assignment - map from 1-based variable id to truth value.
 * @returns satisfaction verdict and unsatisfied clause indices.
 */
verifyDimacsModel(cnfText: string, assignment: Readonly<Record<number, boolean>>): DimacsVerificationResult

/**
 * Parse Z3 SMT-LIB2 output including status, `(define-fun ...)` bindings, unsat core, and errors.
 * @param text - raw Z3 output.
 * @returns structured SMT result.
 */
parseSmtOutput(text: string): SmtSolverResult

/**
 * Parse HiGHS, SCIP, or OR-Tools LP/MIP solver output.
 * @param text - raw solver output.
 * @param solver - explicit solver kind or `'auto'`.
 * @returns structured MIP status, objective value, and primal variable values.
 */
parseMipOutput(text: string, solver?: MipSolverKind): MipSolverResult

/**
 * List all built-in role templates of the algorithms pack.
 * @returns role templates in definition order.
 */
roles(): readonly AlgorithmRoleTemplate[]

/**
 * Look up one role template by id.
 * @param id - role template id (for example `algorithm-engineer`).
 * @returns matching role template, or `undefined`.
 */
role(id: string): AlgorithmRoleTemplate | undefined

/**
 * List built-in duty templates, optionally filtered by default role id.
 * @param roleId - optional role template id filter.
 * @returns matching duty templates.
 */
duties(roleId?: string): readonly AlgorithmDutyTemplate[]

/**
 * Look up one duty template by id.
 * @param id - duty template id (for example `hotpath-evolution`).
 * @returns matching duty template, or `undefined`.
 */
duty(id: string): AlgorithmDutyTemplate | undefined

/**
 * Return the loaded bundled Agent Skills registrations shipped by this pack.
 * @returns bundled skills in declaration order.
 */
skills(): readonly SkillRegistration[]
```

Types: [SkillRegistration](skills.zh.md)

Source: [`packages/experimental/pack-algorithms/src/index.ts`](../../packages/experimental/pack-algorithms/src/index.ts)

<a id="ctxbench--benchservice"></a>

### `ctx.bench` — `BenchService`

Service mounted on `ctx.bench`.

```ts cordis-catalog
/**
 * Register a suite.
 * @param suite - suite to run; its fields are validated now.
 * @returns the disposer that removes the registration.
 * @throws BenchError `BENCH_SUITE_INVALID` or `BENCH_SUITE_REGISTERED`.
 */
register(suite: BenchSuite): () => void

/**
 * Register the task runner; one runner serves every suite.
 * @param runner - runner that executes tasks in their environments.
 * @returns the disposer that removes the registration.
 * @throws BenchError `BENCH_RUNNER_MISSING` when a runner is registered already.
 */
registerRunner(runner: TaskRunner): () => void

/**
 * List registered suites.
 * @returns suite ids in registration order.
 */
suites(): readonly string[]

/**
 * Estimate a run and compare it with the remaining cap; starts nothing.
 * @param options - suite, model, pack version, and task limit.
 * @returns the estimate and the cap arithmetic.
 * @throws BenchError `BENCH_SUITE_UNKNOWN`, `BENCH_OPTIONS_INVALID`, or `BENCH_SUITE_INVALID`.
 */
estimate(options: BenchRunOptions): Promise<BenchEstimate>

/**
 * Run a suite: refuse when the estimate exceeds the remaining cap, then run each task in a fresh ephemeral
 * environment, grade it, and store the result. A task failure is a stored `error` result and the run continues;
 * an environment that cannot be destroyed stops the run.
 * @param options - suite, model, pack version, task limit, and cancellation.
 * @returns the finished run record, `capped` when actual spend reached the cap before every task ran.
 * @throws BenchError `BENCH_CAP_EXCEEDED`, `BENCH_RUNNER_MISSING`, `BENCH_SUITE_UNKNOWN`, `BENCH_OPTIONS_INVALID`,
 *   `BENCH_SUITE_INVALID`, `BENCH_ENVIRONMENT_NOT_DESTROYED`, `BENCH_ABORTED`, or `BENCH_CLOSED`.
 * @throws EnvironmentError when an environment cannot be provisioned on a platform failure the run cannot survive.
 */
run(options: BenchRunOptions): Promise<BenchRunRecord>

/**
 * Read one run.
 * @param id - run id.
 * @returns the record, or `undefined` when none is stored.
 */
getRun(id: BenchRunId): BenchRunRecord | undefined

/**
 * List runs.
 * @param filter - optional suite, model, and pack version.
 * @returns matching runs in start order.
 */
listRuns(filter?: BenchRunFilter): readonly BenchRunRecord[]

/**
 * List the task results of a run.
 * @param runId - run id.
 * @returns results ordered by task id; empty when the run has none.
 */
results(runId: BenchRunId): readonly BenchResultRecord[]

/**
 * Make a complete run the baseline of its suite and model.
 * @param runId - run to adopt.
 * @returns the stored baseline.
 * @throws BenchError `BENCH_RUN_NOT_FOUND` or `BENCH_RUN_INCOMPLETE`.
 */
setBaseline(runId: BenchRunId): Promise<BenchBaselineRecord>

/**
 * Read the baseline of a suite and model.
 * @param suite - suite id.
 * @param model - model id.
 * @returns the baseline, or `undefined`.
 */
baseline(suite: string, model: string): BenchBaselineRecord | undefined

/**
 * Compare a complete run with the stored baseline of its suite and model.
 * @param runId - run under test.
 * @returns the verdict; `passed` is false when the pass rate dropped by more than `regressionTolerance`.
 * @throws BenchError `BENCH_RUN_NOT_FOUND`, `BENCH_RUN_INCOMPLETE`, or `BENCH_BASELINE_MISSING`.
 */
gate(runId: BenchRunId): BenchGateResult

/**
 * Export runs and their results for dashboards.
 * @param filter - optional suite, model, and pack version.
 * @returns a JSON-serializable document.
 */
export(filter?: BenchRunFilter): BenchExport

/**
 * Grade the recorded Sessions of a run with the deterministic trace graders and attach the findings.
 * @param runId - run whose task Sessions are graded.
 * @returns findings per task, counts per grader, and the findings as negative traces.
 * @throws BenchError `BENCH_RUN_NOT_FOUND` or `BENCH_TRACE_UNAVAILABLE`.
 */
traceReport(runId: BenchRunId): Promise<BenchTraceReport>
```

Types: [BenchBaselineRecord](bench.zh.md#baseline-and-regression-gate) · [BenchEstimate](bench.zh.md#cost-cap) · [BenchExport](bench.zh.md#json-export) · [BenchGateResult](bench.zh.md#baseline-and-regression-gate) · [BenchResultRecord](bench.zh.md#results-and-storage) · [BenchRunFilter](bench.zh.md#json-export) · [BenchRunId](bench.zh.md#results-and-storage) · [BenchRunOptions](bench.zh.md#suites-and-tasks) · [BenchRunRecord](bench.zh.md#results-and-storage) · [BenchSuite](bench.zh.md#suites-and-tasks) · [BenchTraceReport](bench.zh.md#trace-graders) · [TaskRunner](bench.zh.md#environments-and-the-runner)

Source: [`packages/experimental/bench/src/types.ts`](../../packages/experimental/bench/src/types.ts)

<a id="ctxbuildpack--buildpackservice"></a>

### `ctx.buildPack` — `BuildPackService`

Public service interface provided at `ctx.buildPack`.

```ts cordis-catalog
/**
 * Parse an ISO 10303-21 IFC-SPF document under the configured size and entity limits.
 * @param content - raw IFC-SPF file text.
 * @returns parsed {@link IfcDocument}.
 */
parseIfc(content: string): IfcDocument

/**
 * Query entities and attached properties from an IFC-SPF document.
 * @param content - raw IFC-SPF file text.
 * @param filter - optional type, id, GlobalId, name, property, and limit filter.
 * @returns structured {@link IfcQueryResult}.
 */
queryIfc(content: string, filter?: IfcQueryFilter): IfcQueryResult

/**
 * Apply a non-destructive property or attribute edit to an IFC-SPF document.
 * Refuses edits attempting to add or apply a professional engineering or architectural stamp/seal.
 * @param content - raw IFC-SPF file text.
 * @param edit - property or attribute edit specification.
 * @returns emitted valid IFC-SPF text and modified/added entity metadata.
 */
editIfcProperty(content: string, edit: IfcEditSpec): IfcEditResult

/**
 * Validate IFC header schema declarations, entity id uniqueness, `#ref` integrity, and entity arity.
 * @param content - raw IFC-SPF file text.
 * @returns structured {@link IfcValidationReport}.
 */
validateIfc(content: string): IfcValidationReport

/**
 * Run rule-based building compliance checks (egress doors, corridors, ceiling heights, fire ratings).
 * @param content - raw IFC-SPF file text.
 * @param overrides - optional per-call threshold overrides.
 * @returns structured {@link ComplianceReport} with advisory non-certification disclaimer.
 */
checkCompliance(content: string, overrides?: ComplianceThresholdOverrides): ComplianceReport

/**
 * Check a code-CAD part specification against bounding-box, wall-thickness, hole-clearance, hole-spacing,
 * volume/mass, and custom parametric constraints.
 * @param spec - part geometry and tolerance specification.
 * @returns structured {@link CadDimensionReport}.
 */
checkDimensions(spec: CadPartSpec): CadDimensionReport

/**
 * Evaluate one parametric CAD candidate for feasible optimization ranking.
 * @param spec - part geometry and tolerance specification.
 * @param objective - physical optimization objective.
 * @returns feasibility verdict, objective fitness, and full dimension report.
 */
evaluateCadCandidate(spec: CadPartSpec, objective: CadParameterObjective): CadParameterEvaluation

/**
 * Build a validated `EvolveRunRequest` for CAD parameter search compatible with `ctx.evolve.run()`.
 * @param options - target script, constraint checker command, benchmark command, and evidence context.
 * @returns `EvolveRunRequest` configured with the build pack's CAD MAP-Elites feature extractor.
 */
buildEvolveRequest(options: CadEvolveRequestOptions): EvolveRunRequest

/**
 * Inspect a request for prohibited design-stamping or professional-seal attempts without throwing.
 * @param request - action, tool name, arguments, or free-form text.
 * @returns inspection result.
 */
inspectSealRequest(request: SealCheckRequest): SealInspection

/**
 * Refuse requests attempting to stamp, seal, or certify real engineering or architectural designs.
 * @param request - action, tool name, arguments, or free-form text.
 * @throws PackBuildError `BUILD_PROFESSIONAL_SEAL_REFUSED` when prohibited stamping or sealing is detected.
 */
assertNotProfessionalSeal(request: SealCheckRequest): void

/**
 * List all registered build-domain role templates.
 * @returns built-in and dynamically registered role templates in registration order.
 */
roles(): readonly BuildRoleTemplate[]

/**
 * Look up one build-domain role template by id.
 * @param id - role template id (`cad-engineer`, `bim-coordinator`, `structural-analyst`, or custom).
 * @returns matching role template or `undefined`.
 */
role(id: string): BuildRoleTemplate | undefined

/**
 * List all registered build-domain duty templates, optionally filtered by default role id.
 * @param roleId - optional role template id filter.
 * @returns matching duty templates in registration order.
 */
duties(roleId?: string): readonly BuildDutyTemplate[]

/**
 * Look up one build-domain duty template by id.
 * @param id - duty template id.
 * @returns matching duty template or `undefined`.
 */
duty(id: string): BuildDutyTemplate | undefined

/**
 * Register an additional validated role template.
 * @param template - role template to validate and register.
 * @returns disposer removing the template.
 * @throws PackBuildError `PACK_BUILD_INVALID_TEMPLATE` when invalid or already registered.
 */
registerRole(template: BuildRoleTemplate): () => void

/**
 * Register an additional validated duty template.
 * @param template - duty template to validate and register.
 * @returns disposer removing the template.
 * @throws PackBuildError `PACK_BUILD_INVALID_TEMPLATE` when invalid or already registered.
 */
registerDuty(template: BuildDutyTemplate): () => void

/**
 * Return the bundled Agent Skills loaded by the build pack.
 * @returns bundled skill registrations.
 */
skills(): readonly SkillRegistration[]
```

Types: [SkillRegistration](skills.zh.md)

Source: [`packages/experimental/pack-build/src/service.ts`](../../packages/experimental/pack-build/src/service.ts)

<a id="ctxfinancemarketdata--marketdataservice"></a>

### `ctx.financeMarketData` — `MarketDataService`

Unified read-only point-in-time market-data service mounted on `ctx.financeMarketData`.

```ts cordis-catalog
/**
 * Search SEC EDGAR full-text filings filed on or before `asOf`.
 * @param request - search query, optional form/CIK/date bounds, and `asOf`.
 * @returns point-in-time filtered SEC filing hits and evidence descriptor.
 */
secSearchFilings(request: SecSearchRequest): Promise<SecSearchResult>

/**
 * List SEC EDGAR company submissions filed on or before `asOf`.
 * @param request - CIK, optional form filter, and `asOf`.
 * @returns point-in-time filtered filings and evidence descriptor.
 */
secCompanyFilings(request: SecCompanyFilingsRequest): Promise<SecCompanyFilingsResult>

/**
 * Fetch SEC EDGAR XBRL companyfacts filtered strictly by each fact's `filed` date `<= asOf`.
 * @param request - CIK, XBRL concept, optional taxonomy/unit, and `asOf`.
 * @returns point-in-time XBRL facts and evidence descriptor.
 */
secXbrlFacts(request: SecXbrlFactsRequest): Promise<SecXbrlFactsResult>

/**
 * Fetch FRED / ALFRED macroeconomic series observations available on or before `asOf`.
 * @param request - series id, optional date bounds, and `asOf`.
 * @returns vintage-consistent macroeconomic observations and evidence descriptor.
 */
fredSeriesObservations(request: FredSeriesRequest): Promise<FredSeriesResult>

/**
 * Fetch China A-share or Hong Kong daily OHLCV bars via AKShare or Baostock on or before `asOf`.
 * @param request - symbol, market (`cn-a` or `hk`), optional provider/dates, and `asOf`.
 * @returns point-in-time daily bars and evidence descriptor.
 */
cnHkDailyBars(request: CnHkBarsRequest): Promise<CnHkBarsResult>

/**
 * Fetch China A-share or Hong Kong financial disclosures filtered by `announceDate <= asOf`.
 * @param request - symbol, market (`cn-a` or `hk`), optional provider, and `asOf`.
 * @returns point-in-time financial disclosures and evidence descriptor.
 */
cnHkFinancialReports(request: CnHkFinancialsRequest): Promise<CnHkFinancialsResult>

/**
 * Fetch historical OHLCV bars from optional paid providers (`tushare`, `polygon`, `databento`)
 * routed strictly through the Host credential gateway.
 * @param request - paid provider id, symbol, date bounds, and `asOf`.
 * @returns point-in-time bars and evidence descriptor.
 */
gatewayDailyBars(request: GatewayBarsRequest): Promise<GatewayBarsResult>

/**
 * Fetch financial disclosures from optional paid providers (`tushare`, `polygon`, `databento`)
 * routed strictly through the Host credential gateway and filtered by `announceDate <= asOf`.
 * @param request - paid provider id, symbol, and `asOf`.
 * @returns point-in-time disclosures and evidence descriptor.
 */
gatewayFinancialReports(request: GatewayFinancialsRequest): Promise<GatewayFinancialsResult>

/**
 * Fetch public cryptocurrency OHLCV candles from CCXT public endpoints with zero authentication.
 * @param request - exchange, symbol, timeframe, date bounds, and `asOf`.
 * @returns point-in-time candles and evidence descriptor.
 */
ccxtPublicOhlcv(request: CcxtOhlcvRequest): Promise<CcxtOhlcvResult>

/**
 * Fetch public cryptocurrency trades from CCXT public endpoints with zero authentication.
 * @param request - exchange, symbol, optional limit, and `asOf`.
 * @returns point-in-time public trade prints and evidence descriptor.
 */
ccxtPublicTrades(request: CcxtTradesRequest): Promise<CcxtTradesResult>

/**
 * Fetch a public live cryptocurrency ticker or orderbook snapshot; refuses historical `asOf` cutoffs
 * loudly with `FINANCE_AS_OF_UNSUPPORTED` because live snapshots cannot be reconstructed point-in-time.
 * @param request - exchange, symbol, operation (`ticker` or `orderbook`), and `asOf`.
 * @returns live snapshot when `asOf` matches the current UTC day.
 */
ccxtPublicSnapshot(request: CcxtSnapshotRequest): Promise<CcxtSnapshotResult>

/**
 * Dispose the underlying HTTP client, aborting any in-flight market-data requests.
 * @returns resolution once active request queues settle.
 */
dispose(): Promise<void>
```

Source: [`packages/experimental/pack-finance/src/market-data/types.ts`](../../packages/experimental/pack-finance/src/market-data/types.ts)

<a id="ctxfinancepack--financepackservice"></a>

### `ctx.financePack` — `FinancePackService`

High-level finance pack service mounted on `ctx.financePack`.

```ts cordis-catalog
/**
 * Audit a backtest artifact for lookahead, cutoff, survivorship, and cost accounting defects.
 * @param artifact - validated backtest artifact.
 * @returns structured validity report.
 */
checkBacktest(artifact: FinanceBacktestArtifact): BacktestValidityReport

/**
 * Evaluate whether a tool call targets never-class `trade`/`payment`/`transfer` or read-only market data.
 * @param toolName - registered tool name.
 * @param input - parsed model arguments.
 * @returns structured safety decision.
 */
classifyCall(toolName: string, input: unknown): FinanceSafetyDecision
```

Source: [`packages/experimental/pack-finance/src/index.ts`](../../packages/experimental/pack-finance/src/index.ts)

<a id="ctxhardwarepack--hardwarepackservice"></a>

### `ctx.hardwarePack` — `HardwarePackService`

Service provided on `ctx.hardwarePack` when the hardware pack plugin is mounted.

```ts cordis-catalog
/**
 * Parse a KiCad CLI ERC JSON report using configured size limits.
 * @param jsonText - raw JSON output from `kicad-cli sch erc --format json`.
 * @returns structured ERC findings with millimeter coordinates.
 */
parseErc(jsonText: string): KicadReportSummary

/**
 * Parse a KiCad CLI DRC JSON report using configured size limits.
 * @param jsonText - raw JSON output from `kicad-cli pcb drc --format json`.
 * @returns structured DRC findings with millimeter coordinates.
 */
parseDrc(jsonText: string): KicadReportSummary

/**
 * Validate a Gerber and drill output file list against configured required layers.
 * @param files - list of Gerber/drill filenames.
 * @param requiredLayers - optional override for configured `requiredGerberLayers`.
 * @returns Gerber layer completeness result.
 */
validateGerbers(files: readonly string[], requiredLayers?: readonly string[]): GerberValidationResult

/**
 * Validate a KiCad CSV BOM using configured size limits.
 * @param csvText - raw CSV text.
 * @returns BOM consistency report.
 */
validateBom(csvText: string): BomValidationResult

/**
 * Parse S2-10 datasheet Markdown into a validated {@link DatasheetSpec} with page evidence locators.
 * @param markdown - parsed datasheet Markdown.
 * @param sourceFile - workspace-relative or agent path of the datasheet.
 * @param contentHash - optional SHA-256 content hash.
 * @returns extracted specification.
 */
parseDatasheet(markdown: string, sourceFile: string, contentHash?: string): DatasheetSpec

/**
 * Generate a C register header from an extracted {@link DatasheetSpec} using configured guard prefix.
 * @param spec - extracted datasheet specification.
 * @param options - optional overrides for prefix or include guard.
 * @returns C header text.
 */
generateRegisterHeader(spec: DatasheetSpec, options?: Partial<RegisterHeaderOptions>): string

/**
 * Classify a tool call as physical `hardware-flash`, routine virtual simulation, read-only analysis, or unclassified.
 * @param toolName - registered tool name.
 * @param input - tool call arguments.
 * @returns detailed safety decision.
 */
classifyCall(toolName: string, input: unknown): HardwareSafetyDecision
```

Source: [`packages/experimental/pack-hardware/src/index.ts`](../../packages/experimental/pack-hardware/src/index.ts)

<a id="ctxharnesslearning--harnesslearningservice"></a>

### `ctx.harnessLearning` — `HarnessLearningService`

Service mounted on `ctx.harnessLearning`.

```ts cordis-catalog
/**
 * Mine failed or costly turns, negative intervention feedback, and watchdog incidents into deterministic records.
 * @param request - session ids, traces, bench reports, feedback, and watchdog sources.
 * @returns deduplicated incidents in deterministic order.
 */
mine(request: MineRequest): Promise<readonly MinedIncident[]>

/**
 * Turn mined incidents into structured, content-addressed evaluation cases.
 * @param incidents - mined incidents.
 * @param options - snapshot defaults (workspace ref, skill versions, charter ref).
 * @returns extracted evaluation cases in deterministic order.
 */
extractEvalCases(incidents: readonly MinedIncident[], options?: ExtractEvalCasesOptions): readonly EvalCase[]

/**
 * Invoke the learner to propose skill or charter prompt edits and enforce the hard target-path security guard.
 * @param request - eval cases, trajectories, editable targets, and cancellation signal.
 * @returns validated proposals targeting skills or charters only.
 * @throws HarnessLearningError `HARNESS_LEARNING_FORBIDDEN_TARGET` if any edit targets the agent loop, plugins, or disallowed paths.
 */
propose(request: ProposeRequest): Promise<readonly LearningProposal[]>

/**
 * Gate a validated proposal against both the extracted eval case set and the regression set.
 * @param proposal - validated proposal.
 * @param evalCases - extracted eval cases the proposal must improve.
 * @param options - regression cases or bench suite and cancellation signal.
 * @returns gate verdict with pass-rate deltas and regressed case ids.
 */
evaluateProposal( proposal: LearningProposal, evalCases: readonly EvalCase[], options?: EvaluateProposalOptions, ): Promise<ProposalGateResult>

/**
 * Submit a gate-passing proposal to human approval and, upon approval, publish a new immutable version.
 * Proposals whose gate did not pass are returned as `rejected-by-gate` and never reach human approval.
 * @param proposal - validated proposal.
 * @param gate - gate verdict from {@link HarnessLearningService.evaluateProposal}.
 * @param options - approvers and cancellation signal.
 * @returns final outcome (`rejected-by-gate`, `rejected-by-human`, or `published`).
 */
reviewAndPublish( proposal: LearningProposal, gate: ProposalGateResult, options?: ReviewAndPublishOptions, ): Promise<ProposalOutcome>

/**
 * Run the complete gated harness-learning cycle: mine, extract, propose (guarded), gate, approve, and publish.
 * @param request - cycle inputs covering mining, trajectories, regression set, and approvers.
 * @returns incidents, extracted eval cases, and proposal outcomes.
 */
runCycle(request: LearningCycleRequest): Promise<LearningCycleResult>

/**
 * List all published versions of a skill or charter in publication order.
 * @param targetKind - `'skill'` or `'charter'`.
 * @param targetName - target name.
 * @returns immutable version history.
 */
listVersions(targetKind: ProposalTargetKind, targetName: string): readonly PublishedVersion[]

/**
 * Read one published version by target and version identifier.
 * @param targetKind - `'skill'` or `'charter'`.
 * @param targetName - target name.
 * @param version - version identifier.
 * @returns the published version, or `undefined` when absent.
 */
getVersion(targetKind: ProposalTargetKind, targetName: string, version: string): PublishedVersion | undefined
```

Source: [`packages/experimental/harness-learning/src/types.ts`](../../packages/experimental/harness-learning/src/types.ts)

<a id="ctxsystemspack--systemspackservice"></a>

### `ctx.systemsPack` — `SystemsPackService`

Public service exposed as `ctx.systemsPack`.

```ts cordis-catalog
/**
 * Parse and review an OpenTofu / Terraform JSON execution plan.
 * @param planJson - raw JSON text of `tofu show -json` / `terraform show -json`.
 * @returns structured findings, summary counts, pass/fail verdict, and evidence claim drafts.
 */
reviewIacPlan(planJson: string): IacPlanReviewResult

/**
 * Parse and analyze an OpenTelemetry OTLP JSON trace export.
 * @param traceJson - raw OTLP JSON text.
 * @returns latency anomalies, error cascades, retry storms, root causes, findings, and evidence claim drafts.
 */
analyzeTraces(traceJson: string): TraceIncidentResult

/**
 * Classify a tool or shell invocation for `ctx.autonomy`.
 * @param call - tool name and parsed model arguments.
 * @returns `deploy`, `publish`, `read`, `write-domain`, or `undefined` to defer.
 */
classifyCall(call: Pick<ClassifierCall, 'toolName' | 'input'>): ActionClassification | undefined

/**
 * Record IaC or trace finding claim drafts into a mounted `ctx.evidence` ledger linked to the analyzed artifact source.
 * @param request - evidence service, claim drafts, artifact locator and hash, and Session metadata.
 * @returns ids of the recorded claims in input order.
 */
recordEvidence(request: RecordEvidenceRequest): Promise<readonly ClaimId[]>

/**
 * Return the built-in systems role templates.
 * @returns immutable list of role templates.
 */
roleTemplates(): readonly SystemsRoleTemplate[]

/**
 * Return the built-in systems duty templates.
 * @returns immutable list of duty templates.
 */
dutyTemplates(): readonly SystemsDutyTemplate[]
```

Types: [ActionClassification](autonomy.zh.md) · [ClaimId](evidence.zh.md#records-and-storage-domain)

Source: [`packages/experimental/pack-systems/src/service.ts`](../../packages/experimental/pack-systems/src/service.ts)

<a id="harness-learning-events"></a>

### `harness-learning/*` events

<a id="harness-learningpublished--emit"></a>

#### `harness-learning/published` — emit

A human-approved skill or charter prompt version passed the regression gate and was published.

```ts cordis-catalog
/**
 * A human-approved skill or charter prompt version passed the regression gate and was published.
 * @mode emit
 * @param version - immutable published version record.
 */
'harness-learning/published'(version: PublishedVersion): void
```

Source: [`packages/experimental/harness-learning/src/types.ts`](../../packages/experimental/harness-learning/src/types.ts)
<!-- END GENERATED cordis-surface -->
