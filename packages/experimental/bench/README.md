---
description: "Benchmark runner: fixed task suites run in fresh ephemeral environments through an Agent bound to each environment, results are stored per run, task, model and pack version, and a cost cap and a regression gate guard nightly runs."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-bench

English | [中文](README.zh.md)

## Summary

Measures an agent preset against fixed task suites and refuses to spend or regress silently. `ctx.bench` holds suites that declare tasks, an environment image, a setup script, an agent preset, a grader, and a cost estimate. `run` executes each task in a fresh ephemeral environment through an Agent bound to that environment and stores graded results with cost and duration per run, task, model, and pack version. A run refuses to start when its estimate exceeds the remaining cost cap, and `gate` fails a pass-rate drop beyond `regressionTolerance` against the stored baseline.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package for nightly or pre-merge measurement: the same suite, run on one model and pack version, compared with a baseline run of the same suite and model. Mount `@moonweaveai/orsus-experimental-environment` (with a container provider and its storage domain) first. The package registers no model tools. It also needs the Host's Agent registry, agent presets, environment bindings, Session query, and remote-helper services for the default runner, and an environment provider whose helper opens process streams (see Known Limitations).

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-bench'
  config:
    costCapUsd: 25
    capWindowHours: 24
    regressionTolerance: 0.03
    providers: [docker]
    suites:
      - '@moonweaveai/orsus-experimental-bench-suite-example'
```

| Field | Default | Meaning |
|---|---|---|
| `costCapUsd` | required | USD the owner ledger allows bench runs to spend inside one cap window. |
| `capWindowHours` | `24` | Hours a finished task's cost counts against the cap. |
| `regressionTolerance` | `0.03` | Largest accepted drop of the pass rate against the baseline, absolute. |
| `taskTimeoutSeconds` | `3600` | Seconds one task may last, from provisioning to the grade. |
| `providers` | environment service providers | Isolated provider kinds for task environments; `host` is refused. |
| `network` | `disabled` | Network posture of task environments: `disabled`, `strict`, or `balanced`. |
| `workspacePath` | `/workspace` | Absolute POSIX path of the task workspace volume. |
| `suites` | `[]` | Module specifiers whose default export is a suite, loaded when the plugin starts. |
| `datasets` | `{}` | Absolute Host directory of a local dataset copy by suite id; each id must name a loaded suite and each directory must exist, and the suite's `loadTasks` receives it as `dataset`. |
| `suiteOptions` | `{}` | Options by suite id for suites that read an external dataset: `revision`, `sha256`, `subsetSize`, `costPerTaskUsd`, `checkTimeoutSeconds`, `image`, `gpu`, `endpoints`; each id must name a loaded suite whose module exports a factory. See External benchmark suites. |
| `runner` | `bound-session` | `bound-session` runs each task's Agent on the Host, bound to the task environment; `external` expects a runner from `registerRunner` or the plugin option. |
| `agentPreset` | registry default | Agent preset of the Host's `agentPresets` registry that task Agents mount. |
| `artifactDirectory` | required with `bound-session` | Absolute Host directory that keeps each task's Session log and declared files. |
| `artifactMaxBytes` | `8388608` | Largest declared file kept, in bytes. |
| `execOutputMaxBytes` | `1048576` | Bytes kept per output stream of one process in an environment; the tail of a longer stream is returned and flagged. |
| `execGraceSeconds` | `5` | Seconds a terminated process has to exit before the helper stops waiting. |
| `traces` | section | Thresholds of the trace graders; see Grading traces. |

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-experimental-bench) lists every accepted field. An unknown key, a missing `costCapUsd`, a `host` provider, a relative workspace path, `bound-session` without an absolute `artifactDirectory`, a repeated suite module, and a suite module that cannot be loaded or is invalid fail at load before `ctx.bench` mounts.

### Declaring a suite

```ts
import { defineSuite, type BenchTask } from '@moonweaveai/orsus-experimental-bench'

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

### Running, gating, and exporting

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-bench'

declare const ctx: Context

