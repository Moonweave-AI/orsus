---
description: "Deep research workflow engine and citation verifier: sub-question planning, breadth-first web and scholar search, source reading, evidence-backed claim extraction, independent-source verification, contradiction marking, and cited report generation."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-deep-research

English | [中文](README.zh.md)

## Summary

Runs structured deep research over `ctx.web`, `ctx.scholar`, browser readers, and S2-10 document parsers, records every claim and verbatim excerpt in `ctx.evidence`, verifies claims against a configured number of independent origins, marks contradictions explicitly, and registers the `'citation'` verifier with `ctx.verifiers`. The package also exposes a reusable workflow template for `ctx.workflowEngine` and an internal cited-report rubric. Choose it when an open-ended question requires multi-source corroboration, explicit disagreement reporting, and citation checks that reject unsupported excerpts.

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

Choose this package when a research answer must be backed by verbatim source excerpts, verified across independent origins, and checked by a citation verifier before presentation. Mount `@moonweaveai/cantilune-experimental-evidence` before loading the plugin; mount `@moonweaveai/cantilune-experimental-verify`, `@moonweaveai/cantilune-web`, and `@moonweaveai/cantilune-experimental-scholar` as needed so `ctx.deepResearch` uses live search, fetch, and verifier registration. When `ctx.verifiers` is mounted before or after this plugin, the `'citation'` verifier registers automatically and withdraws cleanly on disposal.

### Minimal configuration

```yaml
- name: '@moonweaveai/cantilune-experimental-deep-research'
  config:
    maxSubQuestions: 6
    maxDepth: 2
    maxBreadth: 4
    minIndependentSources: 2
    timeoutMs: 300000
```

| Field | Default | Meaning |
|---|---|---|
| `maxSubQuestions` | `6` | Maximum planned sub-questions per research run across all breadth-first depths. |
| `maxDepth` | `2` | Maximum breadth-first expansion depth (`1` runs initial sub-questions only; `2` adds one follow-up frontier). |
| `maxBreadth` | `4` | Maximum search hits examined per sub-question per backend. |
| `maxSourcesPerRun` | `24` | Overall cap on deduplicated sources read during one run. |
| `minIndependentSources` | `2` | Minimum distinct independent source origins required to mark a claim `supported`. |
| `maxClaimsPerSource` | `8` | Maximum claims extracted from one read source. |
| `maxExcerptChars` | `1000` | Longest verbatim excerpt recorded on a claim source. |
| `maxDocumentChars` | `200000` | Maximum characters retained from one fetched page, browser render, or parsed document. |
| `timeoutMs` | `300000` | Cooperative time budget for one research run, in milliseconds. |
| `scholarSources` | `[openalex, semantic-scholar, arxiv]` | Searchable scholarly backends queried when `ctx.scholar` is mounted. |
| `citationSupportThreshold` | `0.45` | Minimum deterministic content-word overlap score required for an excerpt to support a citing sentence. |
| `citationMinKeywordLength` | `3` | Minimum token length considered by deterministic citation matching. |
| `rubricPassScore` | `0.75` | Minimum weighted score required to pass the internal cited-report rubric. |
| `workflowMaxTotalAgents` | `12` | Child-agent ceiling declared in the workflow template. |
| `subagentProvider` | `spawn` | Subagent provider name declared in the workflow template. |

An unknown key, a non-positive limit, a duplicate or unsearchable `scholarSources` entry, or `minIndependentSources > maxSourcesPerRun` fails at load before `ctx.deepResearch` mounts.

### Running deep research

```ts
import type { Context } from '@moonweaveai/cordis'
import { EvidenceActorId } from '@moonweaveai/cantilune-experimental-evidence'
import { SessionId } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-experimental-deep-research'

declare const ctx: Context

const report = await ctx.deepResearch.run({
  query: 'What efficiency did perovskite-silicon tandem cells achieve and how stable are they?',
  createdBy: { kind: 'resident', id: EvidenceActorId('researcher-1') },
  session: SessionId('session-1'),
  seq: 4,
  cwd: '/workspace',
  asOf: '2025-01-01',
})

// report.markdown cites recorded ClaimIds; report.contradictions marks disagreements;
// report.citationVerification and report.rubric report verification status.
```

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Six-phase pipeline.** `DeepResearchServiceImpl.run()` validates input and per-run caps against deployment ceilings, then executes six bounded stages under one combined cancellation signal (caller abort, cooperative timeout, and service disposal): sub-question planning, breadth-first search over `web_search` and `ctx.scholar` with cross-backend deduplication, source reading (`document-parser` for files/PDFs, `web_fetch` with `browser` fallback, and scholarly `abstract` fallback), verbatim claim extraction into `ctx.evidence`, multi-source independence verification and contradiction marking, and structured report generation with citation verification and rubric scoring.

