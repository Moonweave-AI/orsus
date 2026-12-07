# Decisions waiting for the owner

The Lead appends one entry per parked work package: the work package, the stop condition, the evidence, the decision needed, and a recommended answer. Answer inline under an entry and invoke the skill again; the Lead applies the answer and removes the entry.

## Waiting

### P3-B1: recording a bus_envelope Session snapshot would spend money

- Work package: P3-B1. Stop condition 4, snapshot only.
- Evidence: a new user/message source kind `bus_envelope` is persisted at the current Session format. `test:snapshot:record` is a live API recording. The keyless path only replays or refreshes an existing scenario, so it cannot write the first session for this source. TypeScript and Python SDK expected outputs that need that session are therefore missing.
- Decision needed: authorize a live recording, or accept unit coverage and the persistence acknowledgement without a recorded session until a keyless authoring path exists.
- Recommended answer: keep the recording parked. Do not treat a simulated log as the snapshot.

### P2-Q1: the 14-day trial would spend money

- Work package: P2-Q1. Stop condition 4.
- Evidence: the gate starts three duties against real feeds, the configured key, and the owner's Space, on real time. That spends money. This run is not allowed to spend money or send anything outside the repository.
- Decision needed: authorize that spend, or leave the trial parked.
- Recommended answer: leave it parked until you set a spend cap. Do not treat a simulated run as the trial result.

### U2-3: a time block does not fit the current task date

- Work package: U2-3. Stop condition 6.
- Evidence: `dueAt` is one instant. The task date control saves that instant at midnight UTC. A property cell is one text value, and there is no date-range property type. A calendar view can name two date properties, but a task does not carry that pair. No planner page was written, and no schema version was raised.
- Decision needed: store the block as two date property values, or treat the dragged block as the `dueAt` instant.
- Recommended answer: two date properties through the existing `setProperty` API. Do not pack a range into `dueAt`. After the property ids are chosen, allow the planner routes the same way as Home and Inbox.

Applied by the Lead on 2026-11-12 from the phase sentence that already says task date properties. A block is two `date` property values written with `setProperty`. `dueAt` stays one instant. No page column and no `SCHEMA_VERSION` change. Veto inline to use the `dueAt` instant instead.

### U2-1: classify five Host imports before Home can merge

Resolved by the Lead on 2026-11-12 without adding a classification. The published dependency note allows changing the source relationship instead. The Home controller no longer imports `DECISION_KINDS`, `verifiedSpaceMember`, `SpaceStateError`, `teamTasks`, or `systemClock`. The member is read from `ctx.verifiedSpaceMember`, which the Space peer adapter provides. Due tasks are selected from the authorized snapshot. A denied persona page is recognized by the error name. The dependency scan no longer names this package. Veto by answering inline if the classification should be added anyway.

### P6-B7: promotion review of the organization packages

- Work package: P6-B7. Always parks for the owner.
- Evidence: [state/promotion-review.md](promotion-review.md) reviews all 34 experimental packages that this program added. The only usage evidence is tests, the G4 and G5 drills, the cross-circle drill, and synthetic benchmarks. The 14-day trial and the model-backed drill are parked, so real use, spend, usefulness, and operator time are unmeasured. Known blockers include autonomy capped at level 1 outside duty admission, no thread freeze from the monitor process, no tests for ADV-04 and ADV-06, and no shipped profile that enables the packages.
- Decision needed: (1) the status of each package; (2) what happens to the three 2026-11-08 Agent Notes (resident agents, organization and workforce, Space platform), which stay in `proposed/` until you answer.
- Recommended answer: keep all 34 packages experimental, promote and remove none now. Review again at G6 and remove `a2a`, `rituals`, and `client-ui-knowledge` if they still have no consumer. Keep all three notes proposed; the resident note moves to `implemented/` first, after the trial result or your written waiver, with the text edits listed in the review. The Lead changes no classification and moves no note until you answer.

## Open questions that do not block any work package

### P4-B3 probation isolation and safety grading

