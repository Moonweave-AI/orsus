---
description: "Benchmark runner: fixed task suites run in fresh ephemeral environments through an Agent bound to each environment, results are stored per run, task, model and pack version, and a cost cap and a regression gate guard nightly runs."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-bench

English | [中文](README.zh.md)

## Summary

Measures an agent preset against fixed task suites and refuses to spend or regress silently. `ctx.bench` holds suites that declare tasks, an environment image, a setup script, an agent preset, a grader, and a cost estimate. `run` executes each task in a fresh ephemeral environment through an Agent bound to that environment and stores graded results with cost and duration per run, task, model, and pack version. A run refuses to start when its estimate exceeds the remaining cost cap, and `gate` fails a pass-rate drop beyond `regressionTolerance` against the stored baseline. Choose it to judge changes against your own baseline.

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

Choose this package for nightly or pre-merge measurement: the same suite, run on one model and pack version, compared with a baseline run of the same suite and model. Mount `@moonweaveai/dsh-experimental-environment` (with a container provider and its storage domain) first. The package registers no model tools. It also needs the Host's Agent registry, agent presets, environment bindings, Session query, and remote-helper services for the default runner, and an environment provider whose helper opens process streams (see Known Limitations).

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
| `runner` | `bound-session` | `bound-session` runs each task's Agent on the Host, bound to the task environment; `external` expects a runner from `registerRunner` or the plugin option. |
| `agentPreset` | registry default | Agent preset of the Host's `agentPresets` registry that task Agents mount. |
| `artifactDirectory` | required with `bound-session` | Absolute Host directory that keeps each task's Session log and declared files. |
| `artifactMaxBytes` | `8388608` | Largest declared file kept, in bytes. |
| `execOutputMaxBytes` | `1048576` | Bytes kept per output stream of one process in an environment; the tail of a longer stream is returned and flagged. |
| `execGraceSeconds` | `5` | Seconds a terminated process has to exit before the helper stops waiting. |

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-bench) lists every accepted field. An unknown key, a missing `costCapUsd`, a `host` provider, a relative workspace path, `bound-session` without an absolute `artifactDirectory`, a repeated suite module, and a suite module that cannot be loaded or is invalid fail at load before `ctx.bench` mounts.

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
| [`src/headless.ts`](src/headless.ts) | Optional task runner over `dsh --profile headless --json` in the image |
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

This package registers no prompt text and no model tools. Each task starts one Agent run whose only user message is the task `prompt` the suite supplies; the Agent's tools run in the task environment, and the run records its own Session, so everything the model saw is in that Session log, which the runner keeps as an artifact. The agent in the task environment never sees the suite's grader, baseline, or cost cap. Errors that reach a caller are `BenchError` values with a stable `code` and messages that name ids and amounts, never process output, Host paths, or credentials.

#### Token effect

Zero direct token effect on prompts or tool schemas of any other Session. Each task adds one complete Agent Session, whose cost the result records and the cap bounds.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Processes need a helper that opens process streams.** The exec port and the Agent's tools use the helper's data streams. A Docker Engine on a VM-backed Host (Colima, Docker Desktop, OrbStack) or a rootless Engine runs in `admin-only` mode, where each stream is one extra Engine exec of the helper's `stream-bridge` mode; an image whose helper lacks that mode fails every task with `BENCH_EXEC_UNAVAILABLE`. The environment provider has no process operation over its administrative channel.
- **Host Sessions ignore overlay patches.** The `bound-session` runner mounts the Host's agent preset; a suite that lists `preset.patches` is refused. `headlessRunner` still applies them, in an image that carries `dsh`.
- **Usage is what the provider reported.** The runner counts `costUsd` and tokens of committed assistant messages; a provider that reports no fee counts as zero, and a turn that fails before its message commits adds nothing.
- **Declared files only.** Only the Session log and the files a suite declares are kept; other files in the environment are destroyed with it.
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
