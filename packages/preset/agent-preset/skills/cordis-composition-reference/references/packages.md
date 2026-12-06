# Loadable Harness plugin packages

This file is GENERATED from workspace manifests (`scripts/gen-plugin-packages.ts`) and verified fresh by `pnpm run verify-plugin-packages` (part of `doc-sync`); do not edit it by hand.

Every package below exports a Cordis plugin that a bundle patch can name in a Loader row. `Config` marks packages whose row accepts a `config` mapping; query `Config.listConfigs` through `cordis_inspect_query` (filter by `name`, then query the `entry` id) for the mounted schema. Packages under `experimental` are pre-stable.

## acp

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-acp` | yes | Automation-only Agent Client Protocol server for driving Cantilune agents over JSON-RPC stdio |

## api

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-api-account-controller` | no | Expose safe account operations over authenticated Remote |
| `@moonweaveai/dsh-api-gateway` | yes | Typert Remote Host dispatcher and Client API endpoint |
| `@moonweaveai/dsh-api-job-controller` | yes | Job Remote observation stream and the reference-counted client job-output service |
| `@moonweaveai/dsh-api-remote-access` | no | Method-level Remote access control for non-owner Peers and the per-Peer access snapshot |
| `@moonweaveai/dsh-api-remotes` | no | Remote BFF assembly for application-selected Host capabilities |
| `@moonweaveai/dsh-api-session-controller` | yes | Session Remote commands, cold reads, and live control transport |
| `@moonweaveai/dsh-api-settings-controller` | yes | Remote owner for the configuration surfaces over the settings-domain seams |
| `@moonweaveai/dsh-api-space-controller` | yes | Product space Remote: pages, mounted project files, agents, and @-mention replies in a real session. |
| `@moonweaveai/dsh-api-terminal-controller` | yes | Session-owned interactive terminals with shell discovery, screen recovery and typed Remote control |
| `@moonweaveai/dsh-api-workspace-controller` | yes | Workspace Remote commands and reconnect-safe state transport |
| `@moonweaveai/dsh-api-workspace-files` | yes | Workspace file service and Client resource provider: bounded reads, directory listing, and live metadata over the workspaceFiles Remote namespace |

## attachment

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-attachment-local` | yes | Private content-addressed DSH_HOME attachment storage |

## boot

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-config-editor` | no | Persist plugin configuration through profile patches and Loader reconciliation |
| `@moonweaveai/dsh-hmr` | yes | Coordinated module and profile configuration hot reload |
| `@moonweaveai/dsh-plugin-manager` | yes | Current-profile plugin and bundle management shared by dsh CLI, Web and agent tools |
| `@moonweaveai/dsh-plugin-market` | yes | Configured plugin market indexes for the Web Discover page and the plugin_market agent tool |

## browser-use

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-browser-use` | no | Exclusive named browser-use provider registration |

## bundle

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-acp-app` | no | The dsh ACP profile bundle: automation-only JSON-RPC stdio and process lifecycle over dsh-base |
| `@moonweaveai/dsh-headless` | yes | The dsh one-shot bundle: a direct core Agent/Session runner over dsh-base with no Host, HTTP, or browser layer |
| `@moonweaveai/dsh-sdk-app` | yes | The dsh SDK profile bundle: stdio JSON-RPC serving and process lifecycle over dsh-base |
| `@moonweaveai/dsh-web-app` | yes | The dsh browser-surface bundle: the web patch layer over dsh-base plus the runtime glue plugin (frontend dist serving, bash runtime variables, URL line) |