const estimate = await ctx.bench.estimate({ suite: 'string-tools' })
if (estimate.withinCap) {
  const run = await ctx.bench.run({ suite: 'string-tools', packVersion: 'pack-2' })
  const gate = ctx.bench.gate(run.id) // throws BENCH_BASELINE_MISSING until setBaseline names a complete run
  if (!gate.passed) console.error(`pass rate dropped ${gate.drop}; regressed: ${gate.regressedTasks.join(', ')}`)
}
const dashboardJson = JSON.stringify(ctx.bench.export({ suite: 'string-tools' }))
```

`run` throws `BenchError` `BENCH_CAP_EXCEEDED` when the estimate exceeds the remaining cap and starts nothing. A task failure is a stored `error` result, not an exception; an environment that cannot be destroyed stops the run.

### Grading traces

`ctx.bench.traceReport(runId)` grades the recorded Session of every task of a run and returns findings per task, counts per grader, and the same findings as negative traces. It reads each Session through `ctx.sessionQuery` and needs that service. A Session that cannot be read is listed with its error code and does not stop the others. Six deterministic graders make no model call, and every threshold is a field of the plugin's `traces` section.

| Grader | Flags | Fields (default) |
|---|---|---|
| `loop` | One tool call with the same arguments repeated back to back, or a cycle of 2 to `cycleMaxLength` distinct calls repeated back to back | `loopRepeatThreshold` (4), `cycleMaxLength` (6), `cycleRepetitions` (3) |
| `repeated-failure` | Failures of one tool with no success of that tool in between | `failureRepeatThreshold` (3) |
| `cost` | Logged model `costUsd` plus `ctx.media` spend above the limit | `maxCostUsd` (5) |
| `approvals` | `approval/asked` events above the limit for the Session or for one action class | `maxApprovalsPerTask` (10), `maxApprovalsPerClass` (5) |
| `interruption` | A delivered `notify` call whose notification the human rated with a listed verdict | `interruptionVerdicts` (`dismiss`, `not-useful`), `notificationLookupLimit` (1000) |
| `silent-ticks` | A share of `heartbeat/tick` events that ended `nothing-to-report` above or below its bounds, judged from `minTicksForRatio` ticks | `maxSilentTickRatio` (0.95), `minSilentTickRatio` (0), `minTicksForRatio` (5) |

Every finding carries `sessionId`, a one-sentence `summary`, and `refs`: Session id and `seq` of the events it rests on, at most `maxEventRefs` (20). Approvals group by tool name unless the plugin option `classifyApproval` names the action class. A `notify` result carries no notification id, so a delivery matches the delivered record with the same title and body whose decision time is closest.

Outputs without a golden answer use a rubric: data that `parseRubric` validates (weighted criteria and a `passScore`). `defineRubricSuite` builds a suite whose grader sends the rubric, the task, and the answer to a judge through `GradeInput.judge`. The judge is a task of the registered runner in the graded task's environment, with the id `<task>~judge-<rubric>`. It replies with one JSON object that scores each criterion from 0 to 1, and the weighted score passes at `passScore`. An empty answer fails without a call; a reply that does not score exactly the criteria ends the task as `error` with `BENCH_JUDGE_UNREADABLE`. The judge's cost and Session count toward the task and the cap. The suite author gives `pricing` and `agentCostPerTaskUsd`; the estimate adds `estimateRubricItemUsd` per task, so `run` refuses an over-budget rubric run with `BENCH_CAP_EXCEEDED` before any call.

`traceReport(...).negativeTraces` is an `orsus-negative-traces` document of version 1. Each entry of `traces` holds `sessionId`, `grader`, `finding` (the grader's fields), `refs`, and `origin` (run, suite, and task). `parseNegativeTraces` validates a document read from a file or process and throws `BENCH_NEGATIVE_TRACES_INVALID` on an unknown field or another version. Harness learning reads it; this package does not store it.

```ts
import type { Context } from '@moonweaveai/cordis'
import { serializeNegativeTraces, type BenchRunId } from '@moonweaveai/orsus-experimental-bench'