**Independent origins and contradictions.** `deriveOriginKey` collapses multiple URLs on the same domain into one origin key, groups DOIs by registrant prefix, and normalizes arXiv versions, so multiple pages from one site never satisfy `minIndependentSources`. Claims whose linked sources disagree on polarity, directional antonyms, or asserted numbers receive `contradicts` links, move to status `contradicted` in `ctx.evidence`, and appear in `report.contradictions` and the Markdown `## Contradictions` section.

**Citation verifier.** Mounted via `ctx.inject(['verifiers'], ...)` under kind `'citation'`, the verifier checks that every cited `ClaimId` exists and is not retracted, every cited `SourceId` is linked, every excerpt is non-empty and appears verbatim in `sourceText` when supplied, asserted numbers match the excerpt, polarity and directional terms do not conflict, and content-word coverage meets `citationSupportThreshold`. An optional `CitationJudgePort` can layer model-assisted entailment checks on top.

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.deepResearch`: six-phase pipeline, lifecycle disposal, and report composition |
| [`src/citation-verifier.ts`](src/citation-verifier.ts) | `'citation'` verifier registered on `ctx.verifiers` and direct verification helper |
| [`src/ports.ts`](src/ports.ts) | Cordis-backed and injectable ports for search, `web_fetch`, browser, and S2-10 document parsing |
| [`src/planner.ts`](src/planner.ts) | Deterministic sub-question planner, BFS expander, locator normalizer, and origin key derivation |
| [`src/extractor.ts`](src/extractor.ts) | Verbatim claim extractor, cross-source clustering, and contradiction detector |
| [`src/rubric.ts`](src/rubric.ts) | Internal cited-report rubric scorer |
| [`src/workflow-template.ts`](src/workflow-template.ts) | Reusable `WorkflowMeta` and script template for `ctx.workflowEngine` |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Evidence ledger subsystem](../../../docs/subsystems/evidence.md): the claims, sources, links, and status history written by `ctx.deepResearch`.
- [Verifier registry subsystem](../../../docs/subsystems/verify.md): how `'citation'` verdicts are recorded on `ctx.verifiers`.

<a id="model-experience"></a>
## Model Experience

### Deep research service and citation verifier

#### What the model sees

This package registers no system prompt text and no standalone model tools. When a caller instantiates `buildWorkflowStartRequest()` on `ctx.workflowEngine`, the child agents receive phase prompts bounded by configured limits (`maxSubQuestions`, `minIndependentSources`, optional `asOf` cutoff) and structured JSON schemas. Failures surface as `DeepResearchError` with stable codes (`DEEP_RESEARCH_TIMEOUT`, `DEEP_RESEARCH_ABORTED`, `DEEP_RESEARCH_BUDGET_EXCEEDED`, `DEEP_RESEARCH_CITATION_FAILED`) and messages free of credentials or host paths.

#### Token effect

Zero direct token effect on prompts or tool schemas. Running the workflow template on `ctx.workflowEngine` spawns child sessions bounded by `workflowMaxTotalAgents`; direct `ctx.deepResearch.run()` calls over the default deterministic planner and extractor add zero model tokens.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Default planner and extractor are deterministic.** The built-in `QueryPlannerPort` and `ClaimExtractorPort` operate lexically without model calls so unit tests and offline corpora run deterministically; deployments wanting model-driven synthesis inject custom ports or execute `workflowTemplate` through `ctx.workflowEngine`.
- **Browser and S2-10 document parser ports are injected.** `ctx.deepResearch` wires `ctx.web` and `ctx.scholar` automatically and accepts `BrowserReadPort` and `DocumentParserPort` overrides for browser and `env-docparse-*` MCP integrations.
- **Deterministic citation checks are lexical.** Checking numbers, polarity, antonyms, and stemmed content overlap catches unsupported excerpts, distortions, and reversals reliably without a model, while subtle semantic entailment requires configuring `CitationJudgePort`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
