---
description: "Benchmark runner: fixed task suites run in fresh ephemeral environments through the headless profile, results are stored per run, task, model and pack version, and a cost cap and a regression gate guard nightly runs."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-bench

English | [中文](README.zh.md)

## Summary

Measures an agent preset against fixed task suites and refuses to spend or regress silently. `ctx.bench` holds suites that declare tasks, an environment image, a setup script, an agent preset, a grader, and a cost estimate. `run` executes each task in a fresh ephemeral environment through the headless profile and stores graded results with cost and duration per run, task, model, and pack version. A run refuses to start when its estimate exceeds the remaining cost cap, and `gate` fails a pass-rate drop beyond `regressionTolerance` against the stored baseline. Choose it to judge changes against your own baseline.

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

Choose this package for nightly or pre-merge measurement: the same suite, run on one model and pack version, compared with a baseline run of the same suite and model. Mount `@moonweaveai/dsh-experimental-environment` (with a container provider and its storage domain) first. The package registers no model tools. It needs a task runner (`registerRunner`, or the `runner` plugin option) and, for the headless runner, an `ExecPort` that runs processes in a leased environment; neither ships in this package.

### Minimal configuration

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

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-bench) lists every accepted field. An unknown key, a missing `costCapUsd`, a `host` provider, a relative workspace path, a repeated suite module, and a suite module that cannot be loaded or is invalid fail at load before `ctx.bench` mounts.

### Declaring a suite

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

### Running, gating, and exporting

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

`run` throws `BenchError` `BENCH_CAP_EXCEEDED` when the estimate exceeds the remaining cap and starts nothing. A task failure is a stored `error` result, not an exception; an environment that cannot be destroyed stops the run.

### Evaluating a domain pack

A domain pack keeps its suite in `eval/manifest.json` and `eval/tasks.json` and exports a suite module that calls `loadPackSuite({ manifest, grade })`. The manifest names the suite, image, preset, thresholds (`minPassRate`, `maxCostUsd`), and the upper-bound cost of one task. `evaluatePack(ctx.bench, suite)` runs the registered suite and returns the run with a verdict from `checkThresholds`; a run that did not complete, fell below `minPassRate`, or cost more than `maxCostUsd` fails. `exactAnswerGrade` is a ready grader for tasks with an `expected` answer. [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md) describes the full pack layout.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Suites.** `register` validates the suite (kebab-case id, version, digest-pinned image, preset fields, the three functions) and returns the disposer. Plugin `suites` entries are imported through the plugin's module loader (dynamic `import()` by default) and registered as effects. A loader result is validated as external data: task ids without whitespace or `|`, non-empty prompts, unique ids, at least one task.

**Tasks.** Each task resolves an `EnvironmentSpec` from the suite image, the configured `network`, and a `workspace` volume, opens it with `openEphemeral` (owner `session` with id `<run id>:<task index>`), runs the registered `TaskRunner`, calls the suite's `grade`, and always calls `end()` so the environment and its volumes are destroyed. A deadline of `taskTimeoutSeconds` covers provisioning, the runner, and the grader. The `TaskContext` carries the lease and an `exec` bound to it.

**Headless runner.** `headlessRunner(options)` runs `sh -c <setup>`, then `<command> --profile headless --json [--patch <overlay>]... <prompt>` in the workspace through `TaskContext.exec`, reads the `session` and `final` events of the stream (other lines, including one cut by the output bound, are ignored), then calls `readUsage` and `keepSession` while the environment still exists. Setup or agent failures raise `BENCH_SETUP_FAILED` or `BENCH_AGENT_FAILED` without process output in the message.

**Storage.** `bench_run` (`bench_runs`, `bench_baselines`) and `bench_result` (`bench_results`) are opened as separate storage domains, so results are written before the run row that counts them. A run left `running` by a previous process becomes `interrupted` at load.

**Cap and gate.** Spend is the sum of `costUsd` of results finished inside `capWindowHours`. The estimate check happens before any environment exists; during a run, once spend exceeds the cap the run ends `capped`. `gate` compares pass rates rounded to 1e-9 so a drop of exactly the tolerance passes.

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.bench`: registry, run loop, cap, results, baseline, gate, export |
| [`src/headless.ts`](src/headless.ts) | Task runner over `dsh --profile headless --json` |
| [`src/schema.ts`](src/schema.ts) | Storage domains `bench_run` and `bench_result` |
| [`src/settings.ts`](src/settings.ts) | Configuration resolved to service settings |
| [`src/pack.ts`](src/pack.ts) | Pack evaluation manifest, thresholds, and `evaluatePack` |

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

This package registers no prompt text and no model tools. Each task starts one headless run whose only user message is the task `prompt` the suite supplies; the run records its own Session, so everything the model saw is in that Session log, which the runner keeps as an artifact. The agent in the task environment never sees the suite's grader, baseline, or cost cap. Errors that reach a caller are `BenchError` values with a stable `code` and messages that name ids and amounts, never process output, Host paths, or credentials.

#### Token effect

Zero direct token effect on prompts or tool schemas of any other Session. Each task adds one complete headless Session, whose cost the result records and the cap bounds.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No production task runner or exec port ships here.** `headlessRunner` needs an `ExecPort` that runs processes in a leased environment and `readUsage` and `keepSession` hooks that read and copy the recorded Session; this package defines the seam and tests it with fakes. Until a provider registers a runner, `run` fails with `BENCH_RUNNER_MISSING`.
- **No suites ship yet.** The named benchmarks (SWE-bench Verified, OSWorld-Verified, and the rest) arrive as subpath suite modules in later work; this package ships none.
- **Sequential tasks.** One task runs at a time inside a run; two runs may overlap, and each checks the cap only when it starts and between tasks.
- **The cap counts bench results only.** `costUsd` of a task is what the runner reports; money the owner ledger records elsewhere is not read, so keep `costCapUsd` at the share the ledger allows bench.
- **Pass rate only.** The gate compares pass rates and lists regressed tasks; scores, cost, and duration are stored and exported but not gated.
- **Environment images are the suite's job.** The suite names a digest-pinned image that must already carry `dsh`, `sh`, and the task's tools; the runner does not build images.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
