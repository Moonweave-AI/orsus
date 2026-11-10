# Decisions waiting for the owner

The Lead appends one entry per parked work package: the work package, the stop condition, the evidence, the decision needed, and a recommended answer. Answer inline under an entry and invoke the skill again; the Lead applies the answer and removes the entry.

## P2 decisions

### P2-B6 Inbox state and audit atomicity

A transaction cannot span inbox_item and inbox_audit. The inherited audit-first write can survive a failed item write, leaving a false audit trail. No released inbox records or committed consumers exist.

Place item state and append-only inbox_audit in one physical inbox_item domain. Retain both logical tables and commit each action atomically, with recipient checks, concurrent decision tests and retry coverage. See the [proposal](reviews/P2-B6-resume-decision.md).

### P2-B9 Watchdog SDK transport and authority

The existing SDK owns a child process over stdio. The draft monitor instead uses a bespoke loopback bridge that bypasses the typed Gateway and accepts owner authority. Its role also widens persisted Session principal types.

Add an opt-in SDK unary Host transport using the typed Gateway. Authenticate only a separate, revocable watchdog proof on the exact permitted endpoint. Keep the verified role out of persisted Session principal types, deny owner and general endpoints on this lane, and guard cancellation with the observed turn identity. See the [proposal](reviews/P2-B9-resume-decision.md).

### U2-4 Command palette shortcut and authorized sources

The workspace already owns the session.search shortcut and the registry rejects duplicate defaults. Web reserves bare primary plus K, and the current Linux Web allowlist also rejects the draft default.

Use the existing session.search binding to open the palette when installed, preserving its user overrides and ordinary search when absent. Keep the permitted Web defaults and an explicit palette command where no default is allowed. Add scoped command and Space search contributions through their existing owners. See the [proposal](reviews/U2-4-resume-decision.md).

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
