---
description: "Science pack: pixi scientific stack over /cache, read-only connectors MCP server with SHA-256 evidence descriptors, Lean 4 and Z3 verifiers, skills, role and duty templates, and evaluation suite."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-science

English | [中文](README.zh.md)

## Summary

Domain pack `science`: a declarative scientific research bundle combining a `pixi` stack over the shared `/cache` volume, a cache-friendly system image layer, a unified read-only scientific connectors service and MCP stdio server (`ctx.scienceConnectors` and `./mcp`) covering NCBI Entrez, UniProt, RCSB PDB, AlphaFold DB, ChEMBL, Reactome, ClinicalTrials.gov, and Galaxy with SHA-256 sequence and structure hashes formatted for `ctx.evidence`, a `science-hash` verifier paired with Lean 4 and Z3 formal verification helpers, four bundled Agent Skills, role and duty templates, and a deterministic evaluation suite run through `bench`. Physical laboratory instrument control is out of scope.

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

Choose this pack for agents conducting computational biology, structural bioinformatics, cheminformatics, formal mathematical verification, or scientific literature extraction. Apply `cordis.patch.yml` to the agent's profile, mount the shared `/cache` volume for multi-environment toolchain reuse, and list `@moonweaveai/cantilune-experimental-pack-science/suite` in `@moonweaveai/cantilune-experimental-bench` `suites` to run its evaluation.

### Capability table

| Capability | Where | Status |
|---|---|---|
| Atoms, MCP server, and verifier wiring | `cordis.patch.yml` | Mounts `evidence`, `verify` (Lean 4 / Z3 / SymPy), `pack-science`, and `science-connectors` stdio MCP client |
| System tools and `/cache` layout | `image/Dockerfile` | `FROM ${PARENT_IMAGE}` with JVM, OSMesa/GL, HDF5/GSL/GMP, Graphviz, and `/cache/{pixi,uv,elan,lake,mathlib,nextflow,r-libs}` |
| Scientific language toolchain | `pixi.toml` | Declares RDKit, Biopython, Scanpy, Bioconductor (R), Nextflow, Lean 4 (`elan` + Mathlib cache), SymPy, Z3, MuJoCo; references MinerU, Docling, and GROBID docparse images |
| Read-only scientific connectors & MCP server | `src/connectors.ts`, `src/mcp.ts` (`./mcp`, `./mcp-server`) | NCBI Entrez, UniProt, RCSB PDB, AlphaFold DB, ChEMBL, Reactome, ClinicalTrials.gov, and Galaxy with SHA-256 evidence descriptors and polite rate limits |
| Verifiers & cache-reuse checks | `src/verifiers.ts` | Registers `science-hash` on `ctx.verifiers`, supplies Lean 4 / Z3 / SymPy `formal` artifact builders, and provides `inspectSharedCacheReuse` |
| Bundled Agent Skills | `skills/*/SKILL.md` | `bioinformatics-sequence-structure`, `cheminformatics-rdkit`, `formal-proof-lean-z3`, `scientific-literature-extraction` |
| Role & duty templates | `src/templates.ts` | Four scientific role templates and four standing duty templates compatible with `@moonweaveai/cantilune-experimental-resident` |
| Evaluation suite | `eval/manifest.json`, `eval/tasks.json`, `src/suite.ts` | Deterministic fixtures covering ScienceAgentBench, SciAgentArena, SCI-AGENT-EXAM, Lean 4 proofs, and `/cache` reuse |

### Latest evaluation results

Deterministic fixture suite (`pack-science` v1, 8 tasks across ScienceAgentBench, SciAgentArena, SCI-AGENT-EXAM, Lean 4 proof checks, and `/cache` reuse; thresholds `minPassRate: 0.85`, `maxCostUsd: 2`, estimated cost `1.20 USD`). Keyless unit and grader checks pass locally; live model campaign baseline not yet recorded.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`resolveScienceConfig` validates every deployment parameter (contact email, polite `User-Agent`, NCBI `tool`, per-connector base URLs and spacing intervals, timeout, byte cap, retry backoff bounds, optional Galaxy API key, `cacheRoot`, and docparse server references) and fails loudly on unknown keys or invalid bounds. `ScienceHttpClient` enforces `GET`-only requests, per-connector polite intervals, streaming response byte caps, and bounded `429`/`503` retries. Each connector computes canonical SHA-256 digests (`hashSequence` for FASTA/UniProt sequences, `hashStructure` for mmCIF/PDB coordinates and canonical SMILES, `selectContentHash` for Galaxy datasets) and emits `ScienceEvidenceSource` descriptors stripped of sensitive query parameters so they pass `ctx.evidence.addSource()` directly. `createScienceMcpServer` and `startScienceMcpServer` serve all 19 read-only connector tools over MCP stdio configured via `DSH_SCIENCE_MCP_CONFIG`. `eval/manifest.json` and `src/suite.ts` expose `loadPackSuite` with `gradeScienceTask` for deterministic grading across all five fixture categories.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): the pack layout and how to extend a domain pack.
- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, thresholds, and the cost cap.
- [Evidence subsystem](../evidence/README.md): claim ledger, content-addressed sources, and exports.
- [Verify subsystem](../verify/README.md): `formal` (Lean 4, Z3, SymPy), `data`, and custom verifiers.

<a id="model-experience"></a>
## Model Experience

### science pack

#### What the model sees

When mounted via `cordis.patch.yml`, the model receives the four bundled Agent Skills (`bioinformatics-sequence-structure`, `cheminformatics-rdkit`, `formal-proof-lean-z3`, `scientific-literature-extraction`), the `science-hash` verifier alongside `verify`'s built-in verifiers, and—when `DSH_SCIENCE_MCP_CONFIG` is configured—the 19 read-only `science_*` MCP tools annotated as read-only with an untrusted third-party data warning.

#### Token effect

The four skill summaries enter the skill catalog when `ctx.skills` is mounted; enabling the `science-connectors` MCP server adds 19 concise read-only tool schemas to the session tool catalog.

#### KV Cache effect

This package appends no per-turn system prompt text and mutates no prior Session messages, keeping existing prompt prefixes reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The image pin is a placeholder.** `eval/manifest.json` names `cantilune/pack-science` with an all-zero digest until the image is built and its digest recorded.
- **No committed `pixi.lock`.** Run `pixi lock` inside the target Linux image builder before publishing pinned production environments.
- **Laboratory instruments are out of scope.** All connectors are read-only public or Galaxy metadata queries; physical lab actuation is intentionally excluded.
- **Live model evaluation pending.** The deterministic fixture grader and keyless connector/verifier/cache tests pass locally; live benchmark campaign runs are deferred until model campaign execution.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Document parsing servers (MinerU, Docling, GROBID) live under `packages/experimental/environment-images/images` and are referenced rather than duplicated inside `pixi.toml`.

</details>
