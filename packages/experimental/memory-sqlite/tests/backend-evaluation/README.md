# Local memory backend evaluation

English | [中文](README.zh.md)

This owner-local diagnostic measures the built SQLite memory service on a disposable synthetic database. It does not open application memory, call a model, or measure browser rendering. [Real-model evaluation](../real-model-evaluation/README.md) owns provider extraction and reconciliation quality.

## Measurement card

| Field | Decision |
|---|---|
| Entry | Plain Node imports the built `memory-sqlite`, `memory`, and Cordis packages; the test launcher only allocates isolated child processes |
| Dataset | 1k, 10k, or 100k facts inserted through `remember`; 15 labelled facts plus varied English background statements, 64-node graph groups, pinned records, and approximately 90% readable / 10% excluded scope records |
| Quality labels | [fixtures.ts](fixtures.ts) freezes 18 queries: 4 lexical, 4 paraphrase, 4 short CJK/acronym, 2 aliases, 2 multi-hop, and 2 no-answer; the 16 answerable cases define complete relevant-fact sets |
| Configuration | WAL on local disk, fixed semantic clock, maintenance/listeners/backfill disabled, default local lexical embedding versus an embedding-disabled ablation; graph retrieval remains enabled in both modes |
| LLM path | LLM-first extraction is configured but no route is mounted; only the episode-only unavailable-provider path is checked. Direct writes do not measure real-model extraction or reconciliation decisions |
| Timing | In-process wall and process CPU time for public service calls; open, writes, first recall, 30 warm recalls/compiles/pages, exhaustive pagination, reconciliation, and reopen are separate phases |
| Resources | Forced-GC memory at lifecycle checkpoints, process peak RSS, database/WAL bytes; retained measurements include the diagnostic's UUID sets, traces, and timing arrays as well as provider memory |
| Correctness | Temporal/recorded-time visibility, conflicts, trust, edit/history, pause/resume, selective forgetting, scope isolation, client ACL, pagination, and persistence after reopen |
| Repetition | Default one independent process; use three for 1k/10k. The child timeout is ten minutes. Parent cleanup removes the database even after timeout |
| Verdict | Diagnostic raw results, not a calibrated CI timing threshold. Any failed correctness check sets exit code 1 while preserving the report |

## Run

Run from the repository root after `pnpm run build:artifacts`. Do not run other builds, browser tests, or performance workers concurrently when comparing timings. Keep the library hashes, revision, Node/CPU metadata, and raw samples with the report.

```sh
pnpm exec esbuild packages/experimental/memory-sqlite/tests/backend-evaluation.perf.ts --bundle --platform=node --format=esm '--external:@moonweaveai/*' --packages=external --outfile=packages/experimental/memory-sqlite/.artifacts/backend-evaluation.mjs --log-level=error
node --expose-gc packages/experimental/memory-sqlite/.artifacts/backend-evaluation.mjs --sizes 1000,10000 --modes local,fts --repetitions 3 --out .artifacts/memory-backend-evaluation --revision "$(git rev-parse HEAD)"
node --expose-gc packages/experimental/memory-sqlite/.artifacts/backend-evaluation.mjs --sizes 100000 --modes local --repetitions 1 --out .artifacts/memory-backend-evaluation-100k --revision "$(git rev-parse HEAD)"
```

The explicit workspace external rule prevents esbuild from substituting source through TypeScript path aliases. Child reports contain all timing samples and nearest-rank p50/p95; `runs.json` records start/end timestamps, status, elapsed time, and report path. A timeout can leave only a log; a completed retrieval phase also writes a progress report before optional maintenance. For bounded maintenance, run `--sizes 250,500,1000 --modes local --repetitions 1 --maintenance --timeout-ms 19000` in a separate output directory: three child deadlines cap the timed work below one minute. Add `--history-limits` to inspect a 40-version chain.

## Interpretation

Report process-level median and range alongside the sample count. Open/reopen and single mutations have one observation per child; their p95 is not a reliable tail estimate. Cold open means a new provider/process, not an evicted operating-system file cache. Warm mixed-text queries rotate a narrow labelled query, a common background term, and a CJK term; graph queries rotate a labelled path and a bulk graph seed.

Recall@5/10 is the fraction of each case's relevant set retrieved; MRR@10 uses the first relevant result. Two graph cases share one three-hop chain, so they do not establish broad graph reasoning ability. No-answer results describe abstention behavior separately: the ranking API can intentionally return top-k weak matches. Small hand-labelled synthetic categories cannot establish real-world accuracy or model quality.

The local vector path scans every visible vector and sorts scores before limiting candidates. Graph retrieval reads the visible edge set and, with entity seeds, fact/entity links. `candidateLimit` bounds returned candidates rather than this scan work. Alias discovery compares entity-name pairs during consolidation. `getFactHistory` returns at most 32 visited versions and 50 lifecycle events without a continuation marker; a successful history check does not establish complete long-chain export.
