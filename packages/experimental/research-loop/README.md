---
description: "Research loop state graph, transition operators, manuscript polish pipeline, and release packaging: durable campaign storage domain, Space mirroring, framing pivots, ablations, literature probes, retraction cascade, checkpoints, point-in-time cutoffs, claim-backed LaTeX macros, seven venue skills, polish loop, arXiv/repro/RO-Crate 1.2 packaging, and approval-gated uploads."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-research-loop

English | [中文](README.zh.md)

## Summary

Models long-running scientific investigations as a durable state graph in the `campaign` storage domain (`campaigns`, `campaign_nodes`, `campaign_edges`) with optional Space mirroring. Provides `ctx.researchLoop` with non-linear operators (`pivot_framing`, `spawn_ablation_from_manuscript`, `targeted_literature_probe`, `retract`), branch-isolated experiments, human-inbox checkpoints, `frame.asOf` point-in-time cutoff hooks (`CUTOFF_VIOLATION`), and the `campaign` tool. Includes a claim-backed LaTeX manuscript pipeline with seven venue skills and a four-reviewer polish loop, plus human-approved release packaging assembling hygiene-scanned arXiv bundles, clean reproduction repositories, RO-Crate 1.2 descriptors, and owner-credential-gated uploads to arXiv, GitHub, Hugging Face Hub, OpenReview, and Zenodo.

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

Choose this package when a research workflow must pivot its framing without re-proposing falsified paths, suspend a manuscript section until verified baseline and ablation experiments land, attach targeted literature probes to any node, retract superseded runs with automatic downstream staleness cascades, enforce a strict point-in-time `frame.asOf` cutoff on tools, run a claim-verified LaTeX manuscript polish loop with bundled venue style skills, or assemble and upload hygiene-scanned arXiv, reproduction repository, and RO-Crate 1.2 release packages under strict human publish approval and owner-granted credentials. Mount `@moonweaveai/orsus-storage-domain` before loading this plugin; `@moonweaveai/orsus-experimental-evidence`, `@moonweaveai/orsus-experimental-verify`, `@moonweaveai/orsus-experimental-render`, `@moonweaveai/orsus-skill`, `@moonweaveai/orsus-experimental-deep-research`, `@moonweaveai/orsus-experimental-scholar`, `@moonweaveai/orsus-experimental-human-inbox`, `@moonweaveai/orsus-experimental-autonomy`, `@moonweaveai/orsus-experimental-workspace-domain`, `@moonweaveai/orsus-credentials`, `@moonweaveai/orsus-fs`, `@moonweaveai/orsus-subprocess`, `@moonweaveai/orsus-subagent`, `@moonweaveai/orsus-jobs`, and `@moonweaveai/orsus-tools` integrate automatically whenever mounted.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-research-loop'
  config:
    maxNodesPerCampaign: 500
    maxEdgesPerCampaign: 2000
    maxActiveExperiments: 4
    experimentTimeoutMs: 300000
    probeMaxSources: 8
    probeTimeoutMs: 120000
    checkpointTtlMinutes: 1440
    checkpointInboxSection: research-checkpoint
    latexCompiler: ['latexmk', '-pdf', '-interaction=nonstopmode', '-halt-on-error']
    polishMaxRounds: 4
    minReviewScore: 0.8
    overfullBoundPt: 5
    manuscriptGeneratedDir: generated
    arxivTexImage: texlive/texlive:TL2023-historic
    arxivCompilerCommand: ['pdflatex', '-interaction=nonstopmode', '-halt-on-error']
    allowedUploadTargets: ['arxiv', 'github', 'huggingface', 'openreview', 'zenodo']
    packageTimeoutMs: 300000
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
| `latexCompiler` | `['latexmk', '-pdf', '-interaction=nonstopmode', '-halt-on-error']` | Environment compiler argv prefix (`latexmk` or `tectonic`) run on each manuscript build round. |
| `latexCompileTimeoutMs` | `120000` | Cooperative timeout budget for one LaTeX compilation step, in milliseconds. |
| `polishMaxRounds` | `4` | Maximum manuscript polish loop rounds before stopping when thresholds do not pass. |
| `minReviewScore` | `0.8` | Minimum score in `[0, 1]` required from each of the four reviewer subagents to pass. |
| `overfullBoundPt` | `5` | Maximum overfull box size in points allowed by `latex-compile-log`. |
| `manuscriptGeneratedDir` | `generated` | Workspace-relative directory where claim-backed macro and table `.tex` files are emitted. |
| `reviewerSubagentProvider` | `spawn` | Registered subagent provider used to launch the four manuscript reviewer subagents. |
| `reviewerTimeoutMs` | `120000` | Cooperative timeout budget for one reviewer subagent invocation, in milliseconds. |
| `reviewerRoutes` | `{}` | Optional per-role `{ provider, model }` routes for `novelty-positioning`, `methodology-statistics`, `proofs-equations`, and `prose-clarity`. |
| `arxivTexImage` | `texlive/texlive:TL2023-historic` | Container image tag or digest providing the arXiv-compatible TeX Live environment. |
| `arxivCompilerCommand` | `['pdflatex', '-interaction=nonstopmode', '-halt-on-error']` | Compiler argv prefix executed inside the arXiv-compatible TeX Live environment. |
| `reproExcludedGlobs` | `*.ckpt`, `*.pt`, `*.safetensors`, `checkpoints/**`, `wandb/**`, `tmp/**`, `*.log`, `.env*`, ... | Glob patterns excluded when assembling a clean reproduction repository. |
| `allowedUploadTargets` | `['arxiv', 'github', 'huggingface', 'openreview', 'zenodo']` | External upload targets permitted when human publish approval and owner-granted credentials pass. |
| `packageTimeoutMs` | `300000` | Cooperative timeout budget for release packaging compilation and upload operations, in milliseconds. |

