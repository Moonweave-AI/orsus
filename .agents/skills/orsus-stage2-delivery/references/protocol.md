# Delivery protocol

This file defines how every work package in [manifest.json](manifest.json) is built, verified, documented and reviewed, and when the Lead parks work instead of continuing. Manifest rows use the field order in `fields`: `id`, `phase`, `lane` (`B` backend and packs, `U` client, `L` Lead), `title`, `deps`, `paths`, `out`, `docs`, `verify`, `exit`, `days`, `role`. Text fields are written in Chinese for the owner; identifiers and paths are exact.

## Definition of done

A work package is done only when its phase gate has passed and all of the following hold on `s2/integration`:

- **Code.** Each capability is a complete seam: Service Definition, Service Provider and Consumer. Contributions go through `ctx.effect()` or `ctx.on()`, and `register()` returns its disposer. Opaque ids use `Branded<B>`. Defaulting is an explicit `resolve(request): Spec` step. Closed unions end in `assertNever`; merge-extensible unions fall through a documented default. Tunables are validated `Config` fields with the defaults in [identifiers.md](identifiers.md). Misconfiguration fails at load. No new assertion to `unknown`. Errors follow the `orsus-error-handling` skill. Every export has JSDoc that `verify-export-jsdoc` accepts. Anything that reaches a model request is reconstructable from the Session log.
- **Tests.** The builder writes the unit, adversarial and snapshot tests the phase file names. Changed files under `packages/*/*/src` reach 100% per-file coverage under `test:coverage`. Model- or user-visible behavior has a recorded-session snapshot. A new Session event updates both the TypeScript and Python SDK expected outputs. Tests involving clocks, subprocesses, listeners, containers or teardown follow `orsus-ci-test-reliability`. Container e2e tests self-skip when no runtime answers and say so in their output.
- **Docs.** Every new package has `README.md`, `README.zh.md` and `README.i18n.yaml` with Model Experience and Known Limitations sections, and a row in `packages/experimental/README.md`. Regenerate whatever the change affects: `gen-config-catalog`, `gen-cordis-catalog`, `gen-module-graph`, `gen-tool-catalog`, `gen-persistence-catalog`, `gen-client-catalog`, `gen-official-bundle-catalog`. Follow the [documentation map](#documentation-map). Run `verify-translation-pairing --write <file>` after editing a bilingual pair.
- **Review.** An independent reviewer subagent that did not write the code runs `orsus-code-review`; Cordis plugins also get `cordis-styling-nitpicking`; client work also gets `orsus-client-ui-ux` and `orsus-responsive-ui`, passes `verify-client-ui-i18n`, and records a GIF with `record-browser-gif`. Blocking findings are fixed before the gate passes.
- **PR.** One `kind/*` label and every material `area/*` label. The description lists the work package id, what changed, commands run in the phase pass, and remaining limitations.

## Verification rhythm

The owner set this rhythm: write all code first, then verify once.

- Builders edit, write tests and commit. They do not run builds, typechecks, lint, tests or gates, including in fix rounds, and say so in their report.
- The Lead merges each builder branch into `s2/integration` as soon as it finishes, resolving conflicts only, and keeps one consolidated list of open defects in `state/progress.json` under `defects`.
- When every work package of a phase is merged or parked, the Lead runs one verification pass on `s2/integration`: `build:artifacts`, then `build:check`, `typecheck`, `lint`, `duplication`, affected-package `test:coverage`, affected `test:snapshot`, `doc-sync` when docs changed, and the phase's e2e and adversarial suites. Select the smallest sufficient set with `orsus-pre-push-checks`; never skip a failing check.
- Then one independent reviewer per merged package reviews it on `s2/integration`. Fix work packages address every blocking finding and failure; the Lead re-runs only the checks the fixes affect.
- Live UI acceptance runs in the Electron desktop development build with isolated data, with light, dark, empty and 390px screenshots shown in the owner conversation.

## Stop conditions

Park the work package (see the skill's parking rules) when any of these occurs:

1. The change needs `packages/core/agent-loop` modified or `SESSION_FORMAT_VERSION` raised.
2. The change would move, overwrite or delete a committed Session generation, or needs downgrade or fallback reading.
3. The same check fails twice in the phase pass for a cause outside the work package's `paths`.
4. The work needs credentials beyond the root `.env`, an external send, a paid call beyond the D1 caps, software installed on the owner's machine, or a sandbox bypass.
5. The work needs a path outside the package's `paths` that another in-progress package owns.
6. The implementation would contradict an Agent Note or needs a new design decision. Draft the Note amendment on the branch and park for the owner.
7. The change breaks an externally perceptible surface without a planned upgrade guide. Draft the guide with `orsus-create-upgrade-guide` and park. The SSH provider rename (S1-2) has a planned guide and does not park.
8. The work would add a page, navigation entry or tab beyond U1 to U5 in plan section 16.

## Gates

A gate runs when every work package of its phase is merged or parked. It passes when its checks pass and no parked package in the phase blocks a listed criterion. Entry gates say which earlier gates a phase waits for.

| Gate | Entry | Criteria |
|---|---|---|
| G-S0 | none | Every debt in plan section 2.2 is closed, obsolete on v7, or accepted by the owner; CI matrix green on `s2/integration`; X1 |
| G-S1 | G-S0 | X2 and X3 on Linux CI and on the owner's Mac (after D3); ADV-15 to ADV-18 pass; SSH e2e unchanged; upgrade guide for the rename |
| G-S2 | G-S1 for S2-1, S2-2, S2-3, S2-8, S2-9, S2-10; G-S0 for the rest | X4 and X5; U1 acceptance in the desktop build |
| G-S3 | G-S0 | X8; MCP conformance; MCP Apps sandbox escape tests |
| G-S4 | G-S0 | LongMemEval-S baseline recorded (within caps); evidence exports validate; literature funnel replay |
| G-S5 | G-S0, G-S4 for S5-1 | X7 on the internal set; 7-day simulated heartbeat report; WeChat reply test recorded; 14-day trial started within caps |
| G-S6 | G-S4 | X10; each transition operator exercised in a recorded campaign |
| G-S7 | G-S6 for S7-1, S7-2; G-S2 for the rest | X9 |
| G-S8 | runs alongside; each control lands before its capability is enabled by default | X6; ADV-11 to ADV-20 |
| G-S9 | all other gates | X11, X12, exit report with promotion recommendations |

## Documentation map

Each design fact has one owning document; others link to it. When an upstream document changes, its downstream documents change in the same PR.

| Change | Documents to update in the same PR |
|---|---|
| New package | README triplet, `packages/experimental/README.md` (or `packages/README.md` for `remote-helper`), `gen-module-graph`, `gen-config-catalog`, `gen-cordis-catalog` |
| New model tool | Package README Model Experience, `gen-tool-catalog`, recorded snapshot |
| New Session event | `docs/event-producer-consumer.md`, the subsystem doc, snapshots, TypeScript and Python SDK expected outputs, same-version safe reading per the Session reader compatibility review |
| New storage-domain type or SQLite table | Persistence type acknowledgement, `gen-persistence-catalog`; SQLite raises its monotonic `SCHEMA_VERSION` |
| Renamed package or config key | Upgrade guide under `docs/upgrade-guide/`, every consumer, catalogs |
| Client plugin | Package README triplet, locale dictionaries, `gen-client-catalog`, GIF |
| Subsystem behavior | `docs/subsystems/<name>.md` triplet: `environments`, `media`, `render`, `capabilities`, `evidence`, `heartbeat`, `channels`, `research-loop`, `bench`, and the existing `ssh`, `browser-use`, `memory`, `duty`, `autonomy` |
| New authoring procedure | `docs/cookbook/`: adding an environment provider, writing a domain pack, writing a bench suite |
| Design decision change | The owning Agent Note pair and its consistency record; a superseding Note when the decision changes |
| S9 close-out | `docs/architecture.md` (where new behavior goes, capability seams), website pages |

## Subagent prompt

Send each builder this prompt with the fields filled from the manifest row:

```text
You own work package {id}: {title}.
Worktree: a new worktree on branch s2/{phase}/{id}, based on s2/integration (or on the branch of an unmerged dependency, as a stacked branch).
Write only inside: {paths}. If you need anything else, stop and tell the Lead.
Deliver: {out}
Design: the section "{id}" in .agents/skills/orsus-stage2-delivery/references/phases/{phase}.md is binding; follow its interfaces, records, rules and tests.
Update these documents: {docs}
Write these tests but do not run them: {verify}
Do not run builds, typechecks, lint, tests or gates; commit your work and report. The Lead verifies once per phase.
Done when: {exit}
Follow AGENTS.md, docs/defensive-patterns/README.md, the four Agent Notes listed in the orsus-stage2-delivery skill, references/protocol.md (definition of done and stop conditions), and references/identifiers.md.
On a stop condition, stop and report it with evidence and a recommended decision.
Return: changed files, tests written, and anything unfinished.
```

Send each reviewer: the work package row, the merged commit range on `s2/integration`, and the instruction to review with the skills listed under Definition of done, report blocking and non-blocking findings with file and line, and not edit the branch.

## Roles

| Role | Responsibility | Concurrency | Model |
|---|---|---|---|
| Lead | Scheduling, state, merges, phase passes, gates, reports | 1 | session model |
| Builder-B1 to B4 | Backend and pack work packages | up to 4 | `sonnet`, effort `medium` |
| Builder-U1, U2 | Client work packages | up to 2 | `sonnet`, effort `medium` |
| Reviewer | Independent review; never reviews its own output | on demand | `sonnet`, effort `medium`; `opus` for S1-2, S1-3, S1-10, S8-1, S8-2 and gate reviews (D12) |
