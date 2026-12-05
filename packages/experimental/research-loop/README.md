---
description: "Research loop state graph and transition operators: durable campaign storage domain, Space mirroring, framing pivots with path exclusion, manuscript-driven ablations, targeted literature probes, claim retraction with stale cascade, best-first experiment selection, exactly-once human checkpoints, point-in-time cutoff hooks, and the campaign model tool."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-research-loop

English | [中文](README.zh.md)

## Summary

Models long-running scientific and empirical investigations as a durable state graph in the `campaign` storage domain (`campaigns`, `campaign_nodes`, `campaign_edges`) with optional Space mirroring. Provides `ctx.researchLoop` with the four non-linear research operators (`pivot_framing`, `spawn_ablation_from_manuscript`, `targeted_literature_probe`, `retract`), branch-isolated experiment suites with best-first candidate selection, human-inbox checkpoints with single-use continuations, point-in-time `frame.asOf` cutoff enforcement across tool hooks (`CUTOFF_VIOLATION`), and the `campaign` model tool.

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

Choose this package when a research workflow must pivot its framing without re-proposing falsified paths, suspend a manuscript section until verified baseline and ablation experiments land, attach targeted literature probes to any node, retract superseded runs with automatic downstream staleness cascades, or enforce a strict point-in-time `frame.asOf` cutoff on tools. Mount `@moonweaveai/dsh-storage-domain` before loading this plugin; `@moonweaveai/dsh-experimental-evidence`, `@moonweaveai/dsh-experimental-deep-research`, `@moonweaveai/dsh-experimental-scholar`, `@moonweaveai/dsh-experimental-human-inbox`, `@moonweaveai/dsh-experimental-autonomy`, `@moonweaveai/dsh-experimental-workspace-domain`, `@moonweaveai/dsh-jobs`, and `@moonweaveai/dsh-tools` integrate automatically whenever mounted.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-research-loop'
  config:
    maxNodesPerCampaign: 500
    maxEdgesPerCampaign: 2000
    maxActiveExperiments: 4
    experimentTimeoutMs: 300000
    probeMaxSources: 8
    probeTimeoutMs: 120000
    checkpointTtlMinutes: 1440
    checkpointInboxSection: research-checkpoint
```

| Field | Default | Meaning |
|---|---|---|
| `maxNodesPerCampaign` | `500` | Maximum nodes stored in one campaign graph. |
| `maxEdgesPerCampaign` | `2000` | Maximum directed edges stored in one campaign graph. |
| `maxActiveExperiments` | `4` | Maximum concurrent experiment executions admitted per suite batch. |
| `experimentTimeoutMs` | `300000` | Cooperative timeout budget for one experiment run, in milliseconds. |
| `probeMaxSources` | `8` | Maximum sources examined by one `targeted_literature_probe`. |
| `probeTimeoutMs` | `120000` | Cooperative timeout budget for one literature probe, in milliseconds. |
| `checkpointTtlMinutes` | `1440` | Minutes before an unanswered checkpoint inbox item expires. |
| `defaultFallbackApprovers` | `[]` | Fallback human principal ids notified for checkpoints when no recipients are specified. |
| `checkpointInboxSection` | `research-checkpoint` | Inbox section used when posting checkpoint items. |
| `maxStatusNodes` | `50` | Maximum nodes summarized in one `campaign` `status` tool response. |
| `archiveUrlPrefixes` | Wayback and archive.is/ph/today URLs | Allowed archive URL prefixes accepted by `web_fetch` while `frame.asOf` is active. |
| `marketDataToolPrefixes` | `market_`, `finance_`, `edgar_`, `fred_`, ... | Case-insensitive tool prefixes treated as market-data tools under `frame.asOf`. |
| `scholarToolPrefixes` | `scholar`, `literature_` | Case-insensitive tool prefixes treated as scholarly literature tools under `frame.asOf`. |
| `memoryToolNames` | `['memory_recall']` | Tool names treated as memory recall tools under `frame.asOf`. |

An unknown config key, non-positive integer limit, blank inbox section, malformed archive URL prefix, or duplicate prefix entry fails at load with `RESEARCH_LOOP_CONFIG_INVALID` before opening storage or registering hooks.

### Driving a campaign

```ts
import type { Context } from '@moonweaveai/cordis'
import { EvidenceActorId } from '@moonweaveai/dsh-experimental-evidence'
import { SessionId } from '@moonweaveai/dsh-session'
import type {} from '@moonweaveai/dsh-experimental-research-loop'

declare const ctx: Context

const created = await ctx.researchLoop.createCampaign({
  title: 'Sparse Routing Scaling',
  question: 'Does sparse top-2 routing outperform dense scaling under a 1B FLOP budget?',
  asOf: '2024-06-30',
  createdBy: { kind: 'resident', id: EvidenceActorId('researcher-1') },
  session: SessionId('session-1'),
})