An unknown config key, non-positive integer limit, out-of-range score or overfull bound, blank inbox section, invalid compiler command or `arxivTexImage`, traversal in `manuscriptGeneratedDir`, unknown reviewer role or upload target, malformed archive URL prefix, or duplicate list entry fails at load with `RESEARCH_LOOP_CONFIG_INVALID` before opening storage or registering hooks.

### Driving a campaign

```ts
import type { Context } from '@moonweaveai/cordis'
import { EvidenceActorId } from '@moonweaveai/orsus-experimental-evidence'
import { SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-experimental-research-loop'

declare const ctx: Context

const created = await ctx.researchLoop.createCampaign({
  title: 'Sparse Routing Scaling',
  question: 'Does sparse top-2 routing outperform dense scaling under a 1B FLOP budget?',
  asOf: '2024-06-30',
  createdBy: { kind: 'resident', id: EvidenceActorId('researcher-1') },
  session: SessionId('session-1'),
})

const next = ctx.researchLoop.selectNextCandidate(created.campaign.id)
const neurips = ctx.researchLoop.venueTemplates.neurips
```

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Durable state graph and Space mirror.** `schema.ts` declares the `campaign` storage domain (`CAMPAIGN_SCHEMA_VERSION = 1`) over three Zod-validated tables (`campaigns`, `campaign_nodes`, `campaign_edges`) with branded `CampaignId`, `CampaignNodeId`, `CampaignEdgeId`, `CheckpointId`, and normalized `PathFingerprint` values. All mutations serialize through an ordered queue and commit inside `domain.transaction()`. When `ctx.workspaceDomain` (or an injected `SpaceMirrorPort`) is mounted, each committed mutation of a campaign with a `spaceId` brings one Space project, one world-model page, and one database each for nodes and edges up to date through the Space's own actions, so their access rules and activity log apply. The page's "Research state" section and the rows with node or edge ids belong to the mirror; other text and rows are never changed, and a part that a person removed is not made again. A call that was refused, failed, or waits for an approval is stored in `spaceMirror.failures` and is not repeated until the campaign changes it. Hosts without a Space service record `unavailable`.

**Operators and invariants.** `pivotFraming` creates a revised active `frame` linked via `supersedes`, converts the falsified branch into a `negative-result` node, and records `excludes` edges checked by `proposeCandidates`, `addNode`, and `selectNextCandidate` so excluded paths are never proposed or selected again. `spawnAblationFromManuscript` enforces both `baseline` and `ablation` roles, suspends the target `manuscript-section`, and links blocking experiments; `resumeManuscriptSection` (and `runExperimentSuite` auto-resume) reopens the section only after every blocking experiment completes with verified `supported` claims. `targetedLiteratureProbe` attaches a `survey` child to any node, runs the probe under `frame.asOf`, and writes findings back onto the parent node. `retract` withdraws linked claims in `ctx.evidence`, marks the run and node `retracted`, and cascades `stale` onto every dependent `manuscript-section` and downstream node.

**Exactly-once checkpoints and point-in-time cutoff.** `createCheckpoint` pauses the campaign and posts a single-use continuation item to `ctx.humanInbox` (or an injected `CheckpointInboxPort`). `decideCheckpoint` checks `status === 'open'`, `consumedAt === undefined`, and `resumedCount === 0` inside the serialized mutation queue, refusing any duplicate or concurrent double-approval with `RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED` and firing resume listeners at most once. `cutoff.ts` injects `frame.asOf` via `agent.inject()` using standard Session inbox events (no new Session event type is added) and registers `tools/pre-execute` and `tools/post-execute` waterfall hooks enforcing `CUTOFF_VIOLATION` on unarchived or post-cutoff requests while dropping undated and post-cutoff entries (including `web_search` `sources` arrays and undated provider-synthesized `content`) from tool responses.

