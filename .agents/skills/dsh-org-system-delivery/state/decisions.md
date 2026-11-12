# Decisions waiting for the owner

The Lead appends one entry per parked work package: the work package, the stop condition, the evidence, the decision needed, and a recommended answer. Answer inline under an entry and invoke the skill again; the Lead applies the answer and removes the entry.

## Waiting

### U2-1: classify five Host imports before Home can merge

- Work package: U2-1. Stop condition 6. The published dependency policy forbids an automated agent from adding a Host export classification.
- Evidence: independent review refused the branch. `verify-package-dependencies` reports five unclassified Host runtime imports in `packages/experimental/client-ui-home-inbox/src/home/controller.ts`: `DECISION_KINDS`, `verifiedSpaceMember`, `SpaceStateError`, `teamTasks`, and `systemClock`. The page behavior itself matched the design. A new `as unknown` in the controller test was removed after the review.
- Decision needed: classify each export in `scripts/package-dependency-policy.ts` as safe or peer-required.
- Recommended answer: mark `DECISION_KINDS`, `teamTasks`, and `systemClock` safe. They are a constant list, a pure function, and a clock whose `now` is `new Date()` with no mutable clock state. Mark `verifiedSpaceMember` peer-required: it reads the module-level `verifiedPeers` map, so a second copy of the package would not see the login. Mark `SpaceStateError` peer-required because the controller uses `instanceof`, the same reason as `TranslationError`.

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

Answered earlier 2026-11-09: U1-1 and Registry coverage gate, option 3 (split and delete first, then a ratchet exception only for files still short; new files keep 100%).

Answered 2026-11-09: ui-space coverage scope, option 1 (widen the ratchet to every currently short file; floors only rise; new files stay at 100%).