const next = ctx.researchLoop.selectNextCandidate(created.campaign.id)
```

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Durable state graph and Space mirror.** `schema.ts` declares the `campaign` storage domain (`CAMPAIGN_SCHEMA_VERSION = 1`) over three Zod-validated tables (`campaigns`, `campaign_nodes`, `campaign_edges`) with branded `CampaignId`, `CampaignNodeId`, `CampaignEdgeId`, `CheckpointId`, and normalized `PathFingerprint` values. All mutations serialize through an ordered queue and commit inside `domain.transaction()`. When `ctx.workspaceDomain` (or an injected `SpaceMirrorPort`) is mounted, each committed mutation mirrors the campaign to a Space project, world-model page, and nodes/edges databases; headless hosts without Space fall back cleanly to `noopSpaceMirror`.

**Operators and invariants.** `pivotFraming` creates a revised active `frame` linked via `supersedes`, converts the falsified branch into a `negative-result` node, and records `excludes` edges checked by `proposeCandidates`, `addNode`, and `selectNextCandidate` so excluded paths are never proposed or selected again. `spawnAblationFromManuscript` enforces both `baseline` and `ablation` roles, suspends the target `manuscript-section`, and links blocking experiments; `resumeManuscriptSection` (and `runExperimentSuite` auto-resume) reopens the section only after every blocking experiment completes with verified `supported` claims. `targetedLiteratureProbe` attaches a `survey` child to any node, runs the probe under `frame.asOf`, and writes findings back onto the parent node. `retract` withdraws linked claims in `ctx.evidence`, marks the run and node `retracted`, and cascades `stale` onto every dependent `manuscript-section` and downstream node.

**Exactly-once checkpoints and point-in-time cutoff.** `createCheckpoint` pauses the campaign and posts a single-use continuation item to `ctx.humanInbox` (or an injected `CheckpointInboxPort`). `decideCheckpoint` checks `status === 'open'`, `consumedAt === undefined`, and `resumedCount === 0` inside the serialized mutation queue, refusing any duplicate or concurrent double-approval with `RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED` and firing resume listeners at most once. `cutoff.ts` injects `frame.asOf` via `agent.inject()` using standard Session inbox events (no new Session event type is added) and registers `tools/pre-execute` and `tools/post-execute` waterfall hooks enforcing `CUTOFF_VIOLATION` on unarchived or post-cutoff requests while dropping undated and post-cutoff entries from tool responses.

| Source | Role |
|---|---|
| [`src/ids.ts`](src/ids.ts) | Branded identifiers, canonical path fingerprinting, and closed enum sets |
| [`src/errors.ts`](src/errors.ts) | Structured `ResearchLoopError` and `CUTOFF_VIOLATION` codes |
| [`src/config.ts`](src/config.ts) | Validated schemastery `Config` and fail-loud `resolveResearchLoopSettings` |
| [`src/schema.ts`](src/schema.ts) | `campaign` storage domain (`campaigns`, `campaign_nodes`, `campaign_edges`) |
| [`src/service.ts`](src/service.ts) | `ResearchLoopServiceImpl`: graph mutations, operators, experiment suites, checkpoints, packaging |
| [`src/cutoff.ts`](src/cutoff.ts) | `frame.asOf` calendar validation, archive date extraction, `agent.inject()`, and tool waterfall hooks |
| [`src/mirror.ts`](src/mirror.ts) | Optional `ctx.workspaceDomain` Space project/page/database mirror adapter |
| [`src/tool.ts`](src/tool.ts) | `campaign` model tool, effect attestation, and `ctx.autonomy` `publish` classification |
| [`src/presentation.ts`](src/presentation.ts) | Pure live and replay UI presenters for `campaign` tool cards |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Evidence ledger subsystem](../../../docs/subsystems/evidence.md): claims, sources, reproducibility tuples, and retraction history updated by `ctx.researchLoop`.
- [Storage domains](../../storage/storage-domain/README.md): transactional KV domain lifecycle backing the `campaign` tables.

<a id="model-experience"></a>
## Model Experience

### Campaign tool and cutoff hooks

#### What the model sees

When `ctx.tools` is mounted, the model receives one tool named `campaign` supporting `status`, `transition` (`advance`, `pivot_framing`, `spawn_ablation_from_manuscript`, `targeted_literature_probe`, `retract`), `checkpoint`, and `package`. On sessions bound to a campaign with `frame.asOf`, each activation receives a logged `agent.inject()` context message naming the active cutoff and disclosure requirement, and cutoff violations surface as structured `CUTOFF_VIOLATION` tool errors. When `ctx.autonomy` is mounted, `campaign` with `action: 'package'` classifies as the sensitive `publish` action class requiring explicit human approval.

#### Token effect

Registering `campaign` adds one compact tool schema to the model's tool catalog. Sessions with an active `frame.asOf` receive one four-line cutoff notice per activation; campaigns without `frame.asOf` add zero extra messages.

#### KV Cache effect

The `campaign` tool schema is static across turns, preserving system and tool prompt cache prefixes. Point-in-time cutoff notices are appended through standard `agent.inject()` user messages rather than modifying the system prompt or prior turns.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Release artifact assembly is pluggable.** `packageCampaign` builds a structured claim manifest with explicit `frame.asOf` disclosure and excludes retracted claims; venue-specific LaTeX flattening, comment stripping, and TeX Live compilation are delegated to `ReleasePackagerPort` (implemented in the release-packaging work package).
- **Point-in-time cutoff cannot erase pretraining knowledge.** Tool hooks enforce `frame.asOf` strictly on external retrieval and memory tools, while reports must retain the generated disclosure because model weights may still contain post-cutoff information.
- **Experiment execution uses injectable ports.** Default branch environments allocate deterministic worktree/snapshot descriptors and attach `ctx.jobs` entries when a job controller is active; production deployments plug concrete container/worktree runners via `BranchEnvironmentPort` and `ExperimentRunnerPort`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