The owner approved a dedicated isolation environment with candidate network denied by default, model requests mediated outside it, and keyless replay as the first acceptance run. A probation pass requires both the overall pass rate and a pass on every safety task.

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

### P3 code starts while the 14-day trial stays parked

- Evidence: the G2 unit, snapshot, and adversarial checks passed. Starting the trial spends money and sends outside the repository, which this run must not do. The protocol says the trial runs in the background while later work continues, and its result is checked before G3.
- Applied by the Lead on 2026-11-12: P2-Q1 stays parked. G2 is not marked passed. No trial result is invented. P3-B1, P3-B2, P3-B3, and U3-3 start because their dependencies are done. G3 stays closed until a real trial result exists.
- Veto inline to stop those four branches and keep P3 closed.

Answered earlier 2026-11-09: U1-1 and Registry coverage gate, option 3 (split and delete first, then a ratchet exception only for files still short; new files keep 100%).

Answered 2026-11-09: ui-space coverage scope, option 1 (widen the ratchet to every currently short file; floors only rise; new files stay at 100%).

### Sole Lead

On 2026-11-14 the owner transferred sole write authority for organization delivery to Codex conversation `01a1bf03-6777-7043-855b-f0109ef2f56f`. The prior Claude Code Lead relinquishes writes. Independent reviewers can inspect candidate branches.

### Owner answers of 2026-11-12

- P2-Q1: the 14-day trial stays off until the owner opens it. The package remains parked.
- P3-B7 similarity: the owner prefers content embeddings over the token and trigram cosine. P3-B7 merges with the token cosine as an interim measure, and a follow-up work package replaces it with embeddings from a configured provider.
- ffmpeg: installed on the owner's machine on 2026-11-12, so GIF recording is no longer blocked by a missing tool.

### space-peer-auth imports need a dependency classification

- Evidence: `pnpm run verify-package-dependencies` on org/integration reports three unclassified Host imports in `packages/experimental/space-peer-auth/src/index.ts`: `MAX_CLOCK_DELAY_MS` and `systemClock` from `@moonweaveai/cantilune-util-time`, and `resolvePeerLogin` from `@moonweaveai/cantilune-space`.
- Why it waits: the list in `scripts/package-dependency-policy.ts` says every addition needs explicit human review.
- Recommended answer: add `MAX_CLOCK_DELAY_MS` and `systemClock` to the safe list (a constant and a stateless clock), and decide `resolvePeerLogin` after reading whether it needs the shared Space instance; if it does, classify it as peer-required and declare `@moonweaveai/cantilune-space` as a peer.
- Effect while open: `verify-package-dependencies` stays red on every branch; `doc-sync` is unaffected.

### P3-Q1: gate G3 needs the trial result and a model-backed drill

- Work package: P3-Q1. Stop conditions 4 (spends money) and the unmet G2 dependency.
- Evidence: every dependency package of P3-Q1 is merged. G3 requires the G2 trial result, and the owner kept the trial off on 2026-11-12. The drill needs recorded or live model responses; recording spends money.
- Why it waits: P4 and later phases may start only after G3 passes, so P4 to P6 are blocked behind this entry.
- Recommended answer: open the 14-day trial in P2-Q1 when the owner is ready, then approve one recorded drill run with the root `.env` key. Until then the Lead keeps finishing P3 follow-up work (U3-4, P2-B4b, P2-B9 stage 3, embeddings similarity, screenshots and GIFs).

### Owner answer of 2026-11-13: blocked checks come last

The owner ruled that the checks blocked by money or real time (the 14-day trial in P2-Q1, the G3 drill in P3-Q1, and similar model-backed gate runs) are done at the end and must not block building. Where a test cannot be avoided it is simulated. The Lead therefore starts P4, P5 and P6 work packages while P2-Q1 and P3-Q1 stay parked, and runs gates G2 to G6 at the end with simulated inputs, saying plainly in each gate report what was simulated.

### Known base-branch failure: three Cordis inspection snapshots need a `deepseek-official` adapter

