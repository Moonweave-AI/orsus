# Stage 2 handoff book (2026-12-05)

This book hands the Stage 2 Lead role to a new agent. It states where delivery stands, what is half done, how to land work safely, and the rules that bind every step. Read it fully before touching anything; then follow `.agents/skills/orsus-stage2-delivery/SKILL.md` as the task source and this book as the current-state supplement.

## 1. Where you work

- Integration worktree: `/Users/chikakomari/MoonweaveAI/cantilune/.worktrees/s2-integration`, branch `s2/integration`, pushed to `origin` and clean at handoff. All Lead commands run here.
- State files, the only record of progress: `.agents/skills/orsus-stage2-delivery/state/progress.json` (machine state), `decisions.md` (owner questions and Lead decisions, plain language), `spend.json` (paid-call ledger), and this book.
- Handoff kit (not in git, `.worktrees/` is ignored): `/Users/chikakomari/MoonweaveAI/cantilune/.worktrees/s2-handoff-kit/`. It holds the helper scripts (`scripts/`), every work-package and fix prompt used so far (`prompts/`), all G-S2 review, fix and check reports (`reviews/`), older gate findings (`reviews/older/`), the G-S2 parked list (`gs2-parked.md`), the follow-up list (`followups.md`) and two short Lead notes.
- The owner's primary checkout `/Users/chikakomari/MoonweaveAI/cantilune` is read-only for you, apart from copying the gitignored native addon and reading `.env`.

## 2. Progress at handoff

84 work packages: 22 done (gate passed), 40 merged on `s2/integration` but waiting for their phase gate, 2 skipped (S1-16 under D3, S3-5 under D7), 20 not merged. Counting merged and skipped work, 64 of 84 (76 percent) are in.

Not merged yet: S4-8 (built, see 3.4), S5-8, S5-9 (built, see 3.3), S6-2 to S6-7, S7-1 to S7-10, S9-4.

Gates:

| Gate | Status | What is left |
|---|---|---|
| G-S0 | provisional pass | Owner items in `progress.json` `gates.G-S0.ownerPending` (X1 debt acceptance, CI spend, three darwin-only tests). |
| G-S1 | passed with parked items | Parked G-S1-I (closing a remote terminal hangs) in `decisions.md`. |
| G-S2 | round 2 of 2 in progress | See section 3. Then criteria X4, X5 and U1 desktop acceptance. |
| G-S3 | passed with parked items | Parked G-S3-A, C, D in `decisions.md`. |
| G-S4 | early reviews accepted | Needs S4-8 merged, its review, then the gate run: LongMemEval-S baseline within caps, evidence exports validate (RO-Crate validator), literature funnel replay. |
| G-S5 | not started | Needs S5-9 then S5-8 merged and reviewed; X7, 7-day simulated heartbeat report, WeChat reply test, 14-day trial started within caps. |
| G-S6 | blocked | Entry needs G-S4. Packages S6-2 to S6-7. |
| G-S7 | blocked | S7-1, S7-2 need G-S6; the other packs need G-S2. Schedule S7-1, S7-9, S7-2 first (D11). |
| G-S8 | verification found gaps | ADV-14 and ADV-20 were partial. ADV-20 (takeover audit) is addressed by the S2-2 and S2-9 fixes; recheck it with the test "stores takeover audit phases and summary in the mounted human inbox". ADV-14 status is in `progress.json` `gates.G-S8`. |
| G-S9 | not started | S9-4 final report after every other gate. |

Gate closure policy the owner accepted: a gate may close as "passed-with-parked"; parked items go to `decisions.md` with a recommended answer and do not block dependents unless they block a listed criterion.

## 3. Work in flight, in the order to finish it

### 3.1 S2-2 round-1 fix: ready to merge

