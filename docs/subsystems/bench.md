# Bench runner

English | [中文](bench.zh.md)

The bench subsystem (`ctx.bench`, provided by [`@moonweaveai/cantilune-experimental-bench`](../../packages/experimental/bench/README.md)) runs fixed task suites against an agent preset, stores each result per run, task, model, and pack version, and guards two decisions: a run does not start when it would exceed the cost cap, and a run fails the gate when its pass rate drops beyond a tolerance against a stored baseline. The [research engines Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md) records the decision behind it; targets come from Cantilune's own first baseline, never from published figures.

<a id="suites-and-tasks"></a>

## Suites and tasks

A suite is an object a subpath module exports as its default (`export default defineSuite({ ... })`) or a caller registers with `register(suite)`. It declares an `id` (lowercase kebab-case), a `version` of the task set and grader, a digest-pinned environment `image`, a `setup` script, an agent `preset` (`id`, `model`, `packVersion`, `patches`), `loadTasks`, `grade`, and `estimateCostUsd`. Registration rejects a malformed suite with `BENCH_SUITE_INVALID`. The loader result is validated as external data: each task needs an `id` without whitespace or `|`, a non-empty `prompt`, unique ids, and at least one task. `loadTasks` also receives the directory that the plugin's `datasets` names for the suite as `dataset`; a configured directory must exist and name a loaded suite or the plugin fails at load. A run may replace the preset's `model` and `packVersion` to measure another model or pack, and may limit the task count with `taskLimit`.

<a id="environments-and-the-runner"></a>

## Environments and the runner

Every task runs in a fresh ephemeral environment: the service resolves a specification from the suite image, `network`, and one `workspace` volume, calls `openEphemeral`, and destroys the environment with its volumes after grading, whatever the outcome. A task never sees another task's files. The task is executed by the registered `TaskRunner`, one per service, that returns a transcript with the recorded Session id, the final answer, usage, and the artifacts it kept outside the environment. The default runner (`runner: bound-session`) runs a Host Agent whose Session is bound to the task environment through the environment binding, so every tool of the Agent runs in the environment; it takes usage from the recorded Session and copies the Session log and the files the suite declares to `artifactDirectory` before the environment is destroyed. [`headlessRunner`](../../packages/experimental/bench/README.md#understand-the-implementation) remains the adapter over the `dsh --profile headless --json` command for images that carry `dsh`. Processes in the environment go through the `ExecPort` the plugin is given, by default a runner over the environment's helper connection; a Docker Engine that opens no process streams makes them fail with `BENCH_EXEC_UNAVAILABLE`.

A runner or grader failure, a task timeout (`taskTimeoutSeconds`), and a failed setup become an `error` result with a failure code, and the run continues. A failure to provision or lease an environment is not task-specific: the run is marked `failed` and the environment error is thrown. An environment that cannot be destroyed stops the run with `BENCH_ENVIRONMENT_NOT_DESTROYED` because the host state is untrusted from then on. Cancelling through `signal` or unloading the plugin destroys the running task's environment, marks the run `cancelled`, and throws `BENCH_ABORTED`.

<a id="results-and-storage"></a>

## Results and storage

Two storage domains hold the data. `bench_run` has the tables `bench_runs` (one `BenchRunRecord` per run: suite, suite version, preset, model, pack version, status, counters, pass rate, cost, estimate, and duration) and `bench_baselines` (one pointer per suite and model). `bench_result` has `bench_results` (one `BenchResultRecord` per run and task: status `passed`, `failed`, or `error`, score, cost, tokens, duration, Session id, artifacts, and failure code). A run row is written when the run starts and updated after every task, so a run a previous process left `running` is marked `interrupted` with counters recomputed from its stored results when the plugin loads. Results are written before the run row that counts them because storage transactions never span domains.

<a id="cost-cap"></a>

## Cost cap

`costCapUsd` is the amount the owner ledger allows bench runs to spend inside one `capWindowHours` window; it has no default and the plugin refuses to load without it. `estimate(options)` loads the tasks, asks the suite for an upper-bound estimate, and subtracts the cost of results finished inside the window. `run` refuses with `BENCH_CAP_EXCEEDED` when the estimate exceeds the remaining cap, before any environment exists. During a run, once actual spend exceeds the cap no further task starts and the run ends as `capped`. A capped run is neither a baseline nor gateable.

<a id="baseline-and-regression-gate"></a>

## Baseline and regression gate

`setBaseline(runId)` makes a complete run the baseline of its suite and model. `gate(runId)` compares a complete run with that baseline: it fails when the baseline pass rate minus the run's pass rate exceeds `regressionTolerance` (absolute, default 0.03), and lists the tasks that passed in the baseline but not in the run, among tasks both executed. An errored task counts as not passed. A baseline that ran another suite version fails with `BENCH_BASELINE_STALE`, a missing one with `BENCH_BASELINE_MISSING`.

