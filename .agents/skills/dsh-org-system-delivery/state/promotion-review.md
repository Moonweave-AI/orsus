# Promotion review of the organization packages

This file records the P6-B7 review of every experimental package the organization program introduced. It is a maintained file: update it when a package changes status or new evidence arrives. It proposes outcomes only. No package classification, Agent Note, or package group has been changed, and the owner decides. [Package status rules](../../../../packages/experimental/README.md#status) · [Promotion rules](../../../../packages/experimental/AGENTS.md) · [Product package policy](../../../../scripts/product-package-policy.ts) · [Agent Note lifecycle](../../../notes/README.md) · [Earlier summary](reviews/P6-B7-recommendation.md)

## Recommendation

Keep all 34 packages experimental. Promote none and remove none now.

- The only usage evidence is tests, keyless drills, and synthetic benchmarks. The 14-day trial (P2-Q1) and the model-backed drill (P3-Q1) are parked by the owner, so there is no measurement of real use, real spend, real usefulness, or operator time. Every such claim below is marked unmeasured.
- Promotion needs a named product role, a shipped composition, a named stable owner, and test evidence ([promotion rules](../../../../packages/experimental/AGENTS.md)). No shipped profile enables these packages today ([org-profile README](../../../../packages/experimental/org-profile/README.md)); only test overlays mount them.
- Four gaps in the core path would also block promotion. Ordinary Host composition has no live turn authority producer, so autonomy stays capped at level 1 outside duty admission ([autonomy README](../../../../packages/experimental/autonomy/README.md)). The monitor process does not freeze bus threads; only the Host-side detector does, and the Host plugin does not install it ([watchdog README](../../../../packages/experimental/watchdog/README.md)). Adversarial cases ADV-04 and ADV-06 have no test files in the tree. The recorded Session snapshot for the `bus_envelope` source (P3-B1) is parked because recording spends money.
- If the owner wants a first promotion, the closest set is the data and enforcement spine: `resident`, `memory`, `memory-sqlite`, `duty`, `autonomy`, `human-inbox`, `budget`, `agent-bus`. Promote it only after the trial result exists, one named owner accepts the maintenance cost, and a profile ships it.
- Review again at G6. Packages that still have no consumer and no trial evidence at that point become removal candidates. The first candidates are `a2a`, `rituals`, and `client-ui-knowledge` (reasons in their entries).

## What the evidence is

| Evidence | What it shows | What it does not show |
|---|---|---|
| Package tests (about 3,274 test cases across the 34 packages; counted from `it` and `test` lines) | Behavior, adversarial cases, and 100% per-file coverage on the packages that ran the gate | Real use |
| Gate G4 drill ([report](reports/G4.md)) | One pass of requisition, approval, assembly, probation, activation, offboarding, rehire, with byte-identical Session files and restored memory | Real model, real people; Resident, Org, bus and duty services were in-memory fakes; probation run was scripted |
| Gate G5 replay ([report](reports/G5.md)) | Eight recorded feed items through signals to proposals: high-priority p50 17 minutes (3 samples), 3 of 6 proposals applied; property automation suites unchanged | Quality of model-written proposals; labels and decisions were scripted |
| Cross-circle drill ([test](../../../../packages/experimental/org-profile/tests/cross-circle-drill.spec.ts)) | 3 circles, 8 residents, 15 tasks, one owner per task, independent acceptance | Real bids, costs, or models; all scripted |
| Benchmarks ([benchmarks/org](../../../../benchmarks/org/README.md)) | Synthetic admission, idle heartbeat (zero model calls), bus throughput, Inbox and chart frame times | Production load. Browser budgets are measured but not enforced in CI |
| Adversarial tests | ADV-01, 02, 03, 05, 07, 08, 09, 10 have files (a2a, agent-bus, autonomy, budget, human-inbox, watchdog, sandbox-local) | ADV-04 (deferred until the per-resident MCP allow list) and ADV-06 (no file found) |
| Owner acceptance | G1 accepted by the owner on prior evidence; G4 and G5 passed as drills | G2 not passed, G3 deferred, G6 open |

Size figures are production TypeScript and TSX lines under `src`; "tests" is the approximate number of test cases. Dependencies list the other workspace packages named in `dependencies`.

## Packages at a glance

| Package | Provides | Size / tests | Recommendation |
|---|---|---|---|
| `resident` | Durable resident identity, revisioned charter, threads, commitments, extraction | 5,416 / 242 | Keep experimental |
| `memory` | `ctx.memory` Service Definition | 593 / 32 | Keep experimental |
| `memory-sqlite` | SQLite memory provider, recall, consolidation | 1,780 / 128 | Keep experimental |
| `tool-memory` | Recall, remember, forget-request tools | 599 / 36 | Keep experimental |
| `tool-resident` | Read charter, draft change tools | 146 / 3 | Keep experimental |
| `resident-profile-controller` | Host controller for resident profiles | 495 / 43 | Keep experimental |
| `space-peer-auth` | Space sign-in bound to profile RPC peers | 562 / 24 | Keep experimental |
| `org-profile` | Resident stack bundle | 8 / 2 | Keep experimental |
| `duty` | Duty admission pipeline and ledger | 4,307 / 163 | Keep experimental |
| `autonomy` | Autonomy matrix enforcement | 1,529 / 114 | Keep experimental |
| `human-inbox` | Inbox items, decisions, audit | 992 / 58 | Keep experimental |
| `watchdog` | Independent monitor and restricted control interface | 3,269 / 147 | Keep experimental |
| `watchdog-profile` | Runs the monitor as a separate process | 8 / 1 | Keep experimental |
| `agent-bus` | Envelopes, threads, delivery limits | 1,592 / 33 | Keep experimental |
| `tool-agent-bus` | Bus tools for residents | 388 / 4 | Keep experimental |
| `org` | Circles, roles, assignments, decisions | 1,306 / 20 | Keep experimental |
| `budget` | Spend ledger and breakers | 1,234 / 26 | Keep experimental |
| `task-market` | Calls for proposals, bids, award | 1,245 / 36 | Keep experimental |
| `rituals` | Ritual templates and scheduling | 2,038 / 80 | Keep experimental; removal candidate |
| `workforce` | Nine-state lifecycle, requisitions, assembly, probation, scorecards | 10,358 / 510 | Keep experimental |
| `tool-workforce` | Drafting and read tools for workforce | 323 / 9 | Keep experimental |
| `signals` | Signal pipeline, stories, re-plan proposals | 3,699 / 147 | Keep experimental |
| `objectives` | Objective tree and key results | 1,635 / 101 | Keep experimental |
| `automations` | Space automation engine | 2,882 / 127 | Keep experimental |
| `a2a` | A2A adapter and client | 2,105 / 99 | Keep experimental; removal candidate |
| `space-chat` | Chat channels, bus projection, card actions | 1,305 / 57 | Keep experimental |
| `client-ui-resident` | Resident profile page | 962 / 48 | Keep experimental |
| `client-ui-home-inbox` | Home, Inbox, Planner | 3,691 / 178 | Keep experimental |
| `client-ui-org` | Organization chart and Workforce page | 3,256 / 148 | Keep experimental |
| `client-ui-space-chat` | Chat page | 2,050 / 92 | Keep experimental |
| `client-ui-space-views` | Saved view renderers | 6,013 / 261 | Keep experimental |
| `client-ui-goals-dashboards` | Goals, Dashboards, Signal Radar, automation editor | 7,607 / 220 | Keep experimental |
| `client-ui-command-palette` | Command palette | 1,089 / 45 | Keep experimental |
| `client-ui-knowledge` | Palette question mode and save-as-page | 827 / 40 | Keep experimental; removal candidate |

## Destinations if the owner promotes

These are proposals for the owner; nothing here is applied. No existing group in [packages/README.md](../../../../packages/README.md) describes a resident and organization runtime.

- Host services (`resident`, `memory`, `memory-sqlite`, `duty`, `autonomy`, `human-inbox`, `budget`, `agent-bus`, `org`, `workforce`, `signals`, `a2a`, and the tool packages): a new group, for example `packages/organization/`, added to the group table together with the move. The workspace group is limited to the workspace entity, so `space-chat`, `objectives`, `automations`, and `task-market` are the only ones that could instead go to `packages/workspace/`, and only if their Space coupling is judged central.
- Client pages (`client-ui-*`): `packages/client/` under its `ui-*` naming (for example `client-ui-org` becomes `ui-org`); every importer and configuration row changes in the same change.
- Profile bundles (`org-profile`, `watchdog-profile`): `packages/bundle/`, which holds installable profile layers.
- Classification: a package that a shipped profile mounts by default needs no entry in [product-package-policy.ts](../../../../scripts/product-package-policy.ts). A package reachable only through an opt-in bundle needs an entry with category `optional` and a reason naming the bundle (the existing rows for `ssh` and `lsp` are the pattern). Client packages follow the same rule through the profile that mounts them.

## Packages

Each entry gives what it provides, evidence, known limits, cost, and the recommendation. "Unmeasured" means no real-use number exists.

### Resident stack

**`resident`.** Provides durable resident records, revisioned charters changed by compare-and-set with human approval for protected fields, one main thread and per-topic work threads that reopen under the same Session, a commitment ledger, and episode extraction. Evidence: 19 test files, G1 owner acceptance, G4 drill (through fakes), the heartbeat benchmark. Limits: no charter resolvers ship with it; writes serialize inside one Host process only; archiving leaves open threads running; thread lookup scans; the owner has not answered whether `personaPage` is a protected charter field; the Lead's recommendation is to protect it ([decisions](decisions.md)). Cost: 5,416 lines, the second largest Host package; depends on brand, time, and value utilities; every other resident package couples to it. Recommendation: keep experimental. It is the first promotion candidate, but only with the trial result.

**`memory`.** Provides the `ctx.memory` Service Definition: valid-time facts, trust levels, as-of recall. Evidence: contract tests used by the G4 drill. Limits: no transaction-time query, no episode read, no procedural skills or person models; `supersedes` is not in the Agent Note and its rejection code is undocumented in the definition ([notes](notes.md)). Cost: 593 lines, brand only. Recommendation: keep experimental; promote only together with a provider.

**`memory-sqlite`.** Provides the SQLite provider with full-text recall, optional vector index, nightly consolidation. Evidence: 10 test files, 128 cases, Python SDK projection check. Limits: no embedding service ships, so the vector index needs code to supply one; vector search scans every vector; invalidation time is not stored; one Host per file; episodes cannot be read back. Cost: 1,780 lines; the durable store needs restart and migration checks on every change. Recommendation: keep experimental. Recall quality (the note's 85% audit target) is unmeasured.

**`tool-memory`.** Provides three model tools: recall, remember, and ask to forget. Evidence: 36 cases. Limits: forget requests are only recorded (the README says nothing acts on them until the inbox exists; that line predates `human-inbox` and should be rechecked); remembered text is trusted as internal because no code checks its origin; no as-of recall. Cost: 599 lines; depends on `resident` through the resident memory link. Recommendation: keep experimental.

**`tool-resident`.** Provides tools to read the charter and draft changes for human review. Evidence: 3 cases. Limits: a draft needs human approval from a Host workflow; a cancelled call may leave a staged transaction. Cost: 146 lines. Recommendation: keep experimental; merge into `resident` if the tool surface stays this small at G6.

**`resident-profile-controller`.** Provides the Host controller behind the profile page: reads, fact corrections, charter drafts, authorized by Space peer binding. Evidence: 43 cases; peer-protected paths exercised in integration tests. Limits: corrections only mark facts invalid; the persona-page grant is checked once per call, so a revocation racing a draft write is not caught. Cost: 495 lines; couples to Space and `space-peer-auth`. Recommendation: keep experimental.

**`space-peer-auth`.** Provides a Space sign-in binding for profile RPCs on native Web and browser Worker transports, with an endpoint allowlist at the Gateway. Evidence: 24 cases; the automation allowlist test is part of G5. Limits: streams, raw Gateway calls, and decoded-only carriers cannot carry the proof; Worker authentication needs an existing Space login. The decisions file also records an open question about the dependency classification of three Host imports, which was reported to keep `verify-package-dependencies` red ([decisions](decisions.md)); not rechecked here. Cost: 562 lines; couples to the Space registry and Typert. Recommendation: keep experimental. A promotion would need that classification decided first.

**`org-profile`.** Provides the resident stack as a bundle of eight packages. Evidence: the cross-circle drill lives here. Limits: no shipped profile enables it; opening a resident thread needs the agent preset registry that the headless profile lacks. Cost: 8 lines, eight dependencies. Recommendation: keep experimental; it is the unit a promotion would ship.

### Admission, autonomy, inbox, watchdog

**`duty`.** Provides the admission pipeline (filter, triage, coalesce, activate), source registry, quiet hours, and ledger. Evidence: 12 test files, 163 cases, the admission and idle-heartbeat benchmarks (idle heartbeat makes zero model calls; admission median 0.2 ms reference and 1 ms CI budget). Limits: daily token limits are not enforced because there is no usage accounting; a crash after Session flush can lose a scheduled trigger (at most once); triage needs a registered handler; the quiet-hours check costs 14 to 68 ms per event at the median and sets the admission 95th percentile. Cost: 4,307 lines; couples to resident, schedule, and autonomy. Recommendation: keep experimental. Real triage cost and trigger volume are unmeasured.

**`autonomy`.** Provides action classes and the `tools/pre-execute` gate; out-of-level actions become inbox drafts or approvals. Evidence: 114 cases; one adversarial file covering ADV-02 to ADV-05. Limits: outside duty admission no producer binds turns, so the effective level is capped at L1; file, shell, and raw PTC need providers that enforce their real effects; level-3 reports are not durable across a stop. Cost: 1,529 lines on the `tools/pre-execute` path, so any defect affects all tool calls. Recommendation: keep experimental; this limitation alone is a promotion blocker.

**`human-inbox`.** Provides inbox items with evidence, decisions, an append-only audit, and an approval answerer. Evidence: 58 cases, ADV-09, G4 and G5 use it for real decisions, Inbox benchmark through the client. Limits: an approval waiting in a stopped process is not resumed after restart; recipients are fixed at post time; no move to Later or snooze. Cost: 992 lines; item and audit share one storage domain by owner decision. Recommendation: keep experimental. It is the best-evidenced package after `workforce`.

**`watchdog`.** Provides a separate monitor process that detects Host outages, stuck turns, repeated calls, and spend, and acts through a restricted interface. Evidence: 18 test files, 147 cases, ADV-01 and ADV-10 files. Limits: the monitor does not freeze threads; the legacy freeze, lower, and notify acknowledgements only record; bus loop similarity is a token and trigram cosine, not an embedding (the owner prefers embeddings; no replacing change is in the tree); stopping the monitor loses unsent alerts; pause covers one resident. Cost: 3,269 lines plus a second process to supervise; depends on the SDK client. Recommendation: keep experimental. The Note's acceptance line that the watchdog freezes an injected loop is met only through the Host-side detector in tests.

**`watchdog-profile`.** Provides the profile that runs the monitor on `sdk-minimal`. Evidence: 1 test file. Limits: stdin must stay open; an outage only restarts the monitor, not the Host. Cost: 8 lines. Recommendation: keep experimental.

### Organization and market

**`agent-bus`.** Provides envelopes, threads, hop limit, pair and thread rate limits, loop freeze. Evidence: 33 cases, ADV-03 and ADV-07, bus benchmark (reference 1,800 sends per second, CI floor 720), cross-circle drill. Limits: send latency grows with history because the pair limit scans stored envelopes (6 to 10 times slower at the tail); circle expansion needs a registered directory; the first envelope pays for a whole turn (usage attribution fix merged). Cost: 1,592 lines; coupled to resident, budget, and org. Recommendation: keep experimental; index the pair limit before any promotion.

**`tool-agent-bus`.** Provides send, read, and list tools. Evidence: 4 cases. Limits: resident-only; no sender controls. Cost: 388 lines. Recommendation: keep experimental.

**`org`.** Provides circles, roles, assignments, integrative decisions. Evidence: 20 cases in one test file; cross-circle drill. Limits: circle and role fields cannot be edited after creation; the owner's decision is not written back onto the decision record; a stop between inbox acceptance and marking can post twice. Cost: 1,306 lines; only 20 test cases for 1,306 lines. Recommendation: keep experimental; the write-back gap is a functional defect to close first.

**`budget`.** Provides spend accounts and spending-rate breakers per resident, circle, and project. Evidence: 26 cases, ADV-08, drill shows one tripped account leaves others admitting. Limits: circle and project payers are charged only after an attribution is registered and nothing registers one; a report without cost records zero and cannot trip; daily and monthly caps are visible but do not trip. Cost: 1,234 lines. Recommendation: keep experimental. Actual spend against budget is unmeasured, and that is the metric the trial would test.

**`task-market`.** Provides calls for proposals, bids on the bus, and award that sets a single task owner. Evidence: 36 cases, cross-circle drill (unique award, independent acceptance, scripted bids). Limits: a host scheduler must call `sweep()`; skill match is string tags; no bandit selector; the review recorded that a failed call store can report failure after the owner write has committed. Cost: 1,245 lines. Recommendation: keep experimental.

**`rituals`.** Provides ritual templates and scheduling (stand-up, reviews, sprint, war room, retrospective). Evidence: 80 cases. Limits: no action sink or pre-read provider is registered anywhere, so items cannot be recorded and the weekly pre-read only lists parked decisions; no holiday calendar; the ten-day unattended stand-up criterion is unmeasured. Cost: 2,038 lines with no live consumer. Recommendation: keep experimental, and remove at G6 if no provider is wired and no trial runs.

**`workforce`.** Provides the nine-state lifecycle, requisitions with owner approval, role assembly, probation with a safety gate, scorecards, offboarding, rehire. Evidence: 37 test files, 510 cases, the G4 drill, probation adversarial tests, owner-approved isolation and failed-probation archival rules. Limits: the real probation execution provider and candidate spawn are not implemented, so the isolated runner is exercised with scripted runs; no timer proposes offboarding for temporary residents; scorecards need metric sources from other packages; the credential ledger only governs names it has granted before; one probation test failed once under heavy load. Cost: 10,358 lines, the largest package; depends on resident, inbox, budget, memory and Space through ports. Recommendation: keep experimental; it carries the highest maintenance cost and should be split into lifecycle and probation parts before any promotion.

**`tool-workforce`.** Provides draft requisition, propose offboarding, and read tools. Evidence: 9 cases. Limits: resident-only; no decision tools by design; reads the newest 20. Cost: 323 lines. Recommendation: keep experimental.

### Signals, goals, automations, external

**`signals`.** Provides normalized feed, message, webhook, Space and A2A inputs, clustered scored stories, briefs, and re-plan proposals routed by impact. Evidence: 17 test files, 147 cases, G5 replay (p50 17 minutes on 3 samples; acceptance 50% of scripted decisions). Limits: it does not fetch from the network; similarity is a token hash; the default applier handles only task owner changes and returns no revision ids, so proposal-id idempotency is not provided; no model-facing tool submits proposals; no profile loads the proposal plugin. Cost: 3,699 lines. Recommendation: keep experimental. Both G5 numbers are scripted and say nothing about model quality.

**`objectives`.** Provides the objective tree, key results bound to records. Evidence: 101 cases. Limits: no resolver ships, so bound key results stay `no-data`; a resolver failure is not recorded on the key result; nothing links a project to a key result. Cost: 1,635 lines. Recommendation: keep experimental; without a resolver its main promise (automatic progress) is unmet.

**`automations`.** Provides triggers, conditions, and data, agent, and external actions with the authorizer rechecked at dispatch. Evidence: 127 cases; its suites plus Space tests (514 tests) show existing property automations unchanged (G5). Limits: Space property automations and buttons are listed but not editable through it; no text templating; chat, form, signal, and webhook events need their owners to call ingest; an `ask-resident` action without autonomy is dropped. Cost: 2,882 lines; depends on `mcp-client`, whose own changes (MCP tasks support, 641 inserted lines) are outside this review. Recommendation: keep experimental.

**`a2a`.** Provides an A2A v1.0 adapter over the bus and an outbound client. Evidence: 99 cases, ADV-01, 03, 07. Limits: JSON-RPC over HTTP only, text parts only, static bearer tokens, no rate limit; the wire format was not checked against the published specification or a third-party client; the bus has no origin field, so inbound content is marked only by principal and notice. Cost: 2,105 lines of network-facing code. Recommendation: keep experimental, but it is the first removal candidate: no profile uses it and its external contract is unverified.

**`space-chat`.** Provides channels, resident chat delivery, bus projection, card actions. Evidence: 57 cases. Limits: a duty-admitted resident receives the duty framing, not the `chat` frame; no recorded live Session snapshot; humans owners of linked tasks are refused. Cost: 1,305 lines; duplicates bus traffic as a projection, so two records need to stay consistent. Recommendation: keep experimental.

### Client pages

All client pages have the same measured limit: they load on open and on Refresh and do not follow live changes. All route copy through the typed dictionaries (checked by the client i18n gate).

**`client-ui-resident`.** Profile page: charter, duties, autonomy, threads, facts, corrections, drafts. 48 cases. No page mounts the slot yet, and the README line that drafts stay inert until the inbox exists should be rechecked. 962 lines. Keep experimental.

**`client-ui-home-inbox`.** Home, Inbox, Planner. 178 cases, Inbox benchmark (95th percentile frame 18.6 ms, one key press re-renders all 400 visible rows because the list is not windowed). Cost today is always zero until admission writes it; Planner blocks are fixed one hour. 3,691 lines. Keep experimental.

**`client-ui-org`.** Organization chart and Workforce page. 148 cases, chart benchmark. Biweekly metric cards, offboarding counts, and successor handoff have no readers yet. 3,256 lines. Keep experimental.

**`client-ui-space-chat`.** Chat page and cards. 92 cases. Newest messages only; mentions by button; delivery results are page-local. 2,050 lines. Keep experimental.

**`client-ui-space-views`.** Renderers for list, board, Gantt, workload, calendar, activity, and form views. 261 cases; the Space views benchmark exists separately. The database page does not yet pass dependencies, reschedule callbacks, members, hours, or occurrences, so several views run on reduced data; formulas show the stored expression. 6,013 lines. Keep experimental.

**`client-ui-goals-dashboards`.** One package carrying four surfaces: Goals, Dashboards, Signal Radar, and the automation editor. 220 cases. Browser cannot edit individual cards; burndown and workload are current snapshots; the page needs sampling limits. 7,607 lines. Keep experimental; splitting it would reduce review size, and any promotion must decide whether four surfaces share one product role.

**`client-ui-command-palette`.** Palette for navigation, creation, commands, and Session search. 45 cases. Filter pills are mouse targets, with limited screen-reader announcements. 1,089 lines. Keep experimental.

**`client-ui-knowledge`.** Palette question mode and save-as-page with authorized citations. 40 cases. Answers join excerpts and call no model; threads live in the Host process and are lost on restart; Session search has no per-principal check, so it filters hits after the read. 827 lines. Keep experimental; removal candidate if no model-backed knowledge resident follows.

## Outside this review

Packages outside the experimental group that the program also changed are product packages and follow their own review: `workspace/space`, `workspace/project-graph`, `api/space-controller`, `client/ui-space`, `mcp/mcp-client`, `schedule/schedule`, and smaller edits in `core`, `credentials`, `sandbox`, and `util/time`. Their organization changes should be reviewed in the pull requests that land them.

## Agent Note lifecycle proposals

Nothing below has been applied. The three notes stay in `proposed/` until the owner answers. [Decision entry](decisions.md)

### Supersession checks

For all three notes, no active implemented note covers the same decision. The notes build on, and leave unchanged, [Agent Teams](../../../notes/implemented/feature/2026-08-05-agent-teams.md), [declarative agent presets](../../../notes/implemented/architecture/2026-09-18-declarative-agent-presets.md), [Host schedule storage](../../../notes/implemented/architecture/2026-09-16-host-schedule-storage.md), and [scheduled message framing](../../../notes/implemented/architecture/2026-09-24-scheduled-message-framing.md). The approval seam and the team direct inbox are neighbors: the human inbox reuses the approval seam, and the team inbox is a different object that shares only a name. None of these is superseded or partly superseded by the three notes. A fourth note from the same day, the [role evaluation set](../../../notes/proposed/testing/2026-11-08-role-evaluation-set.md), links to two of them and moves with them.

Any move changes the English note, the Chinese note, and the consistency record together, then re-records the pair with `verify-translation-pairing --write`. Inbound links to repair: the other two notes and the role evaluation set; this skill's `SKILL.md` and `references/manifest.json`; the review records `P1-B3-proposed.md` and `P1-B4-proposed.md`; the earlier P6-B7 summary; the resident note's link from `docs/subsystems` (autonomy, duty, memory, resident, English and Chinese) and from the READMEs of `memory`, `memory-sqlite`, `tool-memory`, and `resident`; and `progress.json`, which the Lead owns.

### Resident agents and duty admission

Proposed outcome: keep proposed now. Move to `implemented/architecture/` in present tense once the owner either accepts a 14-day trial result or waives that criterion in writing, and only if the resident stack is kept. This note is the closest to shipped: the packages named in its Packaging section exist and have acceptance evidence for several criteria (empty heartbeat makes no model call; an out-of-level action becomes an inbox item).

Text edits it would need:

- Replace the sentence that places the charter summary and self-summary in `agent.inject()` with the approved wording from the P1-B4 amendment (required runtime context, and `resident:memory` through `agent.inject()`).
- State that a closed work thread reopens under the same Session id (P1-B3 amendment).
- Add the extraction settings, the durable draft record, the resident memory link, and `supersedes` on `MemoryWrite` (P1-B8, P1-B9, the memory link amendment, and the notes file).
- Rewrite Acceptance criteria as results: met by test or drill (heartbeat, inbox gating), unmet or unmeasured (three duties for 14 days, 200-fact audit of 85%, five restarts with a model change, snapshots for `duty-trigger`), and state that the watchdog freezes bus loops only through the Host-side detector.
- Update the threat table: ADV-04 and ADV-06 have no test; ADV-03 for the bus is covered.
- Remove "planned" wording and the line that unused packages are removed at the end of the evaluation period, or replace it with the actual decision.
- Record that the `autonomy` cap of L1 outside duty admission is an open gap.

### Agent organization and workforce

Proposed outcome: keep proposed. It is the furthest from complete among the three. Move it only after the owner accepts what is unmeasured, and split the unshipped parts out.

Text edits it would need:

- Move shipped parts to present tense: circles and roles, the bus and its enforced limits, the nine states, requisition approval, assembly, probation with a safety gate, offboarding by handoff and revocation, byte-identical Session generations, and rehire with restored memory (G4, with fakes).
- Mark unshipped or unmeasured parts as follow-up: unattended rituals for ten working days; circle and project payer attribution in the budget; the bandit selector and embedding skill match in the task market; the metric sources for scorecards and the biweekly metric cards; the timer for temporary resident expiry; the real probation execution provider.
- Replace the "one real requisition and one real resident" acceptance line with the actual drill result and its limits.
- Change the packaging list: `tool-workforce` has drafting and read tools only; `org-profile` composes the resident stack, not the organization packages.
- Resolve the two sentences that describe the loop detection by the watchdog; the shipped detector is lexical and runs on the Host side.

### Space as an all-in-one work platform

Proposed outcome: keep proposed. It is the widest note and the one most likely to read as shipped when only part is. Narrow it first: move the parts that shipped to `implemented/feature/` in present tense and open a smaller proposed note for the rest, or leave it whole until the owner has seen the product at G6.

Text edits it would need:

- State per surface what shipped: saved view kinds with renderers, Home, Inbox, Planner, Chat, Goals, Dashboards, command palette, with the page limits above.
- Mark as not shipped or partial: the app center (MCP servers, webhooks, A2A cards, information sources, connectors) and two-way sync; formula and rollup evaluation in the view; reschedule and dependency arrows in Gantt; form editing in the browser; individual dashboard card editing; the 2,000-record Board and Gantt benchmark criterion (check against the Space views benchmark before claiming it).
- Add the authorization amendments the owner approved: peer-bound identity, the share permission required to widen a private page, and closed-by-default Organization and Workforce routes.
- Replace "Members use `MemberRef`" and the assignee rules with what the task schema stores today.
- Replace the unrecorded GIF line with the recorded evidence once G6 completes.