**Manuscript pipeline, venue skills, and polish loop.** `manuscript/macros.ts` emits deterministic `generated/*.tex` macro definitions and table fragments from `supported` claims in `ctx.evidence`, tagging each macro with its `ClaimId` and `RunId` while refusing missing, unverified, contradicted, or retracted claims. `manuscript/venues.ts` exports the typed `VENUE_TEMPLATES` registry (page limits, column mode, style files, citation macros) and loads all seven bundled `skills/venue-*/SKILL.md` skills (`venue-neurips`, `venue-icml`, `venue-iclr`, `venue-acl`, `venue-cvpr`, `venue-ieee`, `venue-acm`) into `ctx.skills` whenever mounted. Each polish round in `manuscript/pipeline.ts` compiles inside the environment through `ctx.subprocess` (`latexmk` or `tectonic`), runs `latex-compile-log` and `latex-claim-consistency` via `ctx.verifiers`, runs `ctx.render.render({ kind: 'pdf-page', ... })` plus `ctx.render.look(...)` on every PDF page, dispatches the four reviewer subagents (`novelty-positioning`, `methodology-statistics`, `proofs-equations`, `prose-clarity`) in `manuscript/reviewers.ts` on configured `reviewerRoutes`, persists every stage verdict and critique as durable `review` nodes in the campaign graph, and stops immediately once thresholds pass or after `polishMaxRounds`.

**Release packaging and gated uploads.** `release/arxiv.ts` flattens `\input`/`\include` directives (built-in flattener or `latexpand` port), strips `%` comments while preserving escaped `\%` and verbatim environments (built-in cleaner or `arxiv_latex_cleaner` / `ALC-NG` port), keeps `.bbl` and only actually referenced figures and local style files, compiles inside the configured arXiv TeX Live environment, and runs `scanArxivPackage` failing loud with `RESEARCH_LOOP_PACKAGE_DIRTY` on any residual `%` comment, `.git`/`.DS_Store`/`\pdfinfo`/XMP/EXIF metadata, or unreferenced file. `release/repro.ts` builds a clean reproduction repository excluding checkpoints, spilled logs, and local credentials while requiring a lockfile or `Dockerfile`, reproduction scripts, `LICENSE`, and model/dataset cards (`RESEARCH_LOOP_REPRO_INCOMPLETE`). `release/ro-crate.ts` reuses `ctx.evidence.exportRoCrate` and enriches and validates an RO-Crate 1.2 descriptor (`ro-crate-metadata.json`) carrying campaign lineage, `frame.asOf` cutoff disclosure, and artifact SHA-256 digests. `release/upload.ts` gates uploads to `arxiv`, `github`, `huggingface`, `openreview`, and `zenodo` behind explicit human `publish` approval bound to the exact package digest (`RESEARCH_LOOP_PUBLISH_UNAPPROVED`) and an owner-granted non-ambient credential resolved through `ctx.credentials` (`RESEARCH_LOOP_CREDENTIAL_DENIED`), recording only secret-free receipts on the `release-package` node.

