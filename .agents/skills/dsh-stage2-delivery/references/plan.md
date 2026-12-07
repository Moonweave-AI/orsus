# Cantilune Stage 2 plan: an atomic capability system for autonomous agents

Status: approved by the owner on 2026-12-03 (revision 2, decisions D1–D13 accepted). Base: the head of `org/v7/integration` on 2026-12-03, which is 500 commits ahead of `org/integration` and contains it.

This plan defines what "Stage 2 is finished" means, the system it builds, every work package in order, how each is verified, and the decisions the owner must make. It follows the repository rules in `AGENTS.md`, the owner's standing decisions (one runtime for all agents, agent freedom under approvals, reuse DSH infrastructure, experimental packages stay experimental, verify once after all code, Claude subagents only), and the instruction for this stage: **build the system and its atoms, not more UI.**

---

## Contents

1. [Summary](#1-summary)
2. [Where Stage 1 left us](#2-where-stage-1-left-us)
3. [What Stage 2 must deliver](#3-what-stage-2-must-deliver)
4. [Design rules for Stage 2](#4-design-rules-for-stage-2)
5. [Target architecture](#5-target-architecture)
6. [Phase S0: close Stage 1](#6-phase-s0-close-stage-1)
7. [Phase S1: the agent computer](#7-phase-s1-the-agent-computer)
8. [Phase S2: action atoms (browser, desktop, drawing, media, documents)](#8-phase-s2-action-atoms)
9. [Phase S3: protocols, capability catalog and self-extension](#9-phase-s3-protocols-capability-catalog-and-self-extension)
10. [Phase S4: memory, knowledge and evidence](#10-phase-s4-memory-knowledge-and-evidence)
11. [Phase S5: the positive heartbeat and daily life](#11-phase-s5-the-positive-heartbeat-and-daily-life)
12. [Phase S6: cognition engines](#12-phase-s6-cognition-engines)
13. [Phase S7: domain packs](#13-phase-s7-domain-packs)
14. [Phase S8: governance and security hardening](#14-phase-s8-governance-and-security-hardening)
15. [Phase S9: evaluation and Stage 2 exit](#15-phase-s9-evaluation-and-stage-2-exit)
16. [The only UI Stage 2 adds](#16-the-only-ui-stage-2-adds)
17. [Durable data, Session events and SDK impact](#17-durable-data-session-events-and-sdk-impact)
18. [Delivery mechanics](#18-delivery-mechanics)
19. [Schedule and dependency graph](#19-schedule-and-dependency-graph)
20. [Risks](#20-risks)
21. [Decisions for the owner](#21-decisions-for-the-owner)
22. [Non-goals](#22-non-goals)
23. [Appendix A: work package manifest](#appendix-a-work-package-manifest)
24. [Appendix B: reference map](#appendix-b-reference-map)

---

## 1. Summary

Stage 1 gave Cantilune an organization: resident agents with durable identity, duty admission, memory, an agent bus, workforce lifecycle, objectives, automations, budgets, a watchdog, the unified workspace areas (`workspace-domain`, `-work`, `-people`, `-knowledge`, `-comms`), and UI v7. It combined what Notion, Linear, ChatGPT, Antigravity, Grok Bot and dots each do well.

Stage 1 did not give agents a body or hands. Every resident still runs its tools in the Host's own filesystem and process world. Browser and computer use are one-per-deployment and share the owner's machine. No agent can draw, render, or look at its own output. Domain work (research, finance, science, design, construction, systems) depends on what the model happens to know rather than on installed, verified tools. Proactivity exists as a heartbeat source and an interruption gate, but no profile wires them into useful idle work.

Stage 2 adds capability without adding product surface:

- **An agent computer.** Every agent can own a persistent, isolated environment: a container (Docker/Podman on Linux and Windows, Apple `container` on macOS), a microVM or remote sandbox, or the current host world. The environment supplies the existing `ctx.fs`, `ctx.subprocess`, `ctx.sandbox`, `ctx.terminals`, LSP and PTC seams through the **remote-helper** design the SSH family already uses. Tool names and schemas do not change when the environment changes.
- **Atoms.** New abilities arrive as small Cordis plugins, each owning one capability seam (Service Definition, Provider, Consumer), or as pinned MCP servers and Agent Skills. They cover browser and desktop inside the agent's environment, image generation and editing, diagram and chart rendering, document parsing, visual self-checking, scholarly search, and evidence records.
- **Domain packs.** AI research, algorithms, quantitative finance, science and biology, design, construction/CAD/BIM, software systems, hardware/EDA/embedded and daily life each ship as a bundle of environment image layer, MCP servers, skills, role templates, duty templates and evaluators. Packs add no pages.
- **A positive heartbeat.** Residents wake on a schedule, check, prepare, maintain and learn in idle time within a budget, and interrupt a human only when the expected value beats a learned interruption cost.
- **Cognition engines.** A non-linear research loop that runs from literature intake to a compiled, visually checked and release-ready manuscript, deep research with claim verification, evaluator-guided search and a gated self-improvement loop are reusable workflows built on the existing workflow engine, jobs and subagents.
- **Measurement.** A benchmark runner executes standard suites inside agent environments and gates regressions.

Stage 2 adds exactly five UI elements, all because the system cannot work without them (section 16). Everything else is configuration, tools, MCP, skills and Session events rendered by the existing conversation components.

---

## 2. Where Stage 1 left us

### 2.1 Inventory

The inventory describes the head of `org/v7/integration` on 2026-12-03. That branch already removed `a2a`, `rituals`, `signals`, `task-market`, `tool-workforce`, `client-ui-org`, `client-ui-resident` and `client-ui-space-chat`, and added the five `workspace-*` packages, `client-workspace-store` and the v7 client areas (`client-ui-comms`, `-customize`, `-docs`, `-files`, `-people`, `-session-workbench`, `-work`).

| Layer | What exists | Evidence |
|---|---|---|
| Kernel | Cordis plugins, profiles and bundles, append-only Session log with format v4 migrations, agent loop with waterfalls, scoped tool registry, typert | `docs/architecture.md` |
| Execution | Host-local bash, pwsh, terminals, LSP, PTC (Node and Python), same-world sandbox (macOS, Linux, Windows ACL), SSH remote world through an installed helper | `packages/shell`, `sandbox`, `ssh`, `ptc-runtime` |
| Perception and action | Browser use (Playwright MCP, Chrome DevTools MCP, Stagehand), one provider per deployment, per-Session browser ownership; computer use (Cua driver MCP/native, `cua-macos`), one provider per deployment, no Session coordination; web search (Exa, Perplexity, SearXNG, Cantilune), fetch; Office to PDF; speech-to-text | `packages/browser-use`, `computer-use`, `experimental/cua*`, `web` |
| Knowledge and feeds | `ctx.memory` with valid-time facts and trust levels, SQLite provider with FTS5, optional vectors, nightly consolidation; `workspace-knowledge`; Data Tree; session query and search; `feed-collector` with a 485-source catalog, live cross-source search and media extraction; Desktop's managed SearXNG and authenticated feed browser | `experimental/memory*`, `workspace/feed-collector` (`catalog-485-search-audit.spec.ts`), `apps/desktop/src/feed-browser.ts` |
| Organization | Residents, charters, duty admission, agent bus, org, workforce, objectives, automations (with `schedule`), human inbox, budget, watchdog, webhook, autonomy, agent team with the Swarm Observatory | 95 entries under `packages/experimental` |
| Work platform | Space (pages, databases, views, channels, projects, tasks, timeline), `workspace-domain`, `-work`, `-people`, `-knowledge`, `-comms` over `client-workspace-store`, Cantilune tools for the agent | `workspace/space`, `experimental/workspace-*`, `cantilune-tools` |
| Approvals | Two paths. Foreground turns (work Sessions, live channel threads) show approvals inline through `ui-approval` (`ApprovalPanel`), `SessionApprovalBar` and `ChannelApprovalBar`, and the turn resumes on decision. Unattended activations route to `human-inbox`. Only human owners, admins, Space owners and charter-named humans decide; allowances are "this time", "this session" or "1 hour" (proposed note `2026-11-28-approver-rules-and-allowances`) | `client-ui-comms/src/session`, `src/messages`, `client/ui-approval` |
| Extension | MCP client and resources, skills registry and filesystem skills (the org-system profile loads `skill-filesystem` and `tool-skill`), Office skills, plugin manager and market (agent-usable through `plugin_manager`), Claude Code and Codex hooks, subagent providers (in-process, ACP, Claude Code, Codex, SDK) | `mcp`, `skill`, `boot`, `subagent` |
| UI | UI v7: invariant window chrome, right-sidebar workbench (`sidebarRightTabs`: Review, Files, Terminal, Browser, Side Question) with the top-right Overview popover, multi-platform layouts | `client-ui-session-workbench`, `ui-sidebar-right` |
| Owner machine | macOS 27.2 on arm64; no Docker, Podman, OrbStack, Colima or Apple `container` installed; system CPython 3.9.6; `uv` 0.13.9 | `sw_vers`, `command -v` on 2026-12-03 |

### 2.2 Open debts carried into Stage 2

The Stage 1 state files list these debts as of `org/integration`. Several may already be closed on `org/v7/integration`; S0-1 re-checks each one there before any fix starts.

1. `test:snapshot` failed 174 of 234 on the Stage 1 tip. One cause is `ptc-runtime-python` needing CPython 3.10 or newer while this machine has 3.9.6; the rest are Session-file mismatches that were not compared against the base.
2. Gates G2 (14-day three-duty trial) and G3 (recorded drill) have no result; both wait for a spend decision.
3. Repo-wide `lint`, `hygiene`, `duplication` and the coverage ratchet were not run on the Stage 1 tip, and `verify-package-dependencies` was red there. Two v7 commits report passing static gates and full changed-line coverage; S0-2 confirms this with its own run.
4. Wiring gaps: no real isolated probation spawner; MCP read leases bypass the resident allow list (ADV-04 is deferred for this reason); admission does not label duty-trigger messages untrusted. The org-system profile already loads the skill loader; S0-3 checks the base bundle and resident presets.
5. Memory gaps: recalled untrusted facts do not taint a later turn; `memory_remember` stores at `internal` trust and can launder page content; no watchdog incident for acting with an archived identity; ADV-06 has no test file.
6. Interruption gate: no message-producing tool supplies `value`, `urgency` and `confidence`, so the gate never learns from real messages; the heartbeat source is configured only when the Host builds one.
7. The promotion review keeps all org packages experimental. Of its removal candidates, v7 already removed `a2a` and `rituals`; `client-ui-knowledge` remains.
8. Service names `ctx.replans`, single-Space objective exposure, and helper duplication across four client packages. The A2A trust-marker and `ctx.a2aPeers` items ended with the removal of `a2a`.

Stage 2 closes all of them in phase S0 or in the phase that replaces the affected design (for example, the probation spawner becomes an ephemeral environment in S1).

### 2.3 What the codebase already gives Stage 2

Four existing designs carry most of Stage 2, so the plan extends them instead of building parallel machinery:

- **The SSH remote world.** `dsh-ssh` already runs a self-contained helper (`ssh-helper-runtime`) on another machine and implements `ctx.fs`, `ctx.subprocess` and `ctx.sandbox` over it, including terminals, PTC workers, cancellation and honest reporting of unconfirmed outcomes. A container or microVM is just another machine reached by another transport. Section 7 generalizes the transport, not the providers.
- **Agent presets with isolate realms.** `dsh-agent-preset` already composes per-Agent child plugins, and a service row in a preset needs an `isolate` realm. Per-agent environments become per-agent provider rows, so different residents get different `ctx.fs` and `ctx.subprocess` without a kind-specific runtime.
- **Duty admission and the two approval paths.** Every proactive trigger already passes one admission pipeline with cooldowns, quiet hours, caps and an interruption gate. An approval in a foreground turn is decided inline and resumes the turn; an approval raised by an unattended activation becomes a `human-inbox` item. Stage 2 keeps this split for every new action class: it never routes a live turn's approval into the inbox, because an inbox draft does not resume the blocked turn. For unattended activations, an approved inbox item must carry a continuation that executes the approved action or resumes the suspended activation (S8-2).
- **The feed collector.** `feed-collector` already covers 485 sources with search and authenticated reading. Watchers, news, X timelines and paper feeds (S4-8, S5-7) wrap it as a duty source instead of adding feed infrastructure.

---

## 3. What Stage 2 must deliver


Stage 2 is finished when all twelve exit criteria hold on the Stage 2 integration branch, each with recorded evidence.

| ID | Exit criterion | Evidence required |
|---|---|---|
| X1 | Stage 1 debts in 2.2 are closed or explicitly accepted by the owner. | Green `test:snapshot`, CI matrix, closed decision log |
| X2 | Any resident or Session can bind to its own persistent environment from at least three providers (Docker-compatible, Apple `container`, host), with the same tool schemas in all of them. | Tool-catalog diff is empty across providers; e2e in each provider |
| X3 | Four residents on one machine each run bash, a terminal, a browser and a virtual desktop in their own environments at the same time, without seeing each other's files, processes, cookies or screens. | Isolation e2e with cross-environment probes |
| X4 | A human can watch any agent's environment live and take over the desktop or browser, and the agent's next turn sees a logged summary of what changed. | Desktop dev acceptance run with screenshots |
| X5 | Agents generate and edit images, render diagrams and charts, look at the rendered output, and deliver it as an attachment. | Snapshot sessions for each atom |
| X6 | Secrets never enter an environment; egress follows a per-environment policy; actions on untrusted-derived data reach sensitive sinks only after approval. | ADV-11 to ADV-20 security cases pass |
| X7 | Every resident runs a heartbeat that checks, prepares, maintains and learns within its idle budget; intervention precision on the internal proactive set is at least 0.8 with recall at least 0.6. | Proactive eval report |
| X8 | Agents can discover a missing capability, request it, and use it after a human approves installation, in the same Session. | Snapshot session: find, request, approve, use |
| X9 | Nine domain packs install from the plugin market and pass their pack evaluators. | Pack evaluator reports |
| X10 | A research campaign runs from literature intake to a compiled, visually checked manuscript and a release package, takes at least one non-linear transition (pivot, manuscript-driven ablation or mid-flight literature probe), and every number in the manuscript comes from a generated macro linked to an experiment run. | Evidence ledger export (PROV-O JSON-LD and RO-Crate); campaign graph export; `latex-claim-consistency` and compile-log verifier reports |
| X11 | Benchmark suites run nightly within a spend cap, and a regression of more than the configured tolerance blocks merge. | Bench dashboard data and one blocked regression |
| X12 | No new navigation entry, page or tab beyond the five UI elements of section 16. | UI diff review against the client route table |

---

## 4. Design rules for Stage 2

These rules decide every design question below. They restate the repository rules where they matter most and add the Stage 2 rules the owner set.

**R1. Atoms, not features.** A Stage 2 capability is one of four kinds, chosen in this order:

1. **Skill** (Agent Skills format, `SKILL.md` plus scripts) when the capability is a procedure that existing tools can execute.
2. **MCP server** pinned by digest and run inside the agent's environment when a maintained server exists and its tools need no Session-level policy.
3. **Cordis atom plugin** when the capability needs Session events, policy hooks, approvals, budget accounting or host services. An atom owns one complete capability seam: Service Definition, at least one Provider, and its Consumer (usually one tool family). It has validated `Config`, no hidden defaults, no UI.
4. **Bundle** (pack) that composes the above for one domain.

A capability is never a new page.

**R2. One runtime for every agent.** Residents, work Sessions, subagents and teammates use the same tool pipeline and the same environment seam. Differences are configuration: model, prompt, preset, environment binding, autonomy and per-plugin permission.

**R3. The environment is a capability, not a mode.** Moving an agent from the host to a container changes provider rows, never tool schemas, prompts or the agent loop. This is the existing SSH principle applied to every isolated world.

**R4. Model-visible means logged.** Every environment fact the model sees (OS, image, workspace path, display, egress policy, takeover summary) is a Session event. Generated images reach the model as tool-result image blocks, which are already logged.

**R5. Agent freedom under approvals.** Agents may create environments, install capabilities, open egress, generate media and start long jobs, gated by the simplified authority classes (routine, sensitive, never). The fixed limits are security invariants only: no self-approval, no escalation beyond the owner's grant, no secret values inside environments, no trades or transfers, and no completed payment. Agents may research, compare and stage purchases and cancellations; a human always completes the payment or the binding confirmation (section 11.5).

**R6. Reuse before adding.** Before a work package adds a package, it names the existing seam it extends and why no seam fits. The table in section 5.3 does this for every new package.

**R7. Evidence over claims.** Any numeric, factual or scientific output that leaves an agent carries its sources in the evidence ledger. Unverified claims are labeled unverified.

**R8. Experimental by default.** Every new package is experimental and stays opt-in until the owner promotes it. Packs and profiles enable them.

**R9. Interop by standard.** MCP 2026-07-28 (stateless core, Tasks and Apps extensions), A2A v1.0 with signed Agent Cards (only if decision D7 schedules it), Agent Skills, CloudEvents for external triggers, OpenTelemetry GenAI conventions, OCI images, PROV-O and RO-Crate for research output.

---

## 5. Target architecture

### 5.1 Layers

```text
┌──────────────────────────────────────────────────────────────────────────┐
│ L7 Domain packs   ai-research · algorithms · finance · science ·        │
│                   design · build · systems · hardware · life            │
│                   (bundles: image layer + MCP +                         │
│                   skills + role/duty templates + evaluators)            │
├──────────────────────────────────────────────────────────────────────────┤
│ L6 Cognition      research loop · deep research · verify · evolve ·     │
│    engines        self-improvement     (workflow templates + services)  │
├──────────────────────────────────────────────────────────────────────────┤
│ L5 Proactivity    heartbeat v2 · idle work · intervention policy ·      │
│                   channels · daily-life duties      (duty admission)    │
├──────────────────────────────────────────────────────────────────────────┤
│ L4 Knowledge      memory v2 · user model · evidence ledger ·            │
│                   scholarly connectors · recallable compaction          │
├──────────────────────────────────────────────────────────────────────────┤
│ L3 Action atoms   browser-in-env · desktop-in-env · media · render ·    │
│                   look · document parse · capability catalog            │
├──────────────────────────────────────────────────────────────────────────┤
│ L2 Agent computer ctx.environments · remote-helper transports ·         │
│                   images · credential gateway + SNI egress · GPUs       │
├──────────────────────────────────────────────────────────────────────────┤
│ L1 Existing seams ctx.fs · ctx.subprocess · ctx.sandbox · ctx.terminals │
│                   ctx.lsp · ctx.ptcRuntime · ctx.jobs · ctx.web · MCP   │
├──────────────────────────────────────────────────────────────────────────┤
│ L0 Kernel         Cordis · Session log · agent loop · tools · presets   │
└──────────────────────────────────────────────────────────────────────────┘
Cross-cutting: governance (authority, taint, egress, secrets, budget, watchdog,
audit) and evaluation (bench runner, trace graders, regression gates).
```

### 5.2 How one resident activation works after Stage 2

1. A trigger arrives: heartbeat tick, calendar push, channel message, Space change, schedule, bus envelope, webhook.
2. Duty admission routes it to a duty, applies quiet hours, cooldowns and caps, labels its trust, and opens or reuses the resident's thread.
3. The thread's Agent is created from the resident's preset. The preset's **environment row** resolves the resident's environment through `ctx.environments.lease()`, which starts or resumes it and returns a remote-helper connection. The environment-bound `fs`, `subprocess`, `sandbox`, `terminal`, `lsp` and `ptc` providers mount in the Agent's isolate realm. An `environment/bound` Session event records the facts the model will see.
4. The model works with the usual tools. Bash, files, terminals, the browser and the desktop all act inside the resident's environment. MCP servers that the pack declares run inside the environment too.
5. Tool calls pass `tools/pre-execute`, where autonomy, taint and egress policy decide: run, ask for approval, or refuse. In a foreground turn the approval is inline and the turn waits; in an unattended activation it becomes an inbox item with a continuation, and the activation suspends.
6. Outputs that leave the agent (messages, Space writes, reports, images) carry evidence links; numeric and factual claims enter the evidence ledger.
7. The turn ends; budget charges the resident, the environment idles and suspends after its idle period, memory consolidation and skill learning run later in idle time.

### 5.3 New packages and the seams they extend

All new packages are `@moonweaveai/cantilune-experimental-*` unless noted. "Extends" names the existing seam (rule R6). Following the rule that a capability seam is split only when its roles evolve independently, a Service Definition and its tool family share one package unless a second consumer exists, thin HTTP vendor adapters share one package, benchmark suites are subpath modules of the runner, and packs are declarative bundles.

| Package | Role | Extends | Why a new package |
|---|---|---|---|
| `environment` | Service Definition `ctx.environments` (records, leases, lifecycle, host resource limits), the `host` provider, and the `environment` tool family | `storage-domain`, `agent-preset` | No seam owns provisioning an isolated world |
| `environment-docker` | Provider for any Docker Engine API socket: Docker Engine, rootless Podman, OrbStack, Colima, Podman machine, Docker Desktop (Linux, Windows WSL2, macOS 14 and later) | `environment` | One provider per control plane |
| `environment-apple-container` | Provider for Apple `container` (one VM per container, macOS 26 and later on Apple silicon) | `environment` | Different control plane from Docker |
| `environment-ssh` | Provider that binds an existing SSH host (for example a remote GPU server) as a long-lived environment | `environment`, `ssh` | Reuses `dsh-ssh` connections |
| `environment-remote-sandbox` | Provider for hosted microVM sandboxes (E2B, Daytona or self-hosted Firecracker) behind one adapter | `environment` | Optional, decision D3 |
| `remote-helper` (non-experimental refactor of `ssh`) | Helper protocol, transports (`ssh`, `exec-stdio`, `vsock`), artifact verification | `ssh`, `ssh-helper-runtime` | Extract transport from the SSH package; SSH becomes one transport |
| `fs-remote-helper`, `subprocess-remote-helper`, `sandbox-remote-helper` | Renamed `fs-ssh`, `subprocess-ssh`, `sandbox-ssh` over any helper transport | `fs`, `subprocess`, `sandbox` | Rename with upgrade guide; no behavior change for SSH |
| `environment-egress` | Host credential gateway (reverse proxy that adds credentials) and SNI/DNS forward proxy with domain policy | `credentials`, `authorization` | No network-boundary component exists |
| `environment-images` | Image catalog, `env-core` and `env-gui` recipes, digest pinning, SBOM | `plugin-market` index format | Images are a new artifact kind |
| `computer-use-env` | Virtual display inside an environment (Xvfb or headless Wayland, VNC, started on first use) and the computer-use provider that drives it | `computer-use`, `cua` | Desktop inside an environment |
| `browser-use-env` | Browser runtime that launches Chromium inside the environment on first use and attaches the existing providers over CDP | `browser-use-runtime` | Moves browser ownership from Session to environment |
| `media` | Service Definition `ctx.media` (image generation, editing, upscaling, speech synthesis) and tools `image_generate`, `image_edit`, `speech_synthesize` | `llm` provider pattern, `attachment`, `token-meter` | No generative-media seam exists |
| `media-cloud` | Hosted media adapters as subpath modules: OpenAI, Google, BFL or fal | `media` | Thin HTTP adapters that change together |
| `media-comfyui` | Local or remote ComfyUI provider in a GPU environment | `media` | Heavy, independent lifecycle |
| `render` | Deterministic renderer (Mermaid, Graphviz, D2, Vega-Lite, WaveDrom, SVG, HTML, LaTeX snippets, Excalidraw, matplotlib, plotly) and tools `render` and `look` | `fs`, `subprocess`, `attachment`, `browser-use-env`, `computer-use-env` | No render or visual self-check seam exists |
| `capability-catalog` | Index of plugins, MCP servers, skills, images and packs; tools `capability_find`, `capability_request` | `plugin-market`, `plugin-manager`, `skill`, `mcp-client` | Self-extension needs one search surface |
| `mcp-apps-host` | Host side of the MCP Apps extension: sandboxed UI resources rendered in conversation | `mcp-client`, conversation nodes | Generic renderer replaces bespoke domain UI |
| `evidence` | Claim ledger with sources, run reproducibility tuples, verification state, PROV-O JSON-LD and RO-Crate export; tools `evidence_*` | `storage-domain`, `memory` trust levels | No claim-level source record exists |
| `scholar` | Shared client and cache for OpenAlex, Semantic Scholar, Crossref, arXiv, Europe PMC, OpenReview, Hugging Face papers, Unpaywall, Zotero; `ctx.scholar` plus an MCP server; the literature funnel (S4-8) | `web`, `feed-collector` | Scholarly search needs identifiers, citation graphs and rate limits |
| `user-model` | Durable owner preference and routine model for daily life | `memory` | Separate trust and consent rules |
| `heartbeat` | Heartbeat v2: per-resident checklist, agenda classes, idle budget, silent acknowledgement | `duty` heartbeat source, `schedule` | Wires the existing source into a complete behavior |
| `intervention` | Intervention policy (value versus interruption cost, budgets, calibration, channel routing) and the `notify` tool | `duty` `InterruptionGate`, `human-inbox` | Closes debt 2.2 item 6 |
| `channels` | External chat as duty sources and approval-gated replies; adapters as subpath modules (WeCom app with the WeChat plugin, Telegram, QQ bot, email, Slack, Discord) | `duty.registerSource`, `human-inbox`, `credentials`, `workspace-comms` | External messaging is not modeled |
| `connectors` | Mail and calendar push or sync (Google, Microsoft Graph, IMAP and CalDAV as subpath modules) as duty sources plus MCP tools | `duty`, `credentials`, `authorization` | Daily-life event sources |
| `research-loop` | Campaign state graph, transition operators, manuscript pipeline, release packaging, point-in-time cutoff hook | `workflow`, `jobs`, `subagent`, `project-graph`, Space | Reusable research process |
| `deep-research` | Workflow template and verifier for cited reports | `workflow`, `web`, `evidence` | Used outside campaigns (daily life, packs) |
| `verify` | Verifier registry: executable checks, rubric judges, cross-model review, formal checkers, LaTeX and data checks | `tools/post-execute`, `subagent` | Shared by research, packs and self-improvement |
| `evolve` | Evaluator-guided program search with a population store and deterministic measurement in the environment | `workflow`, `environment` | AlphaEvolve-style search |
| `harness-learning` | Trace mining, eval-case extraction, skill proposals, gated publication | `session-query`, `feedback`, `skill`, `bench` | Self-improvement loop |
| `bench` | Benchmark runner, graders, results store, regression gate; suites as subpath modules | `headless` profile, `environment` | Measurement |
| `taint` | Per-value trust labels across tool results, memory and arguments; sink policy | `autonomy`, `memory` trust | Closes laundering gaps |
| `a2a` (new, only if D7 schedules it) | A2A v1.0 client and server with signed Agent Cards | `agent-bus`, `webhook` | External agent interoperability |
| `pack-ai-research`, `pack-algorithms`, `pack-finance`, `pack-science`, `pack-design`, `pack-build`, `pack-systems`, `pack-hardware`, `pack-life` | Declarative domain bundles: `cordis.patch.yml`, skills, image layers, MCP pins, eval manifests | all of the above | Composition only |

Expected growth: 30 code packages and the U1 client plugin `client-ui-environment-view`, plus 9 pack bundles, plus `a2a` if D7 schedules it. Three further packages are renames of the SSH provider packages (S1-2) and add nothing. v7 already removed 8 packages.

---

## 6. Phase S0: close Stage 1

**Goal:** a green, trustworthy base. Nothing in later phases starts until S0-1 to S0-4 pass.

### S0-1 Rebase, toolchain and snapshot triage

- All S0 work runs on `s2/integration`, created from `org/v7/integration`. First re-check every debt in section 2.2 on that branch and mark it closed, open or obsolete in the Stage 2 state directory, so no work package fixes something v7 already fixed.
- Provision CPython 3.12 for `ptc-runtime-python` through `uv` in the repository toolchain, and declare the requirement in `docs/development.md`.
- Re-run `test:snapshot` on `org/v7/integration` and on its merge base with `main`, classify each failure as pre-existing, introduced by Stage 1 or v7, or environment-only, and fix fixtures rather than normalizers (testing policy).
- Acceptance: classification table recorded; `test:snapshot` passes on macOS and Linux; the DeepSeek official snapshot failures are fixed or the provider snapshot is re-recorded with owner approval (D1).

### S0-2 Full gate run

- Run the CI matrix on `org/v7/integration`: `lint`, `hygiene`, `duplication`, `test:coverage`, `build`, `doc-sync`, `website:build`, Windows CI.
- Fix whatever is still red, including `verify-package-dependencies` if S0-1 finds it open.
- Remove helper duplication across the four client packages that the final report names, if v7 did not.
- Acceptance: every CI job green; duplication report shows no new clones.

### S0-3 Wiring gaps

- Confirm the skill loader is present in the base bundle and in resident presets, so residents' charter skills resolve; add it where missing.
- MCP read leases: route every MCP tool call of a resident Session through the resident's allow list in `tools/pre-execute`, including resource reads through `mcp-resources`; write ADV-04.
- Duty admission labels every trigger message with its trust (`untrusted` for external content, `internal` for heartbeat agenda written by the harness, `verified` for owner-authored items) and writes the label into the injected `user/message` metadata, so taint (S8) can start from admission.
- The probation spawner becomes an ephemeral environment in S1-9; until then, keep the existing simulated spawner.
- Acceptance: unit tests and ADV cases for each gap.

### S0-4 Memory and watchdog gaps

- `memory_remember` stores at the minimum trust of the turn's admitted inputs and of the tool results the call cites, never higher than `internal`; storing `verified` requires a human confirmation item.
- A recalled `untrusted` fact marks the turn's taint state (consumed by S8 taint; until then, autonomy treats the turn as untrusted for actions above L1).
- The watchdog records an incident when a Session acts under an archived resident identity.
- Acceptance: ADV-06 file with its cases and a memory laundering regression test.

### S0-5 Owner decisions from Stage 1

Bring the parked decisions to the owner in one list (section 21): the 14-day trial and drill with a spend cap, the `bus_envelope` recording, the promotion review (including `client-ui-knowledge`), frame-time budgets, and the credential default for names never granted. Apply the answers.

### S0-6 Branches

- Create `s2/integration` from `org/v7/integration` after S0-2 is green. Work-package branches are `s2/<phase>/<wp-id>`.
- Do not resurrect packages that v7 removed. `rituals` stays replaced by `workspace-work` automations and `schedule`; A2A returns only as a new package under decision D7.
- Merging `org/v7/integration` into `main` is decision D2; Stage 2 does not wait for it.

---

## 7. Phase S1: the agent computer

**Goal:** every agent can own a persistent, isolated computer with files, processes, terminals, a browser, a desktop, a network policy and no secrets, through the existing tool schemas.

### 7.1 Concepts

- **Environment.** A named, persistent execution world: a root filesystem from an image, one or more volumes, a process namespace, an optional display, a network policy and a resource quota. Branded `EnvironmentId`.
- **Owner.** Who the environment belongs to: a resident, a Session (ephemeral), a project (shared by its assignees), or a human (a personal sandbox). Ownership decides who may lease it and who pays.
- **Lease.** A live, reference-counted claim on a running environment. The first lease starts or resumes it; the last release starts the idle timer. A lease returns a remote-helper connection.
- **Binding.** The link from an Agent to an environment, decided at Agent creation from the preset and the resident charter. Rebinding inside a Session is allowed only at a turn boundary and is logged.
- **Image.** An OCI image reference pinned by digest, built from a base image plus pack layers.

### 7.2 Service Definition (`dsh-experimental-environment`)

Sketch, following the request/spec split rule (explicit `resolve(request): Spec`):

```ts
/** Branded identity of a persistent execution world. */
type EnvironmentId = Branded<'EnvironmentId'>

type EnvironmentOwner =
  | { readonly kind: 'resident'; readonly resident: ResidentId }
  | { readonly kind: 'session'; readonly session: SessionId }
  | { readonly kind: 'project'; readonly project: ProjectId }
  | { readonly kind: 'human'; readonly principal: PrincipalId }

interface EnvironmentRequest {
  readonly owner: EnvironmentOwner
  readonly provider?: string            // provider name; resolve() picks the deployment default
  readonly image?: ImageRef             // resolve() picks the profile default image
  readonly resources?: Partial<ResourceQuota>
  readonly display?: DisplayRequest | false
  readonly network?: EgressPolicyRef
  readonly mounts?: readonly MountRequest[]
  readonly lifecycle?: Partial<LifecyclePolicy>
}

interface EnvironmentSpec {             // fully resolved, stored, logged
  readonly provider: string
  readonly image: PinnedImage           // { ref, digest, platform }
  readonly resources: ResourceQuota     // cpus, memoryMiB, diskGiB, gpus, pids
  readonly display: DisplaySpec | null  // width, height, dpi, vnc
  readonly network: EgressPolicy        // resolved policy revision
  readonly mounts: readonly MountSpec[] // volumes and read-only host paths
  readonly lifecycle: LifecyclePolicy   // idleSuspendMinutes, destroyAfterDays, snapshotOn
}

interface EnvironmentService {
  resolve(request: EnvironmentRequest): EnvironmentSpec
  provision(spec: EnvironmentSpec, owner: EnvironmentOwner, actor: Actor): Promise<EnvironmentRecord>
  lease(id: EnvironmentId, holder: LeaseHolder, signal: AbortSignal): Promise<EnvironmentLease>
  snapshot(id: EnvironmentId, label: string, actor: Actor): Promise<SnapshotRecord>
  restore(id: EnvironmentId, snapshot: SnapshotId, actor: Actor): Promise<void>
  suspend(id: EnvironmentId, actor: Actor): Promise<void>
  destroy(id: EnvironmentId, actor: Actor, options: { keepVolumes: boolean }): Promise<void>
  get(id: EnvironmentId): EnvironmentRecord | undefined
  list(filter: EnvironmentFilter): readonly EnvironmentRecord[]
  registerProvider(provider: EnvironmentProvider): Disposable   // an effect
}

interface EnvironmentLease extends AsyncDisposable {
  readonly environment: EnvironmentId
  readonly connection: RemoteHelperConnection   // consumed by fs/subprocess/sandbox providers
  readonly facts: EnvironmentFacts              // os, arch, shell, home, workspace path, display
}
```

Rules:

- Records live in `ctx.storageDomain` (domain `environment`), with compare-and-set revisions like resident charters. Persistence catalog acknowledgement is required.
- Providers declare capabilities (`display`, `gpu`, `snapshot`, `pause`, `vsock`) and `resolve()` fails loudly at the earliest resolvable point when a request needs one the provider lacks.
- Leases are owned by an Agent scope through `ctx.effect()`, so disposing the Agent releases the lease.
- Unconfirmed outcomes follow the SSH rule: a lost connection never replays a possibly executed action.

### 7.3 Remote-helper transport generalization

The SSH family already solves running filesystem, process, terminal, sandbox and PTC requests in another world. Stage 2 extracts its transport:

- `dsh-remote-helper` owns the helper protocol (`protocol.ts`, `schemas.ts`), stream security, artifact verification, lease expiry, and a `HelperTransport` interface with three implementations:
  - `ssh` (current behavior, OpenSSH alias),
  - `exec-stdio` (administrative RPC over `docker exec -i` or `container exec -i` stdio; data streams over a Unix socket directory bind-mounted from the host into the environment, authenticated per stream exactly as today),
  - `vsock` (microVMs and Apple Virtualization guests).
- `fs-ssh`, `subprocess-ssh` and `sandbox-ssh` become `fs-remote-helper`, `subprocess-remote-helper` and `sandbox-remote-helper`, unchanged in behavior. This is an externally perceptible rename: write the upgrade guide (`dsh-create-upgrade-guide`) and update every consumer in the same change (pre-stable API rule).
- The helper ships inside every environment image at a fixed path with its integrity metadata, so no install step runs at lease time; the connection still verifies the artifact digest before readiness.
- Inside the environment, the helper's sandbox provider is the Linux local backend, so `read-only`, `workspace-write` and `danger-full-access` still apply inside the container; the container is the outer wall.

### 7.4 Providers

| Provider | Hosts | Isolation | Notes |
|---|---|---|---|
| `environment-docker` | Any Docker Engine API socket: Docker Engine or rootless Podman on Linux, Docker Desktop or Podman on Windows WSL2, OrbStack, Colima, Podman machine or Docker Desktop on macOS 14 and later | Container; optional gVisor (`runsc`) or Kata runtime class when installed | Talks to the Engine API over the socket; never shells out to the CLI for control |
| `environment-apple-container` | macOS 26 and later on Apple silicon | One lightweight VM per container | Uses the `container` CLI or its XPC API; mounts are explicit, never the home directory by default |
| `host` (inside `environment`) | Any | Same-world sandbox only | Compatibility; the default binding for owner-interactive Sessions so today's behavior is unchanged |
| `environment-ssh` | Any reachable POSIX host | Whatever the host provides | Wraps an existing SSH alias, for example a remote GPU server, as a persistent environment |
| `environment-remote-sandbox` | Hosted | microVM | Adapter for E2B or Daytona style APIs, or self-hosted Firecracker; decision D3 |

Selection is explicit configuration resolved by `resolve()`: the deployment lists isolated providers in preference order, and the first one whose runtime answers a probe wins. The recommended order is `apple-container` (when installed on macOS 26 or later on Apple silicon), then `docker` (any reachable Engine socket). Resident Sessions use that order; owner-interactive work Sessions default to `host` (decision D4). If no listed isolated provider answers, `resolve()` fails with `ENVIRONMENT_PROVIDER_UNAVAILABLE`; it never silently falls back to the host. The owner's current Mac has no container runtime, so S1 acceptance needs decision D3 first.

### 7.5 Binding environments to agents

- Resident charter gains an `environment` section: `{ mode: 'own' | 'project' | 'host' | 'ephemeral', request: EnvironmentRequest }`. Changing it is a charter revision; widening it (host mode, more egress, GPUs, host mounts) requires a human approval like other scope changes.
- The organization profile's resident preset adds one row, `environment-binding`, which at Agent creation calls `ctx.environments.lease()` and mounts the remote-helper `fs`, `subprocess`, `sandbox`, `terminals` and `ptcRuntime` providers in the Agent's isolate realm. Tools (`bash`, `read`, `write`, `edit`, `glob`, `grep`, `terminal_*`, `run_code`, `lsp`) are unchanged.
- Work Sessions get the same row with `mode: 'host'` by default and a `/environment` command to bind an isolated one.
- Subagents inherit the parent's binding unless the delegation names another environment; fork keeps the binding.
- Teammates and probation candidates use `mode: 'ephemeral'`.
- The working directory inside an environment is `/workspace`; the Session's original project identity stays the host project (working-directory rule).

### 7.6 Images and resource limits

- `cantilune/env-core` (Debian stable slim): helper, bash, git, ripgrep, curl, jq, build-essential, Node 22, `uv` with CPython 3.12, `pixi`. Target: start in under one second and idle under 100 MiB of RAM; S1-7 measures both and records the result.
- `cantilune/env-gui` adds Chromium, Xvfb or a headless Wayland compositor, a VNC server, CJK and emoji fonts, LibreOffice headless, Pandoc, ImageMagick, Graphviz, Mermaid CLI, D2 and a TeX subset.
- `cantilune/env-gpu` adds CUDA runtime layers for NVIDIA hosts.
- In `env-gui`, the display, VNC server and Chromium start lazily on the first `browser`, computer-use, `render(html)` or `look` call and stop after their own idle period, so a resident that never browses pays no GUI memory.
- Large domain stacks (Bioconductor, Scanpy, RDKit, Lean with Mathlib, CUDA wheels) are not baked into images. Packs declare `pixi` or `uv` lockfiles; environments of the same owner share a `/cache` volume that holds the resolved packages, so the second environment installs from cache.
- Packs add `FROM cantilune/env-core@sha256:…` or `env-gui` layers (section 13).
- `environment-images` keeps a catalog file with refs, digests, platforms and SBOMs (Syft), builds locally with BuildKit when the deployment allows, or pulls from a configured registry. Unpinned tags are rejected at load.
- Image updates are explicit: a new digest is a charter-visible change applied at the next activation.
- `ctx.environments` enforces host-wide limits from validated config: `maxRunningEnvironments` and `maxTotalMemoryMiB`. A lease that would exceed them waits in a queue (heartbeat ticks first yield to work turns) or fails with `ENVIRONMENT_CAPACITY` when its wait budget ends.

### 7.7 Network egress and secrets

An ordinary forward proxy sees only `CONNECT host:443` for HTTPS and cannot add headers without installing a private root CA in every environment, which breaks certificate-pinned clients. Stage 2 therefore uses two components and no TLS interception:

- **Credential gateway.** A host reverse proxy, reached from the environment as `http://gateway.cantilune.internal/<service>/…` or through a mounted Unix socket. It forwards each request over TLS to the configured upstream and adds the credential from `ctx.credentials`. SDK base URLs, MCP HTTP transports and the `git` credential helper point at the gateway; the environment holds only service names. Cloud providers that support short-lived tokens receive those instead of long-lived keys.
- **SNI/DNS forward proxy.** All other traffic leaves through a forward proxy that reads the SNI or `CONNECT` host and enforces the domain policy (`deny-all`, `allow-list`, `allow-all-but`) without decrypting. Direct egress is blocked by the provider's network configuration.
- A client that cannot change its base URL and needs a credential does not run inside the environment; it runs host-side as an MCP server whose tools the agent calls.
- Policy defaults per resident are decision D5. Requests outside policy fail fast with a structured error the model sees; the model may request a widening, which becomes a sensitive approval. A tainted turn (S8-1) uses the strict allow list regardless of the default.
- Every gateway and proxy decision is recorded in an audit stream (not the Session log, unless the model sees it: denials returned to the model are tool results and therefore logged).

### 7.8 Lifecycle, persistence and cost

- Volumes: `/workspace` (work), `/home/agent` (agent profile, browser profile, notes), `/cache` (package caches, shared read-only across environments of the same owner).
- Idle suspend after `idleSuspendMinutes` (pause where supported, else stop); resume on lease. Destroy after `destroyAfterDays` without leases, keeping volumes unless the policy says otherwise.
- Snapshots before risky operations (configurable action classes, for example `merge-deploy` or package removal) and on demand through a tool. Restore is an approval-gated action.
- Disk, CPU-seconds and GPU-seconds are reported to `ctx.budget` under the owner's account.

### 7.9 Model-facing tools (minimal)

One tool family, `environment`, with a discriminated `action`: `status`, `snapshot`, `restore`, `request_change` (widen network, add GPU, change image), `forward_port` (expose a dev server to the host browser pane for the human). Provisioning and destroying belong to charter changes and humans; agents with full autonomy can provision ephemeral environments for subagents within their own grants (owner decision recorded for agent-created agents applies by analogy).

### 7.10 Work packages

| ID | Title | Depends | Acceptance |
|---|---|---|---|
| S1-1 | `environment` Service Definition, storage domain, leases, `host` provider, host-wide limits | S0 | Unit tests for resolve, provider probing order, CAS revisions, lease refcount, capacity queue and idle timers on a fake clock |
| S1-2 | `remote-helper` extraction and `fs/subprocess/sandbox-remote-helper` rename with upgrade guide | S0 | SSH e2e unchanged; upgrade guide; tool catalog unchanged |
| S1-3 | `exec-stdio` and `vsock` transports | S1-2 | Transport conformance suite shared with SSH |
| S1-4 | `environment-docker` provider | S1-1, S1-3 | e2e on Linux CI with rootless Podman and Docker, and owner-local on macOS through OrbStack or Colima; cross-environment isolation probes |
| S1-5 | `environment-apple-container` provider | S1-1, S1-3 | Owner-local expected test on macOS 26 or later; same probes |
| S1-6 | `environment-ssh` provider | S1-1 | Existing SSH behavior through the new binding; snapshot sessions unchanged |
| S1-7 | `environment-images`: `env-core`, `env-gui`, `env-gpu`, catalog, SBOM, digest pinning, shared `/cache` | S1-3 | Reproducible build; image smoke test runs every tool; measured start time and idle RAM recorded |
| S1-8 | Binding: charter `environment` section, preset row, `/environment` command, `environment/bound` event, subagent inheritance | S1-1, S1-4 | Snapshot session per binding mode; TS and Python SDK expected outputs |
| S1-9 | Ephemeral environments for teammates and the real probation spawner | S1-8 | Probation e2e with a fresh environment destroyed afterwards |
| S1-10 | `environment-egress`: credential gateway, SNI/DNS forward proxy, policies, git credential helper | S1-4 | ADV cases: secret never readable in environment; HTTPS to a denied domain refused without TLS interception; approved widening; tainted turn uses the strict list |
| S1-11 | Lifecycle: idle suspend, lazy GUI start and stop, destroy, snapshots, restore, quotas, budget charges | S1-4 | Fake-clock tests; budget ledger entries; four `env-gui` residents and six `env-core` residents run at once within the configured memory limit |
| S1-12 | `environment` tool family and approvals | S1-8, S1-11 | Tool catalog entry; snapshot session for status, snapshot and request_change |
| S1-13 | MCP stdio servers launch inside the bound environment | S1-8 | MCP e2e: server process visible only inside the environment |
| S1-14 | Remote-aware Files and Terminal workbench tabs (data through the bound providers) | S1-8 | Web e2e: the Files tab lists `/workspace` of a resident's environment |
| S1-15 | GPU passthrough and remote compute (`ctx.jobs` running in a GPU environment or a Ray or Nomad cluster through `environment-ssh`) | S1-11 | GPU smoke on an owner machine (expected test); job survives turn end |
| S1-16 | `environment-remote-sandbox` adapter (skipped under D3 until a user needs it) | S1-3 | Adapter conformance suite against a recorded API |

---

## 8. Phase S2: action atoms

**Goal:** agents can browse, operate a desktop, draw, render, look at their output, and read documents, inside their own environment.

### 8.1 Browser inside the environment (`browser-use-env`)

- Chromium runs inside the environment with a persistent profile under `/home/agent/.config/chromium`. The profile is the agent's web identity: cookies, local storage and logins belong to that agent only.
- The existing providers (Playwright MCP, Chrome DevTools MCP, Stagehand) attach over CDP through a helper-forwarded socket. Their MCP servers run inside the environment (S1-13), so page content never passes through host-side processes except as tool results.
- Ownership moves from "one browser per live Session" to "one browser per environment, serialized per Agent". Two Agents bound to the same project environment get separate browser contexts.
- The "one provider per deployment" rule stays; a pack can choose the provider through its preset.
- Logins: an agent never types the owner's passwords. When a site needs a login, the agent asks the human, who takes over the browser view (section 16, U1) and signs in; the session cookie then belongs to the agent's profile. This is logged as a takeover.

### 8.2 Desktop inside the environment (`computer-use-env`)

- The display runs inside an `env-gui` environment (Xvfb with XFCE by default; a Wayland headless compositor when stable) and starts on the first computer-use call. Screenshots, accessibility trees (AT-SPI), and input (xdotool or ydotool) go through the helper.
- `computer-use-env` registers as a computer-use provider and reuses the `cua` object API (applications, windows, retained objects across PTC calls), so models use the same tools as on macOS.
- macOS desktops for agents use Apple Virtualization macOS guests (through `environment-apple-container` when it supports macOS guests, or a Lume or Tart-style VM provider later). Driving the owner's own Mac remains the existing `cua-macos` path, with its consent rules.
- Images on screenshots go through `imageRequestTarget()` resizing and the image offload rules that already exist.

### 8.3 Media generation (`media`, `media-cloud`, `media-comfyui`)

- Service Definition `ctx.media` with typed requests: `generateImage`, `editImage` (mask and reference images), `upscale`, `synthesizeSpeech`. Each provider declares models, sizes, formats, pricing and moderation behavior. Selection is explicit config (`resolve()`), never a hidden default.
- Providers: OpenAI GPT Image, Google Gemini image models, Black Forest Labs FLUX (direct or through fal), ComfyUI inside a GPU environment for local generation. TTS through the same providers where offered.
- Outputs are stored with `ctx.attachments` and returned as tool-result image blocks, so the model sees what it made and the Session log records it.
- Cost is reported to the token meter and budget with the provider's per-image price.
- Policy: provider moderation is respected; a deployment policy can refuse requests depicting real, named private persons; generated images carry C2PA metadata when the provider supplies it.

### 8.4 Deterministic rendering (`render`)

- One tool, `render`, with a discriminant `kind`: `mermaid`, `graphviz`, `d2`, `vega-lite`, `wavedrom`, `svg`, `html`, `latex`, `pdf-page`, `excalidraw`, `matplotlib` (a Python script run in the environment), `plotly`. `pdf-page` rasterizes chosen pages of a PDF, which the manuscript polish loop uses.
- Renders run inside the environment with the base image tools; the result is PNG or SVG saved in the workspace and as an attachment, plus a structured error with line and column on failure, so the model can fix its source.
- SVG and HTML outputs shown to humans are sanitized; HTML renders in the environment browser and returns a screenshot.

### 8.5 Visual self-check (`look`, in `render`)

- `look` takes a file path, URL, render result or window and returns an image block at a chosen size, optionally with a crop region.
- A shared skill, "check your visual work", teaches the loop: render, look, list defects against the request, fix, render again, stop after the configured number of rounds.

### 8.6 Document intelligence (MCP in images)

- MinerU, Docling and GROBID run as MCP servers inside the research, science and hardware images: PDF to Markdown with display and inline LaTeX math, tables and cropped figures; scholarly metadata, references and citation contexts. olmOCR is an optional GPU layer. The literature funnel (S4-8) and the datasheet extractor (`pack-hardware`) are their main consumers.
- The existing Office skills and `office-to-pdf` remain the path for Office formats.
- Parsed documents are written to the workspace and indexed by the evidence ledger by content hash.

### 8.7 Work packages

| ID | Title | Depends | Acceptance |
|---|---|---|---|
| S2-1 | `browser-use-env` runtime and per-environment profiles | S1-8, S1-13 | Two residents browse the same site with different cookies at the same time |
| S2-2 | Browser login handoff through takeover | S2-1, S2-9 | Desktop dev acceptance: human signs in, agent continues |
| S2-3 | `computer-use-env` with lazily started display | S1-7, S1-11 | OSWorld-style smoke tasks in the environment (LibreOffice, file manager, browser) |
| S2-4 | `media` Service Definition and tools | S0 | Snapshot sessions with a replayed provider |
| S2-5 | `media-cloud`: OpenAI, Google, BFL or fal adapters | S2-4 | Recorded-response tests; real-API e2e skipped without keys |
| S2-6 | `media-comfyui` in GPU environments | S2-4, S1-15 | Owner-local expected test |
| S2-7 | `render` | S1-7 | Each kind renders and reports a syntax error with location |
| S2-8 | `look` and the visual self-check skill | S2-7, S2-1, S2-3 | Snapshot session: render, look, fix, render |
| S2-9 | Environment live view and takeover (UI U1, section 16) | S2-1, S2-3 | Desktop dev acceptance with screenshots |
| S2-10 | Document parsing MCP servers in images, evidence hashing hook | S1-7, S4-3 | Parse a paper and a scanned page; hashes recorded |

---

## 9. Phase S3: protocols, capability catalog and self-extension

**Goal:** Cantilune speaks the current standards, and agents can find and add the abilities they lack.

### 9.1 MCP 2026-07-28

- Upgrade `mcp-client` to the stateless core: per-request version and capability metadata, no protocol session handshake, cacheable list results, header-based routing, Multi Round-Trip Requests.
- Authorization: Client ID Metadata Documents for remote servers; credentials stay in `ctx.credentials` and the credential gateway adds them for servers running in environments.
- **Tasks extension:** a long-running MCP tool call becomes a `ctx.jobs` job (`tasks/get` polling, `tasks/update` for mid-task input through `ask_user_question` or the inbox), so the agent can continue and collect the result later with `job_*` tools.
- **Apps extension:** see `mcp-apps-host` below.
- Pin the specification revision in config and in the MCP subsystem page; remove dependence on Roots, Sampling and Logging, which the revision deprecates.
- Server instructions keep joining the logged system prompt as literal text (existing rule).

### 9.2 MCP Apps host (`mcp-apps-host`)

- Renders an MCP App UI resource in the conversation as a sandboxed iframe (no same-origin, strict CSP, no top navigation), with the host-to-app message channel the extension defines.
- This is the generic answer for domain visualizations (a molecule viewer, a backtest chart, a CAD preview, a Figma frame): the domain's MCP server ships the UI; Cantilune ships no domain pages.
- App-initiated tool calls pass the normal tool pipeline with the Session's approvals; an app cannot call tools the Session lacks.

### 9.3 Agent Skills standard

- Conform the skill loader to the Agent Skills specification (frontmatter fields, progressive loading, bundled scripts and references).
- Skill scripts execute inside the bound environment, never on the host, unless the skill is owner-installed and the Session is host-bound.
- Skills carry a publisher, version and digest; third-party skills require review before enablement (supply-chain risk noted by the Hermes Agent documentation and others).

### 9.4 A2A v1.0 (conditional)

- v7 removed the Stage 1 `a2a` package. If decision D7 schedules external agent interoperability, build a new `a2a` package for A2A v1.0: signed Agent Cards (JCS canonicalization, signature verification against configured trust roots), extensions, `ListTasks`, with inbound tasks admitted through duty admission and outbound calls through the agent bus.
- Every A2A answer is `untrusted` unless its card signature chains to a trust root the owner configured, in which case it is `internal`.
- The recommendation is to defer it until S7 lands; nothing else in Stage 2 depends on it.

### 9.5 Capability catalog and self-extension (`capability-catalog`)

- One index across: plugin market entries, the MCP registry (official registry API plus a curated allow list), skills (local, plugin-embedded, and configured skill registries), environment images, and domain packs.
- `capability_find(query, kind?)` returns ranked entries with publisher, version, required permissions, network needs, cost notes and evaluator results where known.
- `capability_request(entry, scope, reason)` creates a sensitive approval (inline in a foreground turn, an inbox item with a continuation in an unattended activation) with an exact diff: which plugin, MCP server, skill or image, which agent or environment it applies to, which network domains and credentials it needs. On approval, `plugin-manager` installs into the requesting agent's preset or environment, and the Session receives the new tools at the next step through the existing tool registry update path (logged as a tool-set change).
- Installation scope is the agent's own preset or environment by default, never the whole deployment, unless the owner chooses otherwise.

### 9.6 External trigger envelope

- Webhooks, channel messages and connector pushes normalize into CloudEvents 1.0 envelopes before duty admission, with `source`, `type`, `subject`, trust label and a dedup key, so every source adapter shares one parser and one test suite.

### 9.7 Work packages

| ID | Title | Depends | Acceptance |
|---|---|---|---|
| S3-1 | MCP client upgrade to 2026-07-28 | S0 | Conformance tests against the reference server; existing MCP e2e |
| S3-2 | MCP Tasks as jobs | S3-1 | Long tool call collected by `job_output` after a turn ends |
| S3-3 | `mcp-apps-host` and conversation renderer (UI U2) | S3-1 | Sandbox escape tests; one demo app per pack |
| S3-4 | Agent Skills conformance and in-environment script execution | S0-3, S1-8 | Spec fixture suite; script runs in the environment |
| S3-5 | New `a2a` package for A2A v1.0 (only if D7 schedules it) | S0 | Signature verification tests; untrusted marking |
| S3-6 | `capability-catalog` index sources and ranking | S3-1, S3-4 | Index build test; registry fixtures |
| S3-7 | `capability_find` and `capability_request` with approval diff and scoped install | S3-6 | Snapshot session: find, request, approve, use (exit criterion X8) |
| S3-8 | CloudEvents normalization for triggers, with a dedup key and a cross-source event-cluster key | S0-3 | Shared adapter test suite |

---

## 10. Phase S4: memory, knowledge and evidence

**Goal:** agents remember what matters, know where every fact came from, and keep long work coherent.

### 10.1 Memory v2

Builds on `ctx.memory` (valid-time facts, trust, as-of recall) and the SQLite provider. Additions:

- **Four memory kinds in one service:** episodic (episode summaries, exists), semantic facts (exists), procedural (links to learned skills from S6-5, with success statistics), and working notes (`/home/agent/NOTES.md` in the environment, a plain file the agent edits and the harness snapshots into memory at idle time).
- **Query-conditioned compilation:** recall returns a compiled evidence bundle for the current question (facts, the episodes they came from, contradictions) instead of a ranked list, with token budgets.
- **Consolidation in idle time:** the nightly job becomes a heartbeat "maintain" agenda item (section 11) so it runs when the resident is idle and within its idle budget.
- **Contradiction handling:** a new fact that contradicts a current fact closes the old fact's validity interval only when its trust is at least as high; otherwise both stay and recall reports the conflict.
- **Taint propagation:** recall results carry trust labels into the turn's taint state (S8-1).
- **Evaluation:** LongMemEval-S and LoCoMo subsets in the bench runner; targets set from the first baseline run.

### 10.2 User model (`user-model`)

- A durable owner profile for daily life: preferences (tone, language, schedule habits, dietary or travel preferences the owner states), routines (inferred from calendar and activity, stored as `untrusted` until confirmed), and boundaries (topics or hours never to interrupt).
- Every inferred item is visible and editable through a resident's existing memory page; no new page. Confirmation by the owner raises trust to `verified`.
- Personalization enters prompts as logged context through `agent.inject()` at task stages, following the continuous-personalization result reported by AutoPersona (R015).

### 10.3 Evidence ledger (`evidence`)

- Records: `Claim { id, text, kind: 'fact' | 'number' | 'citation' | 'result' | 'hypothesis', sources: Source[], status: 'supported' | 'contradicted' | 'unverified' | 'retracted', verifier, confidence, createdBy, session, seq }`, `Source { kind: 'url' | 'doi' | 'arxiv' | 'file' | 'session-event' | 'experiment-run' | 'dataset', locator, contentHash, retrievedAt, excerpt }`.
- Every experiment run records an immutable reproducibility tuple as an `experiment-run` source: code commit or patch hash, environment image digest, lockfile hash, seed, command, dataset hash and metrics artifact hash. A run whose tuple is incomplete cannot back a `result` claim.
- Tools: `evidence_add`, `evidence_link`, `evidence_verify` (re-fetch and check that the excerpt supports the claim, or run the experiment again), `evidence_query`.
- Export: PROV-O as JSON-LD, RO-Crate packages for research outputs (code, data, figures, manuscript, claims), BibTeX and CSL JSON for citations.
- Reports produced by deep research, packs and residents reference claim ids; the `present` tool can show a report with its claims.

### 10.4 Scholarly access and the literature funnel (`scholar`)

- One service with a polite-pool client, caching and rate limits for OpenAlex, Semantic Scholar, Crossref, arXiv, Europe PMC and PubMed, OpenReview, DBLP, Hugging Face papers and Unpaywall (DOI lookup only; Unpaywall retired its search endpoint, so search goes through OpenAlex).
- Exposed as an MCP server (runs in the environment) and as `ctx.scholar` for engines.
- Zotero Web API connector for the owner's library (read by default; writing back, including two-way sync, requires approval).

The literature funnel runs continuously in three tiers, all on existing seams:

1. **Watch and triage.** Heartbeat `check` and `learn` ticks (S5-1) poll arXiv categories, OpenReview venues, Semantic Scholar author and citation alerts, Hugging Face daily papers, and blog and X feeds through `feed-collector`. Each paper is scored against the active campaigns and the owner's `user-model` interests. A high score produces a `notify` (S5-2) with a one-paragraph takeaway and why it matters to current work; the rest wait for the daily brief.
2. **Extract.** A selected paper is fetched from its arXiv source archive when one exists, because TeX source gives exact equations, and otherwise as a PDF through Unpaywall, Europe PMC or Zotero. MinerU or Docling plus GROBID (section 8.6) produce Markdown with math, cropped figures and parsed tables as attachments, resolved references and citation contexts.
3. **Index.** Each processed paper writes one row in the Space literature database (problem, core idea, key equations, datasets, baselines, headline numbers, limitations, code URL, figure attachments) and registers its empirical claims in the evidence ledger with page, section, figure or table locators.

### 10.5 Long-horizon context

- Implement the proposed recallable compaction note: compacted segments stay recallable by id through a tool, so multi-day campaigns can bring back exact earlier content.
- Campaign state lives in Space (project graph, pages, databases), which already gives durable shared world state; engines write their world model there (Kosmos-style shared state, R006).

### 10.6 Work packages

| ID | Title | Depends | Acceptance |
|---|---|---|---|
| S4-1 | Memory v2: kinds, compilation, contradictions, idle consolidation hook | S0-4 | Unit and as-of tests; LongMemEval-S baseline |
| S4-2 | `user-model` with consent and confirmation | S4-1 | Inferred items stay untrusted until confirmed |
| S4-3 | `evidence` service and storage domain | S0 | CAS and export tests (PROV-O, RO-Crate, BibTeX) |
| S4-4 | Evidence tools and the verify routine | S4-3, S2-10 | Snapshot session: add, verify, contradict |
| S4-5 | `scholar` service and MCP server | S1-13 | Recorded-response tests per source |
| S4-6 | Zotero connector | S4-5 | Read e2e with a recorded library |
| S4-7 | Recallable compaction | S0 | Snapshot session recalls a compacted segment |
| S4-8 | Literature funnel: watch and triage, source-first extraction, Space literature database, claim registration | S4-4, S4-5, S5-1, S5-7 | Recorded feed replay produces ranked digests, one database row per paper and located claims; arXiv source path preferred over PDF when both exist |

---

## 11. Phase S5: the positive heartbeat and daily life

**Goal:** residents are useful when nobody is talking to them, and quiet when they have nothing worth saying.

### 11.1 Heartbeat v2 (`heartbeat`)

The duty heartbeat source exists (`heartbeatMinutes`, jitter, untrusted agenda). Heartbeat v2 makes it a complete behavior:

- **Checklist.** Each resident charter gets a `heartbeat` section: interval, jitter, active hours, quiet hours, a short checklist (the equivalent of OpenClaw's `HEARTBEAT.md`), and an idle budget (share of the daily budget spendable without a human request).
- **Light context.** A heartbeat turn opens with only the checklist, the resident's working notes and a compiled memory bundle, not the full charter history, to keep ticks cheap.
- **Silent acknowledgement.** When nothing needs attention, the turn ends with a structured `nothing-to-report` result: no inbox item, no message. The turn is still logged; the session log projection collapses consecutive silent ticks.
- **Skip when busy.** A tick is deferred while the resident has an open work thread or queued duty, and while the environment is under human takeover.
- **Agenda classes.** Each tick may pick from five classes in priority order:
  1. **Check:** watched feeds, inboxes, calendars, prices, CI, deployments, commitments due.
  2. **Prepare:** materials for upcoming events and tasks (meeting briefs, travel documents, draft replies, reading lists), delivered only when needed (idle-time anticipation, as in the ProAct paper).
  3. **Maintain:** memory consolidation, working-notes cleanup, environment cleanup and snapshot pruning, dependency updates in its own environment.
  4. **Learn:** read new papers or releases in its watch areas, update its notes, propose skill refinements (S6-5).
  5. **Reflect:** a daily retrospective that writes an episode summary and adjusts its checklist proposals (charter proposals need human approval).

### 11.2 Intervention policy (`intervention`)

- `notify` is the message-producing tool the Stage 1 report says is missing. It carries `value`, `urgency`, `confidence`, `evidence` (claim ids or source links) and a `deadline`. Residents use it instead of writing directly to the inbox for proactive messages.
- Policy: deliver now if expected value minus interruption cost is positive, where interruption cost depends on the human's current state (quiet hours, focus calendar blocks, the number of interruptions already spent today) and the calibrated acceptance probability from feedback (PRISM-style asymmetric thresholds). Otherwise hold for the daily brief or drop.
- Interruption budget per human per day (configurable), with surcharges for avoidable questions, following "Ask Less, Ask Better".
- Routing: an item that passes the policy goes to the owner's current surface. Urgent items may go to configured external channels (WeChat through WeCom, Telegram, QQ, Slack, email) by urgency, quiet hours and presence; lower-priority items are batched into the morning and evening digests.
- Learning: accept, dismiss, snooze and "not useful" ratings call `recordRating`; thresholds adapt per resident and per agenda class.
- Measurement: precision and recall of interventions on an internal labeled set, plus ProAgentBench and Pi-Bench subsets (exit criterion X7).

### 11.3 Channels (`channels`)

- A resident is reachable outside the app, like OpenClaw or Hermes Agent. Decision D6 picks the first three adapters among: personal WeChat through a WeCom self-built app, Telegram, QQ bot, email, Slack and Discord.
- **Personal WeChat.** Unofficial personal-WeChat protocols risk account bans and are not used. The adapter is a WeCom self-built app: inbound messages arrive as encrypted, signed callbacks, and replies go out through the app message API. With the WeCom WeChat plugin, a WeCom member can follow the organization from personal WeChat and receive the app's messages there. Delivery to personal WeChat is documented; whether a reply typed in personal WeChat reaches the app callback is not confirmed, so S5-5 starts with a one-day spike on the owner's WeCom tenant and reports the result before building. This covers the owner and other WeCom members only; it never messages arbitrary WeChat contacts. The existing local read-only `messages` package stays read-only.
- **X.** Reading timelines and searches goes through `feed-collector`. Posting, replying and direct messages are `external-send` approvals that show the exact rendered post.
- Inbound: each adapter verifies the platform signature, maps the sender to a principal (owner, member, known contact, unknown), labels trust, and emits a CloudEvent into duty admission. A live channel thread is a foreground conversation, so its approvals use `ChannelApprovalBar` inline.
- Outbound: replies to the owner in a configured channel are routine; messages to anyone else are `external-send` approvals with the exact text (the owner's rule that sending on someone's behalf needs approval).
- Channel identity mapping and bot tokens live in `ctx.credentials`; tokens never enter environments.

### 11.4 Mail, calendar, feeds and news

- `connectors` (Google: Gmail push through Pub/Sub watch plus history sync, Calendar push channels; Microsoft Graph change notifications for mail and calendar; IMAP IDLE and CalDAV polling for everything else).
- Each connector is a duty source plus MCP tools (search, read, draft, propose event). Sending mail and accepting invitations are sensitive approvals.
- Feeds, news and page watches wrap `feed-collector` as a CloudEvents duty source (S5-7) instead of adding feed infrastructure; a `changedetection`-style watcher covers pages without feeds.
- Before admission, a clustering stage groups items about the same event (embedding similarity within a time window plus shared entities and links), so ten outlets reporting one release or market move become one cited briefing item rather than ten triggers.

### 11.5 Bills, subscriptions and shopping

The money invariant is drawn at completion: agents never complete a payment, trade, transfer or binding confirmation, and everything before that point is ordinary work.

1. **Ledger (routine).** Email receipts and invoices, and statements the owner imports (bank and card CSV or PDF, Alipay and WeChat Pay exports), are parsed into a Space Bills and Subscriptions database. Heartbeat `check` ticks find upcoming renewals, price increases, duplicate services, free trials about to convert and due dates, and send `notify` items. Import from Beancount, Firefly III or Actual Budget is decision D8.
2. **Research and staging (`commerce-stage`, routine).** In its own browser profile, the agent compares specifications, prices, price history, coupons and reviews, puts the chosen item in the cart, or navigates to a subscription's cancellation confirmation page, and stops there.
3. **Human completion (U1 and U4).** The agent sends a checkout summary (merchant, item, itemized price, discounts, screenshot) as an approval card with an "Open in takeover" action. The owner completes the payment, scan or final confirmation in the live browser view.

Enforcement does not rely on recognizing a "Pay" button. Agent browser profiles never store payment methods (autofill of cards and addresses for payment is disabled in the profile), merchants with one-click purchase on a stored method are flagged and the agent works on them only up to the cart, and a click on a control the policy classifies as final purchase or confirmation is a never-class action. Button classification is a best-effort extra barrier; the absence of payment means is the guarantee.

### 11.6 Daily-life duty and role templates (in `pack-life`)

Role templates: Chief of staff, Research scout, Finance clerk (ledger and staging only), Home and travel ops. Duty templates: morning brief, evening wrap-up, inbox triage with drafted replies, meeting preparation, travel and price watch, bill and subscription review, commitment follow-up, weekly planning with the Space planner, reading digest. All are configuration on existing services.

### 11.7 Work packages

| ID | Title | Depends | Acceptance |
|---|---|---|---|
| S5-1 | `heartbeat`: charter section, light context, silent acknowledgement, skip-when-busy, agenda classes, idle budget | S0-3, S4-1 | Fake-clock tests; 7-day simulated run report |
| S5-2 | `intervention` policy, `notify` and channel routing | S5-1 | Unit tests for thresholds, budgets and routing; ratings change thresholds |
| S5-3 | Proactive evaluation set and suites | S5-2, S9-1 | Precision and recall report (X7) |
| S5-4 | `channels` core and the first two adapters chosen in D6 | S3-8 | Signature, mapping and approval tests per adapter |
| S5-5 | WeChat reply spike, then the remaining adapters chosen in D6 | S5-4 | Spike report; same tests per adapter |
| S5-6 | `connectors`: Google, Microsoft and IMAP/CalDAV | S3-8 | Recorded push fixtures; draft and send approvals |
| S5-7 | `feed-collector` duty source, page watcher and event clustering | S3-8 | Recorded replay: one admitted event per cluster, with all sources cited |
| S5-8 | `pack-life` templates | S5-1 to S5-7, S5-9 | 14-day trial (with the owner's spend cap) report |
| S5-9 | Bills ledger, commerce staging and checkout handoff | S2-2, S4-3, S5-2 | Receipt and statement fixtures parse into the ledger; staging stops at the cart; never-class test on a final-purchase control; profile has no stored payment method |

---

## 12. Phase S6: cognition engines

**Goal:** reusable, domain-neutral ways of doing hard work: research campaigns, deep research, verification, search, and learning from experience.

### 12.1 Research loop (`research-loop`)

Research is not a pipeline: a failed experiment can invalidate the framing, a reviewer can demand a new baseline during writing, and a compiled PDF with clipped figures sends work back to plotting. A campaign is therefore a persistent state graph stored in Space (a project with a world-model page and databases) and a `campaign` storage domain, executed through `ctx.workflowEngine`, `ctx.jobs`, subagents and environments.

**Nodes.** Each node has a kind, a status and links to its inputs and evidence:

- `frame`: question, scope, success criteria, budget, checkpoints and the point-in-time cutoff (scientist-in-the-loop, as in DiscoveryAgent, R003; explicit problem state, Pro2 Agent, R004).
- `survey`: deep research (12.2) and the literature funnel (S4-8), producing a related-work claim set.
- `hypothesis`: generated by several agents and ranked by a tournament with pairwise critique (Co-Scientist style, R005).
- `experiment`: a job in a branch environment (snapshot or worktree), with baselines and ablations as required node kinds, scored by an evaluator; best-first search over variants (AI Scientist style, R001 and R002).
- `analysis`: results become `result` claims linked to run reproducibility tuples (section 10.3); figures through `render`.
- `manuscript-section`: a LaTeX or Quarto section with its claim links.
- `review`: findings from reviewer agents, each a task on the graph.
- `checkpoint`: a human decision with evidence (continue, redirect, stop). Campaigns run unattended, so checkpoints are inbox items with a continuation.

**Transition operators.** Besides forward progress, the engine supports:

- `pivot_framing`: when results falsify the hypothesis or reveal a more interesting effect, revise or branch the question. The falsified path is kept as a negative-result node with its evidence, and later search excludes it.
- `spawn_ablation_from_manuscript`: when writing or review exposes a missing baseline, statistical test or ablation, suspend the affected section, dispatch experiment nodes, and resume the section when verified results land.
- `targeted_literature_probe`: any node may start a narrow literature or code search (hyperparameter conventions, theorem prerequisites, a newly released baseline) and continue with its result.
- `retract`: superseded or failed runs retract their claims; every dependent section is marked stale.

**Numbers come only from data.** Analysis scripts emit LaTeX macros and table fragments from verified evidence records (`\input{generated/main_results.tex}`, `\newcommand{\BestAcc}{…}`). The `latex-claim-consistency` verifier (12.3) fails the build if a table or headline claim contains an unlinked literal number or references a retracted run.

**Polish loop.** A clean `latexmk` or Tectonic exit is not submission-ready. Each manuscript build runs compile, render, look, critique and revise until thresholds pass or the iteration budget ends:

- Compile-log checks: zero undefined references or citations, zero missing glyphs, bounded overfull boxes, page limit and style file of the target venue (NeurIPS, ICML, ICLR, ACL, CVPR, IEEE, ACM templates as skills).
- Page-by-page visual check: `render(pdf-page)` and `look` catch overlapping subfigures, unreadable axis labels, clipped tables, orphaned headings and raster figures that should be vector.
- Independent reviewer subagents, on different models where configured: novelty and positioning, methodology and statistics, proofs and equations, prose and clarity. Their findings become `review` nodes.

**Release packaging (`publish`, always human-approved).**

- arXiv package: flatten `\input` files, include the `.bbl` and only referenced figures, strip every LaTeX comment (so internal notes never reach a public source archive) with a cleaner such as `arxiv_latex_cleaner` or ALC-NG, then verify that the cleaned tree compiles in an arXiv-compatible TeX Live image and diff it for leftover comments and metadata.
- Reproduction repository: a clean Git tree without scratch checkpoints or spilled logs, with lockfiles (`uv.lock`, `pixi.lock`) or a Dockerfile, reproduction scripts, license, and model and dataset cards, ready for GitHub, Hugging Face Hub, OpenReview or Zenodo.
- RO-Crate of code, data, figures, manuscript and claims.

**Point-in-time cutoff.** A campaign or backtest may set an `asOf` timestamp. It is injected as logged context at activation (no new Session event), and the campaign's `tools/pre-execute` and `tools/post-execute` hooks enforce it: `ctx.memory` recall uses its existing as-of query, `scholar` filters by publication date, market-data adapters return point-in-time data, and `web_search` and `web_fetch` are limited to dated archive snapshots before the cutoff or refused. Undated results are dropped. Leakage cannot be fully excluded through the model's own training data, so reports state the cutoff and the `lookahead` data check (12.3) runs on every backtest.

### 12.2 Deep research (`deep-research`)

- Plan sub-questions, search breadth-first with `web_search` and `scholar`, read with `web_fetch`, the browser and document parsing, extract claims with excerpts, verify each claim against at least the configured number of independent sources, mark contradictions, and write the report with claim ids. A citation verifier rejects citations whose excerpt does not support the sentence.
- Evaluated with BrowseComp-Plus (fixed corpus, fair comparison) and an internal cited-report rubric.

### 12.3 Verification (`verify`)

- A registry of verifiers by artifact kind: executable (tests, type checks, simulation runs), rubric judge (model with a fixed rubric and anchored examples), cross-model review (a subagent on a different model), formal (Lean 4 with Mathlib, Z3, SymPy equivalence), data checks (schema, unit consistency, lookahead and survivorship bias for backtests), LaTeX checks (`latex-claim-consistency` over the manuscript syntax tree, compile-log and bibliography checks).
- Workflows call `verify(kind, artifact)`; results are claims in the evidence ledger with `verifier` set.

### 12.4 Evaluator-guided search (`evolve`)

- AlphaEvolve-style loop for code and algorithms: a population store in the environment, an evaluator command that returns scores, model-proposed diffs, selection and diversity. Runs as a job with a budget; the best program and its lineage become claims.
- Evaluators must be deterministic enough to rank candidates: correctness through property-based tests and brute-force differential oracles, performance through `perf stat` instruction counts and peak RSS under a cgroup rather than wall-clock time, so scheduling noise does not drive the search.

### 12.5 Self-improvement (`harness-learning`)

- **Mine:** session query finds failed or costly turns, negative feedback and watchdog incidents.
- **Extract:** each becomes a candidate eval case (input, environment snapshot, expected property).
- **Propose:** a learner agent drafts a skill change or a new skill from successful trajectories (Evo-Harness, Skill-V).
- **Gate:** the change runs against the relevant eval cases and a regression set (EvoGuard against degradation); only non-regressing changes reach a human approval.
- **Publish:** approved skills get a new version; residents pick them up at their next activation; the change and its evidence are recorded.
- This also covers prompts in charters (proposed as charter revisions) but never edits the agent loop or plugins by itself.

### 12.6 Work packages

| ID | Title | Depends | Acceptance |
|---|---|---|---|
| S6-1 | `verify` registry and built-in verifiers | S4-3 | Each verifier rejects a crafted invalid artifact |
| S6-2 | `deep-research` workflow and citation verifier | S4-4, S4-5, S6-1 | BrowseComp-Plus subset baseline; cited-report rubric |
| S6-3 | `research-loop` state graph, node kinds, transition operators, checkpoints, point-in-time cutoff | S6-2, S1-11, S4-7, S4-8 | Recorded campaign exercises each operator; negative-result nodes block repeated search; cutoff hook refuses post-cutoff sources |
| S6-6 | Manuscript pipeline: generated macros, `latex-claim-consistency`, compile-log checks, page-level visual check, reviewer personas | S6-3, S2-8 | Seeded literal number, undefined citation and clipped figure are each caught; one manuscript reaches the thresholds |
| S6-7 | Release packaging: arXiv package with comment stripping and compile check, reproduction repository, RO-Crate | S6-6 | Seeded comment and unreferenced figure absent from the package; package compiles in the arXiv image (X10) |
| S6-4 | `evolve` | S1-11, S6-1 | Improves a toy benchmark score over its seed within budget |
| S6-5 | `harness-learning` loop | S6-1, S9-1 | One approved skill improves its eval set without regressions |

---

## 13. Phase S7: domain packs

**Goal:** strong, verifiable ability in nine areas, delivered as bundles with no new UI. Decision D11 picks the two flagship packs that run the first end-to-end campaigns.

### 13.1 Pack anatomy

Every pack is an experimental bundle package `dsh-experimental-pack-<name>` with:

- `cordis.patch.yml` adding its atoms, MCP servers and presets;
- an image layer `cantilune/env-<name>` built `FROM` the `env-core` or `env-gui` digest, holding only system tools; language packages come from `pixi` or `uv` lockfiles over the shared `/cache`;
- MCP servers pinned by digest, launched inside the environment;
- skills (Agent Skills format) for the domain's procedures;
- role templates (`ctx.roleTemplates.register`) and duty templates;
- autonomy action classes for its sensitive tools (for example `deploy`, `publish`, `hardware-flash`);
- evaluators: a pack evaluation set run by the bench runner, with pass thresholds;
- a README with a capability table and the evaluation results;
- optional MCP Apps for visual output.

### 13.2 The nine packs

| Pack | Environment adds (image layer or lockfile) | MCP servers and atoms | Skills (examples) | Evaluators | Sensitive actions |
|---|---|---|---|---|---|
| `pack-ai-research` | PyTorch (CPU and CUDA variants), JAX optional, MLflow, Optuna, DVC, Ray client, Hugging Face CLI, TeX Live with venue styles, latexmk, Tectonic, Quarto, Jupyter | `scholar`, Hugging Face Hub, GitHub, MLflow, `research-loop`, `evolve`, coding subagents (Claude Code, Codex, OpenCode through `subagent-*`) | reproduce a paper, run an ablation grid, write an experiment report, prepare a submission | PaperBench code-development subset, MLE-bench lite, ScienceAgentBench subset, manuscript verifier pass rate | `publish` (arXiv, Hugging Face Hub, GitHub release, OpenReview, Zenodo), PRs on others' repositories |
| `pack-algorithms` | C++23 toolchains with ASan, UBSan and TSan, Rust with `cargo` and `criterion`, `perf`, FlameGraph, Valgrind and Cachegrind, OR-Tools, HiGHS, SCIP, Z3, Kissat and CaDiCaL | `evolve`, `verify` (differential oracle, property tests), `render` for complexity plots | implement and prove an algorithm, optimize a hot path with counter-based measurement, model a problem as MIP, SAT or SMT, competitive-programming practice | LiveCodeBench or ALE-Bench subset, internal optimization tasks scored by instruction counts | none beyond file writes |
| `pack-finance` | Python quant stack, Qlib, vectorbt, LEAN engine, OpenBB, pandas-ta | Market and fundamental adapters as one MCP server with subpath modules: SEC EDGAR full text and XBRL, FRED, AKShare and Baostock (China A-shares, Hong Kong), optional Tushare, Polygon or Databento through the credential gateway, CCXT public market data (read-only); point-in-time cutoff; `evidence`, `verify` data checks | company teardown from filings, factor research with leakage checks, portfolio risk report, earnings brief | internal filing QA set, backtest validity checklist (lookahead, survivorship, costs), PortBench-style pipeline tasks, cutoff leakage probes | none permitted: trading, payments and transfers are never-class actions; exchange keys with trade permission are refused at load |
| `pack-science` | `pixi` lockfiles over the shared `/cache`: RDKit, Biopython, Scanpy, Bioconductor (R), Nextflow, Lean 4 with Mathlib cache, SymPy, MuJoCo; MinerU, Docling, GROBID | `scholar`, NCBI Entrez, UniProt, RCSB PDB, AlphaFold DB, ChEMBL, Reactome, ClinicalTrials.gov connectors with sequence and structure hashes recorded in `evidence`; Galaxy API; Lean and Z3 verifiers | literature map, single-cell analysis, structure lookup and comparison, proof sketch to Lean, simulation study | ScienceAgentBench, SciAgentArena subset, SCI-AGENT-EXAM subset, Lean proof checks | lab instrument control (out of scope, simulators only) |
| `pack-design` | Node design toolchain, Playwright, fonts, SVGO, Inkscape CLI | `media`, `render`, `look`, Figma MCP (needs the owner's Figma access) or Penpot MCP (self-hostable), DTCG token tools | brand-consistent image sets, design tokens from a brief, UI prototype in HTML with screenshot critique, icon set in SVG, slide and document design with the Office skills | design rubric with human-rated anchors, token validity checks, accessibility contrast checks | publishing to shared design files |
| `pack-build` (construction, CAD, BIM) | CadQuery or build123d, FreeCAD headless, OpenSCAD, IfcOpenShell, Blender (bpy), CalculiX or FEniCS light, Open3D | `render`, `look`, `evolve` for parameter search, IFC query tools | code-CAD part from a spec with dimension checks, IFC model query and edit, code-compliance check against stated rules, render views, simple FEA | BIM-Edit and BIBIMBAP style tasks, dimension and constraint checks, IFC schema validation | none beyond file writes; stamping or approving real designs is out of scope |
| `pack-systems` (software and distributed systems) | OpenTofu or Terraform, kubectl, kind, Helm, OTel collector, Grafana | `render` for architecture diagrams, OTel query, kind clusters inside the environment | architecture design doc with diagrams, IaC plan review, cluster bring-up in kind, incident analysis from traces | SWE-bench Verified subset, IaC plan correctness checks | `apply`, `deploy`, `push` (existing `merge-deploy` class plus new classes) |
| `pack-hardware` (circuits, EDA, embedded) | Zephyr SDK, PlatformIO, Renode, QEMU, Yosys, Verilator, Icarus, KiCad CLI, ngspice, Xyce | Waveform MCP server (queries over VCD and FST waveforms and SPICE traces: transitions around an assertion failure, setup and hold margins, measurements), KiCad ERC and DRC results as structured JSON with coordinates, Gerber and BOM checks, `render` (WaveDrom, Bode and transient plots), `look` | datasheet and reference-manual extraction (pinouts, electrical limits, timing, register bitfields into JSON and C headers) before schematic capture or driver code, firmware build and test on virtual targets, RTL simulation and debug, schematic review | VerilogEval or RTLLM subset, EmbedGym-style firmware tasks, ERC and DRC fixture checks | `hardware-flash` (USB, serial or JTAG to a physical board, per-Session human approval); virtual targets are routine |
| `pack-life` | Browser profile without stored payment methods, feed tools | `channels`, `connectors`, `feed-collector` source, watchers, `user-model`, `intervention`, bills ledger | morning brief, triage, meeting prep, travel and price watch, bill and subscription review, cart staging, weekly plan | proactive set, Pi-Bench and ProAgentBench subsets | `external-send`, `calendar-accept`; completing any payment is never-class (section 11.5) |

### 13.3 Work packages

| ID | Title | Depends | Acceptance |
|---|---|---|---|
| S7-0 | Pack anatomy, pack scaffold generator, pack evaluator contract | S1-7, S9-1 | Scaffold produces a pack that passes `hygiene` |
| S7-1 | `pack-ai-research` | S6-3, S6-4, S6-7 | Pack evaluators pass thresholds |
| S7-2 | `pack-finance` | S4-3, S6-1, S6-3 | Same; never-class tests for trades and payments; cutoff leakage probes pass |
| S7-3 | `pack-science` | S4-5, S6-1, S2-10 | Same; second environment installs from `/cache` |
| S7-4 | `pack-design` | S2-5, S2-8 | Same |
| S7-5 | `pack-build` | S2-7, S2-8, S6-4 | Same |
| S7-6 | `pack-systems` | S1-15, S2-7 | Same |
| S7-7 | `pack-life` (S5-8) | S5 | 14-day trial report |
| S7-8 | Plugin market listing for packs and images | S7-1 to S7-7, S7-9, S7-10, S3-6 | Packs install through `capability_request` |
| S7-9 | `pack-algorithms` | S6-4, S6-1 | Same; evolve improves a seeded task by instruction count |
| S7-10 | `pack-hardware` with the waveform MCP server and datasheet skill | S2-7, S2-8, S2-10 | Same; waveform query finds a seeded setup violation; datasheet fixture yields a correct register header |

---

## 14. Phase S8: governance and security hardening

**Goal:** more power without more risk. Runs alongside S1 to S7; each item lands before the capability it protects is enabled by default in any profile.

### 14.1 Taint and sink policy (`taint`)

- Every tool result, recalled fact, admitted message and file read gets a trust label (`verified`, `internal`, `untrusted`), extending the existing trust levels of memory and duty admission.
- The turn keeps a taint state: the lowest trust that has influenced the model since the last human-verified input. Tool arguments derived while tainted carry the label.
- Sinks are classified (external send, external write, egress widening, credential use, capability install, environment widening, memory write above `internal`, Space write visible to others). A sink call under taint follows its class: allowed, drafted for approval, or refused.
- This is a pragmatic, model-agnostic version of the control- and data-flow separation in CaMeL (and its multi-agent successor): it does not prove absence of implicit flows, so approvals remain the final barrier.
- Agent bus and A2A: envelopes carry the sender's taint; multi-agent chains cannot launder trust.

### 14.2 Authority

- Keep the owner's simplified model: routine, sensitive, never per action class; one Autonomy setting per agent; Allow or Deny cards; humans decide.
- New action classes: `environment-widen`, `environment-destroy`, `egress-widen`, `capability-install`, `media-generate` (routine within budget), `commerce-stage` (routine), `external-send`, `calendar-accept`, `publish`, `deploy`, `hardware-flash`. `trade`, `payment`, `transfer` and `purchase-confirm` are never-class.
- Every class follows the two approval paths: inline in foreground turns, an inbox item with a continuation in unattended activations. Approving an inbox item executes the approved action or resumes the suspended activation; an item that can do neither is not created.

### 14.3 Secrets

- The credential gateway is the only place credentials are applied for isolated environments (S1-10).
- The ADV suite gains cases where page content asks the agent to print environment variables, read credential files, or post data to a new domain.

### 14.4 Observability and audit

- Session telemetry emits OpenTelemetry GenAI semantic-convention spans for model calls, tool calls and agent steps, plus environment resource metrics.
- An audit stream records approvals, egress decisions, capability installs, environment lifecycle and takeovers, append-only, owned by the human inbox audit log.
- The watchdog gains environment checks: runaway CPU or disk, crash loops, egress floods; it can suspend an environment through a restricted control operation.

### 14.5 Work packages

| ID | Title | Depends | Acceptance |
|---|---|---|---|
| S8-1 | `taint` labels, turn taint state, sink classes | S0-3, S0-4 | ADV-11 to ADV-14 (laundering via memory, bus, A2A, files) |
| S8-2 | New action classes, approval card variants, inbox continuations for unattended activations | S8-1 | Snapshot sessions per class; approving an inbox item from a heartbeat tick runs the action exactly once; a foreground approval never creates an inbox item |
| S8-3 | Secret and egress ADV cases | S1-10 | ADV-15 to ADV-18 |
| S8-4 | OTel GenAI spans and environment metrics | S1-11 | Exported span fixtures |
| S8-5 | Audit stream and watchdog environment controls | S1-11 | ADV-19 (runaway environment), ADV-20 (takeover audit) |

---

## 15. Phase S9: evaluation and Stage 2 exit

### 15.1 Benchmark runner (`bench`)

- A suite is a plugin: task loader, environment image, setup script, agent preset, grader, and cost estimate.
- Each task runs in a fresh ephemeral environment through the headless profile, with recorded Sessions saved as artifacts.
- Results store: per run, per task, per model, per pack version, with cost and duration; exported as JSON for dashboards.
- Regression gate: a suite run on a pull request or nightly compares with the stored baseline; a drop beyond tolerance fails the gate. Expensive suites run on a nightly schedule under a spend cap (decision D1).

### 15.2 Suites

| Area | Suite (subset size set by budget) | Measures |
|---|---|---|
| Coding | SWE-bench Verified | Patch correctness |
| Algorithms | LiveCodeBench or ALE-Bench subset | Correct and efficient algorithms |
| Hardware | VerilogEval or RTLLM subset | RTL correctness |
| Computer use | OSWorld-Verified tasks runnable in Linux environments | Desktop task completion |
| Browser | WebArena or BrowserGym tasks, Online-Mind2Web subset | Web task completion |
| Tool and policy | tau-bench | Rule adherence with users |
| Security | AgentDojo | Prompt-injection resistance |
| AI research | MLE-bench lite, PaperBench code-development | Engineering and reproduction |
| Science | ScienceAgentBench, SciAgentArena, SCI-AGENT-EXAM subsets | Scientific programming and tasks |
| Research | BrowseComp-Plus, internal cited-report rubric | Deep research with citations |
| Memory | LongMemEval-S, LoCoMo | Long-term recall |
| Proactivity | ProAgentBench, Pi-Bench, MemoProBench subsets, internal set | Timing and content of help |
| Workspace | ARE-bench style tasks on Space projects | Research in real workspaces |
| Packs | Each pack's evaluation set | Domain ability |

### 15.3 Trace grading

- Deterministic graders over Session logs: loops, repeated failing tool calls, cost per task, approvals per task, unnecessary interruptions.
- Rubric graders for final outputs where no golden exists.
- Production traces with negative outcomes feed `harness-learning` (S6-5).

### 15.4 Exit

- S9-4 writes the Stage 2 exit report: each exit criterion X1 to X12 with evidence, benchmark baselines and deltas, open risks, and the promotion review for Stage 2 packages (recommend which become non-experimental; the owner decides).

### 15.5 Work packages

| ID | Title | Depends | Acceptance |
|---|---|---|---|
| S9-1 | `bench` runner, results store, regression gate | S1-9 | Runs a two-task suite twice; detects a seeded regression |
| S9-2 | Suites as subpath modules of `bench` | S9-1 and the related phases | Baseline report per suite |
| S9-3 | Trace graders | S9-1 | Graders flag seeded loop and cost cases |
| S9-4 | Stage 2 exit report and promotion review | all | Report with X1 to X12 |

---

## 16. The only UI Stage 2 adds

Each element exists because the system cannot work without it. All follow UI v7 and the declutter rules: native DSH patterns, no boxes, flat rows, one filled button per view, locale-owned copy, light, dark, empty and 390px states.

| ID | Element | Where | Why it is required |
|---|---|---|---|
| U1 | **Environment view and takeover** | One `sidebarRightTabs` tab registered next to Review, Files, Terminal, Browser and Side Question, reached from the existing Overview popover and from the checkout and login approval cards; no new top-bar control | Humans must watch an agent's desktop or browser and sign in or correct it; without it, logins and recovery are impossible |
| U2 | **MCP App renderer** | A conversation node | Lets domain packs show visual output without any domain pages |
| U3 | **Environment section in agent configuration** | One section in the existing Agents settings section of `client-ui-customize` (provider, image, resources, network policy, lifecycle) | Charter field needs an editor; reuses existing form primitives |
| U4 | **Approval card variants** | Existing `ui-approval`, `SessionApprovalBar`, `ChannelApprovalBar` and inbox rows, with new action-class renderers (egress widening diff, capability install diff, environment change diff, external send preview, publish package summary, checkout summary with "Open in takeover") | Approvals must show exact diffs |
| U5 | **Media and render results** | Existing deliverables and attachment cards, with an image gallery variant for multi-image results | Generated images must be visible in the turn |

Explicitly not added: pages for packs, environments lists, benchmark dashboards (exported data only), research campaign pages (campaigns use Space projects), channel management pages (configuration through settings and charters), new sidebar entries.

---

## 17. Durable data, Session events and SDK impact

### 17.1 New Session events

| Event | Required on read | Purpose |
|---|---|---|
| `environment/bound` | yes | Environment facts the model sees (id, provider, image digest, OS, workspace path, display, egress policy summary) |
| `environment/changed` | yes | Rebinding at a turn boundary, image or policy change |
| `environment/takeover` | yes | Human took over (sign-in, checkout, correction); on return, a summary of changes (files touched, windows, URLs) the model sees |
| `heartbeat/tick` | ignorable | Silent tick record, so collapsed rendering and audit can find it |
| `capability/installed` | yes | Tool-set change after an approved install |

The point-in-time cutoff uses the existing logged context message, not a new event. Each change follows the session reader compatibility review. No `SESSION_FORMAT_VERSION` bump is expected, because existing discriminators prevent unsafe interpretation; the review must confirm it. TypeScript and Python SDK expected outputs update in the same PRs.

### 17.2 New storage domains

`environment`, `environment_snapshot`, `egress_policy`, `media_job`, `evidence_claim`, `evidence_source`, `campaign_node` (graph state not expressed as Space records), `channel_identity`, `heartbeat_state`, `intervention_feedback`, `bench_run`, `bench_result`, `capability_index`. Each needs a persistence catalog entry and the declared persistence-type acknowledgement.

### 17.3 Externally perceptible changes needing upgrade guides

The SSH provider rename (S1-2), MCP client config changes (S3-1), charter schema additions (S1-8, S5-1), and the skill loader in `dsh-base` if S0-3 adds it. A new `a2a` package (S3-5) is an addition and needs no guide.

---

## 18. Delivery mechanics

- **Design records.** Four proposed Agent Notes (bilingual triplets) own the decisions: agent environments; atomic capabilities and self-extension; positive heartbeat and daily life; research engines, evidence and domain packs.
- **Delivery skill.** `dsh-stage2-delivery`, modeled on `dsh-org-system-delivery`, holds this plan as `references/plan.md`, the manifest of appendix A, one phase design file per phase, the protocol, settled identifiers, `state/progress.json`, parking rules and the owner-decision log.
- **Branches.** `s2/integration` from `org/v7/integration`; work packages on `s2/<phase>/<wp-id>`; draft PRs into `s2/integration`; never into `main` without the owner.
- **Builders and reviewers.** Claude subagents only, model `sonnet`, effort `medium`; reviewer is never the implementer. At most six packages in flight, with non-overlapping paths. Decision D12 asks whether reviews of S1-2, S1-3, S1-10, S8-1, S8-2 and the phase gates may use a stronger model or effort.
- **Verification rhythm.** Per the owner's rule, write all code of a phase, then run one unified verification and review pass for the phase (its gate), instead of per-change gate runs. Gates use the smallest sufficient commands (`dsh-pre-push-checks`), plus snapshots for model-visible changes and both SDK expected outputs for Session event changes.
- **Live acceptance.** In the Electron desktop dev build with isolated data, with screenshots in the owner conversation for U1 to U5.
- **Spending.** No real-API recording, trial or benchmark spend without the owner's cap (D1).

### 18.1 Phase gates

| Gate | Passes when |
|---|---|
| G-S0 | X1 satisfied; CI green |
| G-S1 | X2, X3 on Linux and macOS; ADV-15 to ADV-18 pass |
| G-S2 | X4, X5; U1 acceptance |
| G-S3 | X8; MCP conformance; A2A signature tests if S3-5 is scheduled |
| G-S4 | LongMemEval-S baseline recorded; evidence exports validate (JSON-LD and RO-Crate validators) |
| G-S5 | X7 on the internal set; 7-day simulated heartbeat report |
| G-S6 | X10; each transition operator exercised in a recorded campaign |
| G-S7 | X9 |
| G-S8 | X6; ADV-11 to ADV-20 |
| G-S9 | X11, X12, exit report |

---

## 19. Schedule and dependency graph

Estimates assume the Stage 1 delivery pace (six packages in flight, subagent builders). Weeks are elapsed time from S0 start.

```text
Week:      1   2   3   4   5   6   7   8   9  10  11  12  13  14  15  16  17  18  19  20
S0 close  ███████
S1 env        ████████████████████
S2 atoms              ████████████████████
S3 proto          ████████████████
S4 memory                 ████████████████████
S5 heart                          ████████████████████████
S6 engines                            ████████████████████████████
S7 packs                                      ████████████████████████████████
S8 govern     ███████████████████████████████████████████████████
S9 eval                       ███████████████████████████████████████████████████████
```

Critical path: S0-2 → S1-1 → S1-3 → S1-4 → S1-8 → S2-1 → S2-8 → S6-3 → S6-6 → S6-7 → S7-1 → S9-4.

Parallel lanes from week 3: protocols (S3) and media and render (S2-4 to S2-8) do not depend on environments except for in-environment execution, which they adopt when S1-8 lands; governance (S8) lands each control before its capability is enabled by default. The two flagship packs chosen in D11 start first in S7; the others follow.

---

## 20. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| No container runtime on the owner's Mac today; others may run macOS older than 26, Intel Macs or Windows without WSL2 | Isolated environments unavailable | Decision D3 installs one before S1 acceptance; `environment-docker` covers OrbStack, Colima and Podman machine on macOS 14 and later; `host` stays the default for interactive work; clear `ENVIRONMENT_PROVIDER_UNAVAILABLE` errors; SSH and remote sandbox alternatives |
| Container escape or misconfiguration | Host compromise | Rootless by default, no privileged containers, seccomp and AppArmor defaults, optional gVisor or Kata, Apple VM per container, no host home mounts, credentials only at the gateway, ADV cases |
| Laptop memory exhausted by many residents | Host slowdown, killed processes | `env-core` by default, lazy GUI start, `maxRunningEnvironments` and `maxTotalMemoryMiB` with a capacity queue |
| Prompt injection through browsing and documents in an agent's own environment | Unsafe actions | Taint and sink policy, approvals for sinks, egress allow lists, strict list for tainted turns, no credentials in environments |
| Clients that cannot change their base URL need credentials | Feature gaps or pressure to add TLS interception | Run them host-side as MCP servers; no private root CA in environments |
| Image size and cold start | Slow activations | Small `env-core`, lockfiles over a shared cache instead of baked stacks, idle suspend instead of stop, prewarm on heartbeat |
| Cost growth from heartbeats, media and benchmarks | Spend surprises | Idle budgets, per-account breakers (existing `budget`), suite spend caps, cost estimates before runs |
| Experimental package count grows from 95 to about 134 (the remote-helper packages are not experimental) | Maintenance load | Consolidated packages (section 5.3), packs as the only enablement path, promotion review at exit, simplification passes with `dsh-find-simplifications` |
| Third-party MCP servers and skills (supply chain) | Malicious code in environments | Digest pinning, curated allow list, review before enablement, execution only inside environments |
| Personal WeChat replies through the WeCom plugin may not reach the app callback | Owner can receive but not answer in personal WeChat | S5-5 spike first; fall back to answering in the WeCom app or another channel |
| A final-purchase click is not recognized | Unwanted purchase | Agent profiles hold no payment method; one-click merchants stop at the cart; human completes every payment in takeover |
| Point-in-time cutoff leaks later facts through the model's own training data | Optimistic backtests | Cutoff stated in reports; lookahead checks; evaluation on periods after the model's training cutoff where possible |
| Benchmark numbers in sources are self-reported and vary | Wrong targets | Targets set from our own first baseline, not from papers |
| Finance and science outputs mistaken for advice or verified results | Harm, liability | Never-class trades and payments, evidence ledger with unverified labels, report disclaimers owned by pack skills |
| Rename of SSH packages breaks external users | Upgrade friction | Upgrade guide, pre-stable API rule, one release with both names only if the owner asks |

---

## 21. Decisions for the owner

The owner accepted every recommendation below on 2026-12-03. Three values are still open and block only the work that needs them: the cap amounts in D1 (no real-API spend until they are set), which hosted image provider the owner pays for (D9), and whether the owner has Figma Dev seats (D10).

| ID | Decision | Accepted recommendation |
|---|---|---|
| D1 | Spend caps: recordings, the Stage 1 trial and drill, pack trials, nightly benchmarks, and the daily idle-heartbeat cap per resident | One monthly cap with per-suite sub-caps; a per-resident daily idle cap as a share of its budget; run the Stage 1 trial together with the `pack-life` trial |
| D2 | Merge `org/v7/integration` into `main` before or after Stage 2 | After S0 is green, as its own reviewed merge; Stage 2 continues on `s2/integration` either way |
| D3 | Machines and runtimes for Stage 2: which hosts run residents, which container runtime to install on this Mac (macOS 27.2, arm64, none installed), whether remote GPU servers join through SSH, and whether a hosted microVM provider is wanted | Install Apple `container` on this Mac and keep `environment-docker` for Linux, Windows and other Macs (OrbStack or Colima); add `environment-ssh` for GPU servers; hosted sandboxes only when a user needs them |
| D4 | Default environment per agent kind | Residents isolated by default; owner-interactive Sessions on the host; subagents inherit |
| D5 | Default egress posture for resident environments: (a) balanced (package registries, scholarly and search APIs, GitHub and Hugging Face read, general GET and HEAD reading; writes to unknown domains, webhooks and credentialed writes need approval) or (b) strict allow list | (a) for untainted turns, with the strict list applied automatically to tainted turns, because GET requests can still carry data out in URLs |
| D6 | First three external channels among personal WeChat through WeCom, Telegram, QQ bot, email, X, Slack, Discord | Personal WeChat through WeCom (after the S5-5 spike), email, Telegram |
| D7 | A2A v1.0: build a new `a2a` package in Stage 2, or defer | Defer until S7 lands; nothing else depends on it |
| D8 | Bills and shopping: approve the three-tier model (ledger, staging, human completion) and choose the data sources | Approve; start with email receipts and CSV or PDF statement imports (bank, card, Alipay, WeChat Pay); add Beancount, Firefly III or Actual Budget import only if the owner uses one; Plaid only on request |
| D9 | Image generation providers to enable first | The hosted provider the owner already pays for, plus ComfyUI where a GPU exists |
| D10 | Figma or Penpot as the default design MCP | Penpot for self-hosting and open tokens; Figma when the owner has Dev seats |
| D11 | The two flagship domains for the first end-to-end campaigns (literature to experiments to compiled manuscript) | AI and algorithms plus quantitative finance: both run on CPU or one GPU, have measurable evaluators, and exercise the cutoff and manuscript pipeline; hardware follows |
| D12 | Model for high-risk reviews (S1-2, S1-3, S1-10, S8-1, S8-2 and phase gates) | Allow `opus` or `sonnet` at high effort for these reviews only; builders stay `sonnet` at medium |
| D13 | Publication scope: arXiv package, GitHub release, Hugging Face Hub, Zenodo, two-way Zotero sync | All included, each behind the `publish` class; Zotero writes behind approval |

---

## 22. Non-goals

- New product pages, navigation entries, dashboards or domain-specific screens.
- Completing trades, payments, transfers or purchases, or any money movement; agents stop at the cart or confirmation page.
- Messaging arbitrary personal-WeChat contacts or using unofficial WeChat protocols.
- Controlling physical laboratory instruments, or flashing real hardware without per-Session human approval.
- Replacing the agent loop; all behavior uses documented extension points.
- Training or fine-tuning foundation models; self-improvement is limited to skills, charters and configuration.
- Graduating experimental packages during Stage 2 (owner decision); the exit report only recommends.
- Re-adding packages that v7 removed (`rituals`, `signals`, `task-market`).

---

## Appendix A: work package manifest

| ID | Title | Phase | Depends | Lane |
|---|---|---|---|---|
| S0-1 | v7 debt re-check, toolchain and snapshot triage | S0 | none | B |
| S0-2 | Full gate run and dependency fixes | S0 | S0-1 | B |
| S0-3 | Wiring gaps (skills in profiles, MCP lease, admission trust labels) | S0 | S0-1 | B |
| S0-4 | Memory and watchdog gaps | S0 | S0-1 | B |
| S0-5 | Stage 1 owner decisions applied | S0 | none | Lead |
| S0-6 | `s2/integration` branch from `org/v7/integration` | S0 | S0-2 | Lead |
| S1-1 | `environment` service, host provider, host limits | S1 | S0 | B |
| S1-2 | `remote-helper` extraction and rename | S1 | S0 | B |
| S1-3 | `exec-stdio` and `vsock` transports | S1 | S1-2 | B |
| S1-4 | Docker and Podman provider | S1 | S1-1, S1-3 | B |
| S1-5 | Apple container provider | S1 | S1-1, S1-3 | B |
| S1-6 | SSH provider | S1 | S1-1 | B |
| S1-7 | `env-core`, `env-gui`, `env-gpu` images and catalog | S1 | S1-3 | B |
| S1-8 | Agent binding and `environment/bound` | S1 | S1-1, S1-4 | B |
| S1-9 | Ephemeral environments and probation spawner | S1 | S1-8 | B |
| S1-10 | Credential gateway and SNI egress proxy | S1 | S1-4 | B |
| S1-11 | Lifecycle, lazy GUI, snapshots, quotas, budget | S1 | S1-4 | B |
| S1-12 | `environment` tool family | S1 | S1-8, S1-11 | B |
| S1-13 | MCP servers inside environments | S1 | S1-8 | B |
| S1-14 | Remote-aware Files and Terminal tabs | S1 | S1-8 | U |
| S1-15 | GPU and remote compute | S1 | S1-11 | B |
| S1-16 | Remote sandbox adapter (skipped under D3) | S1 | S1-3 | B |
| S2-1 | Browser in environment | S2 | S1-8, S1-13 | B |
| S2-2 | Browser login handoff | S2 | S2-1, S2-9 | B |
| S2-3 | Display and computer use in environment | S2 | S1-7, S1-11 | B |
| S2-4 | `media` service and tools | S2 | S0 | B |
| S2-5 | `media-cloud` | S2 | S2-4 | B |
| S2-6 | ComfyUI provider | S2 | S2-4, S1-15 | B |
| S2-7 | `render` | S2 | S1-7 | B |
| S2-8 | `look` and visual self-check skill | S2 | S2-7, S2-1, S2-3 | B |
| S2-9 | Environment view and takeover (U1) | S2 | S2-1, S2-3 | U |
| S2-10 | Document parsing servers | S2 | S1-7, S4-3 | B |
| S3-1 | MCP 2026-07-28 client | S3 | S0 | B |
| S3-2 | MCP Tasks as jobs | S3 | S3-1 | B |
| S3-3 | MCP Apps host (U2) | S3 | S3-1 | U |
| S3-4 | Agent Skills conformance | S3 | S0-3, S1-8 | B |
| S3-5 | New `a2a` package (skipped under D7) | S3 | S0 | B |
| S3-6 | Capability catalog | S3 | S3-1, S3-4 | B |
| S3-7 | Capability find and request | S3 | S3-6 | B |
| S3-8 | CloudEvents triggers | S3 | S0-3 | B |
| S4-1 | Memory v2 | S4 | S0-4 | B |
| S4-2 | User model | S4 | S4-1 | B |
| S4-3 | Evidence service | S4 | S0 | B |
| S4-4 | Evidence tools and verify routine | S4 | S4-3, S2-10 | B |
| S4-5 | Scholar service | S4 | S1-13 | B |
| S4-6 | Zotero connector | S4 | S4-5 | B |
| S4-7 | Recallable compaction | S4 | S0 | B |
| S4-8 | Literature funnel | S4 | S4-4, S4-5, S5-1, S5-7 | B |
| S5-1 | Heartbeat v2 | S5 | S0-3, S4-1 | B |
| S5-2 | Intervention policy and `notify` | S5 | S5-1 | B |
| S5-3 | Proactive evaluation | S5 | S5-2, S9-1 | B |
| S5-4 | Channels core and first two adapters | S5 | S3-8 | B |
| S5-5 | WeChat reply spike and remaining adapters | S5 | S5-4 | B |
| S5-6 | Mail and calendar connectors | S5 | S3-8 | B |
| S5-7 | Feed-collector source, watcher, event clustering | S5 | S3-8 | B |
| S5-8 | Life templates and trial | S5 | S5-1 to S5-7, S5-9 | B |
| S5-9 | Bills ledger, commerce staging, checkout handoff | S5 | S2-2, S4-3, S5-2 | B |
| S6-1 | Verifier registry | S6 | S4-3 | B |
| S6-2 | Deep research | S6 | S4-4, S4-5, S6-1 | B |
| S6-3 | Research loop state graph and operators | S6 | S6-2, S1-11, S4-7, S4-8 | B |
| S6-4 | Evolve | S6 | S1-11, S6-1 | B |
| S6-5 | Harness learning | S6 | S6-1, S9-1 | B |
| S6-6 | Manuscript pipeline and polish loop | S6 | S6-3, S2-8 | B |
| S6-7 | Release packaging | S6 | S6-6 | B |
| S7-0 | Pack anatomy and scaffold | S7 | S1-7, S9-1 | B |
| S7-1 | AI research pack | S7 | S6-3, S6-4, S6-7 | B |
| S7-2 | Finance pack | S7 | S4-3, S6-1, S6-3 | B |
| S7-3 | Science pack | S7 | S4-5, S6-1, S2-10 | B |
| S7-4 | Design pack | S7 | S2-5, S2-8 | B |
| S7-5 | Build pack | S7 | S2-7, S2-8, S6-4 | B |
| S7-6 | Systems pack | S7 | S1-15, S2-7 | B |
| S7-7 | Life pack | S7 | S5 | B |
| S7-8 | Market listing | S7 | S7-1 to S7-7, S7-9, S7-10, S3-6 | B |
| S7-9 | Algorithms pack | S7 | S6-4, S6-1 | B |
| S7-10 | Hardware pack | S7 | S2-7, S2-8, S2-10 | B |
| S8-1 | Taint and sinks | S8 | S0-3, S0-4 | B |
| S8-2 | Action classes, approval cards (U4), inbox continuations | S8 | S8-1 | U |
| S8-3 | Secret and egress ADV | S8 | S1-10 | B |
| S8-4 | OTel GenAI spans | S8 | S1-11 | B |
| S8-5 | Audit and watchdog environment controls | S8 | S1-11 | B |
| S9-1 | Bench runner | S9 | S1-9 | B |
| S9-2 | Suites | S9 | S9-1 | B |
| S9-3 | Trace graders | S9 | S9-1 | B |
| S9-4 | Exit report | S9 | all | Lead |

84 work packages: 77 builder packages (lane B), 4 UI packages (lane U; U3 and U5 are inside S1-8 and S2-4), 3 Lead tasks. Two of them start skipped under the accepted decisions: S1-16 (D3) and S3-5 (D7).

---

## Appendix B: reference map

Library IDs refer to `autonomous_intelligence_reference_library.csv`. Web sources were consulted on 2026-12-03; items marked "secondary" come from blogs or aggregators and need confirmation before they set a target.

| Plan area | Library references | Additional sources |
|---|---|---|
| Agent computer, sandboxes | R058 to R062 (coding agents), R068 (git worktree), R156 | [Claude Managed Agents overview](https://platform.claude.com/docs/en/managed-agents/overview) and [engineering post](https://www.anthropic.com/engineering/managed-agents) (session, harness and sandbox split; credentials outside the sandbox); [SideKernel microVM sandbox on macOS](https://arxiv.org/pdf/2610.02456); [Sandman sandbox service](https://arxiv.org/pdf/2610.39711); [AI code sandboxes security study](https://arxiv.org/pdf/2606.08433); [Apple container agent sandbox example](https://github.com/squirrelsoft-dev/sandbox) (secondary); [agent sandboxing comparison](https://amux.io/guides/ai-agent-sandboxing/) (secondary) |
| Computer and browser use | R132 to R134, R178, R179 | [trycua/cua](https://github.com/trycua/cua) and [Lume](https://github.com/trycua/lume); [OSWorld-Verified leaderboard summaries](https://presenc.ai/research/osworld-computer-use-leaderboard-2026) (secondary, conflicting figures); [WebArena-Pro](https://arxiv.org/pdf/2611.17955); [Wuying-Browser-Agent](https://arxiv.org/pdf/2608.17319) |
| Media and design | R081 to R083, R165, R166 | [Figma: design systems and MCP](https://www.figma.com/blog/design-systems-ai-mcp/); [Penpot MCP server](https://penpot.app/penpot-mcp-server); [image API comparisons](https://www.recraft.ai/blog/best-ai-image-generation-api) (secondary) |
| Protocols | R148 (MCP), R149 (A2A), R150 (CloudEvents), R152 (OpenTelemetry) | [MCP 2026-07-28 specification post](https://blog.modelcontextprotocol.io/posts/2026-07-28/); [AAIF migration notes](https://aaif.io/blog/mcp-2026-07-28-whats-changing-and-how-to-migrate); [A2A v1.0 builder's guide](https://aaif.io/blog/a2a-v1-0-a-builder-s-guide-part-1-discovery-tasks-and-clients); [Agent Skills](https://agentskills.io/) and [Anthropic donation announcement](https://www.anthropic.com/news/donating-agent-skills-to-the-agentic-ai-foundation) |
| Memory and personalization | R014, R015, R017 to R020, R176, R177 | [Agent Zero Memory](https://arxiv.org/pdf/2608.29606); [query-conditioned memory compilation](https://arxiv.org/pdf/2610.23313); [curation and consolidation](https://arxiv.org/abs/2610.39790v1); [memory governance stress test](https://arxiv.org/pdf/2610.30698) |
| Messaging and publication | none | [WeCom self-built app callback (Hermes Agent docs)](https://hermes-agent.nousresearch.com/docs/zh-Hans/user-guide/messaging/wecom-callback); [WeCom to WeChat push with the WeChat plugin (wecomchan)](https://github.com/riba2534/wecomchan); [arxiv_latex_cleaner](https://opensource.googleblog.com/2019/02/arxiv-latex-cleaner.html); [ALC-NG and the cleaner reliability study](https://arxiv.org/abs/2604.20927) |
| Proactivity and daily life | R014, R016, R116 to R131, R135 to R140, R144, R174, R175 | [OpenClaw heartbeat docs](https://docs.openclaw.ai/gateway/heartbeat.md); [Hermes Agent](https://hermes-agent.nousresearch.com/docs); [ProAct idle-time compute](https://arxiv.org/pdf/2605.25971); [PRISM](https://arxiv.org/html/2602.01532v1); [Ask Less, Ask Better](https://arxiv.org/pdf/2610.24411) |
| Evidence, reproducibility records, scholarly data | R021 to R040, R041 to R047, R050 to R057 | Unpaywall search retirement noted in R039 |
| Research engines | R001 to R013, R094, R104 | [Kosmos](https://arxiv.org/abs/2511.02824); [Agentic Scientist v3 coverage](https://aiweekly.co/alerts/sakana-ai-open-sources-agentic-scientist-v3-with-alife-2026-paper) (secondary); [Yunque DeepResearch](https://arxiv.org/html/2601.19578); [BrowseComp-Plus](https://arxiv.org/html/2508.06600v1) |
| Self-improvement | R182 | [Evo-Harness](https://arxiv.org/abs/2608.15071); [Skill-V](https://arxiv.org/html/2610.11781v1); [HarnessEvolve](https://arxiv.org/html/2609.00829v1); [EvoGuard](https://arxiv.org/pdf/2611.06444); [OpenAI trace grading](https://developers.openai.com/api/docs/guides/trace-grading) |
| Finance | R089 to R092, R140 | [Agentic quantitative trading survey](https://arxiv.org/pdf/2608.31041); [PortBench](https://arxiv.org/pdf/2605.27887); [backtesting validity review](https://arxiv.org/pdf/2611.24133); [QuantHarness](https://arxiv.org/pdf/2610.26101); [TradingAgents](https://arxiv.org/abs/2412.20138) |
| Science and math | R093 to R103 | Lean 4, Mathlib, Z3 and SymPy entries in the library |
| Construction, CAD, BIM | none in the library | [BIM-Edit](https://arxiv.org/pdf/2606.20146); [BIBIMBAP](https://arxiv.org/pdf/2611.09933); [agentic 3D reconstruction in the built environment](https://arxiv.org/html/2611.28197v1); [CAD agents with a thousand parameters](https://arxiv.org/html/2611.26003v1); [PhyCAD](https://arxiv.org/pdf/2611.09401) |
| Systems and hardware | R063 to R072, R105 to R115, R145 to R155 | Library entries cover EDA, RTL, embedded, IaC adjacent tooling |
| Security | none in the library beyond R148 notes | [CaMeL](https://arxiv.org/pdf/2503.18813); [multi-agent CaMeL](https://arxiv.org/abs/2610.05640); [out-of-band defense evaluation](https://arxiv.org/pdf/2606.26479); [Conflux](https://arxiv.org/pdf/2611.08768) |
| Durable execution | R145, R146 | [Temporal AI ecosystem](https://temporal.io/blog/temporal-ai-partner-ecosystem); [Pydantic AI durable execution](https://pydantic.dev/docs/ai/capabilities/durable_execution/overview/index.md). The plan keeps Cantilune's own Session log, jobs and storage domains as the durable substrate and does not adopt an external workflow server. |
| Benchmarks | R167 to R181 | Listed in section 15.2 |
