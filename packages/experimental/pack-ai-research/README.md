---
description: "AI research pack: PyTorch CPU/CUDA and optional JAX toolchain over /cache, TeX Live/latexmk/Tectonic/Quarto image layer, ablation grid planner, experiment report and manuscript verifier integration, publish safety classifier, four skills, templates, and evaluation suite."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-ai-research

English | [中文](README.zh.md)

## Summary

Domain pack `ai-research` (Flagship Pack #1): an AI/ML research bundle pairing a `VARIANT=cpu|cuda` TeX Live, `latexmk`, Tectonic, and Quarto image with a `/cache`-backed `pixi` stack (PyTorch CPU/CUDA, optional JAX, MLflow, Optuna, DVC, Ray client, Hugging Face CLI, Jupyter). The `pack-ai-research` plugin mounts `ctx.aiResearchPack` for baseline-plus-ablation grid planning, MLflow/DVC reproducibility checks, macro-backed reports, manuscript verification, a human-approved `publish` classifier for releases and foreign-repo PRs, four Agent Skills, role/duty templates, and a keyless evaluation suite.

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

Choose this pack for agents reproducing AI/ML papers, planning and running multi-seed ablation studies, generating evidence-backed experiment reports and LaTeX macros, verifying manuscripts, or staging release artifacts. Apply `cordis.patch.yml` to the agent's profile, mount `/cache`, and list `@moonweaveai/cantilune-experimental-pack-ai-research/suite` in `@moonweaveai/cantilune-experimental-bench` `suites` to run its evaluation.

### Capability table

| Capability | Where | Status |
|---|---|---|
| Atoms, MCP servers, and coding subagents | `cordis.patch.yml` | Mounts `evidence`, `scholar`, `verify`, `research-loop`, `evolve`, `pack-ai-research`, and `scholar`, Hugging Face Hub, GitHub, and MLflow MCP clients; composes coding subagents via `subagent-*` |
| System tools and TeX/Quarto layer | `image/Dockerfile` | `FROM ${PARENT_IMAGE}` supporting `ARG VARIANT=cpu\|cuda` with TeX Live venue styles, `latexmk`, `tectonic`, `quarto`, `git-lfs`, build tools, and `/cache` directories |
| ML Python toolchain | `pixi.toml` | Declares PyTorch (`cpu` and `cuda` envs), optional JAX (`jax` and `cuda-jax`), MLflow, Optuna, DVC, Ray client, Hugging Face CLI, and JupyterLab over `/cache` |
| Ablation grid planner & matrix bridge | `src/ablation.ts` | Expands controlled `baseline` + `ablation` factor grids with seed arrays and run/USD budget caps; bridges to `ctx.researchLoop` (`ExperimentSpec[]`, `spawnAblationFromManuscript`) and `ctx.evidence` `Run` tuples |
| Experiment report & manuscript verification | `src/report.ts` | Validates MLflow/DVC reproducibility tuples, emits verified-claim reports and `\newcommand` LaTeX macros, and computes pass rates across `latex-claim-consistency` and `latex-compile-log` |
| Action-class safety classifier | `src/safety.ts` | Classifies external publications (arXiv, Hugging Face Hub, OpenReview, Zenodo, GitHub releases, `campaign` `package`) and PRs/pushes outside `ownedRepositories` as human-approved `publish` on `ctx.autonomy` |
| Bundled Agent Skills | `skills/*/SKILL.md` | `reproduce-a-paper`, `run-ablation-grid`, `write-experiment-report`, `prepare-submission` |
| Role & duty templates | `src/templates.ts` | Three roles (`ml-researcher`, `reproducibility-engineer`, `submission-chair`) and three standing duties (`literature-scout`, `ablation-sweep`, `manuscript-preflight`) |
| Evaluation suite | `eval/manifest.json`, `eval/tasks.json`, `src/suite.ts` | Synchronous loader (zero top-level `await`) with keyless grading for PaperBench code-dev, MLE-bench lite, ScienceAgentBench, and manuscript verifier pass-rate fixtures |

### Latest evaluation results

Deterministic fixture suite (`pack-ai-research` v1, 5 tasks across PaperBench code-development, MLE-bench lite, ScienceAgentBench, defective manuscript auditing, and clean macro-backed manuscript auditing; thresholds `minPassRate: 1`, `maxCostUsd: 2`, estimated cost `1.25 USD`). Keyless unit, safety, ablation, report, manuscript verifier, and suite grader tests pass locally; live flagship campaign baseline not yet recorded.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`resolveAiResearchConfig` validates every deployment parameter (`defaultVariant`, `cacheRoot`, `ownedRepositories`, `publishHosts`, `shellTools`, `commandArguments`, `defaultSeeds`, `maxAblationRuns`, `maxExperimentCostUsd`, `defaultBranchMode`, `mlflowTrackingUri`, `overfullBoundPt`, `requiredVenueStyleFiles`, `maxManuscriptPages`, `allowUnverifiedMacros`, `minManuscriptPassRate`, `codingSubagentProvider`) before any service or effect registers. `planAblationGrid` expands one-at-a-time or full-factorial matrices over a mandatory baseline and distinct ablation variants, checking run counts, USD caps, and command template placeholders before bridging to `ctx.researchLoop.spawnAblationFromManuscript()` and `ctx.evidence.recordRun()`. `generateExperimentReport` filters out retracted, contradicted, unverified, or incomplete-tuple runs before computing seed statistics and LaTeX macro definitions, while `verifyManuscript` and `checkManuscriptOffline` evaluate `latex-claim-consistency` and `latex-compile-log` against `minManuscriptPassRate`. `evaluateAiResearchCallSafety` normalizes target `owner/repo` slugs from MCP arguments and `gh`/`git` shell commands and escalates foreign-repository PRs/pushes plus external releases to `publish` on `ctx.autonomy`. `src/suite.ts` loads `eval/manifest.json` synchronously via `readFileSync` without top-level `await`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): the pack layout and how to extend a domain pack.
- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, thresholds, and the cost cap.
- [Evidence subsystem](../evidence/README.md): claim ledger, reproducibility tuples, and RO-Crate exports.
- [Verify subsystem](../verify/README.md): `latex-claim-consistency`, `latex-compile-log`, and custom verifiers.