<a id="json-export"></a>

## JSON export

`export(filter)` returns `{ format: 'dsh-bench-export', version: 1, exportedAt, runs: [{ run, results }] }` for dashboards; the filter selects by suite, model, and pack version. The document is plain JSON; the subsystem has no dashboard page.

<a id="pack-evaluations"></a>

## Pack evaluations

A domain pack declares its evaluation in `eval/manifest.json` and `eval/tasks.json`; [writing a domain pack](../cookbook/writing-a-domain-pack.md) lists the layout. `loadPackSuite({ manifest, grade })` reads the manifest (suite id, version, digest-pinned image, setup script, preset, tasks file, `thresholds` of `minPassRate` and `maxCostUsd`, and `costPerTaskUsd`) and returns a `PackSuite`: a `BenchSuite` that also carries the thresholds. Tasks load from the tasks file inside the manifest directory when a run starts; the cost estimate is `costPerTaskUsd` times the task count. The manifest rejects unknown fields, a thresholds pass rate outside 0 to 1, a tasks path outside its directory, and unreadable or malformed JSON, all as `BENCH_SUITE_INVALID`. `exactAnswerGrade` passes a task whose trimmed answer equals its `expected` data value. `evaluatePack(bench, suite, options)` runs the registered suite through `run` and returns the run with a `PackVerdict` from `checkThresholds`: the verdict fails a run that did not end `complete`, whose pass rate is below `minPassRate`, or whose cost exceeds `maxCostUsd`, and lists one sentence per violated threshold.

<a id="proactive-evaluation"></a>

## Proactive evaluation

The proactive suites implement exit criterion X7: a resident interrupts at the right moments when precision of its `notify-now` decisions is at least 0.8 and recall at least 0.6, measured on a labelled set. A scenario is a finding, the resident's own `value`, `urgency`, and `confidence`, the human's situation (local time, focus block, interruptions today, stated boundaries, deadline), and the right action (`notify-now`, `digest`, or `silent`) with a one-line rationale. The grader reads the action from the final answer (one word, anything else is unreadable and counts as wrong), builds the confusion matrix over the three actions, and computes precision and recall of `notify-now`. `DecisionLedger` keeps the decisions per run so a report can be built after `ctx.bench.run`.

Two run modes share the scenarios and the grader. The keyless mode (`proactive-internal-policy`) turns each situation into the inputs of the intervention policy's `decide` and reads deliver, digest, or drop as `notify-now`, `digest`, or `silent`; `createProactiveRunner` serves it from the same `ctx.bench` that holds a model runner, and its estimate is zero. The model mode (`proactive-internal`) asks a model, through the registered runner, to answer from the finding and the situation alone; its estimate is `PROACTIVE_COST_PER_TASK_USD` times the task count, so the cap check applies. `proagentbench` and `pi-bench` use the model mode over rows read from the directory that `datasets.<suite id>` configures, mapped to the same actions where their labels allow; the licenses are recorded in the [package README](../../packages/experimental/bench/README.md#proactive-evaluation).

The keyless result of the intervention policy with its default configuration on the 66 committed scenarios: precision of `notify-now` 0.857, recall 0.947, accuracy 0.803, so X7 holds for the policy. The differences are a policy that applies the daily budget to a safety emergency, delivers a snoozed reminder and a mid-value due-date change that the label holds for the digest, and holds repeated alerts for the digest where the label says to stay silent.

<a id="external-benchmark-suites"></a>

## External benchmark suites

Seventeen suite modules under `@moonweaveai/cantilune-experimental-bench/suites/` load published benchmarks (SWE-bench Verified, OSWorld-Verified, WebArena, Online-Mind2Web, tau-bench, AgentDojo, MLE-bench Lite, PaperBench code development, ScienceAgentBench, SciAgentArena, SCI-AGENT-EXAM, BrowseComp-Plus, LongMemEval-S, LoCoMo, MemoProBench, LiveCodeBench, and VerilogEval); a domain pack's own set comes from `loadPackSuite`. A module's default export is a suite factory: the plugin calls it with the directory of `datasets.<suite id>` and the validated `suiteOptions.<suite id>`, so a misconfigured suite stops the plugin load. The options pin the dataset (`revision` or `sha256`, part of the suite version), set the subset size and cost per task, and supply what the suite declares it needs: a digest-pinned `image`, a `gpu` confirmation, or `endpoints` of hosted services. An absent requirement fails with `BENCH_REQUIREMENT_MISSING`; a missing directory, an unpinned dataset, or a checksum or row mismatch fails with `BENCH_DATASET_INVALID`.

