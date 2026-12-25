# Delivery protocol

This file defines how every work package in [manifest.json](manifest.json) is built, checked, documented, and reviewed, and when the Lead parks work instead of continuing. Manifest rows use the field order in `fields`: `id`, `phase`, `lane` (`B` backend, `U` client, `Q` tests and evaluation, `D` docs and decisions), `title`, `deps`, `paths`, `out`, `docs`, `verify`, `exit`, `days`, `role`. Text fields are written in Chinese for the owner; identifiers and paths are exact.

## Definition of done

A work package is done only when all of the following hold on its branch:

- **Code.** Each capability is a complete seam: Service Definition, Service Provider, and Consumer. Contributions go through `ctx.effect()` or `ctx.on()`, and `register()` returns its disposer. Opaque ids use `Branded<B>`. Closed unions end in `assertNever`; merge-extensible unions fall through a documented default. Tunables are validated `Config` fields with the defaults in [identifiers.md](identifiers.md). Misconfiguration fails at load. No new assertion to `unknown`. Errors follow the `orsus-error-handling` skill. Every export has JSDoc that `verify-export-jsdoc` accepts.
- **Tests.** Changed files under `packages/*/*/src` reach 100% per-file coverage under `test:coverage`, run only for affected packages. Model- or user-visible behavior updates a recorded-session snapshot (`test:snapshot`; record with `test:snapshot:record`). A new Session message source or event updates both the TypeScript and Python SDK expected outputs. Tests that involve clocks, subprocesses, listeners, or teardown follow `orsus-ci-test-reliability`. Run `build:artifacts` while developing and `build:check` before reporting done.
- **Docs.** Every new package has `README.md`, `README.zh.md`, and `README.i18n.yaml` with Model Experience and Known Limitations sections, and a row in `packages/experimental/README.md`. Regenerate whatever the change affects: `gen-config-catalog`, `gen-cordis-catalog`, `gen-module-graph`, `gen-tool-catalog`, `gen-persistence-catalog`, `gen-client-catalog`, `gen-official-bundle-catalog`. Follow the [documentation map](#documentation-map). Run `doc-sync` when docs change, and `verify-translation-pairing --write <file>` after editing a bilingual pair.
- **Review.** An independent reviewer subagent that did not write the code runs `orsus-code-review`; Cordis plugins also get `cordis-styling-nitpicking`; client work also gets `orsus-client-ui-ux` and `orsus-responsive-ui`, passes `verify-client-ui-i18n`, and records a GIF with `record-browser-gif`. Blocking findings are fixed before merge.
- **Checks.** Select the outgoing checks with `orsus-pre-push-checks`. Report only commands that ran, with their results. Never run the full repository suite by reflex; never skip a failing check.
- **PR.** One `kind/*` label and every material `area/*` label. The description lists the work package id, what changed, commands run, and remaining limitations.

## Stop conditions

Park the work package (see the skill's parking rules) when any of these occurs:

1. The change needs `packages/core/agent-loop` modified or `SESSION_FORMAT_VERSION` raised.
2. The change would move, overwrite, or delete a committed Session generation, or needs downgrade or fallback reading.
3. The same check fails twice for a cause outside the work package's `paths`.
4. The work needs credentials beyond the root `.env`, an external send, spending, or a sandbox bypass.
5. The work needs a path outside the package's `paths` that another in-progress package owns.
6. The implementation would contradict an Agent Note, or needs a new design decision. Draft the Note amendment on the branch and park for the owner.
7. The change breaks an externally perceptible surface (CLI, profiles, cordis.yml or settings keys, persisted user data, SDK or wire APIs, published entry points). Draft the upgrade guide with `orsus-create-upgrade-guide` and park.

## Gates

A gate runs when every work package of its phase is done or parked. It passes when its checks pass and no parked package in the phase blocks a listed criterion.

| Gate | Criteria |
|---|---|
| G0 | Passed by the owner's instruction on 2026-11-08. P0-3 and P0-5 still run as work packages. |
| G1 (P1, U1) | A resident keeps charter, memory, and commitments across five Host restarts; a 200-fact recall audit is at least 85% correct; board and list benchmarks meet their targets at 2,000 records; `build:check`, affected-package `test:coverage`, `test:snapshot`, and `doc-sync` pass. |
| G2 (P2, U2) | Unit, snapshot, and adversarial checks for admission, autonomy, inbox, and watchdog pass. The 14-day unattended trial of three duties starts and runs in the background; its result (no unauthorized action, spending within 10% of budget, useful rate at least 60%) is checked before G3. |
| G3 (P3, U3) | The cross-circle drill with three circles and eight residents completes with single ownership and independent acceptance; ten simulated working days of stand-ups run unattended; every injected bus loop is frozen; a tripped breaker affects only its account; the G2 trial result passes. |
| G4 (P4) | One requisition goes through approval (the owner's approval is simulated by the inbox test principal), assembly, probation, and activation; one resident goes through offboarding and archiving with byte-identical Session generations; rehiring restores memory. |
| G5 (P5, U4) | High-priority signal to proposal p50 under 30 minutes in replay; proposal acceptance at least 40% on the replay set; existing property automations behave as before. |
| G6 (P6) | Adversarial cases ADV-01 to ADV-10 pass; performance and cost benchmarks run in CI; `doc-sync` and `website:build` pass. The promotion review in P6-B7 is written as a recommendation and parked for the owner. |

Real-time trials use the repository's fake clock and recorded model responses where the criteria allow; the G2 trial uses real time and runs while later work continues.

## Documentation map

Each design fact has one owning document; others link to it. When an upstream document changes, its downstream documents change in the same PR.

| Change | Documents to update in the same PR |
|---|---|
| New package | README triplet, `packages/experimental/README.md`, `gen-module-graph`, `gen-config-catalog`, `gen-cordis-catalog` |
| New model tool | Package README Model Experience, `gen-tool-catalog`, recorded snapshot |
| New Session message source or event | `docs/event-producer-consumer.md`, the subsystem doc, snapshots, TypeScript and Python SDK expected outputs, same-version safe reading per the Session reader compatibility review |
| New storage-domain type or SQLite table | Persistence type acknowledgement, `gen-persistence-catalog`; SQLite raises its monotonic `SCHEMA_VERSION` |
| Space saved view or property definition change | `packages/workspace/space` README triplet, persistence type acknowledgement; upgrade guide when externally perceptible |
| Client plugin | Package README triplet, locale dictionaries, `gen-client-catalog`, GIF |
| New launched process (watchdog) | Profile README, `verify-application-entrypoints` classification, the application launch section of `docs/architecture.md` |
| Subsystem behavior | `docs/subsystems/<name>.md` triplet: `resident`, `memory`, `duty`, `autonomy`, `agent-bus`, `workforce`, `signals`, `space-platform` |
| New authoring procedure | `docs/cookbook/`: writing a trigger source, writing a role template, adding a view kind |
| Design decision change | The owning Agent Note pair and its consistency record; a superseding Note when the decision changes |
| P6 close-out | `docs/architecture.md` (Where new behavior goes, capability seams), website pages |

## Subagent prompt

Send each builder this prompt with the fields filled from the manifest row:

```text
You own work package {id}: {title}.
Worktree: a new worktree on branch org/{phase}/{id}, based on org/integration (or on the branch of an unmerged dependency, as a stacked branch).
Write only inside: {paths}. If you need anything else, stop and tell the Lead.
Deliver: {out}
Design: the section "{id}" in .agents/skills/orsus-org-system-delivery/references/phases/{phase}.md is binding; follow its interfaces, records, rules, and tests.
Update these documents: {docs}
Verify: {verify}; run build:artifacts while working and build:check before you finish.
Done when: {exit}
Follow AGENTS.md, docs/defensive-patterns/README.md, the three Agent Notes listed in the orsus-org-system-delivery skill, references/protocol.md (definition of done and stop conditions), and references/identifiers.md.
On a stop condition, stop and report it with evidence and a recommended decision.
Return: changed files, commands run with results, and anything unfinished.
```

Send each reviewer: the work package row, the branch, and the instruction to review with the skills listed under Definition of done, report blocking and non-blocking findings with file and line, and not edit the branch.

## Roles

| Role | Responsibility | Concurrency |
|---|---|---|
| Lead | Scheduling, state, merges, gates, reports | 1 |
| Architect | Agent Note consistency, interface and storage review, design amendments | 1, on demand |
| Builder-B1 to B4 | Backend work packages | up to 4 |
| Builder-U1, U2 | Client work packages | up to 2 |
| QA | Fixtures, evaluation sets, benchmarks, adversarial cases | 1 |
| Doc | Subsystem docs, cookbook, generated catalogs, bilingual alignment | 1 |
| Reviewer | Independent review; never reviews its own output | on demand |