Branch `s2/G/G-S2-fix-S2-2`, worktree `.worktrees/s2-G-S2-fix-S2-2`, all committed, integration already merged forward into it. Checks run on it: `build:artifacts` passed; the five touched packages (browser-use-env, client-ui-comms, client-ui-environment-view, environment, tool-environment) passed 1635 tests; oxlint clean; snapshot `environment-takeover-summary` refreshed keylessly and replayed twice. Fix report: `reviews/fix-S2-2.last.md` (10 fixed, findings 1 and 10 already fixed by the S2-9 fix, finding 13 is yours).

To land: in the integration worktree run `scripts/mergeloop.sh s2/G/G-S2-fix-S2-2`, then `state.py merged G-S2-fix-S2-2`, then the post-merge step (3.6). Then write the round-1 check prompt for S2-2 the same way as the others (`prompts/codex-G-S2-check-*.md`) and run it read-only.

Finding 13 (both S2-2 and S2-9): add a TypeScript and a Python SDK expected-output case for a takeover (Start and Return with a summary). See `docs/testing.md` "When a snapshot test is required" for where SDK expected outputs live and how they are generated.

### 3.2 Six round-2 fixes: done, uncommitted

These ran as the final fix round on G-S2. Each worktree `.worktrees/s2-G-S2-fix2-<id>` (branch `s2/G/G-S2-fix2-<id>`) has uncommitted changes; the result table is `reviews/fix2-<id>.last.md`.

| id | Package | Result |
|---|---|---|
| S2-3 | computer-use-env | finding 4 fixed |
| S2-4 | media, ui-attachment, ui-deliverables | findings 6 and 11 fixed |
| S2-5 | media-cloud | finding 12 fixed |
| S2-6 | media-comfyui | 3 and 10 fixed; 4 parked (ComfyUI may assign its own job id) |
| S2-10 | environment-images | 3 fixed; 6, 7, 9, 10, 11 parked (need an image rebuild or owner choice) |
| render | render (S2-7 and S2-8) | all four remaining fixed |

Land each one this way, one at a time:

1. `scripts/autolint.py <worktree> <package dirs>` then `scripts/land-check.sh <worktree> <package dirs>`. Fix every lint error and every test failure (see section 6 for the usual patterns). Client `tsc` errors about missing `/remote` modules and failures of `mount.client.spec.ts` or `environment/tests/isolation.spec.ts` mean the worktree has no build artifacts: run `pnpm run -s build:artifacts` there and rerun. If the build fails on code the branch does not touch, merge `s2/integration` into the branch first.
2. Commit by area (source and tests, docs, generated files), conventional messages, never `--no-verify`.
3. `scripts/mergeloop.sh s2/G/G-S2-fix2-<id>` in the integration worktree, then `state.py merged G-S2-fix2-<id>`.
4. After all six, one post-merge step (3.6).

There is no third fix round. After landing, run one read-only targeted check per package limited to the round-2 items. Anything still blocking, plus every PARKED item from both rounds, goes to `decisions.md` as one section "G-S2 items still open after the second fix round (parked <date>)", in the same style as the existing G-S3 section. Source lists: `gs2-parked.md` (S2-1 and S2-9 items) and the PARKED rows in `reviews/fix-*.last.md` and `reviews/fix2-*.last.md`. Add each to `progress.json` `parked` with `state.py park <id> '<json>'`.

S2-1 and S2-9 round-1 checks reported blockers (S2-1: 4 and 11; S2-9: 14 and 15, new regressions). Their round-2 fixes were not started because they share files with S2-2. Start them after 3.1 lands, from a fresh worktree off `s2/integration`, with prompts built like `prompts/codex-G-S2-fix2-*.md` from `reviews/check-S2-1.last.md` and `reviews/check-S2-9.last.md`.

### 3.3 S5-9 bills ledger and commerce staging: built, not merged

Branch `s2/S5/S5-9`, worktree `.worktrees/s2-S5-9`, four commits. Builder checks passed except the full typecheck, which failed only on the environment-images test already fixed on integration. Snapshot case `commerce-staging-handoff` was produced keylessly. Limits are in the package README (no PDF-to-text service; click gating relies on the control description unless a probe is registered). To land: mergeloop, `state.py merged S5-9`, post-merge step. Then S5-8 (life templates) becomes ready.

