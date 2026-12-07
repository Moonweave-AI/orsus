---
description: "Domain pack systems (software and distributed systems): OpenTofu/Terraform JSON plan reviewer, OpenTelemetry trace incident analyzer, deploy/publish safety classifier, bundled engineering skills, role and duty templates, and a deterministic evaluation suite."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-systems

English | [中文](README.zh.md)

## Summary

Domain pack systems equips software and distributed-systems agents with an OpenTofu/Terraform JSON plan reviewer, an OpenTelemetry OTLP JSON trace incident analyzer, a `ctx.autonomy` safety classifier that gates `apply`, `deploy`, and `push` commands behind sensitive human-approved classes (`deploy` and `publish`), four bundled Agent Skills, role and duty templates, an environment image recipe (`OpenTofu`, `kubectl`, `kind`, `Helm`, `OpenTelemetry Collector`, `Grafana`), a `pixi.toml` toolchain manifest, and a deterministic keyless evaluation suite. Choose it for agents that author architecture documents with diagrams, review IaC plans, test manifests in local `kind` clusters, or diagnose distributed-systems incidents from traces.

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

Choose this pack for software and distributed-systems engineering agents. Apply `cordis.patch.yml` (or mount `@moonweaveai/cantilune-experimental-pack-systems` directly) in an agent profile; `ctx.systemsPack` mounts unconditionally and automatically wires `ctx.tools`, `ctx.autonomy`, `ctx.skills`, and `ctx.evidence` whenever those services are present. List `@moonweaveai/cantilune-experimental-pack-systems/suite` in the `suites` configuration of `@moonweaveai/cantilune-experimental-bench` to run the evaluation suite.

### Capability table

| Capability | Where | Status |
|---|---|---|
| Service `ctx.systemsPack` | `src/service.ts` | IaC plan review, OTel trace incident analysis, safety classification, role/duty templates, optional `ctx.evidence` recording |
| IaC plan reviewer | `src/iac/analyzer.ts` | parses OpenTofu/Terraform JSON plans; flags destructive replacements, deletions, `0.0.0.0/0` and `::/0` ingress, IAM/RBAC wildcards, missing encryption, and missing required tags with evidence claim drafts |
| OTel trace incident analyzer | `src/traces/analyzer.ts` | parses OTLP JSON trace exports; detects latency anomalies, error cascades, retry storms, and root-cause failing leaf spans with blast radius and evidence claim drafts |
| Autonomy safety classifier | `src/safety/classifier.ts` | classifies `terraform`/`tofu apply`, `kubectl apply`, `helm upgrade`/`install` as sensitive `deploy` and `git push`, `docker push`, `helm push` as sensitive `publish` |
| Model tools | `src/tools.ts` | `systems_review_iac_plan`, `systems_analyze_traces` |
| Bundled skills | `skills/` | `architecture-design-doc`, `iac-plan-review`, `kind-cluster-bringup`, `trace-incident-analysis` |
| Role and duty templates | `src/templates/roles.ts` | `systems-architect`, `site-reliability-engineer`; four charter-ready duty templates |
| Profile overlay | `cordis.patch.yml` | mounts `@moonweaveai/cantilune-experimental-pack-systems` |
| System tools image | `image/Dockerfile` | `FROM ${PARENT_IMAGE}` with OpenTofu (`tofu`/`terraform`), `kubectl`, `kind`, `Helm`, `otelcol-contrib`, and `Grafana` |
| Language toolchain | `pixi.toml` | Python 3.12, PyYAML, JSON Schema, pytest, OpenTelemetry Python SDK, Prometheus client |
| Evaluation suite | `eval/`, `src/suite.ts` | six deterministic keyless fixture tasks covering SWE-bench Verified style unified-diff patches, IaC plan correctness, and OTel trace incident triage |

### Configuration

Every analyzer bound, tag requirement, sensitive resource list, latency/retry/cascade threshold, and command regex list is a validated `Config` field resolved through `resolveConfig`. Invalid bounds, out-of-range ports, blank strings, or malformed regular expressions fail at load with `PackSystemsError` (`PACK_SYSTEMS_CONFIG`) before anything registers.

### Latest evaluation results