| Source | Role |
|---|---|
| [`src/ids.ts`](src/ids.ts) | Branded identifiers, canonical path fingerprinting, and closed enum sets |
| [`src/errors.ts`](src/errors.ts) | Structured `ResearchLoopError`, release packaging/upload refusal codes, and `CUTOFF_VIOLATION` |
| [`src/config.ts`](src/config.ts) | Validated schemastery `Config` and fail-loud `resolveResearchLoopSettings` |
| [`src/schema.ts`](src/schema.ts) | `campaign` storage domain (`campaigns`, `campaign_nodes`, `campaign_edges`) |
| [`src/service.ts`](src/service.ts) | `ResearchLoopServiceImpl`: graph mutations, operators, experiments, checkpoints, packaging, uploads, manuscript API |
| [`src/cutoff.ts`](src/cutoff.ts) | `frame.asOf` calendar validation, archive date extraction, `agent.inject()`, and tool waterfall hooks |
| [`src/mirror.ts`](src/mirror.ts) | Optional `ctx.workspaceDomain` Space project/page/database mirror adapter |
| [`src/tool.ts`](src/tool.ts) | `campaign` model tool, effect attestation, and `ctx.autonomy` `publish` classification |
| [`src/presentation.ts`](src/presentation.ts) | Pure live and replay UI presenters for `campaign` tool cards |
| [`src/manuscript/venues.ts`](src/manuscript/venues.ts) | Typed venue registry (`VENUE_TEMPLATES`) and loader for the seven bundled `skills/venue-*/SKILL.md` files |
| [`src/manuscript/macros.ts`](src/manuscript/macros.ts) | Claim-backed `generated/*.tex` macro and table fragment generator with `ClaimId`/`RunId` tags |
| [`src/manuscript/reviewers.ts`](src/manuscript/reviewers.ts) | Four independent manuscript reviewer subagents with per-role `reviewerRoutes` dispatch |
| [`src/manuscript/pipeline.ts`](src/manuscript/pipeline.ts) | Environment compile, `latex-compile-log`, `latex-claim-consistency`, `render(pdf-page)` + `look`, and polish loop |
| [`src/release/arxiv.ts`](src/release/arxiv.ts) | arXiv package builder, LaTeX flattener/cleaner ports, arXiv TeX Live compiler port, and `scanArxivPackage` |
| [`src/release/repro.ts`](src/release/repro.ts) | Clean reproduction repository builder excluding scratch artifacts and validating required release files |
| [`src/release/ro-crate.ts`](src/release/ro-crate.ts) | RO-Crate 1.2 bundle generator and validator over `ctx.evidence`, campaign lineage, `frame.asOf`, and SHA-256 digests |
| [`src/release/upload.ts`](src/release/upload.ts) | Approval- and owner-credential-gated upload engine for arXiv, GitHub, Hugging Face Hub, OpenReview, and Zenodo |
| [`src/release/packager.ts`](src/release/packager.ts) | `DefaultReleasePackager` wiring arXiv, repro, and RO-Crate 1.2 assembly into `ctx.researchLoop` |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Evidence ledger subsystem](../../../docs/subsystems/evidence.md): claims, sources, reproducibility tuples, RO-Crate 1.2 exports, and retraction history updated by `ctx.researchLoop`.
- [Storage domains](../../storage/storage-domain/README.md): transactional KV domain lifecycle backing the `campaign` tables.
- [Credentials seam](../../credentials/credentials/README.md): owner-managed credential references and plugin records used by gated release uploads.

<a id="model-experience"></a>
## Model Experience

### Campaign tool, cutoff hooks, and venue skills

#### What the model sees

When `ctx.tools` is mounted, the model receives one tool named `campaign` supporting `status`, `create`, `transition` (`add_node`, `advance`, `pivot_framing`, `spawn_ablation_from_manuscript`, `targeted_literature_probe`, `retract`), `checkpoint`, and `package`. `create` links the campaign to the Space of the calling session and writes there in the name of its resident or person; `status` names the Space project and every part that could not be written. When `ctx.skills` is mounted, seven bundled venue style skills (`venue-neurips`, `venue-icml`, `venue-iclr`, `venue-acl`, `venue-cvpr`, `venue-ieee`, `venue-acm`) appear in the skill catalog for on-demand loading. On sessions bound to a campaign with `frame.asOf`, each activation receives a logged `agent.inject()` context message naming the active cutoff and disclosure requirement, and cutoff violations surface as structured `CUTOFF_VIOLATION` tool errors. When `ctx.autonomy` is mounted, `campaign` with `action: 'package'` classifies as the sensitive `publish` action class requiring explicit human approval.

#### Token effect

Registering `campaign` adds one compact tool schema to the model's tool catalog, and registering the seven venue skills adds only their short catalog names and routing descriptions until a skill body is loaded on demand. Sessions with an active `frame.asOf` receive one four-line cutoff notice per activation; campaigns without `frame.asOf` add zero extra messages.

#### KV Cache effect

The `campaign` tool schema and the seven venue skill catalog entries are static across turns, preserving system and tool prompt cache prefixes. Point-in-time cutoff notices are appended through standard `agent.inject()` user messages rather than modifying the system prompt or prior turns.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **External upload transports are port-injected.** `uploadReleasePackage` enforces target allowlists, explicit human `publish` approval bound to the package digest, and non-ambient owner-granted credentials through `ctx.credentials`; site-specific HTTP upload transports for arXiv, GitHub, Hugging Face Hub, OpenReview, and Zenodo are supplied via `ReleaseUploaderPort`, and custom packaging workflows can override `DefaultReleasePackager` via `ReleasePackagerPort`.
- **Point-in-time cutoff cannot erase pretraining knowledge.** Tool hooks enforce `frame.asOf` strictly on external retrieval and memory tools, while reports and RO-Crate 1.2 bundles retain the generated disclosure because model weights may still contain post-cutoff information.
- **Experiment and visual-judgment execution use injectable ports.** Default branch environments allocate deterministic worktree/snapshot descriptors, default compilation and visual rendering run strictly inside the environment through `ctx.subprocess` and `ctx.render`, and production deployments can plug custom vision judges or automated revisers via `ManuscriptPageVisualJudgePort` and `ManuscriptReviserPort`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