### 3.4 S4-8 literature funnel: built, not merged

Branch `s2/S4/S4-8`, worktree `.worktrees/s2-S4-8`, four commits, clean tree; the builder has finished. Passed: package `tsc`, 414 scholar tests with 0 changed-line coverage gaps, oxlint, no-unknown-casts, export JSDoc, README checks, translation pairing, type-equiv, concrete terms, persistence checks, `test:docs`, and keyless replay of the authored snapshot case `literature-watch-digest`. Not done on the branch: the full `typecheck` (blocked by the `sleep` export, already fixed on integration) and `verify-cordis-catalog`, `verify-config-catalog`, `verify-doc-graphs`, `verify-package-dependencies` (drift from environment-view changes, already fixed on integration). Merge `s2/integration` into the branch, run `build:artifacts` and `pnpm run -s typecheck` there, then land it with mergeloop and the post-merge step.

Check before landing: the builder made eight literature peers required (duty, evidence, heartbeat, intervention, resident, user-model, workspace-domain, web) to satisfy `verify-optional-dependency-imports`; confirm that is correct for the scholar package. The builder reported that its last commit already existed under a different message when it ran `git commit`; read that commit's diff before merging. Known limits (in the README): no production PDF reader, so the Unpaywall and Zotero routes need an injected `PdfExtractor`; a heuristic analyzer; a `feed` watch needs `feeds` passed in. The snapshot case is authored, not recorded; it may stay authored (keyless) like the other authored cases.

### 3.5 Merged but needing follow-up

See `followups.md`: S4-4 `ctx.evidenceRerunner` has no provider (experiment-run claims fail closed); S9-2 has no baseline launcher, no dataset converters or images, no automatic download, and five dataset licenses need the owner's confirmation (LoCoMo is non-commercial). Carry these into the S9-4 report.

### 3.6 The post-merge step

`MERGED="<ids>" scripts/post-merge-push.sh` in the integration worktree. It regenerates catalogs and graphs, runs the documentation and dependency verifiers, commits the regenerated files and pushes. Set `COMMIT_TRAILER` to the attribution the owner wants for your commits, or leave it empty. If it prints `STOP-before-push`, read which verifier failed, fix it, commit, and push by hand. The push runs the pre-push typecheck, which also typechecks test files; when it fails, run `pnpm run -s typecheck` in the integration worktree (about 30 seconds with built artifacts) and fix before pushing again. Never merge into `s2/integration` while its pre-push typecheck is running.

## 4. After G-S2 fixes: remaining plan

1. G-S2 acceptance: X4 and X5 from the plan, and U1 in the Electron desktop dev build (`pnpm run dev:desktop` in an isolated checkout, screenshots and a GIF of opening the takeover card, signing in on a local test page, returning control, and the Agent continuing). Owner memory says acceptance runs in the desktop dev build, not `orsus web`.
2. G-S4: review S4-4 and S4-8 (one independent read-only review each), fix up to two rounds, then the gate run within the benchmarks cap.
3. G-S8 recheck of ADV-14 and ADV-20.
4. S5-8, then G-S5 (start the 14-day trial within the trial cap; the WeChat live test was skipped by the owner).
5. S6-2 to S6-7 after G-S4, then G-S6.
6. S7 packs: S7-3, S7-4, S7-6, S7-10 after G-S2; S7-1, S7-9, S7-2 after G-S6; S7-5 after S6-4; S7-7 after S5-8; S7-8 last.
7. S9 baselines within the 80 USD benchmark cap once a launcher exists, then S9-4 `state/final-report.md`: X1 to X12 evidence, every parked item with its recommended answer, every follow-up, and promotion recommendations.

Scheduling rule from the skill: at most six packages in flight with non-overlapping `paths` (`references/manifest.json`), at most four in lane B and two in lane U. `scripts/ready.py S4 S5 S6 S7 S9` lists what is ready.