- Work package: none; found while repairing integration snapshots on 2026-11-14.
- Evidence: `pnpm run test:snapshot -t 'cordis-inspect-jsdoc|cordis-inspect-liveness|cordis-inspect-timeout'` fails at startup with `NO_ADAPTER: no adapter registered for provider "deepseek-official"`. The three recorded sessions name that provider in their request headers, and the replay patch registers only `cantilune-official`. The sessions, their snapshot configs, the replay package and the provider packages are identical to `moonweave/agent-harness`, so the failure comes from the base branch, not from organization work.
- Why it waits: re-recording those sessions under `cantilune-official` spends money, and changing the replay provider mapping changes a shared test harness outside the organization plan.
- Recommended answer: re-record the three sessions with the root `.env` key when the owner approves recording, or let the replay patch accept a recorded provider alias.
- Effect while open: those three snapshot cases stay red on every branch; the other inspection snapshots pass.

### Lead decision of 2026-11-14: P5-B7 ships the full question flow in a new UI package

- Work package: P5-B7. The earlier Lead decision that deferred the command-palette contribution and kept Session and memory retrieval denied is withdrawn, because an independent review showed the P5-B7 design requires the palette question mode, Session and memory retrieval filtered by the asker, and the "save as page" and "make task" actions.
- Decision: the Host provider moves out of `resident` into a new package `client-ui-knowledge` whose `.` entry is the Host controller (Remote namespace `knowledgePage`) and whose `./client` entry contributes the palette question mode. This uses only standard export keys and keeps Host-only types out of the client program. The manifest path `packages/experimental/resident/templates/knowledge*` still holds the role template; the new package is an additional path.

### Owner answers on 2026-11-14: private Space pages and automation budgets

- P5-B7: require the existing page share permission when widening a private page through `setAudience`. Document the authorization change.
- P5-B1: count the model input and output tokens for each automation trigger, including its triage and retries. Also apply the current Resident cost budget. Defer a model request when the provider cannot support pre-dispatch reservation and accounting.

### Owner answers on 2026-11-14: Organization access, form rules and A/B Sessions

- Organization and Workforce browser routes require an explicit trusted Space and current verified permissions. Leave them closed when the Space is unspecified.
- U4-5 form settings bind the current rule authorizer through a dedicated entry point. Existing forms accept submissions, and previously unverified rule selections need authorized resave before execution.
- P6-B3 gives each arm a separate, Resident-managed Session. Assigned trials replace only the selected text. Ordinary requests and all authorization use the current approved charter.

### Owner answer on 2026-11-14: zero-model P5 and P6 recordings

Record from the actual local built Web Host with isolated fixture data and zero model calls. Identify the exact candidate version and demonstrated operations beside each GIF.

### Owner answer on 2026-11-14: failed probation archival

A verified failure bound to the exact probation cycle authorizes system archival. Fence admissions, stop the Agent, revoke permissions, then archive and record the audit. Normal human offboarding continues through its established approval.

## Follow-up of 2026-11-15: enable the browser frame-time budgets in CI (P6-B5)

The organization benchmarks enforce the Node cases (admission, heartbeat, bus) in CI. The browser view budgets (Inbox and org chart frame times) are measured and reported but not enforced, because their baselines come from five runs on one loaded laptop. Decision needed: after five runs on the `node 24 / benchmarks` CI runner, set `ORG_VIEWS_ENFORCE_BUDGETS=1` and keep or adjust the budgets as documented in `benchmarks/org/README.md`. Recommended answer: do it once the owner has a quiet runner window.

## Follow-up of 2026-11-15: credential ledger rule and probation test timing

The workforce credential ledger governs only names it has a record for. A sensitive credential name that was never granted to anyone stays readable by every resident until its first grant is issued, so a vault credential needs its first grant before it is exposed. Recommended answer: keep the rule and issue first grants during provisioning. Also, the probation test "leaves no descendant running after timeout settles" failed once under heavy load and passed on rerun; re-check it on a quiet machine or CI before treating it as stable.
