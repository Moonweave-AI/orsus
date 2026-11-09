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

### P1-B3

- Stop condition 6. The resident Agent Note requires a cold resume after idle close. P1-B3 specifies finding an open row or creating a Session. The inherited idle-close test expects a new Session.
- Decision needed. Confirm whether idle close preserves the thread’s Session.
- Recommended answer. Reopen the same Session for the same resident and topic. Keep the binding in resident_thread and mount the charter preset through existing Agent setup.
- Blocked work. P1-B4, P1-B8, resident-memory-link, P1-B7, P1-B10, P1-Q1.

### U1-5

- Stop condition 6. The client-only scope lacks a Host RPC and a thread-list service, and the inbox is introduced in P2. Memory invalidation requires trusted actor and resident/fact scoping.
- Decision needed. Approve a Host controller and its authorization, ownership, and dependencies.
- Recommended answer. Use a Host-resolved human principal, current persona-page ACL, and resident-bound fact checks. Add P1-B3 and P1-B9 dependencies. Store drafts in P1 and route to the inbox in P2.
- Blocked work. P1-Q1.

### P1-B9

- Stop condition 6. Drafts need independent identity and a trusted Session-to-resident binding. The existing applied-revision key would collide with another draft or an amendment.
- Decision needed. Approve the draft record and authority rules.
- Recommended answer. Use a distinct draft key and base revision, preserve applied history, and validate the current base and approvals before applying. Use the Host-owned Session binding for the proposer.
- Blocked work. U1-5, P1-B10, P1-Q1 and packages that depend on them.
- [Proposed amendment](reviews/P1-B9-proposed.md).

### U1-1

- Stop condition 4. The required GIF defaults to real model execution. Spending is outside the delivery authorization, no no-cost route is confirmed, and this host lacks ffmpeg and ffprobe.
- Decision needed. Choose a recording route and make the media tools available.
- Recommended answer. Explicitly authorize a fixture-only recording of the Space renderer interaction or supply a no-cost real model route. Rerun the coverage and build checks before merge.
- Blocked work. U1-2, U1-3, U1-4, U1-6, and P1-Q1.
