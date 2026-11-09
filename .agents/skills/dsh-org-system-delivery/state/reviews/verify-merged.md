# Verification review of packages merged without a Lead check (2026-11-08)

Reviewed on org/integration at e4991c9b by an independent reviewer; read-only.

| Package | Verdict | Blocking finding | Fix owner |
|---|---|---|---|
| clock-port-1 | design met; 1 blocking | `pnpm-lock.yaml` not regenerated for the new `@moonweaveai/dsh-util-time` dependency of agent-loop-testkit; `pnpm install --frozen-lockfile` fails | branch `org/P1/verify-P1-B6` |
| P1-B2 | design met; 1 blocking | stale `ApprovalRef` JSDoc at `packages/experimental/resident/src/types.ts:84` | P1-B3 builder, separate commit |
| P1-B6 | design met; 1 blocking | second clock port (`MemoryClock`, local `systemClock`) instead of `@moonweaveai/dsh-util-time`; stale README | branch `org/P1/verify-P1-B6` (also adds the shared-entity check for `supersedes`) |

Checks run by the reviewer: vitest with coverage for util/time (48 tests, 100%), agent-loop-testkit (81 tests; threshold misses on untouched `src/index.ts` and `src/working-directory-fixture.ts`), resident (94 tests, 100%), memory-sqlite (96 tests, 100%); `verify-no-unknown-casts`, `verify-export-jsdoc`, `build:artifacts`, `build:check` all passed; `pnpm install --frozen-lockfile` failed (clock-port-1 finding).

Non-blocking, recorded for later work packages:
- agent-loop-testkit coverage threshold misses on `src/index.ts` line 102 and `src/working-directory-fixture.ts` (pre-existing; G1 gate checks it).
- P1-B2: duty-autonomy ceiling is the maximum over action classes; `ApprovalRef.at` not checked for staleness; agent-principal detection depends on a Space resolver that does not exist yet (P1-B10 or U1-5 must supply it).
- P1-B6: as-of reads are valid-time only; embedding cannot be enabled from cordis.yml without a constructor-supplied embedder; WAL pragma runs before the future-version refusal.