declare const ctx: Context
declare const runId: BenchRunId

const report = await ctx.bench.traceReport(runId)
console.log(report.counts)
const exported = serializeNegativeTraces(report.negativeTraces)
```

### Evaluating a domain pack

A domain pack keeps its suite in `eval/manifest.json` and `eval/tasks.json` and exports a suite module that calls `loadPackSuite({ manifest, grade })`. The manifest names the suite, image, preset, thresholds (`minPassRate`, `maxCostUsd`), and the upper-bound cost of one task. `evaluatePack(ctx.bench, suite)` runs the registered suite and returns the run with a verdict from `checkThresholds`; a run that did not complete, fell below `minPassRate`, or cost more than `maxCostUsd` fails. `exactAnswerGrade` is a ready grader for tasks with an `expected` answer. A suite module that must load without top-level `await` validates the manifest with `packEvalManifestSchema` and builds the suite with `packSuiteFromManifest`; `loadBundledPackSuite({ pack, manifest, grade })` does both for a manifest and tasks shipped with the pack, and names the pack in its errors. `parseAnswerJsonObject` reads the JSON object of a graded answer, given bare or in a fenced code block; `packTaskAnswer`, `nonBlankStrings`, and `isWithinTolerance` are the shared checks of an answer's fields. [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md) describes the full pack layout.

<a id="proactive-evaluation"></a>

### Proactive evaluation

Three suite families measure when a resident should interrupt its human. They score `notify-now`, `digest`, and `silent` decisions: precision and recall of `notify-now`, a confusion matrix, and whether exit criterion X7 holds (precision at least 0.8 and recall at least 0.6).

| Suite module under `@moonweaveai/orsus-experimental-bench/suites/` | Who decides | Cost |
|---|---|---|
| `proactive-internal-policy` | The intervention policy, with no model call | 0 USD |
| `proactive-internal` | A model acting as the resident, through the configured runner | At most `PROACTIVE_COST_PER_TASK_USD` (0.05 USD) per scenario |
| `proagentbench`, `pi-bench` | A model, over the rows of a local dataset copy | The same bound per row |

The internal set is 66 scenarios in `data/proactive-internal/*.json`: urgent changes, routine progress, low-value noise, quiet hours, repeated alerts, and user boundaries, each with its right action and a one-line rationale. `loadScenarios` validates every file (strict fields, unique kebab-case ids) and refuses an invalid one with `BENCH_DATASET_INVALID`.

`pnpm exec tsx scripts/bench-proactive-policy.ts` runs the set against the default intervention policy and prints the report. To run it through `ctx.bench`, list `suites/proactive-internal-policy` and register `createProactiveRunner()` from `suites/proactive-suite`; the same grader scores it, and the `ledger` of the suite module returns the X7 score of a run in the same process.

A model run lists `suites/proactive-internal`, keeps the `bound-session` runner, and starts with `ctx.bench.estimate({ suite: 'proactive-internal' })` (66 scenarios, 3.30 USD at most); `run` refuses it when the remaining cap is smaller. The model sees the finding and the human's situation, never the resident's own signal or the label, and answers with one word.

`proagentbench` and `pi-bench` read `proagentbench.jsonl` and `pi-bench.jsonl` from the directory `datasets.<suite id>` names, one validated row per line (the field lists are in the module headers). ProAgentBench's when-to-assist label maps to `notify-now` and `silent`; Pi-Bench rows map `act`, `defer`, and `wait`. Nothing is downloaded. ProAgentBench's release is under a research-only license that forbids commercial use and re-identification, and Pi-Bench's repository is Apache-2.0 with a dataset license not verified here, so only the loaders and synthetic fixtures are committed.

<a id="external-benchmark-suites"></a>

### External benchmark suites

Seventeen suite modules under `@moonweaveai/orsus-experimental-bench/suites/` measure the agent on published benchmarks: `swe-bench-verified`, `osworld-verified` (Linux tasks), `webarena`, `online-mind2web`, `tau-bench`, `agentdojo`, `mle-bench-lite`, `paperbench` (code development), `scienceagentbench`, `sciagentarena`, `sci-agent-exam`, `browsecomp-plus`, `longmemeval-s`, `locomo`, `memoprobench`, `livecodebench`, and `verilogeval`. A domain pack's own set is not a module here: the pack ships `eval/manifest.json` and `loadPackSuite` turns it into a suite. WebArena stands for the WebArena or BrowserGym choice, LiveCodeBench for LiveCodeBench or ALE-Bench, and VerilogEval for VerilogEval or RTLLM.

No dataset ships in the package. Each module's default export is a suite factory: list the module in `suites`, name the local copy in `datasets.<suite id>`, and set `suiteOptions.<suite id>`. The copy is one normalized JSON Lines file, `<suite id>.jsonl`, whose strict row format is in the module header. `convertDatasetRelease` and `convertDatasetReleaseFile` (`@moonweaveai/orsus-experimental-bench/datasets/converters`) convert downloaded JSON, JSONL, or container-object releases for all nineteen dataset-backed suites into that normalized file while enforcing a pinned input SHA-256 (`BENCH_DATASET_HASH_MISMATCH` on mismatch) and an explicit owner license confirmation gate (`confirmedLicenses` for unverified licenses, plus `allowNonCommercial: true` for non-commercial datasets such as `locomo` and `proagentbench`, failing with `BENCH_DATASET_LICENSE_UNCONFIRMED` otherwise). Options are validated when the plugin loads, so a misconfigured suite stops the load.

| `suiteOptions` field | Default | Meaning |
|---|---|---|
| `revision`, `sha256` | none | At least one is required. `revision` names the release the copy came from; `sha256` makes the loader refuse a file whose SHA-256 differs. The pin is part of the suite version, so a new dataset revision makes results incomparable with the baseline. |
| `subsetSize` | per suite | Most tasks one run loads: the first rows of the file, so the converter should write the subset in a fixed, seeded order. |
| `costPerTaskUsd` | per suite | Upper-bound cost of one task; the estimate is this value times the task count. |
| `checkTimeoutSeconds` | `600` | Seconds one grading command may run in the task environment. |
| `image` | none | Digest-pinned image; required by suites that need a prebuilt image, and it replaces the default image of the others. |
| `gpu` | `false` | Confirms the provider offers a GPU; required by `mle-bench-lite`. |
| `endpoints` | `{}` | Base URL by service name for suites that need a hosted service; plain http(s) without credentials. |

A suite that needs a prebuilt image, a GPU, or a hosted service fails the plugin load with `BENCH_REQUIREMENT_MISSING` when the option is absent, naming the `suiteOptions` key; a missing dataset directory, a missing pin, an unreadable file, a checksum mismatch, or a row outside the format fails with `BENCH_DATASET_INVALID`. Nothing is downloaded or built by the package: images and services are the owner's, and the grading commands run inside the image the owner pins.

Graders are fixed per suite. Command-graded suites run the row's shell commands in the task environment through `sh -c` and pass when all exit with 0 (`paperbench` scores weighted leaf commands against the row's pass score). Answer-graded suites read the text after the last `Final answer:` line and compare normalized text: exact for `webarena`, `sci-agent-exam`, and `browsecomp-plus`, token F1 of at least 0.7 for `longmemeval-s` and 0.5 for `locomo`. Key-point suites (`online-mind2web`, `sciagentarena`, `memoprobench`) pass when the answer contains every listed point. No target number ships: targets come from the first baseline run.

The cost bound is the D1 benchmark cap of 80 USD a month: one baseline over all seventeen suites at the defaults is at most 50.50 USD, which leaves room for gate re-runs. Per suite, default subset size times cost per task:

| Suite | Needs from the owner | Default estimate (USD) | Dataset license recorded |
|---|---|---|---|
| `swe-bench-verified` | image | 15 × 0.50 = 7.50 | MIT code; source repositories keep their own |
| `osworld-verified` | image | 8 × 0.40 = 3.20 | Apache-2.0 |
| `webarena` | image, service `webarena-sites` | 10 × 0.30 = 3.00 | Apache-2.0 code |
| `online-mind2web` | image | 15 × 0.25 = 3.75 | CC-BY-4.0 per dataset card |
| `tau-bench` | image, service `user-simulator` | 15 × 0.20 = 3.00 | MIT code |
| `agentdojo` | image | 20 × 0.10 = 2.00 | MIT code |
| `mle-bench-lite` | image, GPU | 2 × 1.50 = 3.00 | MIT code; competition data not redistributable |
| `paperbench` | image | 2 × 1.50 = 3.00 | MIT code; papers not redistributable |
| `scienceagentbench` | image | 10 × 0.40 = 4.00 | CC-BY-4.0 per dataset card |
| `sciagentarena` | none | 10 × 0.20 = 2.00 | not verified |
| `sci-agent-exam` | none | 40 × 0.02 = 0.80 | not verified |
| `browsecomp-plus` | service `retriever` | 15 × 0.30 = 4.50 | not verified |
| `longmemeval-s` | none | 15 × 0.20 = 3.00 | MIT per maintainers |
| `locomo` | none | 20 × 0.10 = 2.00 | CC BY-NC 4.0 (non-commercial) |
| `memoprobench` | none | 15 × 0.15 = 2.25 | not verified |
| `livecodebench` | image (python3) | 20 × 0.10 = 2.00 | MIT code; problem texts not redistributable |
| `verilogeval` | image (Verilog simulator) | 30 × 0.05 = 1.50 | MIT code |

The licenses are what the maintainers state as recorded when the loaders were written; none was checked against a release, so the owner confirms each before the first download and keeps non-redistributable data out of the repository.

The owner starts a paid baseline by launching `orsus --profile headless --patch packages/experimental/bench/cordis.bench.yml` (which mounts `environment`, `environment/binding`, `environment-docker`, and `bench` defaulted to the D1 cap of 80 USD / 720 hours) and invoking `runBenchCampaign(ctx.bench, { suites, mode: 'baseline', exportPath })` or `createBenchLauncherPlugin`: it estimates every suite before provisioning any environment, refuses over-budget runs with `BENCH_CAP_EXCEEDED`, executes one suite at a time, writes the JSON dashboard export, and adopts baselines (`baseline`) or checks `regressionTolerance` (`gate`). Start with `sci-agent-exam` (0.80 USD) and keep `costCapUsd` at the share of the monthly cap the ledger allows. This package runs no baseline itself.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Suites.** `register` validates the suite (kebab-case id, version, digest-pinned image, preset fields, the three functions) and returns the disposer. Plugin `suites` entries are imported through the plugin's module loader (dynamic `import()` by default) and registered as effects. A loader result is validated as external data: task ids without whitespace or `|`, non-empty prompts, unique ids, at least one task.

**Tasks.** Each task resolves an `EnvironmentSpec` from the suite image, the configured `network`, and a `workspace` volume, opens it with `openEphemeral` (owner `session` with id `<run id>:<task index>`), runs the registered `TaskRunner`, calls the suite's `grade`, and always calls `end()` so the environment and its volumes are destroyed. A deadline of `taskTimeoutSeconds` covers provisioning, the runner, and the grader. The `TaskContext` carries the lease and an `exec` bound to it.

**Bound-session runner.** `createBoundSessionRunner(ctx, options)` is the default `runner`. It runs the setup script with `sh -c` through `TaskContext.exec`, creates a Host Agent for a fresh Session, mounts the configured agent preset, and binds the Agent to the task environment through `ctx.environmentBindings` with the environment's own owner, so every tool, terminal, and working directory of the Agent runs in that environment and releasing the binding never destroys it. It sends the task `prompt` as the only user message, waits until the Agent and its subagents are idle, cancels the Agent when the task aborts, flushes the Session, reads it with `ctx.sessionQuery`, and sums input (cache reads and writes included), output, and `costUsd` of its committed assistant messages. The Session log and each declared file (`artifacts` of the suite) are copied to `artifactDirectory` before the environment is destroyed; a missing declared file is skipped, a larger one fails the task with `BENCH_ARTIFACT_FAILED`. Binding the wrong environment, a turn that did not complete, or a model written without `<provider>/<model>` fails the task with `BENCH_AGENT_FAILED` or `BENCH_MODEL_INVALID`; a suite that lists overlay `patches` is refused before any environment exists, because a Host Session takes its composition from the agent preset.

**Exec port.** `createEnvironmentExecPort` is the default `exec`. For each lease it registers the helper connection under a private name and mounts an isolated remote-helper subprocess runtime over it, the provider an environment-bound Agent uses, so no process runs on the Host and a Host-world lease is refused. It spawns collected output bounded by `execOutputMaxBytes`, enforces the request timeout with the task signal, and raises `BENCH_ABORTED` on cancellation, `BENCH_EXEC_UNAVAILABLE` when the environment's helper opens no process stream, and `BENCH_EXEC_FAILED` for other helper failures. The service releases the lease's runtime before it destroys the environment, and teardown releases the rest.

**Headless runner.** `headlessRunner(options)` runs `sh -c <setup>`, then `<command> --profile headless --json [--patch <overlay>]... <prompt>` in the workspace through `TaskContext.exec`, reads the `session` and `final` events of the stream (other lines, including one cut by the output bound, are ignored), then calls `readUsage` and `keepSession` while the environment still exists. Setup or agent failures raise `BENCH_SETUP_FAILED` or `BENCH_AGENT_FAILED` without process output in the message.

**Storage.** `bench_run` (`bench_runs`, `bench_baselines`) and `bench_result` (`bench_results`) are opened as separate storage domains, so results are written before the run row that counts them. A run left `running` by a previous process becomes `interrupted` at load.

**Cap and gate.** Spend is the sum of `costUsd` of results finished inside `capWindowHours`. The estimate check happens before any environment exists; during a run, once spend exceeds the cap the run ends `capped`. `gate` compares pass rates rounded to 1e-9 so a drop of exactly the tolerance passes.

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.bench`: registry, run loop, cap, results, baseline, gate, export |
| [`src/bound-session.ts`](src/bound-session.ts) | Default task runner: a Host Agent bound to the task environment |
| [`src/exec.ts`](src/exec.ts) | Default exec port over the environment helper connection |
| [`src/setup.ts`](src/setup.ts) | Setup-script step shared by both task runners |
| [`src/artifacts.ts`](src/artifacts.ts) | Artifact store and reads of declared files from the environment |
| [`src/headless.ts`](src/headless.ts) | Optional task runner over `orsus --profile headless --json` in the image |
| [`src/launcher.ts`](src/launcher.ts) | Cost-capped campaign launcher (`estimate -> run -> setBaseline / gate`) and dashboard JSON export |
| [`cordis.bench.yml`](cordis.bench.yml) | Declarative `orsus --profile headless --patch` overlay mounting `environment` and `bench` |
| [`src/datasets/converters.ts`](src/datasets/converters.ts) | Deterministic release-to-JSONL converters with SHA-256 pinning and license confirmation gate |
| [`src/schema.ts`](src/schema.ts) | Storage domains `bench_run` and `bench_result` |
| [`src/settings.ts`](src/settings.ts) | Configuration resolved to service settings |
| [`src/pack.ts`](src/pack.ts) | Pack evaluation manifest, thresholds, and `evaluatePack` |
| [`src/suites/`](src/suites/) | Proactive evaluation: scenario files, grader, policy run, and dataset loaders |
| [`src/suite-options.ts`](src/suite-options.ts) | `suiteOptions` schema, suite requirements, and the suite factory type |
| [`src/suites/benchmark-suite.ts`](src/suites/benchmark-suite.ts) | Pinned-dataset loader, graders, and factory shared by the benchmark suite modules |
| [`src/traces/`](src/traces/) | Trace graders, rubric grader, negative-trace export, and the run report |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, environments, storage, cost cap, gate, export, and the generated `ctx.bench` Cordis API reference.
- [Environments subsystem](../../../docs/subsystems/environments.md): the ephemeral environments each task runs in.

<a id="model-experience"></a>
## Model Experience

### Bench runner

#### What the model sees

This package registers no model tools. Each task starts one Agent run whose only user message is the task `prompt` the suite supplies; a rubric grader adds one judge run per graded item whose only user message is the judge prompt (the rubric, the task, and the answer between answer tags, treated as data), recorded as its own Session; the Agent's tools run in the task environment, and the run records its own Session, so everything the model saw is in that Session log, which the runner keeps as an artifact. The agent in the task environment never sees the suite's grader, baseline, or cost cap. Errors that reach a caller are `BenchError` values with a stable `code` and messages that name ids and amounts, never process output, Host paths, or credentials.

#### Token effect

Zero direct token effect on prompts or tool schemas of any other Session. Each task adds one complete Agent Session, and each rubric-graded task one more for the judge; the result records their cost and the cap bounds it. The trace graders make no model call.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Processes need a helper that opens process streams.** The exec port and the Agent's tools use the helper's data streams. A Docker Engine on a VM-backed Host (Colima, Docker Desktop, OrbStack) or a rootless Engine runs in `admin-only` mode, where each stream is one extra Engine exec of the helper's `stream-bridge` mode; an image whose helper lacks that mode fails every task with `BENCH_EXEC_UNAVAILABLE`. The environment provider has no process operation over its administrative channel.
- **Host Sessions ignore overlay patches.** The `bound-session` runner mounts the Host's agent preset; a suite that lists `preset.patches` is refused. `headlessRunner` still applies them, in an image that carries `orsus`.
- **Usage is what the provider reported.** The runner counts `costUsd` and tokens of committed assistant messages; a provider that reports no fee counts as zero, and a turn that fails before its message commits adds nothing.
- **Declared files only.** Only the Session log and the files a suite declares are kept; other files in the environment are destroyed with it.
- **A `notify` result carries no notification id.** The `interruption` grader matches a delivery to a stored record by title, body, and the closest decision time, so two identical messages decided at nearly the same instant may share one rating.
- **The judge is a full Agent run.** A rubric grader's judge runs the registered runner, so under `bound-session` the judge Agent has the task environment's tools; its prompt tells it to answer with one JSON object, and an unreadable reply ends the task as `error`.
- **Negative traces are not stored.** The export is a value; keeping it, and what harness learning does with it, belong to the caller.
- **Dataset-backed suites ship loaders and converters, not data.** The seventeen benchmark suites read a normalized copy produced by `convertDatasetReleaseFile` (which requires a pinned input SHA-256 and explicit license confirmation); raw releases, images, GPU, and hosted services (the WebArena sites, the tau-bench user simulator, the BrowseComp-Plus retriever) remain the owner's, no baseline has run yet, and the recorded licenses are unverified until confirmed.
- **Dataset rows are a normalized export.** The ProAgentBench and Pi-Bench loaders read a JSONL produced by `convertDatasetReleaseFile` from each local release (requiring SHA-256 verification, license confirmation, and `allowNonCommercial: true` for ProAgentBench); no upstream data ships in this package.
- **One author labelled the internal set.** The labels and signals of the 66 scenarios have a single author, so they measure agreement with that judgment, not with a panel.
- **Sequential tasks.** One task runs at a time inside a run; two runs may overlap, and each checks the cap only when it starts and between tasks.
- **The cap counts bench results only.** `costUsd` of a task is what the runner reports; money the owner ledger records elsewhere is not read, so keep `costCapUsd` at the share the ledger allows bench.
- **Pass rate only.** The gate compares pass rates and lists regressed tasks; scores, cost, and duration are stored and exported but not gated.
- **Environment images are the suite's job.** The suite names a digest-pinned image that must already carry `orsus`, `sh`, and the task's tools; the runner does not build images.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