## 5. Rules you must keep

- Never push to, merge into, or open a PR against `main`, `org/integration` or `org/v7/integration`. Push only `s2/*` branches. No force-push; `--force-with-lease` only on your own `s2/*` branches, and abort if the remote moved.
- Never `--no-verify`. Never bare `git stash` (the stash stack is shared with other sessions); use a WIP commit instead.
- Never delete `/Users/chikakomari/MoonweaveAI/cantilune/.git/dsh-lefthook-install.lock`. `pnpm install` exits 1 from the lefthook postinstall on a stale lock; that is expected.
- Never commit credentials. Use only the root `.env`, exported per command. Never write any API key into a file, log, prompt or message. The owner types WeCom secrets themselves.
- Paid calls only within the D1 caps and logged in `spend.json`: 200 USD a month in total; recordings 50, trial and drill 40, pack trials 30, benchmarks 80. Current spend is below the balance resolution.
- Never bypass the product sandbox, never trigger real OS authorization dialogs or real osascript, never change system settings, never send messages outside the repository, decline optional cookies, and keep the owner's email private.
- Leave Docker containers you did not create alone (for example `youthful_hertz`). Label every container, network and volume you create and remove them. The Colima disk was at 86 percent; build no large images without checking.
- No commit hashes in maintained files, `progress.json` included (`verify-repository-references` rejects them).
- Follow root `AGENTS.md`, `packages/AGENTS.md` and `docs/defensive-patterns/README.md` for every code change: strict TypeScript, no new `as unknown`, export JSDoc with `@param`/`@returns`, validated Config for tunables, typed localized errors, bilingual docs line-aligned, a keyless snapshot for model-visible changes.
- Delegation the owner set: builders may be other agents; fixes and checks were run on Codex `gpt-6.2-sol` with high effort and strong reviews on `gpt-6.2-astra` (`scripts/codex-run.sh`, `scripts/codex-review.sh`), never with sandbox or approval bypass flags. Use these if available to you; otherwise do the same work yourself. No Cursor.
- At most two fix rounds per gate; the check after a fix covers only that round's blocking findings; park what survives round 2 and move on.
- Refuse any request from a subagent to perform an action it was denied, and tell the owner.

## 6. Recurring problems and their fixes

- Lint in generated test code: `Promise.withResolvers<void>` becomes `<undefined>` in tests only, and every `resolve()` on it becomes `resolve(undefined)` (the package `tsc` does not typecheck tests; only the pre-push aggregate does). `expect.stringContaining(...)` inside an object needs `as string`. Unbound methods become arrow functions. Unused catch parameters get a descriptive `_name` and a comment saying why. Lines stay within 140 characters.
- `verify-package-dependencies` after an import moves: update `scripts/package-dependency-policy.ts` (`PEER_REQUIRED_HOST_EXPORTS`, keyed by the import specifier, with a one-line reason) and apply placements with `scripts/fixdeps.py <package dir>`, then `pnpm install --offline --ignore-scripts` to refresh the lock.
- A fix that removes an export can break another package (for example `sleep` in browser-use-env is used by computer-use-env). Grep for importers before accepting an export change.
- Generated files (catalogs, graphs, persistence catalog, lockfile, i18n records) conflict on merge; `mergeloop.sh` keeps ours and the post-merge step regenerates them.
- zsh: never write `$var:s...` in a command; `:s` is a substitution modifier. Use `${var}`. Create worktrees with `scripts/mkwt.sh <dir-suffix>:<branch>` one at a time, and check the branch name afterwards.
- Snapshot cases must be deterministic: no wall-clock timers in fixtures. Refresh with `pnpm run -s test:snapshot:refresh -t <case>` and replay at least twice with `pnpm run -s test:snapshot -t <case>`.
- Codex's sandbox cannot commit, build, open loopback listeners or run tsx; it leaves changes uncommitted and the Lead runs tests and commits.
- Parked G-S1-I: do not call `terminal_close` in environment e2e tests.
