---
description: "The experimental group map: publicly installable pre-stable prototypes."
kind: "package-group"
---

# packages/experimental

English | [中文](README.zh.md)

## Summary

Install and compose experimental capabilities explicitly, without a product-support commitment. Package naming and publication follow the [experimental package policy](../../scripts/experimental-package-policy.ts). The [optional-bundle rule](../../.agents/notes/implemented/architecture/2026-09-21-experimental-capabilities-as-optional-bundles.md) determines which capabilities ship switched off with the installation for explicit selection in the GUI plugin manager’s Official group.

## Table of Contents

- [Experimental, optional, and Official](#status)
- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="status"></a>
## Experimental, optional, and Official

**Experimental** means the complete public capability remains under evaluation and is not a product-support commitment. Its behavior or API may change, and the capability may be withdrawn; engineering, security, documentation, testing, and released-data obligations still apply. A package belongs here only when its entire public contract is experimental or internal-only; an experimental option inside a product package stays with that product role.

**Optional** means a user explicitly selects the capability. **Official** means the project maintains and lists the package in the Plugins page. Neither describes maturity; publication, default installation, and GUI visibility do not determine maturity either. Product packages outside this group have maintained product roles, while their public APIs still follow the repository's pre-stable policy.

Promotion requires a named product role, documented public behavior and limitations, current consumers, release contents, and test evidence. Move the package to its product group, apply that group's naming rules, and update affected consumers together. The [subtree rules](AGENTS.md) govern dependency isolation and publication.

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`tool-session-query`](tool-session-query/README.md) | Workspace-authorized model session search, trace, and event reads | — |
| [`messages`](messages/README.md) | Authorized local message journal, archive import, and read-only query tools | — |
| [`session-search`](session-search/README.md) | Optional experimental global session search tools | — |
| [`ralph-bundle`](ralph-bundle/README.md) | Optional repeated delegation with an isolated workflow engine | — |
| [`terminal-bundle`](terminal-bundle/README.md) | Optional global persistent terminal tools | — |
| [`badge-skill-bundle`](badge-skill-bundle/README.md) | Optional powered-by-orsus badge skill | — |
| [`session-titles-bundle`](session-titles-bundle/README.md) | Optional titles following human prompts in a conversation | — |
| [`hook-protocol`](hook-protocol/README.md) | Hook bridge wire types and durable events | — |
| [`hooks-claude-code`](hooks-claude-code/README.md) | Claude Code hook bridge | — |
| [`hooks-codex`](hooks-codex/README.md) | Codex hook bridge | — |
| [`webhook`](webhook/README.md) | Authenticated delivery dispatch and Workspace Session creation | `ctx.webhookRuntime` |
| [`webhook-github`](webhook-github/README.md) | Signed GitHub webhook ingress | — |
| [`session-title-all-prompts-llm`](session-title-all-prompts-llm/README.md) | Session titles from all human prompts | — |
| [`tool-terminal`](tool-terminal/README.md) | Persistent terminal tools | — |
| [`tool-ralph`](tool-ralph/README.md) | Bounded repeated delegated tasks | — |
| [`skill-badge`](skill-badge/README.md) | The powered-by-orsus badge skill | — |
| [`translator`](translator/README.md) | Anonymous Google and Bing text translation | `ctx.translator` |
| [`client-ui-cot-translation`](client-ui-cot-translation/README.md) | Expanded reasoning translation and original-text controls | `ctx.cotTranslation` |
| [`cot-translation-bundle`](cot-translation-bundle/README.md) | Default-disabled reasoning translation composition | — |
| [`client-ui-environment-view`](client-ui-environment-view/README.md) | Environment tab for watching and taking over an Agent's browser or desktop | `ctx.environmentView`, `ctx.environmentTakeover` |
| [`mcp-apps-host`](mcp-apps-host/README.md) | Interactive MCP Apps in a sandboxed frame | `ctx.mcpApps` |
| [`integrations`](integrations/README.md) | Connected apps: catalogue, accounts, rules, calls with receipts, and change events | `ctx.integrations` |
| [`integration-apps`](integration-apps/README.md) | App definitions for code servers, messages, tasks, pages, files, office, feeds, research, design, monitoring, data, AI, and search | — |
| [`code-review`](code-review/README.md) | Pull requests of connected code servers and local branches: comments, checks, verdicts, and merges | `ctx.codeReview` |
| [`client-ui-code-review`](client-ui-code-review/README.md) | Code review page | — |
| [`openui`](openui/README.md) | Answers with live interface parts: prompt section and renderer | — |
| [`speech-to-text`](speech-to-text/README.md) | Named speech recognition providers | `ctx.speechToText` |
| [`speech-to-text-sensevoice`](speech-to-text-sensevoice/README.md) | Managed local SenseVoice inference | — |
| [`api-speech-to-text`](api-speech-to-text/README.md) | Authenticated transient transcription Remote | `ctx.speechController` |
| [`client-ui-voice-input`](client-ui-voice-input/README.md) | Microphone capture and guarded draft insertion | — |
| [`plugin-market-bundle`](plugin-market-bundle/README.md) | Custom plugin markets service and Stage 2 domain pack and environment image market catalog | — |
| [`voice-input-bundle`](voice-input-bundle/README.md) | Default-disabled optional voice input composition | — |
| [`agent-team-profile`](agent-team-profile/README.md) | Agent Teams collaboration, tools, and Web UI bundle for profiles without the workspace layer | — |
| [`agent-team`](agent-team/README.md) | Named teammates with direct messages and a durable shared task board | `ctx.agentTeams` |
| [`resident`](resident/README.md) | Durable resident agent identities with revisioned charters | `ctx.residents` |
| [`space-peer-auth`](space-peer-auth/README.md) | Space sign-in binding for resident profile RPCs | — |
| [`resident-profile-controller`](resident-profile-controller/README.md) | Space-authenticated Host controller for resident profiles, memory corrections, and charter drafts | `ctx.residentProfile` |
| [`org-system-profile`](org-system-profile/README.md) | Shipped Web and Desktop workspace layer: residents, org, workforce enforcement, duties, objectives, automations, budgets, Space chat, and the organization Web pages | — |
| [`watchdog`](watchdog/README.md) | Independent monitor and restricted Host control interface for liveness, stuck turns, repeated calls, and spend | `ctx.watchdog` |
| [`watchdog-profile`](watchdog-profile/README.md) | Profile layer that runs the watchdog monitor as a separate `orsus` process | — |
| [`client-ui-agent-team`](client-ui-agent-team/README.md) | Team roster, task board, and teammate navigation for Web | — |
| [`client-ui-files`](client-ui-files/README.md) | Files page: editor groups, tabs, folder views, quick open, search, drafts, and the sidebar file tree | — |
| [`client-ui-people`](client-ui-people/README.md) | People and organization page: chart, graph, roles, roster, activity, escalations, and agent profile | — |
| [`client-ui-home-inbox`](client-ui-home-inbox/README.md) | Home page: tasks due, decisions waiting, the latest brief, and resident status with daily budget | — |
| [`client-ui-goals-dashboards`](client-ui-goals-dashboards/README.md) | Work counts of one member: pending decisions, due tasks, running agents, and goal progress | `ctx.workMetrics` |
| [`client-ui-customize`](client-ui-customize/README.md) | Customize page (plugins, discover, connectors, skills, automations) and Agents/Credentials settings sections | — |
| [`client-ui-goals-dashboards`](client-ui-goals-dashboards/README.md) | Objective tree, typed key result progress, owners, contributors, linked projects, and value history | — |
| [`client-ui-goals-dashboards`](client-ui-goals-dashboards/README.md) | Automation editor: a trigger, flat conditions, and actions, a dry run against one sample record, and run history | `ctx.automationsPage` |
| [`client-ui-space-views`](client-ui-space-views/README.md) | Form submission for a saved form view, plus the renderer slot and install notice for other Space saved view kinds | `ctx.form` |
| [`client-ui-command-palette`](client-ui-command-palette/README.md) | Global command palette for Web: jump, create, commands, and search | `ctx.commandPalette` |
| [`client-workspace-store`](client-workspace-store/README.md) | Browser entity cache of the workspace domain with change stream, actions, and undo | `ctx.workspaceStore` |
| [`client-ui-knowledge`](client-ui-knowledge/README.md) | Command-palette questions with citations the asker can read, saved as a page or a task | `ctx.knowledgePage` |
| [`memory`](memory/README.md) | Resident memory Service Definition: valid-time facts, trust levels, and as-of recall | `ctx.memory` |
| [`memory-embedded`](memory-embedded/README.md) | Embedded `node:sqlite` storage engine for OrsusMem (`ctx.memory`): FTS5 recall, bitemporal history, and legacy v8 migration | `ctx.memory` |
| [`duty`](duty/README.md) | Duty admission pipeline, trigger sources, quiet hours gating, and admission ledger | `ctx.duties` |
| [`heartbeat`](heartbeat/README.md) | Per-resident ticks from a charter `heartbeat` section with light context, silent acknowledgement, busy deferral, five agenda classes, and an idle budget | `ctx.heartbeat` |
| [`user-model`](user-model/README.md) | The owner's stated preferences, routines inferred untrusted until a human confirms them, interruption boundaries, and logged personalization context in resident memory | `ctx.userModel` |
| [`intervention`](intervention/README.md) | Intervention policy and the `notify` tool: a resident's proactive message is delivered now, held for a digest, or dropped by value, urgency, confidence, interruption cost, a daily budget, and thresholds learned from feedback | `ctx.intervention` |
| [`connectors`](connectors/README.md) | Gmail, Microsoft Graph, and IMAP/CalDAV mail and calendar connectors: duty events from pushes, search, read, draft, and approval-gated send and calendar changes | `ctx.connectors` |
| [`environment`](environment/README.md) | Persistent, isolated agent environments, host provider, reference-counted leases, and host capacity limits | `ctx.environments` |
| [`environment-apple-container`](environment-apple-container/README.md) | Apple container VM-per-container environment provider on macOS 26+ Apple silicon over vsock or exec-stdio | — |
| [`environment-ssh`](environment-ssh/README.md) | SSH aliases bound as persistent remote environments over the existing SSH helper | — |
| [`mcp-environment`](mcp-environment/README.md) | Placement provider that runs MCP servers inside the Agent's bound environment and forwards HTTP ports | `ctx.mcpPlacement` |
| [`environment-docker`](environment-docker/README.md) | Docker-compatible Engine API provider running rootless, non-privileged containers on per-environment internal networks | — |
| [`environment-egress`](environment-egress/README.md) | Credential reverse-proxy gateway, credentialed git remotes through the gateway, SNI/DNS forward proxy, egress policy, and audit stream for isolated environments | `ctx.egress` |
| [`environment-images`](environment-images/README.md) | Multi-architecture env-core, env-gui, and env-gpu image recipes, GROBID, Docling, MinerU, and olmOCR document-parsing layers with their MCP server and evidence hook, digest-pinned catalog, SBOM manifest, and shared cache plan | `ctx.environmentImages` |
| [`capability-catalog`](capability-catalog/README.md) | Ranked index of plugin market entries, allow-listed MCP registry servers, skills, environment images, and domain packs with per-source reports and scheduled refresh | `ctx.capabilities` |
| [`otel-genai`](otel-genai/README.md) | OpenTelemetry GenAI spans for model, tool, and agent-step activity and environment CPU, memory, disk, and egress metrics over `ctx.otel` | — |
| [`render`](render/README.md) | Renders mermaid, graphviz, d2, vega-lite, wavedrom, svg, html, latex, pdf-page, excalidraw, matplotlib, and plotly in the Session's environment to PNG or SVG attachments with located syntax errors | `ctx.render` |
| [`channels`](channels/README.md) | Channel adapters for Telegram, email, WeCom WeChat, QQ, Slack, and Discord: signed inbound messages become untrusted duty events, owner replies are routine, and other outbound text waits for approval | `ctx.channels` |
| [`evidence`](evidence/README.md) | Claim ledger of content-addressed claims and sources, run reproducibility tuples that gate result claims, and PROV-O, RO-Crate 1.2, BibTeX, and CSL JSON exports | `ctx.evidence` |
| [`scholar`](scholar/README.md) | Polite-pool scholarly client for ten sources with per-source rate limits, a `scholar_cache` response cache, and an MCP stdio server | `ctx.scholar` |
| [`pack-hardware`](pack-hardware/README.md) | Hardware domain pack (circuits, EDA, embedded): VCD/SPICE/FST waveform engine and MCP server, KiCad ERC/DRC and Gerber/BOM checks, evidence-linked datasheet C header extractor, and `hardware-flash` safety classifier | `ctx.hardwarePack` |
| [`pack-life`](pack-life/README.md) | Bills and Subscriptions ledger with receipt, invoice, and statement parsers and heartbeat checks, commerce staging that refuses purchase confirmations and stops at the cart, and the `commerce_checkout` handoff to the owner | `ctx.billsLedger`, `ctx.commerceGuard` |
| [`pack-science`](pack-science/README.md) | Science domain pack with a `pixi` stack over `/cache`, unified read-only connectors MCP server for NCBI Entrez, UniProt, RCSB PDB, AlphaFold DB, ChEMBL, Reactome, ClinicalTrials.gov, and Galaxy with SHA-256 evidence descriptors, `science-hash` and Lean 4/Z3 verifiers, four scientific skills, role/duty templates, and evaluation suite | `ctx.scienceConnectors` |
| [`pack-design`](pack-design/README.md) | Design pack wiring Penpot MCP, `media`/`render`/`look` atoms, W3C DTCG token validation/export, WCAG 2.1/APCA contrast checks, SVG asset checks, five Agent Skills, role/duty templates, and a keyless design rubric evaluation suite | registers tools on `ctx.tools`, skills on `ctx.skills`, `publish` classifier on `ctx.autonomy` |
| [`pack-build`](pack-build/README.md) | Build domain pack (construction, CAD, BIM): STEP/IFC-SPF parser and non-destructive editor, configurable building compliance checker, code-CAD dimension checker with `ctx.evolve` hook, professional-seal guard, bundled skills, and keyless evaluation suite | `ctx.buildPack` |
| [`pack-finance`](pack-finance/README.md) | Finance domain pack with a quant Python `pixi` stack over `/cache`, read-only point-in-time `market-data` MCP server (SEC EDGAR, FRED, AKShare/Baostock, credential-gateway Tushare/Polygon/Databento, CCXT public), load-time trading key refusal, `never`-class `trade`/`payment`/`transfer` guard, `finance-backtest` validity verifier, four skills, role/duty templates, and evaluation suite | `ctx.financeMarketData`, `ctx.financePack` |
| [`pack-ai-research`](pack-ai-research/README.md) | AI research domain pack (Flagship Pack #1): `VARIANT=cpu\|cuda` TeX Live/latexmk/Tectonic/Quarto image and `/cache` `pixi` stack (PyTorch CPU/CUDA, optional JAX, MLflow, Optuna, DVC, Ray client, Hugging Face CLI, Jupyter), ablation grid planner bridged to `research-loop` and `evidence`, report and manuscript verifier integration, `publish` safety classifier for releases and foreign-repo PRs, four skills, role/duty templates, and keyless evaluation suite | `ctx.aiResearchPack` |
| [`verify`](verify/README.md) | Verifier registry whose seven built-in verifiers (executable, rubric, cross-model, formal, data, LaTeX claim consistency, LaTeX compile log) record each verdict as an evidence claim | `ctx.verifiers` |
| [`bench`](bench/README.md) | Benchmark runner that runs fixed task suites in fresh ephemeral environments through the headless profile, stores results per run, task, model, and pack version, refuses runs over the cost cap, and gates pass-rate regressions against a baseline | `ctx.bench` |
| [`media`](media/README.md) | Provider-backed image and speech generation service with `image_generate`, `image_edit` and `speech_synthesize` tools, and a test-only replay provider | `ctx.media` |
| [`media-comfyui`](media-comfyui/README.md) | Media provider that runs ComfyUI workflow templates on a server inside a GPU environment, reached only through the environment | provides the `comfyui` media provider |
| [`media-cloud`](media-cloud/README.md) | Hosted providers for `ctx.media` (OpenAI, Google, Black Forest Labs directly or through fal) that read keys from `ctx.credentials` and map provider failures to media errors | provides `ctx.media` providers |
| [`agent-bus`](agent-bus/README.md) | Envelopes, threads, hop and budget limits, and delivery between residents, circles, and humans | `ctx.agentBus` |
| [`space-chat`](space-chat/README.md) | Chat channels, resident chat delivery, bus projection, and card actions that write back to the bus | `ctx.spaceChat` |
| [`tool-agent-bus`](tool-agent-bus/README.md) | Model tools to send, read, and list agent-bus threads | registers tools on `ctx.tools`; consumes `ctx.agentBus` |
| [`budget`](budget/README.md) | Budget ledger for resident, circle, and project model spend, with a per-account spending-rate breaker | `ctx.budget` |
| [`human-inbox`](human-inbox/README.md) | Human inbox queue, decision audit, and approval bridge for resident agents | `ctx.humanInbox` |
| [`autonomy`](autonomy/README.md) | Autonomy matrix enforcement for resident agents: action classes, the pre-execute gate, and out-of-level actions as inbox drafts or approvals | `ctx.autonomy` |
| [`taint`](taint/README.md) | Per-Session taint state and sink gating: the lowest trust that influenced the model since the last human-verified input, and an approve or refuse decision for sensitive operations | `ctx.taint` |
| [`org`](org/README.md) | Circles, roles, assignments, and integrative decision records | `ctx.org` |
| [`workforce`](workforce/README.md) | Resident admission and credential grants over stored lifecycle records, access revocation, and probation runs in ephemeral environments | `ctx.workforce`, `ctx.workforceProbation` |
| [`objectives`](objectives/README.md) | Objective tree: objectives with participants and linked projects, and key results whose values follow bound records | `ctx.objectives` |
| [`automations`](automations/README.md) | Space automation engine: triggers, conditions, and data, agent, and external actions with the authorizer rechecked at dispatch | `ctx.automations` |
| [`auto-review`](auto-review/README.md) | Per-call same-model review before native or PTC inner tool execution | — |
| [`claude-code-mods`](claude-code-mods/README.md) | Run Claude Code mods as plugins: their hook chains on harness extension points and a band above the prompt | `ctx.claudeCodeMods` |
| [`client-ui-claude-code-mods`](client-ui-claude-code-mods/README.md) | The Web band that draws a mod's tree above the prompt and sends button clicks back | — |
| [`ptc-runtime-python`](ptc-runtime-python/README.md) | CPython subprocess backend for the PTC execution seam | `ctx.ptcRuntime` |
| [CUA](cua/README.md) | Shared application/window objects, consent, and logged execution. | Library |
| [macOS CUA](cua-macos/README.md) | Swift native execution and platform preparation. | `ctx.computerUse` |
| [`computer-use-cua-driver-mcp`](computer-use-cua-driver-mcp/README.md) | Use an installed Cua Driver through MCP | `ctx.computerUse` |
| [`computer-use-cua-driver-native`](computer-use-cua-driver-native/README.md) | Embed the Cua Driver native npm runtime | `ctx.computerUse` |
| [`computer-use-env`](computer-use-env/README.md) | Virtual desktop and computer use inside the Agent's bound environment | `ctx.computerUse` |
| [`screen-session`](screen-session/README.md) | Full-screen computer-use session state machine, takeover timers, Escape stop chord, and review routing | `ctx.screenSession` |
| [`browser-use-playwright-mcp`](browser-use-playwright-mcp/README.md) | Playwright browser tools over MCP | `ctx.browserUse` |
| [`browser-use-chrome-devtools-mcp`](browser-use-chrome-devtools-mcp/README.md) | Chrome DevTools inspection and browser control over MCP | `ctx.browserUse` |
| [`browser-use-stagehand-native`](browser-use-stagehand-native/README.md) | Stagehand browser operations with explicitly configured native models | `ctx.browserUse` |
| [`browser-use-env`](browser-use-env/README.md) | Chromium inside the Agent's bound environment with one browser context per Agent | `ctx.browserEnvironment` |
| [`browser-use-runtime`](browser-use-runtime/README.md) | Session-owned browser resources shared by experimental providers | — |
| [`inspector`](inspector/README.md) | Cross-realm CDP hub for Host debugging, Client Runtime inspection, network capture, and Cordis trees | `ctx.inspector` |
| [`session-inspector`](session-inspector/README.md) | Sidebar tables for raw Session logs and Chat nodes | — |
| [`inspector-profile`](inspector-profile/README.md) | Optional Web bundle for Session log and Chat node inspection | — |
| [`tool-agent-team`](tool-agent-team/README.md) | Nine tools that let the model create, message, and coordinate teammates | registers scoped tools on `ctx.tools` |
| [`tool-memory`](tool-memory/README.md) | Three tools that let a resident recall, remember, and ask to forget facts in its memory | registers tools on `ctx.tools`; consumes `ctx.residentMemory` |
| [`tool-resident`](tool-resident/README.md) | Tools to read a resident's charter and propose changes for review | registers tools on `ctx.tools`; consumes `ctx.residentCharters` |
| [`tool-environment`](tool-environment/README.md) | The `environment` tool: status, snapshot, approved restore and change requests, and Host port forwards for the bound environment | registers a tool on `ctx.tools`; consumes `ctx.environments` and `ctx.environmentBindings` |
| [`tool-worktree`](tool-worktree/README.md) | Optional bundle and model tool for creating and entering worktrees | `ctx.tools` |
| [`webworker-packer`](webworker-packer/README.md) | Builds the gzip-compressed VFS image consumed by the browser worker preview | library and CLI — no ctx key |
| [`webworker-runtime`](webworker-runtime/README.md) | Runs the harness plugin tree inside a dedicated browser worker | library and worker entry — no ctx key |
| [`worktree`](worktree/README.md) | Creates a named Git worktree and changes the calling Session directory | `ctx.worktrees` |

-----

<a id="related-documentation"></a>
## Related documentation

- [Experimental publication reference](../../scripts/experimental-package-policy.ts) — public defaults and private exceptions.
- [Worktrees](../../docs/subsystems/worktrees.md) — explicit branch and checkout creation.
- [Computer use](../../docs/subsystems/computer-use.md) — desktop provider choices.
- [Browser use](../../docs/subsystems/browser-use.md) — browser provider choices and Session ownership.
- [Agent Teams subsystem](../../docs/subsystems/agent-team.md) — durable Team types and the `ctx.agentTeams` service API.
- [Memory subsystem](../../docs/subsystems/memory.md) — resident facts, trust levels, and as-of recall.
- [Agent bus](../../docs/subsystems/agent-bus.md) — envelopes, threads, delivery, and limits.
- [Space platform](../../docs/subsystems/space-platform.md) — chat channels, `chat` delivery, bus projection, and card actions.
- [Experimental subtree rules](AGENTS.md) — what experimental status does and does not relax.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
