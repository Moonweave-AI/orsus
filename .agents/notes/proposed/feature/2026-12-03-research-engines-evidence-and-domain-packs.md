# Agent Note: Research engines, evidence and domain packs

Status: proposed

English | [中文](2026-12-03-research-engines-evidence-and-domain-packs.zh.md)

## Problem

Agents produce numbers, citations and scientific claims without a record of where each came from. Long research work has no durable structure: real research loops back when an experiment falsifies the framing, a reviewer asks for a missing baseline, or a compiled PDF has clipped figures, yet nothing models those transitions. A clean LaTeX build is treated as finished even when it has undefined citations or unreadable figures. Domain ability in AI research, algorithms, quantitative finance, science and biology, design, construction, software systems and hardware depends on what the model remembers rather than on installed, verified tools. Backtests can leak later facts through search and memory.

## Proposal

### Memory v2 and evidence

- `ctx.memory` gains four kinds in one service (episodic, semantic facts, procedural links to learned skills, and working notes kept as a file in the agent's environment), query-conditioned recall that returns a compiled bundle with contradictions under a token budget, consolidation as a heartbeat maintain item, and trust-aware contradiction handling. Recall results carry trust labels into the turn's taint state.
- `evidence` is a claim ledger. A claim (`fact`, `number`, `citation`, `result`, `hypothesis`) has sources, a status (`supported`, `contradicted`, `unverified`, `retracted`), a verifier and a confidence. Sources include URLs, DOIs, arXiv ids, files, Session events, datasets and experiment runs.
- Every experiment run records a reproducibility tuple: code commit or patch hash, environment image digest, lockfile hash, seed, command, dataset hash and metrics artifact hash. A run with an incomplete tuple cannot back a `result` claim.
- Exports: PROV-O JSON-LD, RO-Crate, BibTeX and CSL JSON.

### Literature funnel (`scholar`)

- `scholar` is a cached, rate-limited client for OpenAlex, Semantic Scholar, Crossref, arXiv, Europe PMC and PubMed, OpenReview, DBLP, Hugging Face papers, Unpaywall (DOI lookup) and Zotero, exposed as `ctx.scholar` and an MCP server.
- Heartbeat check and learn ticks watch arXiv categories, OpenReview venues, author and citation alerts, Hugging Face papers and blog and X feeds through `feed-collector`, score papers against active campaigns and the owner's interests, and send a short `notify` digest for high scores.
- Selected papers are fetched as arXiv TeX source when available, otherwise as PDF, and parsed into Markdown with math, cropped figures, tables, references and citation contexts. Each paper becomes a row in a Space literature database, and its empirical claims enter the ledger with page, section, figure or table locators.

### Research loop (`research-loop`)

A campaign is a persistent state graph stored in Space and a `campaign` storage domain, executed through the workflow engine, jobs, subagents and environments. Node kinds: `frame` (question, criteria, budget, checkpoints, optional point-in-time cutoff), `survey`, `hypothesis` (ranked by a tournament with pairwise critique), `experiment` (a job in a branch environment, with baselines and ablations as required kinds, scored by an evaluator), `analysis`, `manuscript-section`, `review` and `checkpoint` (a human decision; campaigns are unattended, so checkpoints are inbox items with continuations).

Transition operators besides forward progress:

- `pivot_framing` revises or branches the question when results falsify it or reveal a stronger effect. The falsified path stays as a negative-result node, and later search excludes it.
- `spawn_ablation_from_manuscript` suspends a section that needs a missing baseline, test or ablation, dispatches experiment nodes and resumes the section when verified results land.
- `targeted_literature_probe` lets any node run a narrow literature or code search and continue with the result.
- `retract` withdraws claims of superseded or failed runs and marks dependent sections stale.

Manuscript rules:

- Numbers come only from data: analysis scripts emit LaTeX macros and table fragments from verified evidence records, and the `latex-claim-consistency` verifier fails a build that contains an unlinked literal number in a table or headline claim, or a reference to a retracted run.
- Each build runs compile, render, look, critique and revise until thresholds pass or the iteration budget ends: compile-log checks (no undefined references or citations, no missing glyphs, bounded overfull boxes, venue page limit and style), page-by-page visual checks with `render(pdf-page)` and `look`, and independent reviewer subagents for novelty, methodology and statistics, proofs and equations, and prose.
- Release packaging is a `publish` action, always approved by a human: an arXiv package with flattened inputs, the `.bbl`, only referenced figures and every LaTeX comment stripped, verified to compile in an arXiv-compatible TeX Live image; a clean reproduction repository with lockfiles, scripts, license and model and dataset cards; an RO-Crate. Targets are arXiv, GitHub, Hugging Face Hub, OpenReview and Zenodo; Zotero writes are approved separately.

A campaign or backtest may set an `asOf` cutoff. It is injected as logged context, and the campaign's tool hooks enforce it: memory recall uses its as-of query, `scholar` filters by publication date, market-data adapters return point-in-time data, web search and fetch are limited to dated archive snapshots before the cutoff or refused, and undated results are dropped. Reports state the cutoff, because the model's training data can still contain later facts.

### Other engines

- `deep-research`: sub-questions, breadth-first search, reading, claim extraction with excerpts, verification against independent sources and a citation verifier that rejects unsupported citations.
- `verify`: executable checks, rubric judges, cross-model review, formal checkers (Lean 4 with Mathlib, Z3, SymPy), data checks (schema, units, lookahead and survivorship bias) and LaTeX checks. Results are claims with `verifier` set.
- `evolve`: evaluator-guided program search with a population store in the environment. Evaluators rank by property tests, differential oracles, `perf stat` instruction counts and peak RSS under a cgroup instead of wall-clock time.
- `harness-learning`: mines failed or costly turns, extracts eval cases, proposes skill changes, gates them against eval and regression sets, and publishes only non-regressing changes after human approval. It never edits the agent loop or plugins.

### Domain packs

A pack is a declarative bundle: `cordis.patch.yml`, skills, role and duty templates, an image layer with system tools only, MCP servers pinned by digest, `pixi` or `uv` lockfiles over the shared cache, action classes for its sensitive tools, an evaluation set with thresholds, and optional MCP Apps. Nine packs:

| Pack | Highlights | Sensitive actions |
|---|---|---|
| `pack-ai-research` | PyTorch, MLflow, Optuna, Hugging Face CLI, TeX Live with venue styles; research loop, evolve, coding subagents | `publish`, PRs on others' repositories |
| `pack-algorithms` | C++23 with sanitizers, Rust, `perf`, Valgrind, OR-Tools, HiGHS, SCIP, Z3, Kissat, CaDiCaL; differential oracles | none beyond file writes |
| `pack-finance` | Qlib, vectorbt, LEAN, OpenBB; SEC EDGAR, FRED, AKShare, Baostock, optional Tushare, Polygon or Databento, CCXT public data, all read-only; point-in-time cutoff | trading, payments and transfers are never-class; exchange keys with trade permission are refused at load |
| `pack-science` | `pixi` lockfiles for RDKit, Biopython, Scanpy, Bioconductor, Nextflow, Lean with Mathlib; NCBI Entrez, UniProt, RCSB PDB, AlphaFold DB, ChEMBL, Reactome, ClinicalTrials.gov with sequence and structure hashes in the ledger | lab instruments out of scope |
| `pack-design` | `media`, `render`, `look`, Penpot MCP (Figma when the owner has Dev seats), design tokens, accessibility checks | publishing to shared design files |
| `pack-build` | CadQuery or build123d, FreeCAD, OpenSCAD, IfcOpenShell, Blender, light FEA | stamping real designs out of scope |
| `pack-systems` | OpenTofu or Terraform, kubectl, kind, Helm, OpenTelemetry, Grafana | `apply`, `deploy`, `push` |
| `pack-hardware` | Zephyr, PlatformIO, Renode, QEMU, Yosys, Verilator, Icarus, KiCad CLI, ngspice, Xyce; a waveform MCP server for VCD, FST and SPICE traces; structured ERC and DRC results; a datasheet-extraction skill that produces pinouts, limits, timing and register headers | `hardware-flash` with per-Session approval; virtual targets are routine |
| `pack-life` | see [Positive heartbeat and daily life](2026-12-03-positive-heartbeat-and-daily-life.md) | `external-send`, `calendar-accept` |

The first two packs to run end-to-end campaigns are `pack-ai-research` with `pack-algorithms`, and `pack-finance`.

### Measurement (`bench`)

A benchmark runner runs suites as subpath modules in fresh ephemeral environments through the headless profile, stores results per run, task, model and pack version with cost, and blocks merges on regressions beyond tolerance. Suites include SWE-bench Verified, OSWorld-Verified, WebArena or BrowserGym, tau-bench, AgentDojo, MLE-bench lite, PaperBench, ScienceAgentBench, BrowseComp-Plus, LongMemEval-S, LoCoMo, ProAgentBench, LiveCodeBench or ALE-Bench, VerilogEval or RTLLM, and each pack's set. Targets come from Cantilune's own first baseline, not from published figures. Nightly runs stay within the owner's spend cap.

## Alternatives considered

**A linear research pipeline (frame, survey, hypothesize, experiment, analyze, write, review).** Rejected: it cannot represent a pivot, a review-driven experiment or a mid-flight literature check, which are the normal course of research.

**Let the model write numbers into the manuscript and check them afterwards.** Rejected: a post-hoc check cannot tell a correct number from a plausible one; generating numbers from evidence records removes the possibility.

**An external workflow server (Temporal or similar) for campaigns.** Rejected: the Session log, jobs, storage domains and Space already provide durable state, and a second durable substrate would split the record.

**One systems pack for cloud and hardware.** Rejected: the toolchains and evaluators do not overlap, and one image would carry both.

**Bake science stacks into the image.** Rejected for the image size and update cost reasons given in [Agent environments](../architecture/2026-12-03-agent-environments.md).

**Adopt published benchmark numbers as targets.** Rejected: many are self-reported and conflict; Cantilune's own baselines are comparable across its versions.

## Acceptance criteria

- A recorded campaign runs from literature intake to a compiled, visually checked manuscript and a release package, exercises each transition operator, and every manuscript number comes from a generated macro linked to a run with a complete reproducibility tuple.
- Seeded defects are caught: a literal number in a results table, an undefined citation, a clipped figure, a leftover LaTeX comment in the arXiv package, a post-cutoff source in a backtest.
- Evidence exports validate as JSON-LD and RO-Crate.
- Each pack installs from the plugin market and passes its evaluation thresholds.
- Benchmark suites run nightly within the spend cap and one seeded regression blocks a merge.

## Risks

- Autonomous research can produce confident but wrong findings; checkpoints, verifiers and unverified labels limit this, and release always needs a human.
- Point-in-time isolation cannot remove knowledge from the model's training data; reports must say so.
- Finance and science outputs may be mistaken for advice or verified results; never-class trades and payments, evidence labels and report disclaimers address this.
- Benchmarks cost money and time; suites run as subsets sized by the cap.
- Nine packs increase maintenance; packs stay declarative and experimental, and the exit report recommends which to keep.
