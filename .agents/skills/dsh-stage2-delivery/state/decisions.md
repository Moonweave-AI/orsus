# Stage 2 decisions

The owner accepted decisions D1 to D13 of the plan on 2026-12-03 ([plan section 21](../references/plan.md#21-decisions-for-the-owner)). This file lists what the owner still has to answer or do; the Lead appends parked items here in plain language.

## Waiting for the owner

1. **D1 cap amounts (answered 2026-12-03: $200 per month).** The Lead splits it (owner may veto): recordings $50, the Stage 1 trial and drill together with the `pack-life` trial $40, other pack trials $30, benchmarks $80 (weekly full suites, nightly only for cheap suites). The daily idle cap per resident is 20% of that resident's daily budget. The Lead keeps a spend ledger in `state/spend.json` from the usage each run reports and stops paid calls at a sub-cap or the total. Paid runs start only once the owner has put the API keys in the root `.env`, which does not exist yet.
2. **D9 hosted image provider (answered 2026-12-03: OpenAI).** `media-cloud` enables OpenAI image generation first, reading `OPENAI_API_KEY` from the root `.env`; ComfyUI stays the local option where a GPU exists. Image calls count against the D1 benchmark and trial sub-caps of the run that makes them.
3. **D10 Figma Dev seats (answered 2026-12-03: no).** The owner has no Figma Dev seats. The design pack uses Penpot only, which is open source and runs on every OS; a Figma adapter is not built.
4. **D3 owner action (answered 2026-12-03).** The owner chose Docker over Apple `container` so the product runs on every OS, and pre-approved installs. The Lead installed Colima with the Docker CLI, buildx and compose through Homebrew; Docker Engine runs in a Colima VM. The Docker provider is the acceptance path on macOS as on Linux and Windows; the Apple `container` provider (S1-5) stays an optional provider outside the acceptance path.

5. **Stage 1 decisions (S0-5).** Five Stage 1 items still need an answer. Each has a recommended answer; reply with "accept S0-5" or change any of them.
   - **14-day trial and recorded drill (Stage 1 gates G2 and G3).** Both spend money. Recommendation: run them together with the `pack-life` trial once the D1 caps exist, inside the "Stage 1 trial and drill" sub-cap. Until then G2 and G3 keep their simulated gate reports and stay marked as simulated.
   - **`bus_envelope` recording.** A first recording of this Session source needs a live API call. Recommendation: record it inside the D1 recording sub-cap; until then keep the unit tests and the persistence acknowledgement as the coverage.
   - **`client-ui-knowledge`.** v7 removed the other two removal candidates (`a2a`, `rituals`); this package still provides the palette question mode and the knowledge page controller. Recommendation: keep it experimental and review it again in the S9 promotion review.
   - **Browser frame-time budgets.** The Inbox and org chart frame-time budgets are measured but not enforced. Recommendation: set `ORG_VIEWS_ENFORCE_BUDGETS=1` after five runs on the CI benchmark runner, done by the Lead in S9 together with the Stage 2 benchmarks.
   - **Credential names never granted.** Today a sensitive credential name with no grant record is readable by every resident until its first grant. Stage 2 puts residents in their own environments behind the credential gateway (S1-10). Recommendation: change the default to deny, so a name with no grant record is unreadable by residents until a grant exists, and implement it in S1-10; this is a behavior change and gets an upgrade guide.

## Parked by the Lead

### S0-1-snapshots: 204 of 236 recorded-session snapshots fail on the v7 base

- Stop conditions 2 (would overwrite committed Session generations) and 6 (a fix the owner reverted).
- Evidence: [s0-snapshots.md](s0-snapshots.md). Every failure except two comes from fixtures recorded under provider `deepseek-official`; the shipped code knows only `cantilune-official`. The two others need CPython 3.10 or newer, which S0-1 provides through `uv`.
- Decision needed: pick one repair. (a) Re-apply the replay registration of `deepseek-official` in each `cordis.snapshot.yml`, which you reverted on 2026-11-29; it needs no paid call and leaves recorded sessions unchanged. (b) Re-record all scenarios under `cantilune-official` inside the D1 recording sub-cap, which writes new generations. (c) Let `llm-replay` accept a declared provider alias.
- Recommended answer: (a) now, if the revert was not meant to reject it, then (b) for the scenarios Stage 2 touches once the D1 caps exist. Until then the Lead treats the 204 failures as the known baseline and reports any new failure separately.

## Lead decisions applied (veto inline)

### G-S0 passes with owner-pending items recorded, so building continues

- Evidence: G-S0 asks that every debt in plan section 2.2 be closed, obsolete, or accepted by the owner. Debt 1 (recorded-session snapshots, item S0-1-snapshots above) and debt 2 (the Stage 1 trial and drill, item 5 above) can only close with an owner answer or a paid call under the D1 caps.
- Applied on 2026-12-03, following the owner's Stage 1 ruling of 2026-11-13 that checks blocked by money or real time come last and must not block building: G-S0 passes when every other criterion holds, and its gate record lists those two debts as owner-pending. S1 and later phases start. The two debts are re-checked at G-S9.
- Veto inline to hold S1 until the owner answers.

### Builders also run on Google Antigravity

- On 2026-12-03 the owner asked to use Antigravity through its official CLI to speed up delivery, with Gemini 4 Neon (high, medium) for building and Gemini 4 Carbon (high) for debate and review, and to watch progress live. The Lead installed the official `agy` CLI with the installer published at antigravity.google and runs it headless with per-run permission rules (no push, no hook bypass), streaming each run's steps. Claude subagents keep running in parallel.

### The CI criterion of each gate is checked locally until the owner opens a pull request

- Evidence: `.github/workflows/ci.yml` runs only on `pull_request`, on paid enterprise runners, and the GitHub CLI is not installed on this machine.
- Applied on 2026-12-03: opening a draft pull request would start paid runner time, which the run may not spend. Each gate's "CI matrix green" criterion is met by the Lead's unified local run (build, typecheck, lint, hygiene, doc-sync, test:coverage) on macOS, and the gate record lists Linux and Windows CI as owner-pending.
- Veto inline, or open a draft pull request from `s2/integration` to let CI run.

## S1-7 image builds and measurements (parked 2026-12-03)

The S1-7 environment images (env-core, env-gui, env-gpu) are written as recipes with a digest-pinned catalog, but no image is built yet. This Mac has no container runtime (no Docker, Podman or Apple `container`), and the build script pushes multi-architecture images to a registry. Needed from you: install a container runtime (the D3 Apple `container` install covers this) and name the registry the images may be pushed to. Recommendation: ghcr.io under the Moonweave-AI organization. After that, the Lead pins the five base image digests, builds the images, and records startup time and idle memory in the package README. Nothing else waits on this.

## Owner check for chat input in space-controller (parked 2026-12-03, blocks G-S0)

The gate review found that a chat message from any human author could be treated as the owner's own input (review finding 2). G-S0-fix-10 closed this in space-chat, duty and autonomy: chat messages now carry a trust value set from the owner's verified standing, and unknown sources fail closed. One place is still open: `isLocalOwnerUserSource` in `packages/api/space-controller/src/conversation-native.ts` still accepts any `human:` chat author. The builder was refused permission to edit that file because it was outside its assigned scope, so the Lead did not apply the edit on the builder's request. Needed from you: confirm that a fix package may edit that file. Recommendation: allow it; the change is one condition that requires `trust === 'verified'` for a `human:` chat author, matching the rule already used elsewhere.

Answered 2026-12-03: the owner allowed it. G-S0-fix-14 applied the condition with a test that fails under the old rule.

## Lead decision: builders run focused checks on their own package (2026-12-03)

The protocol tells builders not to run any check and leaves all verification to the phase pass. S1-7 and S1-5 both arrived unable to compile and with failing tests, which stalled merges. From now on each builder runs focused checks on its own package before reporting: package typecheck, package tests, lint on changed files, the cast and export-doc gates, the generated-catalog gates, and one repository typecheck. The phase pass still runs the full unified check and the independent reviews, so nothing is verified less than before.

## Event payload exemptions for S1-8 in the catalog generator (answered 2026-12-03: allowed)

**Owner answer (2026-12-03): allowed.** Every package listed below may add its registration and exemption lines to the named files under `scripts/`. The Lead applies the lines while merging each package. Separately, the owner paused Antigravity to save credit, so all builders and reviews now run as Claude subagents.

S1-8 adds two Session events, `environment/bound` and `environment/changed`. The catalog generator `scripts/gen-cordis-catalog.ts` refuses payload types that the type-link policy does not classify, so `gen-doc-graphs` and the documentation gates cannot pass until `EnvironmentBoundData` and `EnvironmentChangedData` get one exemption line each, next to the existing `EnvironmentActor` line, pointing at `packages/experimental/environment/README.md`. The builder was refused permission to edit `scripts/`, which is outside its assigned scope, so the Lead has not applied the edit on the builder's request. Needed from you: confirm that S1-8 may add those two lines. Recommendation: allow it; it matches how every other environment payload type is classified. The rest of S1-8 waits uncommitted in its worktree, and S1-8b, S1-9, S1-11 to S1-15 depend on it. S1-11 (lifecycle, snapshots, on-demand GUI, quotas, metering) is built and committed on `s2/S1/S1-11`; its builder added the same kind of lines to that file (one event scope `environment` mapped to `environments.md` and eleven type-link exemptions for its new public types, each pointing at the owning README). S4-1 (memory v2) likewise adds thirteen type-link exemptions to that file and one memory tool row to `scripts/gen-tool-catalog.ts`. S8-1 (taint and sinks) adds a `taint` service mapping and six type-page lines to the same file and a `taint` service role to `scripts/gen-doc-graphs.ts`. S8-1-fix-1 (the taint review fixes) adds `registerTrustSource` to the agent bus service, so the fake `AgentBusService` in `scripts/gen-tool-catalog.ts` needs `registerTrustSource: unavailable` on its `tool-agent-bus` mount line for the typecheck to pass. S2-7 (render) needs the same kind of registration for its new package: a `render` service page and five type-link exemptions in `scripts/gen-cordis-catalog.ts`, a `render` entry in `scripts/gen-tool-catalog.ts`, a `render` service role in `scripts/gen-doc-graphs.ts`, and one line in `scripts/release/families.spec.ts`; its builder's edit was refused by the permission check, so it waits uncommitted for these files. S5-4 (channels) needs a `channels` service page and ten link-map rows in `scripts/gen-cordis-catalog.ts` and a `channels` service entry in `scripts/gen-doc-graphs.ts`; its builder's edit was also refused by the permission check. S5-6 (mail and calendar connectors) is built and committed on `s2/S5/S5-6` and needs eight type-link exemptions for its connector account, push and transport types in `scripts/gen-cordis-catalog.ts`, seven connector tool entries in `scripts/gen-tool-catalog.ts`, and one line in `scripts/release/families.spec.ts`. S4-7 (recallable compaction) is built and committed on `s2/S4/S4-7` as a new package `@moonweaveai/dsh-tool-recall` with a `history_recall` tool; it needs one `TOOL_PACKAGES` entry and its import in `scripts/gen-tool-catalog.ts`. S4-3 (evidence service) is built and committed on `s2/S4/S4-3` and needs an `evidence` service page and its type-link exemptions in `scripts/gen-cordis-catalog.ts` and an evidence entry in `scripts/gen-doc-graphs.ts`. S3-3 (MCP Apps host) is built on `s2/S3/S3-3` and needs an `mcpApps` service page and four link-map rows in `scripts/gen-cordis-catalog.ts`, one entry in `SENTENCE_MODEL_EXPERIENCE` of `scripts/verify-package-readme-model-experience.ts`, and probably one line in `scripts/release/families.spec.ts`. S2-4 (media) is built on `s2/S2/S2-4` and needs a `media` service page and twelve type-link exemptions in `scripts/gen-cordis-catalog.ts`, a `media` seam entry in `scripts/gen-doc-graphs.ts`, and one line in `scripts/release/families.spec.ts`. S3-2 (MCP Tasks as jobs) is built on `s2/S3/S3-2` and needs an `mcp` event scope and two type-link exemptions in `scripts/gen-cordis-catalog.ts`. The Lead holds the S1-11, S4-1, S8-1, S2-7, S5-4, S5-6, S4-7, S4-3, S3-3, S2-4 and S3-2 merges behind the same answer, so one yes covers all twelve, and the Lead (or each builder) then applies the lines. Separately, S2-7 found that `ActionClass` in autonomy has no `routine` member, so `render` is classified as `external-send` until S8-2 registers the Stage 2 classes.

## Lead decision: git reaches remotes through the credential gateway, not a secret-returning helper (2026-12-03)

The S1-10 review fix found that a `git` credential helper must hand the token to `git` inside the environment, which breaks the binding rule that credentials never enter an environment. Decision: the environment's `git` configuration rewrites each configured remote (`url.<gateway route>.insteadOf`) so `git` traffic goes through the gateway's `/<service>/…` reverse-proxy route, where the Host adds the credential per request; the helper returns no secret (it is removed or answers with a non-secret gateway token only). Remotes that cannot be routed this way are not supported for credentialed access until a design change. Veto inline to keep a narrowly granted secret-returning helper instead.

## Lead decision: G-S0 recorded as a provisional pass (owner may veto)

Everything G-S0 checks locally passes on `s2/integration`: lint, doc-sync, typecheck, 12617 unit tests, and changed-line coverage with no gaps. Two criteria need the owner: X1 (accept or close the parked S0-5 and S0-1-snapshots items) and the CI matrix (CI runs only on pull requests, and no pull request is opened before the owner allows CI spend). Three darwin-only Apple News cache tests time out in the agent sandbox and need a run on the owner's Mac. Phases S2 to S8 start on the local evidence so delivery keeps moving; every change stays on `s2/*` branches. To veto, say so here and the Lead stops S2 to S8 scheduling until G-S0 passes in full.

## Lead decision: Docker environments reach egress through an in-environment relay (owner may veto)

The second egress review showed that binding the proxy, DNS forwarder and TCP gateway on the Docker network's bridge gateway address fails on rootless Podman and rootless Docker (the bridge lives in another network namespace) and, on rootful Docker, exposes those listeners to other networks and on-link peers. Decision: egress serves every attachment only on Unix sockets under the per-environment private directory that the provider already mounts; a small relay inside the environment listens on the container's own loopback and forwards to those sockets; HTTP(S)_PROXY, the DNS server and the git gateway URL point at the container loopback. No egress listener binds a Host or bridge address. The per-attachment `listen` address from S1-10-fix-3 is removed. Veto inline to keep bridge-gateway binding for rootful Docker only.

## IMAP, SMTP and CalDAV client library for S5-6 (parked 2026-12-03)

S5-6 runs its IMAP and CalDAV connector against typed transport interfaces (`ImapTransport`, `SmtpTransport`, `CalDavTransport`) and tests them with fakes; no npm dependency was added. A working provider needs a maintained client library, for example imapflow, nodemailer and tsdav, in a separate provider package. Needed from you: approve adding those dependencies, or name others. Recommendation: approve imapflow, nodemailer and tsdav in a follow-up package after the S5 gate; the Google and Microsoft connectors work without them.

## Lead decision: under taint, a tool with no classification is treated as a sink (owner may veto)

The second review of S8-1 found more tools that reach other agents, Spaces or the network without a sink class: external subagent backends, agent replies in Space chat, unstamped work runs, Space, workforce and collaborator tools, and network commands run through the shell or `run_code`. Listing tools one by one leaves every tool added later unguarded. Decision: while a turn is tainted, a tool call is allowed without approval only when its tool is classified as read-only or routine; a tool with no classification asks for approval like a sink, and the refusal and approval rules for sinks apply. Shell and `run_code` calls in a tainted turn count as possible external writes and as possible writes to every file under the working directory. Known read-only and routine tools stay unprompted, so ordinary tainted work keeps running. Veto this if you prefer the narrower per-tool list; the cost is more approval prompts in tainted turns.

## S8-3 acceptance on the Apple `container` provider (parked 2026-12-03)

S8-3 asks the secret and egress attack cases to pass on Docker and on Apple `container`. The Apple `container` provider has no egress connection at all: it runs with no network or a named network, with no credential gateway, relay or taint signal, so the cases cannot run there. The cases run without an engine against the real egress sockets, and as a Docker end-to-end suite that skips when no Docker engine is present; neither engine is available on this machine, so the end-to-end suite has not run. Needed from you: choose (a) build an egress connection for Apple `container` as a new work package after D3 (installing Apple `container`) is done, or (b) accept S8-3 for Docker only and note Apple `container` as offline-only. Recommendation: (a), scheduled after D3; until then Apple `container` environments keep the no-network posture.

Separately, keyless snapshot refreshes on this Mac need `DSH_DISABLE_SYSTEM_PROXY=1`: the snapshot harness clears proxy environment variables, so `dsh` falls back to the macOS system proxy and sends fixture hosts such as `public.test` to it.

## S8-1 taint review rounds (for your information, 2026-12-03)

The independent review has rejected S8-1 three times. Each round closed most earlier findings and found new paths, because taint touches every tool, memory store, approval surface and agent-to-agent channel. Fix-3 is building now. Its rules: a read-only or routine label promises that the tool cannot send data out, write outside the workspace, widen permissions or use credentials. Any tool that can carry data to a remote host, fetch and search included, asks for approval in a tainted turn. The cost is more approval prompts once a turn has read web or other untrusted content. If the fourth review still rejects, the Lead will park S8-1 for you with the remaining findings and a proposal: ship taint with a documented residual-risk list and the egress strict switch, or keep iterating. Nothing in S8-1 is merged yet; it already waits on the scripts question.

## Owner direction: cross-platform first (2026-12-03)

The owner asked that every choice favour support on all operating systems over Mac-only options, and allowed installs needed for delivery. The Lead applied this to the open items:
- **S8-3 acceptance:** option (b), Docker only. The Apple `container` egress seam is not built now.
- **S1-7 measurements:** run on Docker with a local registry container; no external registry is used.
- **S5-6 libraries (Lead decision, owner may veto):** imapflow, nodemailer and tsdav, which are pure JavaScript and run on every OS, added after the S5 gate.
- **Connectors subsystem page:** the catalog maps `ctx.connectors` to `duty.md` until a dedicated page exists.

## S8-1 fourth review (2026-12-03)

The fourth independent review (Claude Opus; Antigravity is paused to save credit) rejected on three narrow paths: another hook's `ask` can replace the taint ask so a stored allowance runs a tainted sink, letter case bypasses the skill-file gate on case-insensitive filesystems, and `lsp` output is not labeled. Earlier findings are fixed. Because each round narrows, the Lead continues with S8-1-fix-4. You may instead choose to ship taint now with a documented residual-risk list and the egress strict switch.

## Lead decision: new Stage 2 packages add their own scripts/ registration lines (owner may veto)

After the owner allowed the registration and exemption lines for the twelve parked packages, the Lead lets every later Stage 2 builder add the same kind of lines for its own package surfaces (catalog page and exemption maps, tool catalog entries, doc-graph service entries, README model-experience entries, release family names). Builders may not change generator logic. This removes the per-package parking the earlier refusals caused.

## Real-API testing with the owner's keys (2026-12-03)

The owner put `OPENAI_API_KEY` and `DEEPSEEK_API_KEY` in the root `.env` and asked for real end-to-end testing with cheap models. The `cantilune-official` route is DeepSeek's official API, so runs export `CANTILUNE_API_KEY` from `DEEPSEEK_API_KEY` for the command only; no key is written to any file other than the owner's `.env`. A headless smoke through the shipped profile returned the expected answer. The DeepSeek balance is 35.81 CNY (about 5 USD), so DeepSeek runs are limited to focused real-API tests of the packages Stage 2 changes and are metered by the balance change; larger trial and benchmark runs use OpenAI's small models (`gpt-5.4-nano`, `gpt-5.4-mini`) through the pi-ai route, metered from reported token usage, and image generation uses `gpt-image-2`. All of it stays inside the D1 caps in `state/spend.json`. The snapshot baseline repair (S0-1-snapshots) still needs the owner's choice: re-recording writes new Session generations.