## client

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-client-connection` | yes | Authenticated RPC transport and generation lifecycle |
| `@moonweaveai/dsh-client-file-upload` | no | Agent-scoped browser file upload, streaming intake, and staged receipt service |
| `@moonweaveai/dsh-client-hmr` | yes | Web client graph synchronization and rebuilt-bundle reload transport |
| `@moonweaveai/dsh-client-locale` | no | Locale plugin: Host-backed preference, extensible language catalog, browser fallback, and typed built-in dictionaries |
| `@moonweaveai/dsh-client-modules` | no | Client module system, dual-face: node half composes the __DSH_BOOT__ entry graph (incremental dsh.client scan, bundle route, index tap, webPlugins service); browser half is the lazy-CJS module table the vendored cordis Loader consumes as its internal seam |
| `@moonweaveai/dsh-client-product-analytics` | yes | Desktop product event collection and authenticated Host reporting |
| `@moonweaveai/dsh-client-resources` | no | Unified client resource model: protocol-registered providers turn URL addresses into live values, consumed through the useResource global standard hook |
| `@moonweaveai/dsh-client-shortcuts` | yes | Application keyboard command registry and physical-key routing |
| `@moonweaveai/dsh-client-ui-agent-preset` | no | Agent-preset surfaces: the default for later sessions, this session's seat, and the composition editor |
| `@moonweaveai/dsh-client-ui-approval` | no | Approval composer takeover over the scoped Remote Event waterfall |
| `@moonweaveai/dsh-client-ui-attachment` | no | Dynamic attachment presentation plugin for conversation input, message-image, and trajectory image slots |
| `@moonweaveai/dsh-client-ui-brand-official` | no | Official Cantilune brand occupants for the Web client's sidebar slots |
| `@moonweaveai/dsh-client-ui-cantilune-model-label-1017` | no | Temporary 1017 release badge for official Cantilune Flash model labels |
| `@moonweaveai/dsh-client-ui-chat` | no | Chat Conversation target, node definitions, renderers, and details surface |
| `@moonweaveai/dsh-client-ui-commands` | no | Client command surface: global directory cache, '/' source, three command UI kinds, popupSelect registry |
| `@moonweaveai/dsh-client-ui-conversation` | no | Target-neutral Conversation assembly, shell, composer, queue, and view navigation |
| `@moonweaveai/dsh-client-ui-deliverables` | no | Changed-files card with per-file comparison tabs, delivery cards, and clickable final-response file references for Web |
| `@moonweaveai/dsh-client-ui-directory-picker-browse` | no | In-app directory browsing surface: the workspace directory-flow owner rendering the host's listing and creation primitives |
| `@moonweaveai/dsh-client-ui-directory-picker-native` | no | Native directory-picker surface: the renderless workspace directory-flow occupant driving the local Desktop or Host OS chooser |
| `@moonweaveai/dsh-client-ui-entity-surface` | no | Polymorphic client entity surface core: ctx.entityRegistry, ctx.entityRouter, Tier 1/2/3 chip/hover/embed renderers, and [[ / @ entity triggers |
| `@moonweaveai/dsh-client-ui-feed` | no | Feed source catalog and reader |
| `@moonweaveai/dsh-client-ui-goal` | no | Session goal surface: GoalBar docked above the composer, read from the goal session projection |
| `@moonweaveai/dsh-client-ui-input-trigger` | no | Input trigger pipeline: '/' and '@' detection, candidate menu, pick routing to registered sources |
| `@moonweaveai/dsh-client-ui-jobs` | no | Session-header background-job list with on-demand streaming record panels |
| `@moonweaveai/dsh-client-ui-layout` | no | Shell plugin: three-column AppFrame with drag handles, ctx.layout viewing-state service (navigation + panels) |
| `@moonweaveai/dsh-client-ui-message-feedback` | no | The Web feedback surface: per-message Like/Dislike in the assistant-message action strip and the feedback dialog behind both ratings and /feedback, backed by the messageFeedback and sessionFeedback Host Remotes |
| `@moonweaveai/dsh-client-ui-model-selection` | no | Model selection over the shared model catalog, Session projection, and session.selectModel |
| `@moonweaveai/dsh-client-ui-open-in-app` | no | Web "Open In..." controls: the Session-header split button opening the workspace directory in an installed application, and the document preview's default-application controls for one file |
| `@moonweaveai/dsh-client-ui-permission-presets` | no | Permission surfaces: a new-session default in General settings and a current-session /permission popup over the permissions projection |
| `@moonweaveai/dsh-client-ui-plan` | no | Plan mode controls, persistent transcript plan cards, and sidebar Markdown previews |
| `@moonweaveai/dsh-client-ui-plugin-manager` | yes | Plugin management for the dsh web client: the sidebar Plugins panel installs, enables, disables, retries, and composes installed plugin packages |
| `@moonweaveai/dsh-client-ui-reference` | no | Unified Web @file and @session reference source |
| `@moonweaveai/dsh-client-ui-renderer` | no | Browser UI renderer: React slot bindings, ctx.uiRenderer, and the assembled application root |
| `@moonweaveai/dsh-client-ui-schedule` | no | Host task management page and Session reminder catalog |
| `@moonweaveai/dsh-client-ui-secret-mask` | no | Web display masking for recognized credentials in sent user text |
| `@moonweaveai/dsh-client-ui-session` | no | Session Controller adapter for React and session-scoped slots |
| `@moonweaveai/dsh-client-ui-settings` | no | Settings domain base plugin: shared configuration forms and the canonical settings slot-type contract |
| `@moonweaveai/dsh-client-ui-settings-account` | yes | Manage Cantilune login and open Platform billing pages |
| `@moonweaveai/dsh-client-ui-settings-agent-loop` | no | Settings page of the agent loop on the dsh web client's Plugins page: the parallel tool-call cap of the agent-loop namespace |
| `@moonweaveai/dsh-client-ui-settings-general` | yes | Settings ownerless-copy and product onboarding plugin: the General section, shell trigger/header chrome content, settings dictionaries, and the versioned welcome notice |
| `@moonweaveai/dsh-client-ui-settings-models` | yes | Models settings and shared product-onboarding dialogs over existing settings and credential joins |
| `@moonweaveai/dsh-client-ui-settings-session-log` | no | General settings controls for Session-log upload with Cantilune API requests and stored Session cleanup |
| `@moonweaveai/dsh-client-ui-settings-shell` | no | Settings page of the shell executor on the dsh web client's Plugins page: the command timeout and the per-stream output cap of the shell namespace |
| `@moonweaveai/dsh-client-ui-settings-web-search` | no | Settings page of the SearXNG web-search provider on the dsh web client's Plugins page: its instance address |
| `@moonweaveai/dsh-client-ui-shortcuts` | no | Keyboard shortcut reference, recording, and local preference editing |
| `@moonweaveai/dsh-client-ui-sidebar` | no | Sidebar plugin: session multi-level tree, search, grouping, state dots |
| `@moonweaveai/dsh-client-ui-sidebar-browser` | no | Sandboxed Web browser tabs for the right Sidebar |
| `@moonweaveai/dsh-client-ui-sidebar-documentpreview` | yes | Extensible Sidebar previews for Office documents, spreadsheets, Markdown, code, images, PDF, HTML, and plain text |
| `@moonweaveai/dsh-client-ui-sidebar-right` | no | Right Sidebar: the docking surface's session-bound state, its panel and header expand control, and the navigation service over it |
| `@moonweaveai/dsh-client-ui-sidebar-terminal` | no | Interactive shell tabs for the right Sidebar |
| `@moonweaveai/dsh-client-ui-skill` | no | Web skill references and the dedicated skill tool row |
| `@moonweaveai/dsh-client-ui-space` | no | Product space page: page tree, mounted files, tasks, agents, and the conversation identity of an agent. |
| `@moonweaveai/dsh-client-ui-subagent` | no | Subagent conversation catalog, continuation routing UI, and '@' reference source |
| `@moonweaveai/dsh-client-ui-theme` | yes | Theme plugin: Host bootstrap for the pre-plugin palette; DOM-free ThemeRuntime for light/dark/system state; --dsw-* token styles and Appearance settings row |
| `@moonweaveai/dsh-client-ui-tool` | no | Client Tool call-tree renderer and keyed per-tool presentation slot |
| `@moonweaveai/dsh-client-ui-trajectory` | no | Trajectory event ledger with an interactive timing overview: pure-consumer plugin registering into the conversation ViewMap (no service) |
| `@moonweaveai/dsh-client-ui-user-questions` | no | Web ask_user_question composer takeover and plan-review presentation UI |
| `@moonweaveai/dsh-client-ui-workflow-run` | no | Durable workflow-run Conversation Node and nested member disclosure for dsh web |
| `@moonweaveai/dsh-client-ui-workspace` | no | Workspace picker plugin: one WorkspacePicker registered into the sidebar and empty-state workspace slots |

## compaction

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-command-compact` | no | Human-facing slash command for explicit session compaction |
| `@moonweaveai/dsh-compaction-basic` | yes | Token-meter-driven compaction policy and LLM summarization backend for the Cantilune |
| `@moonweaveai/dsh-compaction-image-offload` | no | Durable image offload for image-capable routes: replace over-budget request images with placeholders and retry |
| `@moonweaveai/dsh-compaction-tool-result-pruner` | yes | Replay-safe model-free head/middle/tail pruning for tool-result surface nodes |
| `@moonweaveai/dsh-tool-recall` | yes | Model-facing recall of exact compacted history segments by stable id |

