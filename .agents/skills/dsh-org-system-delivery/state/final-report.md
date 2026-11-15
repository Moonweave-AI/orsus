# Final report: organization system delivery

## Outcome

78 of 80 work packages are merged into `org/integration`. P2-Q1 (14-day trial, gate G2) and P3-Q1 (gate G3) stay parked for the owner.
Phases P0, P1, P4, P5 and P6 are complete. P2 and P3 code packages are merged; their gates are not passed.
Extra work packages (`clock-port-1`, `P2-B4b`, `P6-B4b` and others) are listed in `state/progress.json`.

## Gate G6 criteria

| Criterion | Result |
| --- | --- |
| ADV-01 to ADV-10 pass | Passed. Case-to-test table in `state/reports/ADV.md`; 15 spec files, 47 tests, ADV-05 passes under the e2e config. |
| Performance and cost benchmarks run in CI | Benchmarks exist (P6-B5); they were not run in CI by this delivery. Browser frame-time budgets are not enforced yet (decision recorded). |
| `doc-sync` and `website:build` | `doc-sync` passed on the integration tip (43 of 43 gates, including the documentation build). |
| Promotion review written and parked | Written in `state/promotion-review.md`; recommendation: keep all 34 packages experimental. |

## Checks that ran on the integration tip

- `pnpm run typecheck`: passed.
- `pnpm run doc-sync`: passed.
- Earlier on the tip: frozen install, `build:artifacts`, `build:check` passed (before the final ADV and docs-only merges).
- `pnpm run test:snapshot`: 174 of 234 failed. The log shows failures from `ptc-runtime-python` needing CPython 3.10 or newer (this machine has 3.9.6), plus session-file mismatches. I did not compare against the base branch, so I cannot say which failures predate this work.

## Not run

Repo-wide `lint`, `hygiene`, `duplication`, the full coverage ratchet, real-API e2e and snapshot recording (no spending). Browser walkthroughs and GIFs were not recorded (no `CANTILUNE_API_KEY`).

## Simulated

G4 and G5 ran on scripted inputs, in-memory fakes and a fake clock (reports in `state/reports/`). G3 and G2 have no result.

## Parked decisions for the owner

1. P2-Q1: authorize spend for the 14-day three-duty trial. Recommendation: set a spend cap first.
2. P3-Q1: approve one recorded drill run after the trial.
3. Promotion review: accept keeping all packages experimental; removal candidates a2a, rituals, client-ui-knowledge; three Agent Notes stay `proposed`.
4. Enable browser frame-time budgets (`ORG_VIEWS_ENFORCE_BUDGETS=1`) after 5 CI runs.
5. Credential rule: names never granted stay readable by every resident until first grant.
6. Memory gaps from ADV: recalled untrusted facts do not taint a later verified turn; `memory_remember` can launder page content; no watchdog incident for acting with an archived identity.
7. Wiring gaps: no profile loads the skill loader plugin; no real isolated probation spawner; MCP read-lease bypass of the resident allow list; admission does not label duty-trigger messages untrusted.
8. Others: `verify-package-dependencies` red on space-peer-auth and others; deepseek-official snapshot failures; a2a trust marker; service key names `ctx.a2aPeers` and `ctx.replans`; single-Space objective exposure; helper duplication across four client packages; U5-1 focus notes (Safari IME keyCode 229, dirty-first-Escape withdraw, ResidentsTab opener focus); probation timing test flaked once under load.

## Recommended next steps

Run the full CI matrix on `org/integration`, triage the snapshot failures against the base, then decide items 1 to 3.
