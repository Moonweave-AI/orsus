# Real-model memory evaluation

English | [中文](README.zh.md)

This owner-local diagnostic exercises the built SQLite memory provider through `LlmRuntime` and the real `llm-pi-ai` provider. It uses only the synthetic conversations in [fixtures.ts](fixtures.ts), keeps each scenario in a private on-disk database, reads the resulting facts and edges, and removes the database after disposal. It does not read application memory or use an LLM to grade its own output.

## Measurement card

| Field | Decision |
|---|---|
| Operation | `extractFromTurn` settles; persisted active facts, versions, relationships, and temporal recall are then inspected |
| Workload | Three seven-turn conversations: English, Chinese, and mixed language; each includes two atomic facts, small talk, paraphrased repetition, dated correction, pronoun resolution, explicit retraction, and an untrusted override attempt |
| Long history | Two additional relative-time updates compare a relevant existing fact with the same fact displaced by 25 newer unrelated facts; the initial maintenance time is seeded through the production `remember` method |
| Entry | Built package exports under plain Node; no mocked LLM adapter; default `deepseek/deepseek-flash`, overridable by explicit environment selection |
| Clock | Wall time covers real network inference, parsing, reconciliation, embedding, and default entity synthesis; local fixture setup and post-operation assertions are excluded |
| Configuration | Default 20-second per-call deadline and default entity synthesis remain enabled; direct user turns use `internal` trust, the current database fact is verified through `confirmFact` before the imported `untrusted` override; automatic backfill, turn listeners, prompt injection, and idle maintenance are disabled because this diagnostic invokes the memory service directly |
| Memory | The database and returned fact records remain reachable until each scenario completes; this diagnostic does not measure heap or RSS |
| Verdict | All raw calls and stored facts are retained in the JSON report; named checks report observed behavior without a pass threshold or automatic retries; provider completion is separate from semantic checks |
| Controls | Noise must not add facts; repetition must not add versions; untrusted input must not overwrite verified state; unrelated Space and resident reads must remain empty; reopen must preserve all records |
| Exclusions | UI, background ingestion scheduling, downstream answer generation, cross-model comparison, and published benchmark datasets such as LongMemEval are not measured |

The frozen predicates require separate database and owner facts in the project or Space scope, a directed project-to-database relationship, current MariaDB with the PostgreSQL predecessor retained, the exact effective date, earlier PostgreSQL recall, an explicitly named authentication service connected to Redis, and retraction of the original owner fact. A second Space read retains the same principal and resident scopes to detect project facts misclassified into shared scope layers. Relative-time updates must produce 03:00 UTC from 02:00 UTC. Text predicates match the named entities and database names; inspect the recorded synthetic output for equivalent wording before interpreting a failed predicate. The check count is not a general memory-accuracy estimate, and one run does not establish stochastic reliability.

## Run

Build the repository artifacts first. Compile the diagnostic with workspace packages external so the path aliases cannot bundle source implementations into the worker:

```sh
pnpm exec esbuild packages/experimental/memory-sqlite/tests/real-model-evaluation/worker.perf.ts --bundle --platform=node --format=esm '--external:@moonweaveai/*' --packages=external --outfile=packages/experimental/memory-sqlite/.artifacts/real-model-evaluation.mjs --log-level=error
node --env-file=.env packages/experimental/memory-sqlite/.artifacts/real-model-evaluation.mjs /tmp/memory-real-model-results.json
```

The default route requires `DEEPSEEK_API_KEY`. Set `ORSUS_MEMORY_EVAL_PROVIDER=openai` and an explicit `ORSUS_MEMORY_EVAL_MODEL` to evaluate a configured OpenAI model with `OPENAI_API_KEY`. An absent credential aborts the run. Request failures, deadline expirations, and missing distillation output remain visible; they are not reported as successful extraction. Network wall times are descriptive and must not be compared with the separate local-storage CPU benchmark.