<a id="model-experience"></a>
## Model Experience

### ai-research pack

#### What the model sees

When mounted via `cordis.patch.yml`, the model receives the four bundled Agent Skills (`reproduce-a-paper`, `run-ablation-grid`, `write-experiment-report`, `prepare-submission`), the `campaign`, `evidence_*`, `scholar`, and `verify` capabilities, human-approved `publish` gating for external releases and PRs/pushes on non-owned repositories, and—when their environment variables are enabled—the `scholar`, `huggingface-hub`, `github`, and `mlflow` MCP servers.

#### Token effect

The four skill summaries enter the skill catalog when `ctx.skills` is mounted; enabling each optional MCP server adds its tool schemas to the session tool catalog.

#### KV Cache effect

This package appends no per-turn system prompt text and mutates no prior Session messages, keeping existing prompt prefixes reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The image pin is a placeholder.** `eval/manifest.json` names `cantilune/pack-ai-research` with an all-zero digest until the CPU and CUDA images are built and their digests recorded.
- **No committed `pixi.lock`.** Run `pixi lock` inside the target Linux image builder before publishing pinned production environments.
- **External publication stays human-approved.** Releases to arXiv, Hugging Face Hub, OpenReview, Zenodo, and GitHub, as well as PRs and pushes to repositories outside `ownedRepositories`, require explicit human approval through `ctx.autonomy`.
- **Model training cutoff disclosure.** Reports carrying an `asOf` cutoff enforce point-in-time retrieval but still state the cutoff explicitly because model weights may retain later knowledge.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Configure `ownedRepositories` with exact `owner/repo` or wildcard `owner/*` patterns in `cordis.patch.yml` or a profile overlay so pull requests and pushes targeting your own repositories defer to normal autonomy rules while upstream repositories stay gated as `publish`.

</details>
