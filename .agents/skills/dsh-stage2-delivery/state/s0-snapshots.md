# S0 snapshot triage

Run on 2026-12-03 by the Lead on `s2/integration` after `build:artifacts`, keyless (no root `.env` in the worktree, no live calls): `vitest run --config vitest.snapshot.config.ts`. Result: 4 files, 236 tests, 204 failed, 30 passed, 2 skipped.

## Base comparison

`main` shares no tree with `s2/integration`: it holds a different project layout (`src/`, `eval/`, `formal/`) and has no `snapshots/` directory, so a merge-base run cannot exist. The comparison base is the history of the fixtures themselves: they were committed by "chore: publish the local DeepSeek Harness tree on this branch" and recorded against provider `deepseek-official`.

## Classification

| Cause | Count | Class | Evidence |
|---|---|---|---|
| `NO_ADAPTER: no adapter registered for provider "deepseek-official"` | 143 headless, 27 SDK | Introduced by the Cantilune rename before Stage 1; not environment-only | Recorded sessions and `cordis.snapshot.yml` name `deepseek-official`; the replay adapter in `packages/test-support/llm-replay/src/index.ts` registers the providers its config lists, and no shipped code registers `deepseek-official` |
| `NO_ADAPTER ... "deepseek-account"` | 1 SDK (`account-provider-signout`) | Same rename | Code uses `cantilune-account` |
| ACP `session.v4.jsonl mismatch` | 7 | Same rename | Expected outputs name `deepseek-official` / `deepseek-v4-flash`; the run produces `cantilune-official` / `cantilune-v4-flash` |
| `mode "ptc" requires a PTC runtime` | 2 (`ptc-python-read-only`, `ptc-python-turn`) | Environment-only | System CPython 3.9.6; `ptc-runtime-python` needs 3.10 or newer; S0-1 resolves CPython 3.12 through `uv` |

## Why the Lead did not repair the fixtures

- Renaming the ids inside the fixtures rewrites committed Session generations (`session.v2.jsonl`, `session.v3.jsonl`, `session.v4.jsonl` and their numbered variants, 546 files), which is stop condition 2.
- Registering `deepseek-official` as a recorded replay provider in each `cordis.snapshot.yml` was done once on 2026-11-29 and reverted the same day by the owner ("Revert test(snapshots): register the recorded deepseek-official replay provider ..."), so applying it again needs the owner.
- Re-recording under `cantilune-official` is a paid call and waits for the D1 caps.

The repair is parked as `S0-1-snapshots` in `state/decisions.md`. Until it is answered, every phase pass compares snapshot results against this baseline of 204 known failures and reports any new failure separately.