Deterministic keyless suite (`pack-systems`, version `1`) includes 6 fixture tasks: 2 SWE-bench Verified style unified-diff patch checks (`swe-retry-backoff-jitter`, `swe-leader-lease-expiry`), 3 OpenTofu/Terraform IaC plan correctness checks (`iac-insecure-sg-and-iam`, `iac-destructive-rds-replace`, `iac-compliant-vpc-plan`), and 1 OTel trace incident analysis check (`trace-checkout-cascade-retry-storm`). Unit suite passes 6/6 fixtures against the deterministic grader (`minPassRate: 1`, `maxCostUsd: 2`, `costPerTaskUsd: 0.1`); no live-model `ctx.bench` run has been recorded yet.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`reviewIacPlan` validates OpenTofu/Terraform JSON plans with Zod at the input boundary, enforces `maxPlanBytes` and `maxPlanResources`, inspects `resource_changes` for destructive replacements/deletions, wide-open ingress across AWS/GCP/Azure, IAM and Kubernetes RBAC wildcards, missing encryption (recognizing companion `aws_s3_bucket_server_side_encryption_configuration` resources), and missing required tags, and emits findings sorted by severity alongside SHA-256-linked evidence claim drafts.

`analyzeTraces` validates OTLP/JSON exports (supporting camelCase and snake_case fields and nanosecond string or numeric timestamps), constructs per-trace parent-child graphs, computes merged-interval self time, detects per-operation median and absolute latency anomalies, walks failing leaf spans upward to isolate root causes and error cascades, and applies a sliding window to detect sibling retry storms.

`classifySystemsCall` registers on `ctx.autonomy` when mounted and maps sensitive `apply`/`deploy` tools and shell invocations to the Stage 2 sensitive class `deploy` and `push` operations to `publish`, while deferring read-only inspection and local `kind` bring-up.

`src/suite.ts` loads `eval/manifest.json` synchronously (zero module-scope `await`) and grades task outputs with `gradeSystemsTask` using an in-memory strict unified-diff applier and ground-truth comparison against `reviewIacPlan` and `analyzeTraces`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): the pack layout and how to extend a scaffolded pack.
- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, thresholds, and cost caps.

<a id="model-experience"></a>
## Model Experience

### Systems analysis tools

#### What the model sees

When `ctx.tools` is mounted, the pack registers `systems_review_iac_plan` and `systems_analyze_traces`. `systems_review_iac_plan` accepts `planJson`, optional `sourceLocator`, and optional `recordEvidence`, returning a JSON summary (`planHash`, `passed`, severity counts, capped `findings[]`, and `recordedClaimIds`). `systems_analyze_traces` accepts `traceJson`, optional `sourceLocator`, and optional `recordEvidence`, returning span/trace counts, `services`, anomaly/cascade/retry-storm counts, ranked `rootCauses[]`, capped `findings[]`, and `recordedClaimIds`.

#### Token effect

The two tool schemas add roughly 360 tokens to the tool block. Each call returns one structured JSON payload bounded by `maxFindings`.

#### KV Cache effect

The tools join the tool block once when the plugin loads. Tool results append to the Session log without modifying earlier messages, keeping prompt prefixes reusable.

### Bundled systems skills

#### What the model sees

When `ctx.skills` is mounted, four skills appear in the skill index: `architecture-design-doc`, `iac-plan-review`, `kind-cluster-bringup`, and `trace-incident-analysis`. Loading a skill adds its procedural checklist and safety boundaries into the conversation.

#### Token effect

The four index entries add roughly 180 tokens to the skill listing; each skill body (300 to 450 tokens) counts only after the model loads it.

#### KV Cache effect

The skill index changes once at plugin load. Loaded skill bodies append as ordinary tool output without invalidating prior prompt prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The image pin is a placeholder.** `eval/manifest.json` names `cantilune/pack-systems` with an all-zero digest until `images/build.sh` builds and publishes the pack image digest.
- **No `pixi.lock`.** Run `pixi lock` against the target Linux platforms and commit `pixi.lock` once the image build pipeline resolves the lockfile over `/cache`.
- **Static IaC and trace scope.** `reviewIacPlan` analyzes materialized JSON plans (`tofu show -json` / `terraform show -json`), not raw HCL modules or unresolved provider-side defaults; `analyzeTraces` analyzes OTLP/JSON exports rather than binary OTLP/protobuf streams.
- **Keyless fixture evaluation only.** The built-in evaluation suite verifies deterministic fixture grading locally; live-model SWE-bench Verified and IaC baselines remain to be recorded through `ctx.bench`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
