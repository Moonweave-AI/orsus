---
description: "Gated harness learning: mine failed or costly turns, negative feedback, and watchdog incidents into eval cases, propose skill or charter prompt edits, gate against regressions, and publish approved new versions."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-harness-learning

English | [中文](README.zh.md)

## Summary

Runs a gated self-improvement loop over skills and charter prompts without ever modifying the agent loop or plugins. `ctx.harnessLearning` mines failed or costly turns through `ctx.sessionQuery` and `bench` trace reports, gathers negative intervention feedback and watchdog incidents, and extracts deterministic evaluation cases (`input`, `environmentSnapshot`, `expectedProperty`, and source trace ref). A learner port proposes Markdown edits restricted strictly to allowed skill and charter prefixes. Each proposal is gated against both the extracted eval set and a regression set; only non-regressing improvements reach human approval and publish as new immutable versions.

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

Choose this package when recurring tool failures, cost overruns, dismissed notifications, or watchdog alerts should drive audited updates to skills or resident charters rather than ad-hoc prompt edits. Mount the plugin alongside optional Cordis services (`sessionQuery`, `intervention`, `watchdog`, `subagents`, `bench`, `humanInbox`, `skills`), or pass explicit same-process ports through `createHarnessLearningPlugin`. The package registers no model tools and never permits edits outside configured skill and charter prompt prefixes.

### Minimal configuration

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

| Field | Default | Meaning |
|---|---|---|
| `traceThresholds` | `TraceConfig({})` | Deterministic trace grader thresholds shared with `@moonweaveai/cantilune-experimental-bench`. |
| `regressionTolerance` | `0` | Largest accepted pass-rate drop on the regression set; `0` requires zero regressed cases. |
| `minEvalImprovement` | `0.05` | Smallest required pass-rate or score gain on the extracted eval set. |
| `maxMinedIncidents` | `100` | Maximum incidents returned by one mining pass. |
| `maxEvalCases` | `50` | Maximum evaluation cases produced by one extraction pass. |
| `allowedTargetPrefixes` | `[skills/, charters/]` | Permitted relative POSIX prefixes for proposed prompt edits; code, plugin, and agent-loop paths are refused. |
| `subagentProvider` | `spawn` | Subagent provider that runs the learner in this process. |
| `learnerProvider`, `learnerModel` | empty | Model route of the learner subagent; both empty leaves the default subagent learner unconfigured. |
| `regressionSuite` | empty | Optional default `ctx.bench` regression suite id. |
| `approvalTimeoutMs` | `86400000` | Milliseconds an inbox approval request may wait before expiring. |
| `feedbackLookupLimit` | `1000` | Maximum stored notifications read when mining negative intervention feedback. |

An unknown config key, a half-set learner model route, a non-positive limit, or an `allowedTargetPrefixes` entry targeting `packages/`, `plugins/`, `agent-loop`, or traversal paths fails loudly at load before `ctx.harnessLearning` mounts.

### Running a learning cycle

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

Each proposal in `result.outcomes` resolves to `rejected-by-gate`, `rejected-by-human`, or `published`. A regressing or non-improving proposal stops at `rejected-by-gate` and never invokes the human approval gate.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Trace mining and eval extraction.** `mineIncidents` reads Session logs via `ctx.sessionQuery` (through `sessionQueryReader`), grades them with `gradeTrace`, scans for single-turn tool failures, ingests `BenchTraceReport` and `NegativeTraceExport` records, collects negative intervention ratings, and reads `ctx.watchdog` incidents. `extractEvalCasesFromIncidents` converts each incident into a content-addressed `EvalCase` with `input`, `environmentSnapshot`, `expectedProperty`, and `sourceRef`, sorted and deduplicated deterministically.

**Hard target-path guard.** `assertProposalEditAllowed` and `validateProposalDraft` validate every learner output before evaluation, approval, or publication. Only `skill` and `charter` targets writing `.md` or `.txt` files inside `allowedTargetPrefixes` pass. Any edit targeting `packages/`, `vendor/`, `apps/`, `plugins/`, `agent-loop`, `cordis`, code extensions, absolute paths, or `..` traversal throws `HarnessLearningError` with code `HARNESS_LEARNING_FORBIDDEN_TARGET`.

**Regression gate, approval, and versioned publishing.** `evaluateProposalGate` scores baseline and candidate proposals against both the extracted eval set and the regression set. Proposals failing improvement or exceeding `regressionTolerance` (or regressing any case when tolerance is `0`) never reach `ApprovalPort`. Approved edits publish through `VersionedSkillPublisher`, which computes a `sha256:` digest, refuses version overwrites with `HARNESS_LEARNING_VERSION_CONFLICT`, retains every prior version in memory, updates the runtime `ctx.skills` registration when mounted, and emits `harness-learning/published`.

| Source | Role |
|---|---|
| [`src/miner.ts`](src/miner.ts) | Mines failed or costly turns, bench trace findings, negative feedback, and watchdog incidents |
| [`src/extractor.ts`](src/extractor.ts) | Extracts deterministic, content-addressed evaluation cases |
| [`src/guard.ts`](src/guard.ts) | Enforces the hard skill/charter-only target invariant and validates learner drafts |
| [`src/gate.ts`](src/gate.ts) | Evaluates candidate proposals against both extracted eval cases and regression sets |
| [`src/publisher.ts`](src/publisher.ts) | Append-only versioned skill and charter publisher with runtime `ctx.skills` integration |
| [`src/ports.ts`](src/ports.ts) | Cordis service adapters for `sessionQuery`, `intervention`, `watchdog`, `subagents`, `bench`, and `humanInbox` |
| [`src/service.ts`](src/service.ts) | `ctx.harnessLearning` orchestration and disposal lifecycle |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Architecture overview](../../../docs/architecture.md): plugin seams, session logging, and Cordis lifecycle rules.
- [Research engines, evidence and domain packs](../../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md): design context for gated harness learning.

<a id="model-experience"></a>
## Model Experience

### Harness learning

#### What the model sees

This package registers no system prompt text and no model tools on the main agent loop. When the default subagent learner runs, it sends one structured instruction to a child Session listing the allowed skill and charter prefixes, forbidding edits to the agent loop or plugins, and fencing the mined eval cases, trajectories, and current prompt snapshots between `<<<LEARNING_DATA` and `LEARNING_DATA>>>` markers as untrusted data. Failures raise `HarnessLearningError` with stable machine-routable codes (`HARNESS_LEARNING_FORBIDDEN_TARGET`, `HARNESS_LEARNING_VERSION_CONFLICT`, and related codes) and omit Host filesystem paths and credentials.

#### Token effect

Zero direct token effect on the main Session's prompts or tool schemas. Running the subagent learner creates one child Session per proposal pass.

#### KV Cache effect

This package does not mutate prior Session messages or system prompts in-place; newly published skill versions take effect cleanly through `ctx.skills` on subsequent lookups without invalidating active prefixes mid-turn.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **In-memory version ledger by default.** `VersionedSkillPublisher` keeps immutable version history in process memory and registers the active version on `ctx.skills`; durable disk or registry backends plug in via `SkillPublisherPort`.
- **Eval-set runner is caller-supplied.** The default `benchRegressionEvaluationPort` executes named `ctx.bench` regression suites; replaying freshly extracted eval cases requires an `EvaluationPort` implementation wired to the target environment runner.
- **No model-invocable tools.** Harness learning runs as a Host service (`ctx.harnessLearning`) so agents cannot self-trigger unreviewed prompt edits.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