## computer-use

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-computer-use` | no | Exclusive named computer-use provider registration |

## context

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-agent-instructions` | yes | Workspace context loader for AGENTS.md/CLAUDE.md instruction files |
| `@moonweaveai/dsh-entity-ref` | no | Isomorphic entity reference URI codec (dsh://<kind>/<id>), lossless lexical scanner, and Cordis prefix registry |
| `@moonweaveai/dsh-file-reference-local` | yes | Local-filesystem ctx.fileReferences provider with bounded fuzzy indexes |
| `@moonweaveai/dsh-harness-dev-context` | no | Model context naming the Cantilune checkout and Web GUI URL without letting either change the system prompt |
| `@moonweaveai/dsh-reply-language` | yes | System-prompt context that tells agents which language to reply in, from the member's preference |
| `@moonweaveai/dsh-session-reference` | yes | Cross-session snapshot references and durable untrusted model context (ctx.sessionReferenceResolver) |
| `@moonweaveai/dsh-time-context` | yes | Durable per-step context with the current time and elapsed time |
| `@moonweaveai/dsh-tmux-context` | yes | Opt-in durable per-step context with this agent's tmux pane and window location |

## core

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-agent` | no | Agent interface, registry, initiator scope, and event vocabulary for the Cantilune |
| `@moonweaveai/dsh-agent-default-model` | yes | Default model selection shared by Agent entry points |
| `@moonweaveai/dsh-agent-loop` | yes | The concrete agent loop plugin for the Cantilune |
| `@moonweaveai/dsh-agent-tool-presentation` | yes | Agent-plane presentation selector: composes one agent's tools as PTC mode or native tool calls |
| `@moonweaveai/dsh-session` | no | Event-sourced session store for the Cantilune |
| `@moonweaveai/dsh-system-prompt` | yes | System prompt assembly registry for the Cantilune |
| `@moonweaveai/dsh-tools` | yes | Tool registry and execution pipeline for the Cantilune |

## credentials

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-authorization` | no | Authorization seam (ctx.authorization): plugin-owned flows that obtain a credential through a conversation with the human |
| `@moonweaveai/dsh-cantilune-account-platform` | yes | Authorize Cantilune accounts through browser PKCE |
| `@moonweaveai/dsh-credentials-local` | yes | File-backed credentials provider ($DSH_HOME/.env under the live process environment) for the Cantilune |

## deliverables

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-tool-present` | yes | Explicit workspace file delivery declarations for the Cantilune |
| `@moonweaveai/dsh-workspace-changes` | yes | Per-turn workspace file changes recorded from git working-tree snapshots and whole-file captures, with per-file comparisons, for the Cantilune |

## document

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-office-to-pdf` | yes | Shared Office-to-PDF conversion with bounded queues and caching |

## experimental

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-experimental-agent-bus` | yes | Envelopes, threads, and delivery limits between resident agents, circles, and humans |
| `@moonweaveai/dsh-experimental-agent-team` | yes | Implicit-root Agent Teams roster, direct peer messaging, and shared task DAG |
| `@moonweaveai/dsh-experimental-api-messages` | yes | Authenticated message source status and history management |
| `@moonweaveai/dsh-experimental-api-speech-to-text` | yes | Authenticated experimental speech transcription for browser clients |
| `@moonweaveai/dsh-experimental-auto-review` | no | Per-tool LLM authorization review for the Cantilune Auto permission preset |
| `@moonweaveai/dsh-experimental-automations` | yes | Space automation engine: triggers, conditions, and data, agent, and external actions with the authorizer rechecked at dispatch |
| `@moonweaveai/dsh-experimental-bench` | yes | Benchmark runner: suites run each task in a fresh ephemeral environment, results are stored per run, task, model and pack version, and a regression gate and cost cap guard nightly runs |
| `@moonweaveai/dsh-experimental-browser-use-chrome-devtools-mcp` | yes | Experimental per-Session Chromium browser tools through chrome-devtools-mcp |
| `@moonweaveai/dsh-experimental-browser-use-env` | yes | Chromium runtime inside the environment bound to an Agent, with one browser context per Agent behind a Host loopback CDP endpoint |
| `@moonweaveai/dsh-experimental-browser-use-playwright-mcp` | yes | Experimental per-Session Chromium browser tools through @playwright/mcp |
| `@moonweaveai/dsh-experimental-browser-use-stagehand-native` | yes | Experimental Stagehand browser tools with separately configured native models |
| `@moonweaveai/dsh-experimental-budget` | yes | Budget ledger and spending-rate breakers for resident, circle, and project accounts |
| `@moonweaveai/dsh-experimental-capability-catalog` | yes | Capability catalog index (ctx.capabilities): plugin market, MCP registry, skills, environment images, and packs with ranking and scheduled refresh |
| `@moonweaveai/dsh-experimental-channels` | yes | External chat channels for resident agents: signed inbound messages become duty events, outbound sends follow owner and approval rules |
| `@moonweaveai/dsh-experimental-claude-code-mods` | yes | Experimental bridge: load Claude Code mods (hooks modules) and run their hook chains on Cantilune extension points |
| `@moonweaveai/dsh-experimental-client-ui-agent-team` | no | Web Agent Teams roster, task board, and teammate navigation |
| `@moonweaveai/dsh-experimental-client-ui-claude-code-mods` | no | Web band above the prompt for Claude Code mods: draws each session's mod tree and sends button presses back to the bridge |
| `@moonweaveai/dsh-experimental-client-ui-command-palette` | no | Global command palette for jumping between pages, creating Sessions, running commands, and searching Sessions |
| `@moonweaveai/dsh-experimental-client-ui-comms` | no | Web pages of the communication kinds: Messages, Inbox, and the Session chrome, read from the workspace store |
| `@moonweaveai/dsh-experimental-client-ui-cot-translation` | yes | Optional machine translation of expanded reasoning, preserving original Session text |
| `@moonweaveai/dsh-experimental-client-ui-customize` | no | Web Customize page: plugins, discovery, connectors, and skills over the workspace store |
| `@moonweaveai/dsh-experimental-client-ui-docs` | no | Web Docs page: page content, comments, sharing, and trash over the workspace store |
| `@moonweaveai/dsh-experimental-client-ui-environment-view` | yes | Environment tab of the right sidebar: live desktop and browser view of the Session's bound environment, with human takeover and return |
| `@moonweaveai/dsh-experimental-client-ui-files` | no | Web Files page: editor groups, tabs, folder views, quick open, search, drafts, and a sidebar file tree over the workspace file entities |
| `@moonweaveai/dsh-experimental-client-ui-goals-dashboards` | yes | Web Goals page and the shared work metrics service |
| `@moonweaveai/dsh-experimental-client-ui-home-inbox` | yes | Web Home page and getting-started onboarding pill: what needs you, today's agenda, and away summary |
| `@moonweaveai/dsh-experimental-client-ui-knowledge` | yes | Command-palette knowledge questions with citations the asker can read |
| `@moonweaveai/dsh-experimental-client-ui-messages` | no | Message plugin configuration page for Web and Desktop |
| `@moonweaveai/dsh-experimental-client-ui-people` | no | Web People area: organization, Customize, and Settings pages over the workspace store |
| `@moonweaveai/dsh-experimental-client-ui-session-workbench` | no | Session right-sidebar workbench: Start launcher, Git Review, Workspace Files editor, and parallel Side Question chat |
| `@moonweaveai/dsh-experimental-client-ui-space-views` | yes | Web renderer slot for Space saved view kinds, including form submission, with an install notice for kinds no plugin renders |
| `@moonweaveai/dsh-experimental-client-ui-voice-input` | no | Record speech and insert editable text into the conversation draft |
| `@moonweaveai/dsh-experimental-client-ui-work` | no | Web Projects and Calendar pages on the workspace store: task and project lists, week and month calendar, and their create, delete, and undo actions |
| `@moonweaveai/dsh-experimental-client-workspace-store` | no | Client entity cache of the workspace domain: queries, change stream, actions with undo, and selector sources for containers |
| `@moonweaveai/dsh-experimental-computer-use-cua-driver-mcp` | yes | Experimental computer use through an installed Cua Driver MCP executable |
| `@moonweaveai/dsh-experimental-computer-use-cua-driver-native` | no | Experimental computer-use provider embedding the Cua Driver native npm SDK |
| `@moonweaveai/dsh-experimental-computer-use-env` | yes | Desktop display and computer use inside the environment bound to an Agent, registered as the computer-use provider |
| `@moonweaveai/dsh-experimental-connectors` | yes | Mail and calendar connectors for resident agents: Gmail and Google Calendar, Microsoft Graph, and IMAP with CalDAV as duty sources and model tools |
| `@moonweaveai/dsh-experimental-cua-macos` | yes | macOS native provider for shared Computer Use application and window objects |
| `@moonweaveai/dsh-experimental-deep-research` | yes | Deep research workflow engine and citation verifier: sub-question planning, breadth-first web and scholar search, source reading, evidence-backed claim extraction, multi-source verification, contradiction marking, and cited report generation |
| `@moonweaveai/dsh-experimental-duty` | yes | Duty admission pipeline, trigger sources, and admission ledger for resident agents |
| `@moonweaveai/dsh-experimental-environment` | yes | Persistent, isolated agent environments, host provider, reference-counted leases, host capacity limits, and Agent binding |
| `@moonweaveai/dsh-experimental-environment-apple-container` | yes | Apple container environment provider running one Linux VM per container on macOS 26+ Apple silicon over vsock or exec-stdio |
| `@moonweaveai/dsh-experimental-environment-docker` | yes | Docker-compatible environment provider running rootless, non-privileged containers over the Engine API |
| `@moonweaveai/dsh-experimental-environment-egress` | yes | Credential reverse-proxy gateway, credentialed git remotes through the gateway, SNI/DNS forward proxy, egress policy, and audit stream for isolated agent environments |
| `@moonweaveai/dsh-experimental-environment-images` | yes | Multi-architecture environment image recipes, digest-pinned image catalog, SBOM manifest, and shared per-owner cache plan |
| `@moonweaveai/dsh-experimental-environment-ssh` | yes | SSH environment provider binding configured SSH aliases as persistent environments |
| `@moonweaveai/dsh-experimental-evidence` | yes | Claim ledger with content-addressed claims and sources, reproducibility-tuple runs, PROV-O, RO-Crate, BibTeX, and CSL JSON exports, and the evidence_add, evidence_link, evidence_verify, and evidence_query tools |
| `@moonweaveai/dsh-experimental-evolve` | yes | Evaluator-guided program evolution with environment-persisted MAP-Elites population store, deterministic perf/cgroup measurement, and evidence lineage claims |
| `@moonweaveai/dsh-experimental-harness-learning` | yes | Gated harness learning: mine failed or costly turns, negative feedback, and watchdog incidents into eval cases, propose skill or charter prompt edits, gate against regressions, and publish approved new versions |
| `@moonweaveai/dsh-experimental-heartbeat` | yes | Heartbeat v2: per-resident charter section, light-context ticks, silent acknowledgement, busy deferral, five agenda classes, and an idle budget |
| `@moonweaveai/dsh-experimental-human-inbox` | yes | Human inbox queue, decision audit, and approval bridge for resident agents |
| `@moonweaveai/dsh-experimental-inspector` | yes | Experimental cross-realm CDP hub for Host debugging and Client Runtime inspection |
| `@moonweaveai/dsh-experimental-intervention` | yes | Intervention policy and the notify tool: deliver, digest or drop a resident's proactive message by value, urgency, confidence, interruption cost and a daily budget, with per-resident learning from feedback |
| `@moonweaveai/dsh-experimental-mcp-apps-host` | yes | MCP Apps host: stores UI resources from MCP tool results and renders them in a sandboxed conversation node |
| `@moonweaveai/dsh-experimental-mcp-environment` | no | Placement provider that starts MCP servers inside the environment bound to an Agent |
| `@moonweaveai/dsh-experimental-media` | yes | Provider-backed image and speech generation service with image_generate, image_edit and speech_synthesize tools |
| `@moonweaveai/dsh-experimental-media-comfyui` | yes | Media provider that runs ComfyUI workflow templates on a server inside a GPU environment |
| `@moonweaveai/dsh-experimental-memory-sqlite` | yes | Experimental SQLite provider for ctx.memory: valid-time facts, entities, episodes, FTS5 recall, and an optional vector index |
| `@moonweaveai/dsh-experimental-messages` | yes | Experimental local message stream: authorized import, durable journal, and read-only query tools |
| `@moonweaveai/dsh-experimental-objectives` | yes | Objective tree: objectives, participants, and key results whose values follow bound records |
| `@moonweaveai/dsh-experimental-org` | yes | Circles, roles, assignments, and integrative decision records |
| `@moonweaveai/dsh-experimental-otel-genai` | yes | OpenTelemetry GenAI spans and environment metrics over the shared OTLP channels, off by default |
| `@moonweaveai/dsh-experimental-pack-ai-research` | yes | AI research pack: PyTorch CPU/CUDA and optional JAX toolchain over /cache with TeX Live, latexmk, Tectonic, and Quarto; ablation grid planner for research-loop and evidence runs; experiment report and manuscript verifier integration; publish and foreign-repo PR safety classifier; four research skills; role/duty templates; and keyless evaluation suite |
| `@moonweaveai/dsh-experimental-pack-algorithms` | yes | Domain pack algorithms: C++23 and Rust counter-measured optimization, differential oracles and property tests for evolve and verify, complexity plot specs for render, SAT/SMT/MIP solver helpers, skills, templates, and evaluation suite |
| `@moonweaveai/dsh-experimental-pack-build` | yes | Build domain pack (construction, CAD, BIM): STEP/IFC-SPF parser and non-destructive editor, configurable building compliance checker, code-CAD dimension checker with evolve hook, professional-seal guard, skills, and keyless evaluation suite |
| `@moonweaveai/dsh-experimental-pack-design` | yes | Design pack: Penpot MCP wiring, media/render/look atoms, W3C DTCG token and WCAG/APCA contrast tools, SVG asset checks, Agent Skills, role and duty templates, and a design rubric evaluation suite |
| `@moonweaveai/dsh-experimental-pack-finance` | yes | Finance pack: quant Python stack over /cache, read-only point-in-time market-data MCP server (SEC EDGAR, FRED, AKShare/Baostock, gateway-routed Tushare/Polygon/Databento, CCXT public), load-time trading key refusal, never-class trade/payment/transfer guard, backtest validity verifier, skills, role/duty templates, and evaluation suite |
| `@moonweaveai/dsh-experimental-pack-hardware` | yes | Hardware domain pack (circuits, EDA, embedded): waveform VCD/SPICE/FST parser and MCP server, KiCad ERC/DRC and Gerber/BOM validators, datasheet spec and C register header extractor, virtual-vs-physical flash safety classifier, skills, templates, and evaluation suite |
| `@moonweaveai/dsh-experimental-pack-life` | yes | Daily-life pack: a Bills and Subscriptions ledger with statement and receipt parsers and heartbeat checks, commerce staging that stops at the cart, and a checkout handoff the owner completes |
| `@moonweaveai/dsh-experimental-pack-science` | yes | Science pack: pixi scientific stack over /cache, read-only connectors MCP server with SHA-256 evidence descriptors, Lean 4 and Z3 verifiers, skills, role and duty templates, and evaluation suite |
| `@moonweaveai/dsh-experimental-pack-systems` | yes | Systems pack (software and distributed systems): IaC plan reviewer, OpenTelemetry trace incident analyzer, deploy/publish safety classifier, bundled engineering skills, role and duty templates, and evaluation suite |
| `@moonweaveai/dsh-experimental-ptc-runtime-python` | yes | CPython subprocess implementation of the Cantilune PTC execution seam |
| `@moonweaveai/dsh-experimental-render` | yes | Render and look services and tools: diagrams, charts, documents, and PDF pages rendered in the Session's environment to PNG or SVG attachments, and images of files, pages, render results, URLs, and windows for the model |
| `@moonweaveai/dsh-experimental-research-loop` | yes | Research loop state graph, transition operators, manuscript polish pipeline, and release packaging: durable campaign storage domain, Space mirroring, framing pivots, ablations, literature probes, retraction cascade, experiment selection, checkpoints, point-in-time cutoffs, claim-backed LaTeX macros/tables, bundled venue skills, polish loop, arXiv/repro/RO-Crate 1.2 packaging, and approval-gated uploads |
| `@moonweaveai/dsh-experimental-resident` | yes | Resident agent identities with revisioned charters over the domain data form |
| `@moonweaveai/dsh-experimental-resident-profile-controller` | yes | Host controller for resident profiles, memory corrections, and charter drafts |
| `@moonweaveai/dsh-experimental-scholar` | yes | Polite-pool scholarly metadata client with per-source rate limits and a durable response cache, exposed as ctx.scholar and as an MCP stdio server, plus an approval-gated Zotero Web API connector and a literature funnel that watches feeds, scores papers, and indexes them into a Space database and the evidence ledger |
| `@moonweaveai/dsh-experimental-session-inspector` | no | Experimental virtualized Session log and live Chat group/node inspectors |
| `@moonweaveai/dsh-experimental-space-chat` | yes | Chat channels, resident chat delivery, bus projection, and card actions that write back to the agent bus |
| `@moonweaveai/dsh-experimental-space-peer-auth` | yes | Space-authenticated Connection peers for resident profile RPCs |
| `@moonweaveai/dsh-experimental-speech-to-text` | yes | Experimental speech recognition with independently selectable providers |
| `@moonweaveai/dsh-experimental-speech-to-text-sensevoice` | yes | Local SenseVoice ONNX transcription with a managed sherpa-onnx process |
| `@moonweaveai/dsh-experimental-taint` | yes | Per-Session taint state and sink gating: the lowest trust that influenced the model since the last human-verified input, and an allow, approve, or refuse decision for sensitive operations |
| `@moonweaveai/dsh-experimental-tool-agent-bus` | no | Model tools that send, read, and list agent-bus threads for the calling resident |
| `@moonweaveai/dsh-experimental-tool-agent-team` | yes | Scoped model-facing Agent Teams tools over ctx.agentTeams |
| `@moonweaveai/dsh-experimental-tool-environment` | yes | Model tool to inspect, snapshot, restore, change, and forward ports of the bound environment |
| `@moonweaveai/dsh-experimental-tool-memory` | yes | Experimental model tools memory_recall, memory_remember, and memory_request_forget over a resident's ctx.memory |
| `@moonweaveai/dsh-experimental-tool-resident` | no | Model tool to read a resident's applied charter |
| `@moonweaveai/dsh-experimental-tool-worktree` | no | Model tool that creates and enters a new Git worktree |
| `@moonweaveai/dsh-experimental-translator` | yes | Machine translation with reusable Session results |
| `@moonweaveai/dsh-experimental-user-model` | yes | Owner profile in resident memory: stated preferences, routines inferred untrusted until confirmed, interruption boundaries, and logged personalization context |
| `@moonweaveai/dsh-experimental-verify` | yes | Verifier registry whose results are evidence claims: executable, rubric, cross-model, formal, data, and LaTeX checks |
| `@moonweaveai/dsh-experimental-watchdog` | yes | Watchdog: independent monitor process and restricted Host control interface for liveness, stuck turns, repeated calls, and spend |
| `@moonweaveai/dsh-experimental-workforce` | yes | Resident admission, credential grant enforcement, access revocation, and stored lifecycle records |
| `@moonweaveai/dsh-experimental-workspace-comms` | yes | Workspace entity kinds and actions for communication: groups, messages, work sessions, Inbox items, allowances, and checkpoints |
| `@moonweaveai/dsh-experimental-workspace-domain` | yes | Workspace domain core: entity kind and action registries, authority, approval replay, activity, undo, and the change stream behind the workspace Remote |
| `@moonweaveai/dsh-experimental-workspace-knowledge` | yes | Knowledge entity kinds and actions on the workspace domain: docs, files, editor tabs, notices, and doc comments |
| `@moonweaveai/dsh-experimental-workspace-people` | yes | People and organization kinds of the workspace domain: members, agents, teams, roles, and spaces, with their lab actions |
| `@moonweaveai/dsh-experimental-workspace-work` | no | Work area of the workspace domain: projects, tasks, milestones, saved views, and calendar blocks with the lab actions on them |
| `@moonweaveai/dsh-experimental-worktree` | yes | Creates a named Git worktree and changes the calling Session working directory |
| `@moonweaveai/dsh-hooks-claude-code` | yes | Bridge plugin: run a Claude Code hooks.json / settings hook config on the Cantilune interception seams |
| `@moonweaveai/dsh-hooks-codex` | yes | Bridge plugin: run a Codex hooks.json hook config on the Cantilune interception seams |
| `@moonweaveai/dsh-session-title-all-prompts-llm` | yes | All-user-messages LLM provider plugin for Cantilune session titles |
| `@moonweaveai/dsh-skill-badge` | no | Bundled dsh badge skill provider for Cantilune |
| `@moonweaveai/dsh-tool-ralph` | yes | Model-facing fresh-agent Ralph loop over the workflow and subagent seams |
| `@moonweaveai/dsh-tool-session-query` | yes | Workspace-authorized model-facing session history search, trace, and event read tools |
| `@moonweaveai/dsh-tool-terminal` | yes | Six model-facing persistent PTY tools with owner isolation and generic background-job integration |
| `@moonweaveai/dsh-webhook` | no | Fire-and-forget webhook rule runtime that creates Workspace-backed Cantilune Sessions |
| `@moonweaveai/dsh-webhook-github` | yes | Signed GitHub HTTP webhook adapter for the Cantilune webhook runtime |

## extensions

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-client-ui-cordis` | no | Cordis dynamic-plugin definition card: the keyed cordis_define tool row with its run/stop switch |
| `@moonweaveai/dsh-cordis-client-runner` | no | Browser half of dynamic dual-half plugin packages: event subscription, closure evaluation, guard facade, and loader entries |
| `@moonweaveai/dsh-cordis-host-runner` | yes | Dynamic package definition registry, host-half sandbox lifecycle, and invoke handler table for model-mounted dual-half packages |
| `@moonweaveai/dsh-tool-cordis` | no | Read-only runtime API inspection for Harness plugin development |

## feedback

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-command-feedback` | no | Log-only session feedback: the record event, the sessionFeedback Host Remote, and the human-facing slash command |
| `@moonweaveai/dsh-message-feedback` | yes | Canonical Session-log ratings and notes for finalized assistant messages |

## fs

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-fs-local` | yes | Local-filesystem implementation of the Cantilune filesystem seam (ctx.fs) |
| `@moonweaveai/dsh-fs-observation-policy` | no | File-context policy plugin for the Cantilune — observed-state, read-before-edit, and version-guarded write/edit added over the ctx.fs provider seam through the fs/* event gate (no service API) |
| `@moonweaveai/dsh-fs-sandbox` | yes | Sandbox-enforcing implementation of the Cantilune filesystem seam: fences write/edit by the per-call sandbox mode (read-only denies mutation, workspace-write contains it to the workspace + temp roots) while reads pass through |
| `@moonweaveai/dsh-tool-fs` | yes | Model-facing filesystem tools (read, write, edit) over the Cantilune filesystem seam (ctx.fs) |
| `@moonweaveai/dsh-tool-fs-search` | yes | Model-facing filesystem discovery tools (glob, grep) backed by the packaged ripgrep binary (@vscode/ripgrep) |
| `@moonweaveai/dsh-tool-str-replace-editor` | yes | Model-facing view, create, literal replace, and line insert tool over the Harness filesystem service |

## goal

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-command-goal` | no | Human-facing slash command for persisted same-session goals |
| `@moonweaveai/dsh-goal` | yes | Event-sourced same-session goal state and lifecycle service for the Cantilune |
| `@moonweaveai/dsh-goal-round-driver` | no | Race-fenced same-session goal-round driver |
| `@moonweaveai/dsh-tool-goal` | yes | Model-facing same-session goal tools with execution-time authority checks |

## guard

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-repeat-tool-reminder` | yes | Repeat-tool-call guard plugin: advisory reminders when an agent loops on identical tool calls |
| `@moonweaveai/dsh-tool-call-timeout-policy` | no | Tool-call timeout policy: a tools/execute wrapper that arms a per-tool deadline on exec.signal and returns TOOL_TIMEOUT when it wins |

## host

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-host-directory-picker-auto` | no | Adaptive chooser of the directory-picker seam: resolves the host situation at boot and mounts the native or browse backend for the Cantilune web GUI host |
| `@moonweaveai/dsh-host-directory-picker-browse` | yes | In-app browsing backend of the directory-picker seam (listing/creation primitives over the host filesystem) |
| `@moonweaveai/dsh-host-directory-picker-native` | no | Native-OS-chooser backend of the directory-picker seam for the Cantilune web GUI host |
| `@moonweaveai/dsh-host-frontend-static` | yes | SPA dist server for the Web shell: owns the webserver fallback seat, serving explicit index entries and static assets with traversal rejection and 404 misses |
| `@moonweaveai/dsh-host-open-in-app` | yes | Host half of open-in-app: resolved application catalog, icons, and the launch endpoint as three webServer routes |
| `@moonweaveai/dsh-host-plugin-inventory` | no | Read-only Remote projection of current Cordis Loader plugin state |
| `@moonweaveai/dsh-host-product-telemetry-otel` | yes | Explicit product usage events exported through OpenTelemetry HTTP logs |
| `@moonweaveai/dsh-host-webserver` | yes | Web route-registration plugin: HTTP and upgrade routes, index transform taps, and static dist fallback; knows no harness concepts |

## interaction

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-commands` | no | Plugin-owned human command registry for Cantilune UIs |
| `@moonweaveai/dsh-permission-presets` | yes | User-facing permission presets (ctx.permissionPresets) for the Cantilune: one product-level Permissions select bundling the sandbox-mode and approval-policy knobs, written through to their own session events |
| `@moonweaveai/dsh-tool-ask-user` | yes | Model-facing ask_user_question tool over the ctx.userQuestions seam |
| `@moonweaveai/dsh-user-approval` | yes | User-approval seam (ctx.approval) for the Cantilune: one-shot permission decisions dispatched to composed answerers over the approval/request waterfall, fail-closed by default |
| `@moonweaveai/dsh-user-questions` | no | Abstract user-questions seam (ctx.userQuestions) for asking the human during agent runs |

## jobs

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-jobs-local` | yes | Process-local implementation of the Cantilune background job registry seam |
| `@moonweaveai/dsh-tool-jobs` | yes | Model-facing background job control tools (job_output, job_list, job_kill) over the ctx.jobs registry |

## llm

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-cantilune-llm-api-extensions` | no | Additive request-field registry for the official Cantilune LLM API adapter |
| `@moonweaveai/dsh-llm` | no | Provider-neutral LLM service interface for the Cantilune |
| `@moonweaveai/dsh-llm-cantilune-account` | yes | Cantilune account provider authentication and discovery |
| `@moonweaveai/dsh-llm-cantilune-api-key` | yes | Cantilune api-key provider authentication and discovery |
| `@moonweaveai/dsh-llm-pi-ai` | yes | pi-ai-backed Cantilune adapter for the Cantilune LLM seam (design-verification twin of dsh-llm-cantilune) |
| `@moonweaveai/dsh-llm-retry` | yes | Provider-routed LLM request retry policy for the Cantilune |
| `@moonweaveai/dsh-plugin-package-inventory-cantilune` | yes | Active Loader-backed plugin package inventory for official Cantilune LLM API requests |
| `@moonweaveai/dsh-token-meter` | yes | Replay-aware token measurement service (ctx.tokenMeter) for the Cantilune |

## lsp

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-lsp` | no | Abstract LSP capability seam (ctx.lsp) for the Cantilune — language-server provider registry keyed by branded id and extension mapping, order-independent per-query selection, normalized definition/references/implementation/hover requests and results, and the LspError taxonomy |
| `@moonweaveai/dsh-lsp-stdio` | yes | Generic stdio language-server provider for the Cantilune LSP capability seam (ctx.lsp) — spawns configured servers, translates JSON-RPC, and serves transient-open goToDefinition/findReferences/goToImplementation/hover queries in the host filesystem namespace |
| `@moonweaveai/dsh-tool-lsp` | yes | Model-facing lsp tool over the Cantilune LSP capability seam (ctx.lsp) — one read-only tool with goToDefinition/findReferences/goToImplementation/hover operations, one-based UTF-16 cursor coordinates, bounded location rendering, and hover normalization |

## mcp

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-mcp-client` | yes | MCP client bridge: connects to MCP servers and registers their tools on ctx.tools |
| `@moonweaveai/dsh-mcp-resources` | no | Scoped MCP resource discovery and reading through shared model tools |

## plan

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-plan-mode` | yes | Logged per-agent plan mode with deployment guidance, a direct slash command, and a user-reviewed exit |

## preset

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-agent-preset` | yes | Declare an Agent capability composition in Cordis YAML |
| `@moonweaveai/dsh-agent-preset-registry` | yes | Declarative Agent preset registry and profile-backed editing |
| `@moonweaveai/dsh-persona` | yes | Composition-authored deployment persona section for the Cantilune |

## ptc-runtime

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-ptc-runtime-node` | yes | Node PTC execution with per-call sandboxed processes or in-memory REPL state |

## sandbox

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-sandbox-local` | yes | Local process-sandbox backends for the Cantilune sandbox seam: bwrap, the npm-distributed landlock-run launcher, macOS Seatbelt, or the Windows ACL restricted-token runner — functionally probed, fail-closed |
| `@moonweaveai/dsh-sandbox-policy` | yes | Per-call sandbox policy resolver and current model context: deployment fallbacks plus each session's mode and workspace root, shared by every enforcing capability family |

## schedule

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-schedule` | yes | Host-wide durable reminders with shared management and original-Session delivery |
| `@moonweaveai/dsh-tool-schedule` | yes | Model-facing reminder management tools (schedule_create, schedule_list, schedule_update, schedule_delete) over the Host ctx.schedule service |

## sdk

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-sdk-jsonrpc-server` | yes | Stdio JSON-RPC server plugin for out-of-process Cantilune SDK clients |

## session

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-session-checkpoint-policy` | no | Semantic session durability checkpoints before model requests and tool side effects |
| `@moonweaveai/dsh-session-log-cantilune` | yes | Incremental lossless session-log request extension for the official Cantilune LLM API |
| `@moonweaveai/dsh-session-persistence-jsonl` | yes | JSONL durable session persistence backend for the Cantilune |
| `@moonweaveai/dsh-session-projection` | no | Session-projection seam: the merge-extensible projection type table, the provider contract, and the ctx.sessionProjections registry serving whole current values of log-derived per-session state |
| `@moonweaveai/dsh-session-projection-cache` | yes | Persisted projection cache (ctx.sessionProjectionCache): durable per-session checkpoint records on the session_projcache storage domain (per-record layout), throttled write-behind, and the cached listing read |
| `@moonweaveai/dsh-session-stats` | no | Whole-log conversation counts and wall times projection (sessionStats) for the Cantilune |
| `@moonweaveai/dsh-session-telemetry-otel` | yes | Feedback-authorized Session logs over byte-bounded OpenTelemetry HTTP requests |
| `@moonweaveai/dsh-session-title` | yes | Log-backed session title service and provider registry for the Cantilune |
| `@moonweaveai/dsh-session-title-first-prompt-llm` | yes | First-message LLM provider plugin for Cantilune session titles |
| `@moonweaveai/dsh-session-turn-outline` | no | Whole-log turn outline projection (turnOutline) for the Cantilune |
| `@moonweaveai/dsh-tool-working-directory` | no | Read and change the active Session working directory |
| `@moonweaveai/dsh-working-directory` | yes | Session working directories with durable changes and model context |

## session-query

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-session-log-export` | yes | Web Session-log export command and shared download dialog |
| `@moonweaveai/dsh-session-query-sqlite` | yes | Concrete ctx.sessionQuery backend with SQLite FTS5 search |

## settings

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-member-preferences` | no | Per-member preference storage (appearance, custom themes, reply language, quiet hours, region) with revision-checked writes and change events |
| `@moonweaveai/dsh-settings` | no | Abstract user-settings seam (ctx.settings) for the Cantilune |

## shell

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-bash-local` | yes | Local-subprocess implementation of the Cantilune bash executor seam |
| `@moonweaveai/dsh-bash-sandbox` | yes | Sandbox-consuming implementation of the Cantilune bash executor seam (confines every command via ctx.sandbox, reports denial/enforcement result facts) |
| `@moonweaveai/dsh-pwsh-local` | yes | Local PowerShell implementation of the Cantilune bash executor seam |
| `@moonweaveai/dsh-pwsh-sandbox` | yes | Sandbox-consuming implementation of the Cantilune PowerShell executor seam (confines every command via ctx.sandbox, reports denial/enforcement result facts) |
| `@moonweaveai/dsh-shell-env` | yes | Tool-independent managed DSH_* shell environment registry |
| `@moonweaveai/dsh-tool-bash` | yes | Model-facing bash tool with optional generic background-job and sandbox-escalation support |
| `@moonweaveai/dsh-tool-bash-persistent` | yes | Model-facing owner-scoped persistent Bash tool backed by the Harness PTY service |
| `@moonweaveai/dsh-tool-pwsh` | yes | Model-facing pwsh tool over the bash executor seam |
| `@moonweaveai/dsh-tool-pwsh-persistent` | yes | Model-facing owner-scoped persistent PowerShell tool backed by the Harness PTY service |

## skill

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-skill` | yes | Agent skill provider registry for the Cantilune |
| `@moonweaveai/dsh-skill-filesystem` | yes | Local filesystem skill provider for the Cantilune |
| `@moonweaveai/dsh-skill-office` | yes | Bundled Word, PowerPoint, and Excel workflows and LibreOffice Kit operations |
| `@moonweaveai/dsh-tool-skill` | yes | Model-facing skill loading tool for the Cantilune |
| `@moonweaveai/dsh-tool-workspace-dependencies` | yes | The load_workspace_dependencies tool: absolute paths into a bundled Python, Node.js, and pnpm payload |

## spill

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-spill-local` | yes | Local-filesystem implementation of the Cantilune spill storage seam (private session-scoped files) |
| `@moonweaveai/dsh-spill-policy` | yes | Token-budgeted tool-result retention with recoverable text and image paths |

## ssh

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-fs-remote-helper` | yes | Filesystem provider over a named remote-helper connection |
| `@moonweaveai/dsh-remote-helper` | no | Transport-agnostic remote helper protocol, stream authentication, verification, lease management and transport registry |
| `@moonweaveai/dsh-sandbox-remote-helper` | yes | Remote POSIX sandbox argv provider over a named remote-helper connection |
| `@moonweaveai/dsh-ssh` | yes | Shared OpenSSH connection and versioned POSIX remote helper |
| `@moonweaveai/dsh-subprocess-remote-helper` | yes | Subprocess and terminal provider over a named remote-helper connection |

## storage

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-storage` | no | Storage hub (ctx.storage): named backend registry plus mounted data-form facilities for the Cantilune |
| `@moonweaveai/dsh-storage-domain` | yes | Domain data form (ctx.storage.domain): schema-validated, event-emitting KV domains over storage backends for the Cantilune |
| `@moonweaveai/dsh-storage-json` | yes | JSON file KV storage backend for the Cantilune storage hub |
| `@moonweaveai/dsh-storage-sqlite` | yes | SQLite storage backend (kv facet) for the Cantilune storage hub |

## subagent

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-subagent` | yes | Abstract subagent seam (ctx.subagents): named-provider registry for delegating to child agents |
| `@moonweaveai/dsh-subagent-acp` | yes | Out-of-process ACP subagent backend: drives a child agent in a spawned subprocess over the Agent Client Protocol |
| `@moonweaveai/dsh-subagent-claude-code` | yes | One-shot Claude Code subagent provider over the official Agent SDK |
| `@moonweaveai/dsh-subagent-codex` | yes | One-shot Codex subagent provider over the official app-server protocol |
| `@moonweaveai/dsh-subagent-dsh-sdk` | yes | Out-of-process SDK subagent backend: drives a child Cantilune runtime subprocess over stdio JSON-RPC through the TypeScript SDK client |
| `@moonweaveai/dsh-subagent-fork-in-process` | yes | In-process fork subagent backend: runs a child agent seeded with a prefix of the parent's log |
| `@moonweaveai/dsh-subagent-spawn-in-process` | yes | In-process spawn subagent backend: runs a fresh child agent on ctx.agents |
| `@moonweaveai/dsh-tool-subagent` | yes | Model-facing subagent delegation tool over the ctx.subagents seam |
| `@moonweaveai/dsh-tool-subagent-control` | no | Globally named send_message, interrupt_agent, and list_agents tools over ctx.subagents continuations |

## subprocess

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-subprocess-local` | no | Local-subprocess implementation of the Cantilune subprocess seam |

## telemetry

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-otel` | no | Cordis service for independent ordinary-event, Session-log, span, and metric OTLP channels |

## terminal

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-terminal` | no | Persistent PTY session seam for the Cantilune — owner-scoped ids, backend registry, interactive sends, reads, signals, and awaited cleanup |
| `@moonweaveai/dsh-terminal-bash` | yes | Persistent shell PTY backend over the Cantilune subprocess terminal primitive |

## test-support

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-llm-replay` | yes | Replay LLM plugin: short-circuits llm/stream with model chunks reconstructed from a recorded session JSONL (keyless snapshot tests) |

## todo

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-tool-todo` | yes | Model-facing todo_write tool over the Cantilune event-sourced session log |

## typert

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-typert-loader` | yes | Loader integration for generated Typert package contributions |

## web

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-tool-web` | yes | Model-facing web tools (web_search, web_fetch) over the Cantilune web capability seam (ctx.web) |
| `@moonweaveai/dsh-web` | yes | Abstract web access capability seam (ctx.web) for the Cantilune — search/fetch provider registry, registration-order-independent selection, request/result vocabulary, and the WebError taxonomy |
| `@moonweaveai/dsh-web-cantilune-api` | yes | Cantilune Search and Fetch API providers for the Cantilune web capability seam (ctx.web) |
| `@moonweaveai/dsh-web-fetch-http` | yes | Anonymous public HTTP(S) fetch provider for the Cantilune web capability seam (ctx.web) |
| `@moonweaveai/dsh-web-search-cantilune` | yes | Cantilune-backed search provider (native web_search via the Anthropic-compatible API) for the Cantilune web capability seam (ctx.web) |
| `@moonweaveai/dsh-web-search-exa` | yes | Exa-backed search provider for the Cantilune web capability seam (ctx.web) |
| `@moonweaveai/dsh-web-search-perplexity` | yes | Perplexity-backed search provider for the Cantilune web capability seam (ctx.web) |
| `@moonweaveai/dsh-web-search-searxng` | yes | SearXNG-backed search provider for the Cantilune web capability seam (ctx.web) |

## workflow

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-tool-workflow` | yes | Model-facing workflow tool: run a JavaScript orchestration script over ctx.workflowEngine |
| `@moonweaveai/dsh-workflow-ptc` | yes | Workflow orchestration in the shared sandboxed Node PTC runtime |

## workspace

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/dsh-cantilune-tools` | no | Scoped semantic Cantilune space, content, work, and native agency tools over trusted application services. |
| `@moonweaveai/dsh-data-files` | yes | Versioned mounted project files with live authorization, retained checkpoints, and durable mutation reconciliation. |
| `@moonweaveai/dsh-data-sources` | no | Authoritative space and Session adapters for the Cantilune Data Tree |
| `@moonweaveai/dsh-data-tree` | yes | Source-neutral Data Tree, exact references, durable change receipts, snapshots and retention planning |
| `@moonweaveai/dsh-feed-collector` | yes | Built-in public information feed collection and source catalog |
| `@moonweaveai/dsh-project-graph` | yes | Bounded authorized project relationships and durable metadata observations |
| `@moonweaveai/dsh-space` | no | Product space ledger: pages, revisions, comments, and AI agents over the domain store, intersecting mounted project files without copying them. |
| `@moonweaveai/dsh-workspace` | no | Workspace entity registry (ctx.workspaceRegistry): durable workspace records with validated session attachment over the domain data form for the Cantilune |