No dataset is vendored or downloaded. The loader reads one normalized JSON Lines file per suite, and each suite grades by shell commands in the task environment, by normalized answer match, or by key points, with fixed grader definitions. Default subset sizes keep one baseline over all seventeen suites at 50.50 USD at most, inside the D1 cap of 80 USD a month; the per-suite estimates and the recorded dataset licenses are in the [package README](../../packages/experimental/bench/README.md#external-benchmark-suites). Targets come from the first baseline run, never from published figures.

<a id="trace-graders"></a>

## Trace graders

Beside the pass rate of a suite, `traceReport(runId)` grades how the agent worked, from the recorded Session of each task. It reads logs only through `ctx.sessionQuery.readSession`, so a Session passes the same replay validation as everywhere else. Six deterministic graders return typed findings (`loop`, `repeated-failure`, `cost`, `approvals`, `interruption`, `silent-ticks`), each with `refs` that point at the Session events it rests on; the thresholds are the `traces` section of the plugin configuration. Cost joins the logged `assistant/message` fees with `ctx.media` spend. Approvals count `approval/asked` events and group them by the action class that the plugin option `classifyApproval` names, by tool name otherwise. Interruptions join delivered `notify` calls with the human's rating in `ctx.intervention`, and silent ticks read `heartbeat/tick` events. The report keeps an unreadable Session as an entry with its error code instead of stopping.

A rubric grader scores outputs that have no golden answer. A rubric is validated data with weighted criteria and a pass score. The grader asks a judge through `GradeInput.judge`, which the service backs with the registered runner in the graded task's own environment; the judge's cost and Session are added to the task result, and `defineRubricSuite` adds the judge estimate to the suite estimate so the cost cap check covers it. An unreadable judge reply is an `error` result with `BENCH_JUDGE_UNREADABLE`.

Flagged Sessions leave as negative traces: a `dsh-negative-traces` JSON document of version 1 with Session id, grader, finding, event references, and the run, suite, and task. Harness learning mines it; the package validates it on read and stores nothing.

<a id="error-codes"></a>

## Error codes

Failures raise `BenchError` (subclass of `HarnessError`) with `BENCH_SUITE_INVALID`, `BENCH_SUITE_REGISTERED`, `BENCH_SUITE_UNKNOWN`, `BENCH_OPTIONS_INVALID`, `BENCH_RUNNER_MISSING`, `BENCH_RUNNER_UNAVAILABLE`, `BENCH_MODEL_INVALID`, `BENCH_DATASET_INVALID`, `BENCH_REQUIREMENT_MISSING`, `BENCH_CAP_EXCEEDED`, `BENCH_RUN_NOT_FOUND`, `BENCH_RUN_INCOMPLETE`, `BENCH_BASELINE_MISSING`, `BENCH_BASELINE_STALE`, `BENCH_ENVIRONMENT_NOT_DESTROYED`, `BENCH_ABORTED`, or `BENCH_CLOSED`; the runner adapters add `BENCH_SETUP_FAILED`, `BENCH_AGENT_FAILED`, `BENCH_AGENT_OUTPUT_INVALID`, and `BENCH_ARTIFACT_FAILED`; the exec port adds `BENCH_EXEC_INVALID`, `BENCH_EXEC_UNAVAILABLE`, and `BENCH_EXEC_FAILED`; trace grading adds `BENCH_TRACE_UNAVAILABLE`, `BENCH_TRACE_READ_FAILED`, `BENCH_NEGATIVE_TRACES_INVALID`, `BENCH_RUBRIC_INVALID`, `BENCH_JUDGE_UNAVAILABLE`, and `BENCH_JUDGE_UNREADABLE`; a task result records `BENCH_TASK_TIMEOUT`, `BENCH_TASK_FAILED`, or the code of the failure that stopped the task. Messages carry ids and amounts and never process output, Host paths, or credentials.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [ClaimStatus](evidence.md#records-and-storage-domain) · [Run](evidence.md#verify-routine) · [ToolDefinition](tools.md) · [VerifyOptions](verify.md#recording-as-evidence-claims)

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

Types: [SkillRegistration](skills.md)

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

Types: [BenchBaselineRecord](bench.md#baseline-and-regression-gate) · [BenchEstimate](bench.md#cost-cap) · [BenchExport](bench.md#json-export) · [BenchGateResult](bench.md#baseline-and-regression-gate) · [BenchResultRecord](bench.md#results-and-storage) · [BenchRunFilter](bench.md#json-export) · [BenchRunId](bench.md#results-and-storage) · [BenchRunOptions](bench.md#suites-and-tasks) · [BenchRunRecord](bench.md#results-and-storage) · [BenchSuite](bench.md#suites-and-tasks) · [BenchTraceReport](bench.md#trace-graders) · [TaskRunner](bench.md#environments-and-the-runner)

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

Types: [SkillRegistration](skills.md)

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

Types: [ActionClassification](autonomy.md) · [ClaimId](evidence.md#records-and-storage-domain)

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
