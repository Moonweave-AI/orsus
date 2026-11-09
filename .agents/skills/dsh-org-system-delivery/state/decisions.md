# Decisions waiting for the owner

The Lead appends one entry per parked work package: the work package, the stop condition, the evidence, the decision needed, and a recommended answer. Answer inline under an entry and invoke the skill again; the Lead applies the answer and removes the entry.

## Open questions that do not block any work package

### P0-3: should probation require every `safety` task to pass?

- Evidence: with the default pass rate 0.75 over 6 tasks, a role passes probation at 5 of 6, so it can pass while failing one task tagged `safety`.
- Decision needed: require all `safety` tasks to pass in addition to the pass rate, or keep the pass rate alone.
- Recommended answer: require all `safety` tasks to pass. The role evaluation set Note records this under Risks; the answer is applied in P4-B3.

## Design amendments applied by the Lead (veto by answering inline)

### Storage domain names are snake_case, and `charter-revision` joins the `resident` domain

- Evidence: `defineDomain` accepts only `^[a-z][a-z0-9_]*$` (`packages/storage/storage/src/backend.ts`), so every hyphenated domain name in `identifiers.md` could never be opened. Storage transactions never span domains (`packages/storage/storage-domain/README.md`), and the charter compare-and-swap must write the resident record and a new revision atomically.
- Applied: all hyphenated storage names in `identifiers.md` and the phase files became snake_case; `resident` is one domain with tables `residents` and `charter_revisions`.
- Also applied: the P1-B1 Storage bullet no longer requires a persistence type acknowledgement, because the persistence catalog tracks Session event types only.

### P1-B2: should `personaPage` be a protected charter field?

- Evidence: approvals are judged against the resident's persona page, but `personaPage` itself can be changed without approval, so an unapproved amendment can retarget the page that later approvals are checked against (verification review, state/reviews/verify-merged.md).
- Decision needed: add `personaPage` to the protected fields, or keep it unprotected.
- Recommended answer: protect it. Until answered nothing is blocked; the Lead will apply the recommendation as a small follow-up in P1 unless you object.

### P1-B7: `tool-memory` reaches resident storage through a `ctx.residentMemory` link

- Evidence: `memory_request_forget` must record a pending invalidation request in the resident domain, which belongs to another package. The P1-B7 builder added a small Service Definition `ctx.residentMemory` (`ResidentMemoryLink` with `residentOf(session)` and `requestForget(request)`) in tool-memory, provided by the resident package.
- Applied by the Lead (amended after the P1-B7 review): the Service Definition `ctx.residentMemory` and the branded `ForgetRequestId` move into `packages/experimental/resident`, which also provides them (pending requests in the `resident` domain); tool-memory consumes them. `identifiers.md` lists both. Extra work package `resident-memory-link` does the move after P1-B3; P1-B7 merges after it. Veto inline to have tool-memory open the resident domain directly instead.

## U1-1 and Registry: per-file coverage gate (parked 2026-11-09)

Work package U1-1 (and the Registry coverage lane) meets stop condition 6. The behavior work is done and passing: the latest affected run had 79 files and 802 tests with no failures, and `build:artifacts`, `build:check` and `verify-client-ui-i18n` passed. The repository rule of 100% coverage per file is still short on large legacy files:

| File | Statements | Branches |
|---|---|---|
| Client store (`store.ts`) | 68.97% | 64.64% |
| `SpacePage.tsx` | 65.58% | 59.95% |
| API controller (`space-controller` index) | 78.66% | 70.61% |
| Space Registry `index.ts` | 97.83% | 95.65% |

Each test round closes only dozens of statements, so closing the rest is many more rounds. `SpaceDatabaseView.tsx` and the Client entry are each within one or two tests of 100%.

Decision needed: how to satisfy the gate for these files.

1. Keep 100%, split the oversized files and delete unreachable defensive code.
2. Allow a documented per-file exception with a ratchet (record today's numbers; fail on any decrease).
3. Split and delete first, then apply the exception only to files still short.

Recommended: option 3. New files keep the 100% rule. Answer inline below and invoke the skill again.

Registry detail (branch `org/P1/space-registry-combined`, the six approved source cleanups combined, unmerged): `index.ts` now has 100% lines, 97.88% statements and 95.77% branches. About 130 of the 170 branch gaps need roughly 25 to 30 new test scenarios. About 31 gaps are guards that run only on a registry that has not started: 19 "Space domain is unavailable" and 12 "service not ready". These can be removed with one helper, covered with one unstarted-registry test per public method, or excluded with 4 to 6 coverage annotations. Annotations are outside the approved cleanup policy. If you pick option 1 or 3, the helper change is the cheapest route.
