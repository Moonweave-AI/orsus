# Bench runner

English | [中文](bench.zh.md)

The bench subsystem (`ctx.bench`, provided by [`@moonweaveai/dsh-experimental-bench`](../../packages/experimental/bench/README.md)) runs fixed task suites against an agent preset, stores each result per run, task, model, and pack version, and guards two decisions: a run does not start when it would exceed the cost cap, and a run fails the gate when its pass rate drops beyond a tolerance against a stored baseline. The [research engines Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md) records the decision behind it; targets come from Cantilune's own first baseline, never from published figures.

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

Seventeen suite modules under `@moonweaveai/dsh-experimental-bench/suites/` load published benchmarks (SWE-bench Verified, OSWorld-Verified, WebArena, Online-Mind2Web, tau-bench, AgentDojo, MLE-bench Lite, PaperBench code development, ScienceAgentBench, SciAgentArena, SCI-AGENT-EXAM, BrowseComp-Plus, LongMemEval-S, LoCoMo, MemoProBench, LiveCodeBench, and VerilogEval); a domain pack's own set comes from `loadPackSuite`. A module's default export is a suite factory: the plugin calls it with the directory of `datasets.<suite id>` and the validated `suiteOptions.<suite id>`, so a misconfigured suite stops the plugin load. The options pin the dataset (`revision` or `sha256`, part of the suite version), set the subset size and cost per task, and supply what the suite declares it needs: a digest-pinned `image`, a `gpu` confirmation, or `endpoints` of hosted services. An absent requirement fails with `BENCH_REQUIREMENT_MISSING`; a missing directory, an unpinned dataset, or a checksum or row mismatch fails with `BENCH_DATASET_INVALID`.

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
<!-- END GENERATED cordis-surface -->
