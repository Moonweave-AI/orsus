# Loadable Harness plugin packages

This file is GENERATED from workspace manifests (`scripts/gen-plugin-packages.ts`) and verified fresh by `pnpm run verify-plugin-packages` (part of `doc-sync`); do not edit it by hand.

Every package below exports a Cordis plugin that a bundle patch can name in a Loader row. `Config` marks packages whose row accepts a `config` mapping; query `Config.listConfigs` through `cordis_inspect_query` (filter by `name`, then query the `entry` id) for the mounted schema. Packages under `experimental` are pre-stable.

## acp

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-acp` | yes | Automation-only Agent Client Protocol server for driving Orsus agents over JSON-RPC stdio |

## api

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-api-account-controller` | no | Expose safe account operations over authenticated Remote |
| `@moonweaveai/orsus-api-gateway` | yes | Typert Remote Host dispatcher and Client API endpoint |
| `@moonweaveai/orsus-api-job-controller` | yes | Job Remote observation stream and the reference-counted client job-output service |
| `@moonweaveai/orsus-api-remote-access` | no | Method-level Remote access control for non-owner Peers and the per-Peer access snapshot |
| `@moonweaveai/orsus-api-remotes` | no | Remote BFF assembly for application-selected Host capabilities |
| `@moonweaveai/orsus-api-session-controller` | yes | Session Remote commands, cold reads, and live control transport |
| `@moonweaveai/orsus-api-settings-controller` | yes | Remote owner for the configuration surfaces over the settings-domain seams |
| `@moonweaveai/orsus-api-space-controller` | yes | Product space Remote: pages, mounted project files, agents, and @-mention replies in a real session. |
| `@moonweaveai/orsus-api-terminal-controller` | yes | Session-owned interactive terminals with shell discovery, screen recovery and typed Remote control |
| `@moonweaveai/orsus-api-workspace-controller` | yes | Workspace Remote commands and reconnect-safe state transport |
| `@moonweaveai/orsus-api-workspace-files` | yes | Workspace file service and Client resource provider: bounded reads, directory listing, and live metadata over the workspaceFiles Remote namespace |

## attachment

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-attachment-local` | yes | Private content-addressed ORSUS_HOME attachment storage |

## boot

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-config-editor` | no | Persist plugin configuration through profile patches and Loader reconciliation |
| `@moonweaveai/orsus-hmr` | yes | Coordinated module and profile configuration hot reload |
| `@moonweaveai/orsus-plugin-manager` | yes | Current-profile plugin and bundle management shared by orsus CLI, Web and agent tools |
| `@moonweaveai/orsus-plugin-market` | yes | Configured plugin market indexes for the Web Discover page and the plugin_market agent tool |

## browser-use

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-browser-use` | no | Exclusive named browser-use provider registration |

## bundle

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-acp-app` | no | The orsus ACP profile bundle: automation-only JSON-RPC stdio and process lifecycle over orsus-base |
| `@moonweaveai/orsus-headless` | yes | The orsus one-shot bundle: a direct core Agent/Session runner over orsus-base with no Host, HTTP, or browser layer |
| `@moonweaveai/orsus-sdk-app` | yes | The orsus SDK profile bundle: stdio JSON-RPC serving and process lifecycle over orsus-base |
| `@moonweaveai/orsus-web-app` | yes | The orsus browser-surface bundle: the web patch layer over orsus-base plus the runtime glue plugin (frontend dist serving, bash runtime variables, URL line) |

## client

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-client-connection` | yes | Authenticated RPC transport and generation lifecycle |
| `@moonweaveai/orsus-client-file-upload` | no | Agent-scoped browser file upload, streaming intake, and staged receipt service |
| `@moonweaveai/orsus-client-hmr` | yes | Delivery of client plugin graph changes and rebuilt bundles to open pages |
| `@moonweaveai/orsus-client-locale` | no | Locale plugin: Host-backed preference, extensible language catalog, browser fallback, and typed built-in dictionaries |
| `@moonweaveai/orsus-client-modules` | no | Client module system, dual-face: node half composes the __ORSUS_BOOT__ entry graph (incremental orsus.client scan, bundle route, index tap, webPlugins service); browser half is the lazy-CJS module table the vendored cordis Loader consumes as its internal seam |
| `@moonweaveai/orsus-client-product-analytics` | yes | Desktop product event collection and authenticated Host reporting |
| `@moonweaveai/orsus-client-resources` | no | Unified client resource model: protocol-registered providers turn URL addresses into live values, consumed through the useResource global standard hook |
| `@moonweaveai/orsus-client-shortcuts` | yes | Application keyboard command registry and physical-key routing |
| `@moonweaveai/orsus-client-ui-agent-preset` | no | Agent-preset surfaces: the default for later sessions, this session's seat, and the composition editor |
| `@moonweaveai/orsus-client-ui-approval` | no | Approval composer takeover over the scoped Remote Event waterfall |
| `@moonweaveai/orsus-client-ui-attachment` | no | Dynamic attachment presentation plugin for conversation input, message-image, and trajectory image slots |
| `@moonweaveai/orsus-client-ui-brand-official` | no | Official Orsus brand occupants for the Web client's sidebar slots |
| `@moonweaveai/orsus-client-ui-chat` | no | Chat Conversation target, node definitions, renderers, and details surface |
| `@moonweaveai/orsus-client-ui-commands` | no | Client command surface: global directory cache, '/' source, three command UI kinds, popupSelect registry |
| `@moonweaveai/orsus-client-ui-conversation` | no | Target-neutral Conversation assembly, shell, composer, queue, and view navigation |
| `@moonweaveai/orsus-client-ui-deliverables` | no | Changed-files card with per-file comparison tabs, delivery cards, and clickable final-response file references for Web |
| `@moonweaveai/orsus-client-ui-directory-picker-browse` | no | In-app directory browsing surface: the workspace directory-flow owner rendering the host's listing and creation primitives |
| `@moonweaveai/orsus-client-ui-directory-picker-native` | no | Native directory-picker surface: the renderless workspace directory-flow occupant driving the local Desktop or Host OS chooser |
| `@moonweaveai/orsus-client-ui-entity-surface` | no | Polymorphic client entity surface core: ctx.entityRegistry, ctx.entityRouter, Tier 1/2/3 chip/hover/embed renderers, and [[ / @ entity triggers |
| `@moonweaveai/orsus-client-ui-feed` | no | Feed source catalog and reader |
| `@moonweaveai/orsus-client-ui-goal` | no | Session goal surface: GoalBar docked above the composer, read from the goal session projection |
| `@moonweaveai/orsus-client-ui-input-trigger` | no | Input trigger pipeline: '/' and '@' detection, candidate menu, pick routing to registered sources |
| `@moonweaveai/orsus-client-ui-jobs` | no | Session-header background-job list with on-demand streaming record panels |
| `@moonweaveai/orsus-client-ui-layout` | no | Shell plugin: three-column AppFrame with drag handles, ctx.layout viewing-state service (navigation + panels) |
| `@moonweaveai/orsus-client-ui-message-feedback` | no | The Web feedback surface: per-message Like/Dislike in the assistant-message action strip and the feedback dialog behind both ratings and /feedback, backed by the messageFeedback and sessionFeedback Host Remotes |
| `@moonweaveai/orsus-client-ui-model-selection` | no | Model selection over the shared model catalog, Session projection, and session.selectModel |
| `@moonweaveai/orsus-client-ui-open-in-app` | no | Web "Open In..." controls: the Session-header split button opening the workspace directory in an installed application, and the document preview's default-application controls for one file |
| `@moonweaveai/orsus-client-ui-permission-presets` | no | Permission surfaces: a new-session default in General settings and a current-session /permission popup over the permissions projection |
| `@moonweaveai/orsus-client-ui-plan` | no | Plan mode controls, persistent transcript plan cards, and sidebar Markdown previews |
| `@moonweaveai/orsus-client-ui-plugin-manager` | yes | Host-side npm registry probe and the shared browser types that plugins use to add to the Customize page |
| `@moonweaveai/orsus-client-ui-reference` | no | Unified Web @file and @session reference source |
| `@moonweaveai/orsus-client-ui-renderer` | no | Browser UI renderer: React slot bindings, ctx.uiRenderer, and the assembled application root |
| `@moonweaveai/orsus-client-ui-schedule` | no | Host task management page and Session reminder catalog |
| `@moonweaveai/orsus-client-ui-screen-bar` | yes | Floating full-screen control bar, review card, first-use permissions sheet, and streaming voice UI for computer use on this computer |
| `@moonweaveai/orsus-client-ui-secret-mask` | no | Web display masking for recognized credentials in sent user text |
| `@moonweaveai/orsus-client-ui-session` | no | Session Controller adapter for React and session-scoped slots |
| `@moonweaveai/orsus-client-ui-settings` | no | Settings domain base plugin: shared configuration forms and the canonical settings slot-type contract |
| `@moonweaveai/orsus-client-ui-settings-account` | yes | Manage Orsus login and open Platform billing pages |
| `@moonweaveai/orsus-client-ui-settings-agent-loop` | no | Settings page of the agent loop on the orsus web client's Plugins page: the parallel tool-call cap of the agent-loop namespace |
| `@moonweaveai/orsus-client-ui-settings-general` | yes | Settings ownerless-copy and product onboarding plugin: the General section, shell trigger/header chrome content, settings dictionaries, and the versioned welcome notice |
| `@moonweaveai/orsus-client-ui-settings-models` | yes | Models settings and shared product-onboarding dialogs over existing settings and credential joins |
| `@moonweaveai/orsus-client-ui-settings-session-log` | no | General settings controls for Session-log upload with Orsus API requests and stored Session cleanup |
| `@moonweaveai/orsus-client-ui-settings-shell` | no | Settings page of the shell executor on the orsus web client's Plugins page: the command timeout and the per-stream output cap of the shell namespace |
| `@moonweaveai/orsus-client-ui-settings-web-search` | no | Settings page of the SearXNG web-search provider on the orsus web client's Plugins page: its instance address |
| `@moonweaveai/orsus-client-ui-shortcuts` | no | Keyboard shortcut reference, recording, and local preference editing |
| `@moonweaveai/orsus-client-ui-sidebar` | no | Sidebar plugin: session multi-level tree, search, grouping, state dots |
| `@moonweaveai/orsus-client-ui-sidebar-browser` | no | Sandboxed Web browser tabs for the right Sidebar |
| `@moonweaveai/orsus-client-ui-sidebar-documentpreview` | yes | Extensible Sidebar previews for Office documents, spreadsheets, Markdown, code, images, PDF, HTML, and plain text |
| `@moonweaveai/orsus-client-ui-sidebar-files` | no | Workspace file tree tab type for the right Sidebar: lazy directory listing over the workspaceFiles Remote namespace, opening files into the Sidebar |
| `@moonweaveai/orsus-client-ui-sidebar-right` | no | Right Sidebar: the docking surface's session-bound state, its panel and header expand control, and the navigation service over it |
| `@moonweaveai/orsus-client-ui-sidebar-terminal` | no | Interactive shell tabs for the right Sidebar |
| `@moonweaveai/orsus-client-ui-skill` | no | Web skill references and the dedicated skill tool row |
| `@moonweaveai/orsus-client-ui-space` | no | Product space page: page tree, mounted files, tasks, agents, and the conversation identity of an agent. |
| `@moonweaveai/orsus-client-ui-subagent` | no | Subagent conversation catalog, continuation routing UI, and '@' reference source |
| `@moonweaveai/orsus-client-ui-theme` | yes | Theme plugin: Host bootstrap for the pre-plugin palette; DOM-free ThemeRuntime for light/dark/system state; --dsw-* token styles and Appearance settings row |
| `@moonweaveai/orsus-client-ui-tool` | no | Client Tool call-tree renderer and keyed per-tool presentation slot |
| `@moonweaveai/orsus-client-ui-trajectory` | no | Trajectory event ledger with an interactive timing overview: pure-consumer plugin registering into the conversation ViewMap (no service) |
| `@moonweaveai/orsus-client-ui-user-questions` | no | Web ask_user_question composer takeover and plan-review presentation UI |
| `@moonweaveai/orsus-client-ui-workflow-run` | no | Durable workflow-run Conversation Node and nested member disclosure for orsus web |
| `@moonweaveai/orsus-client-ui-workspace` | no | Workspace picker plugin: one WorkspacePicker registered into the sidebar and empty-state workspace slots |

## compaction

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-command-compact` | no | Human-facing slash command for explicit session compaction |
| `@moonweaveai/orsus-compaction-basic` | yes | Token-meter-driven compaction policy and LLM summarization backend for the Orsus |
| `@moonweaveai/orsus-compaction-image-offload` | no | Durable image offload for image-capable routes: replace over-budget request images with placeholders and retry |
| `@moonweaveai/orsus-compaction-tool-result-pruner` | yes | Replay-safe model-free head/middle/tail pruning for tool-result surface nodes |
| `@moonweaveai/orsus-tool-recall` | yes | Model-facing recall of exact compacted history segments by stable id |

## computer-use

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-computer-use` | no | Exclusive named computer-use provider registration |

## context

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-agent-instructions` | yes | Workspace context loader for AGENTS.md/CLAUDE.md instruction files |
| `@moonweaveai/orsus-entity-ref` | no | Isomorphic entity reference URI codec (orsus://<kind>/<id>), lossless lexical scanner, and Cordis prefix registry |
| `@moonweaveai/orsus-file-reference-local` | yes | Local-filesystem ctx.fileReferences provider with bounded fuzzy indexes |
| `@moonweaveai/orsus-harness-dev-context` | no | Model context naming the Orsus checkout and Web GUI URL without letting either change the system prompt |
| `@moonweaveai/orsus-reply-language` | yes | System-prompt context that tells agents which language to reply in, from the member's preference |
| `@moonweaveai/orsus-session-reference` | yes | Cross-session snapshot references and durable untrusted model context (ctx.sessionReferenceResolver) |
| `@moonweaveai/orsus-time-context` | yes | Durable per-step context with the current time and elapsed time |
| `@moonweaveai/orsus-tmux-context` | yes | Opt-in durable per-step context with this agent's tmux pane and window location |

## core

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-agent` | no | Agent interface, registry, initiator scope, and event vocabulary for the Orsus |
| `@moonweaveai/orsus-agent-default-model` | yes | Default model selection shared by Agent entry points |
| `@moonweaveai/orsus-agent-loop` | yes | The concrete agent loop plugin for the Orsus |
| `@moonweaveai/orsus-agent-tool-presentation` | yes | Agent-plane presentation selector: composes one agent's tools as PTC mode or native tool calls |
| `@moonweaveai/orsus-session` | no | Event-sourced session store for the Orsus |
| `@moonweaveai/orsus-system-prompt` | yes | System prompt assembly registry for the Orsus |
| `@moonweaveai/orsus-tools` | yes | Tool registry and execution pipeline for the Orsus |

## credentials

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-account-platform` | yes | Authorize Orsus accounts through browser PKCE |
| `@moonweaveai/orsus-authorization` | no | Authorization seam (ctx.authorization): plugin-owned flows that obtain a credential through a conversation with the human |
| `@moonweaveai/orsus-credentials-local` | yes | File-backed credentials provider ($ORSUS_HOME/.env under the live process environment) for the Orsus |

## deliverables

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-tool-present` | yes | Explicit workspace file delivery declarations for the Orsus |
| `@moonweaveai/orsus-workspace-changes` | yes | Per-turn workspace file changes recorded from git working-tree snapshots and whole-file captures, with per-file comparisons, for the Orsus |

## document

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-office-to-pdf` | yes | Shared Office-to-PDF conversion with bounded queues and caching |

## experimental

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-experimental-agent-bus` | yes | Envelopes, threads, and delivery limits between resident agents, circles, and humans |
| `@moonweaveai/orsus-experimental-agent-team` | yes | Implicit-root Agent Teams roster, direct peer messaging, and shared task DAG |
| `@moonweaveai/orsus-experimental-api-messages` | yes | Authenticated message source status and history management |
| `@moonweaveai/orsus-experimental-api-speech-to-text` | yes | Authenticated experimental speech transcription for browser clients |
| `@moonweaveai/orsus-experimental-auto-review` | yes | Per-tool LLM authorization review for the Orsus Auto permission preset |
| `@moonweaveai/orsus-experimental-automations` | yes | Space automation engine: triggers, conditions, and data, agent, and external actions with the authorizer rechecked at dispatch |
| `@moonweaveai/orsus-experimental-bench` | yes | Benchmark runner: suites run each task in a fresh ephemeral environment, results are stored per run, task, model and pack version, and a regression gate and cost cap guard nightly runs |
| `@moonweaveai/orsus-experimental-browser-use-chrome-devtools-mcp` | yes | Experimental per-Session Chromium browser tools through chrome-devtools-mcp |
| `@moonweaveai/orsus-experimental-browser-use-electron-tab` | yes | Agent-owned Electron WebContentsView browser tab behind a bearer-authenticated, single-target loopback CDP relay |
| `@moonweaveai/orsus-experimental-browser-use-env` | yes | Chromium runtime inside the environment bound to an Agent, with one browser context per Agent behind a Host loopback CDP endpoint |
| `@moonweaveai/orsus-experimental-browser-use-playwright-mcp` | yes | Experimental per-Session Chromium browser tools through @playwright/mcp |
| `@moonweaveai/orsus-experimental-browser-use-stagehand-native` | yes | Experimental Stagehand browser tools with separately configured native models |
| `@moonweaveai/orsus-experimental-budget` | yes | Budget ledger and spending-rate breakers for resident, circle, and project accounts |
| `@moonweaveai/orsus-experimental-capability-catalog` | yes | Capability catalog index (ctx.capabilities): plugin market, MCP registry, skills, environment images, and packs with ranking and scheduled refresh |
| `@moonweaveai/orsus-experimental-channels` | yes | External chat channels for resident agents: signed inbound messages become duty events, outbound sends follow owner and approval rules |
| `@moonweaveai/orsus-experimental-claude-code-mods` | yes | Experimental bridge: load Claude Code mods (hooks modules) and run their hook chains on Orsus extension points |
| `@moonweaveai/orsus-experimental-client-ui-agent-team` | no | Web Agent Teams roster, task board, and teammate navigation |
| `@moonweaveai/orsus-experimental-client-ui-claude-code-mods` | no | Web band above the prompt for Claude Code mods: draws each session's mod tree and sends button presses back to the bridge |
| `@moonweaveai/orsus-experimental-client-ui-code-review` | no | Web Code review page: pull requests of connected code servers and local branches |
| `@moonweaveai/orsus-experimental-client-ui-command-palette` | no | Global command palette for jumping between pages, creating Sessions, running commands, and searching Sessions |
| `@moonweaveai/orsus-experimental-client-ui-comms` | no | Web pages of the communication kinds: Messages and the Session chrome, read from the workspace store |
| `@moonweaveai/orsus-experimental-client-ui-cot-translation` | yes | Optional machine translation of expanded reasoning, preserving original Session text |
| `@moonweaveai/orsus-experimental-client-ui-customize` | no | Web Customize page: plugins, discovery, connectors, and skills over the workspace store |
| `@moonweaveai/orsus-experimental-client-ui-docs` | no | Web Docs page: page content, comments, sharing, and trash over the workspace store |
| `@moonweaveai/orsus-experimental-client-ui-environment-view` | yes | Environment tab of the right sidebar: live desktop and browser view of the Session's bound environment, with human takeover and return |
| `@moonweaveai/orsus-experimental-client-ui-files` | no | Web Files page: editor groups, tabs, folder views, quick open, search, drafts, and a sidebar file tree over the workspace file entities |
| `@moonweaveai/orsus-experimental-client-ui-goals-dashboards` | yes | Web Goals page and the shared work metrics service |
| `@moonweaveai/orsus-experimental-client-ui-home-inbox` | yes | Web Home page and getting-started onboarding pill: what needs you, today's agenda, and away summary |
| `@moonweaveai/orsus-experimental-client-ui-knowledge` | yes | Command-palette knowledge questions with citations the asker can read |
| `@moonweaveai/orsus-experimental-client-ui-messages` | no | Message plugin configuration and the read-only WeChat page for Web and Desktop |
| `@moonweaveai/orsus-experimental-client-ui-people` | no | Web People area: organization, Customize, and Settings pages over the workspace store |
| `@moonweaveai/orsus-experimental-client-ui-session-workbench` | yes | Session right-sidebar workbench: Start launcher, Git Review, Workspace Files editor, and parallel Side Question chat |
| `@moonweaveai/orsus-experimental-client-ui-space-views` | yes | Web renderer slot for Space saved view kinds, including form submission, with an install notice for kinds no plugin renders |
| `@moonweaveai/orsus-experimental-client-ui-voice-input` | no | Record speech and insert editable text into the conversation draft |
| `@moonweaveai/orsus-experimental-client-ui-work` | no | Web Projects and Calendar pages on the workspace store: task and project lists, week and month calendar, and their create, delete, and undo actions |
| `@moonweaveai/orsus-experimental-client-workspace-store` | no | Client entity cache of the workspace domain: queries, change stream, actions with undo, and selector sources for containers |
| `@moonweaveai/orsus-experimental-code-review` | yes | Code review over connected code servers and local branches: pull requests, comments, checks, verdicts, and merges |
| `@moonweaveai/orsus-experimental-computer-use-cua-driver-mcp` | yes | Experimental computer use through an installed Cua Driver MCP executable |
| `@moonweaveai/orsus-experimental-computer-use-cua-driver-native` | no | Experimental computer-use provider embedding the Cua Driver native npm SDK |
| `@moonweaveai/orsus-experimental-computer-use-env` | yes | Desktop display and computer use inside the environment bound to an Agent, registered as the computer-use provider |
| `@moonweaveai/orsus-experimental-computer-use-guard` | yes | Computer-use action guard on cua/before-action enforcing never-operate rules, sensitive-step classification, taint and recipient escalation, and computerAct approvals |
| `@moonweaveai/orsus-experimental-computer-use-host-screen` | yes | Host full-screen computer-use provider (ctx.hostScreen, fullDisplay CUA, ScreenDisplayProvider) with OS-neutral driver seam and macOS ScreenCaptureKit + CGEventTap driver |
| `@moonweaveai/orsus-experimental-connectors` | yes | Mail and calendar connectors for resident agents: Gmail and Google Calendar, Microsoft Graph, and IMAP with CalDAV as duty sources and model tools |
| `@moonweaveai/orsus-experimental-cua-macos` | yes | macOS native provider for shared Computer Use application and window objects |
| `@moonweaveai/orsus-experimental-deep-research` | yes | Deep research workflow engine and citation verifier: sub-question planning, breadth-first web and scholar search, source reading, evidence-backed claim extraction, multi-source verification, contradiction marking, and cited report generation |
| `@moonweaveai/orsus-experimental-duty` | yes | Duty admission pipeline, trigger sources, and admission ledger for resident agents |
| `@moonweaveai/orsus-experimental-environment` | yes | Persistent, isolated agent environments, host provider, reference-counted leases, host capacity limits, and Agent binding |
| `@moonweaveai/orsus-experimental-environment-apple-container` | yes | Apple container environment provider running one Linux VM per container on macOS 26+ Apple silicon over vsock or exec-stdio |
| `@moonweaveai/orsus-experimental-environment-docker` | yes | Docker-compatible environment provider running rootless, non-privileged containers over the Engine API |
| `@moonweaveai/orsus-experimental-environment-egress` | yes | Credential reverse-proxy gateway, credentialed git remotes through the gateway, SNI/DNS forward proxy, egress policy, and audit stream for isolated agent environments |
| `@moonweaveai/orsus-experimental-environment-images` | yes | Multi-architecture environment image recipes, digest-pinned image catalog, SBOM manifest, and shared per-owner cache plan |
| `@moonweaveai/orsus-experimental-environment-ssh` | yes | SSH environment provider binding configured SSH aliases as persistent environments |
| `@moonweaveai/orsus-experimental-evidence` | yes | Claim ledger with content-addressed claims and sources, reproducibility-tuple runs, PROV-O, RO-Crate, BibTeX, and CSL JSON exports, and the evidence_add, evidence_link, evidence_verify, and evidence_query tools |
| `@moonweaveai/orsus-experimental-evolve` | yes | Evaluator-guided program evolution with environment-persisted MAP-Elites population store, deterministic perf/cgroup measurement, and evidence lineage claims |
| `@moonweaveai/orsus-experimental-harness-learning` | yes | Gated harness learning: mine failed or costly turns, negative feedback, and watchdog incidents into eval cases, propose skill or charter prompt edits, gate against regressions, and publish approved new versions |
| `@moonweaveai/orsus-experimental-heartbeat` | yes | Heartbeat v2: per-resident charter section, light-context ticks, silent acknowledgement, busy deferral, five agenda classes, and an idle budget |
| `@moonweaveai/orsus-experimental-human-inbox` | yes | Human inbox queue, decision audit, and approval bridge for resident agents |
| `@moonweaveai/orsus-experimental-inspector` | yes | Experimental cross-realm CDP hub for Host debugging and Client Runtime inspection |
| `@moonweaveai/orsus-experimental-integration-apps` | no | App definitions for ctx.integrations: code servers, messages, tasks, pages, files, office, feeds, research, design, monitoring, data, and AI |
| `@moonweaveai/orsus-experimental-integrations` | yes | Connected apps for members and agents: catalogue, accounts, rules, calls, receipts, and change events |
| `@moonweaveai/orsus-experimental-intervention` | yes | Intervention policy and the notify tool: deliver, digest or drop a resident's proactive message by value, urgency, confidence, interruption cost and a daily budget, with per-resident learning from feedback |
| `@moonweaveai/orsus-experimental-mcp-apps-host` | yes | MCP Apps host: stores UI resources from MCP tool results and renders them in a sandboxed conversation node |
| `@moonweaveai/orsus-experimental-mcp-environment` | no | Placement provider that starts MCP servers inside the environment bound to an Agent |
| `@moonweaveai/orsus-experimental-media` | yes | Provider-backed image and speech generation service with image_generate, image_edit and speech_synthesize tools |
| `@moonweaveai/orsus-experimental-media-comfyui` | yes | Media provider that runs ComfyUI workflow templates on a server inside a GPU environment |
| `@moonweaveai/orsus-experimental-memory-pipeline` | yes | Experimental LLM-native Orsus Agent Memory engine, REST API, multi-agent procedural contracts, and Cordis plugin |
| `@moonweaveai/orsus-experimental-messages` | yes | Experimental local message stream: authorized import, durable journal, and read-only query tools |
| `@moonweaveai/orsus-experimental-objectives` | yes | Objective tree: objectives, participants, and key results whose values follow bound records |
| `@moonweaveai/orsus-experimental-openui` | yes | Answers with live interface parts: Orsus component library for OpenUI Lang, its prompt section, and its renderer |
| `@moonweaveai/orsus-experimental-org` | yes | Circles, roles, assignments, and integrative decision records |
| `@moonweaveai/orsus-experimental-otel-genai` | yes | OpenTelemetry GenAI spans and environment metrics over the shared OTLP channels, off by default |
| `@moonweaveai/orsus-experimental-pack-ai-research` | yes | AI research pack: PyTorch CPU/CUDA and optional JAX toolchain over /cache with TeX Live, latexmk, Tectonic, and Quarto; ablation grid planner for research-loop and evidence runs; experiment report and manuscript verifier integration; publish and foreign-repo PR safety classifier; four research skills; role/duty templates; and keyless evaluation suite |
| `@moonweaveai/orsus-experimental-pack-algorithms` | yes | Domain pack algorithms: C++23 and Rust counter-measured optimization, differential oracles and property tests for evolve and verify, complexity plot specs for render, SAT/SMT/MIP solver helpers, skills, templates, and evaluation suite |
| `@moonweaveai/orsus-experimental-pack-build` | yes | Build domain pack (construction, CAD, BIM): STEP/IFC-SPF parser and non-destructive editor, configurable building compliance checker, code-CAD dimension checker with evolve hook, professional-seal guard, skills, and keyless evaluation suite |
| `@moonweaveai/orsus-experimental-pack-design` | yes | Design pack: Penpot MCP wiring, media/render/look atoms, W3C DTCG token and WCAG/APCA contrast tools, SVG asset checks, Agent Skills, role and duty templates, and a design rubric evaluation suite |
| `@moonweaveai/orsus-experimental-pack-finance` | yes | Finance pack: quant Python stack over /cache, read-only point-in-time market-data MCP server (SEC EDGAR, FRED, AKShare/Baostock, gateway-routed Tushare/Polygon/Databento, CCXT public), load-time trading key refusal, never-class trade/payment/transfer guard, backtest validity verifier, skills, role/duty templates, and evaluation suite |
| `@moonweaveai/orsus-experimental-pack-hardware` | yes | Hardware domain pack (circuits, EDA, embedded): waveform VCD/SPICE/FST parser and MCP server, KiCad ERC/DRC and Gerber/BOM validators, datasheet spec and C register header extractor, virtual-vs-physical flash safety classifier, skills, templates, and evaluation suite |
| `@moonweaveai/orsus-experimental-pack-life` | yes | Daily-life pack: a Bills and Subscriptions ledger with statement and receipt parsers and heartbeat checks, commerce staging that stops at the cart, and a checkout handoff the owner completes |
| `@moonweaveai/orsus-experimental-pack-science` | yes | Science pack: pixi scientific stack over /cache, read-only connectors MCP server with SHA-256 evidence descriptors, Lean 4 and Z3 verifiers, skills, role and duty templates, and evaluation suite |
| `@moonweaveai/orsus-experimental-pack-systems` | yes | Systems pack (software and distributed systems): IaC plan reviewer, OpenTelemetry trace incident analyzer, deploy/publish safety classifier, bundled engineering skills, role and duty templates, and evaluation suite |
| `@moonweaveai/orsus-experimental-ptc-runtime-python` | yes | CPython subprocess implementation of the Orsus PTC execution seam |
| `@moonweaveai/orsus-experimental-render` | yes | Render and look services and tools: diagrams, charts, documents, and PDF pages rendered in the Session's environment to PNG or SVG attachments, and images of files, pages, render results, URLs, and windows for the model |
| `@moonweaveai/orsus-experimental-research-loop` | yes | Research loop state graph, transition operators, manuscript polish pipeline, and release packaging: durable campaign storage domain, Space mirroring, framing pivots, ablations, literature probes, retraction cascade, experiment selection, checkpoints, point-in-time cutoffs, claim-backed LaTeX macros/tables, bundled venue skills, polish loop, arXiv/repro/RO-Crate 1.2 packaging, and approval-gated uploads |
| `@moonweaveai/orsus-experimental-resident` | yes | Resident agent identities with revisioned charters over the domain data form |
| `@moonweaveai/orsus-experimental-resident-profile-controller` | yes | Host controller for resident profiles, memory corrections, and charter drafts |
| `@moonweaveai/orsus-experimental-scholar` | yes | Polite-pool scholarly metadata client with per-source rate limits and a durable response cache, exposed as ctx.scholar and as an MCP stdio server, plus an approval-gated Zotero Web API connector and a literature funnel that watches feeds, scores papers, and indexes them into a Space database and the evidence ledger |
| `@moonweaveai/orsus-experimental-screen-session` | yes | Full-screen computer-use session Service Definition (ctx.screenSession), state machine, takeover timers, double-Esc chord, and fake display provider |
| `@moonweaveai/orsus-experimental-session-inspector` | no | Experimental virtualized Session log and live Chat group/node inspectors |
| `@moonweaveai/orsus-experimental-space-chat` | yes | Chat channels, resident chat delivery, bus projection, and card actions that write back to the agent bus |
| `@moonweaveai/orsus-experimental-space-peer-auth` | yes | Space-authenticated Connection peers for resident profile RPCs |
| `@moonweaveai/orsus-experimental-speech-to-text` | yes | Experimental speech recognition with independently selectable providers |
| `@moonweaveai/orsus-experimental-speech-to-text-sensevoice` | yes | Local SenseVoice ONNX transcription with a managed sherpa-onnx process |
| `@moonweaveai/orsus-experimental-speech-to-text-stream` | yes | Experimental ultra-lightweight local and opt-in cloud streaming speech recognition |
| `@moonweaveai/orsus-experimental-taint` | yes | Per-Session taint state and sink gating: the lowest trust that influenced the model since the last human-verified input, and an allow, approve, or refuse decision for sensitive operations |
| `@moonweaveai/orsus-experimental-tool-agent-bus` | no | Model tools that send, read, and list agent-bus threads for the calling resident |
| `@moonweaveai/orsus-experimental-tool-agent-team` | yes | Scoped model-facing Agent Teams tools over ctx.agentTeams |
| `@moonweaveai/orsus-experimental-tool-environment` | yes | Model tool to inspect, snapshot, restore, change, and forward ports of the bound environment |
| `@moonweaveai/orsus-experimental-tool-memory` | yes | Experimental model tools memory_recall, memory_remember, and memory_request_forget over a resident's ctx.memory |
| `@moonweaveai/orsus-experimental-tool-resident` | no | Model tool to read a resident's applied charter |
| `@moonweaveai/orsus-experimental-tool-worktree` | no | Model tool that creates and enters a new Git worktree |
| `@moonweaveai/orsus-experimental-translator` | yes | Machine translation with reusable Session results |
| `@moonweaveai/orsus-experimental-user-model` | yes | Owner profile in resident memory: stated preferences, routines inferred untrusted until confirmed, interruption boundaries, and logged personalization context |
| `@moonweaveai/orsus-experimental-verify` | yes | Verifier registry whose results are evidence claims: executable, rubric, cross-model, formal, data, and LaTeX checks |
| `@moonweaveai/orsus-experimental-watchdog` | yes | Watchdog: independent monitor process and restricted Host control interface for liveness, stuck turns, repeated calls, and spend |
| `@moonweaveai/orsus-experimental-workforce` | yes | Resident admission, credential grant enforcement, access revocation, and stored lifecycle records |
| `@moonweaveai/orsus-experimental-workspace-comms` | yes | Workspace entity kinds and actions for communication: groups, messages, work sessions, Inbox items, allowances, and checkpoints |
| `@moonweaveai/orsus-experimental-workspace-domain` | yes | Workspace domain core: entity kind and action registries, authority, approval replay, activity, undo, and the change stream behind the workspace Remote |
| `@moonweaveai/orsus-experimental-workspace-knowledge` | yes | Knowledge entity kinds and actions on the workspace domain: docs, files, editor tabs, notices, and doc comments |
| `@moonweaveai/orsus-experimental-workspace-people` | yes | People and organization kinds of the workspace domain: members, agents, teams, roles, and spaces, with their lab actions |
| `@moonweaveai/orsus-experimental-workspace-work` | yes | Work area of the workspace domain: projects, tasks, milestones, saved views, and calendar blocks with the lab actions on them |
| `@moonweaveai/orsus-experimental-worktree` | yes | Creates a named Git worktree and changes the calling Session working directory |
| `@moonweaveai/orsus-hooks-claude-code` | yes | Bridge plugin: run a Claude Code hooks.json / settings hook config on the Orsus interception seams |
| `@moonweaveai/orsus-hooks-codex` | yes | Bridge plugin: run a Codex hooks.json hook config on the Orsus interception seams |
| `@moonweaveai/orsus-session-title-all-prompts-llm` | yes | All-user-messages LLM provider plugin for Orsus session titles |
| `@moonweaveai/orsus-skill-badge` | no | Bundled orsus badge skill provider for Orsus |
| `@moonweaveai/orsus-tool-ralph` | yes | Model-facing fresh-agent Ralph loop over the workflow and subagent seams |
| `@moonweaveai/orsus-tool-session-query` | yes | Workspace-authorized model-facing session history search, trace, and event read tools |
| `@moonweaveai/orsus-tool-terminal` | yes | Six model-facing persistent PTY tools with owner isolation and generic background-job integration |
| `@moonweaveai/orsus-webhook` | no | Fire-and-forget webhook rule runtime that creates Workspace-backed Orsus Sessions |
| `@moonweaveai/orsus-webhook-github` | yes | Signed GitHub HTTP webhook adapter for the Orsus webhook runtime |

## extensions

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-client-ui-cordis` | no | Cordis dynamic-plugin definition card: the keyed cordis_define tool row with its run/stop switch |
| `@moonweaveai/orsus-cordis-client-runner` | no | Browser half of dynamic dual-half plugin packages: event subscription, closure evaluation, guard facade, and loader entries |
| `@moonweaveai/orsus-cordis-host-runner` | yes | Dynamic package definition registry, host-half sandbox lifecycle, and invoke handler table for model-mounted dual-half packages |
| `@moonweaveai/orsus-tool-cordis` | no | Read-only runtime API inspection for Harness plugin development |

## feedback

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-command-feedback` | no | Log-only session feedback: the record event, the sessionFeedback Host Remote, and the human-facing slash command |
| `@moonweaveai/orsus-message-feedback` | yes | Canonical Session-log ratings and notes for finalized assistant messages |

## fs

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-fs-local` | yes | Local-filesystem implementation of the Orsus filesystem seam (ctx.fs) |
| `@moonweaveai/orsus-fs-observation-policy` | no | File-context policy plugin for the Orsus — observed-state, read-before-edit, and version-guarded write/edit added over the ctx.fs provider seam through the fs/* event gate (no service API) |
| `@moonweaveai/orsus-fs-sandbox` | yes | Sandbox-enforcing implementation of the Orsus filesystem seam: fences write/edit by the per-call sandbox mode (read-only denies mutation, workspace-write contains it to the workspace + temp roots) while reads pass through |
| `@moonweaveai/orsus-tool-fs` | yes | Model-facing filesystem tools (read, write, edit) over the Orsus filesystem seam (ctx.fs) |
| `@moonweaveai/orsus-tool-fs-search` | yes | Model-facing filesystem discovery tools (glob, grep) backed by the packaged ripgrep binary (@vscode/ripgrep) |
| `@moonweaveai/orsus-tool-str-replace-editor` | yes | Model-facing view, create, literal replace, and line insert tool over the Harness filesystem service |

## goal

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-command-goal` | no | Human-facing slash command for persisted same-session goals |
| `@moonweaveai/orsus-goal` | yes | Event-sourced same-session goal state and lifecycle service for the Orsus |
| `@moonweaveai/orsus-goal-round-driver` | no | Race-fenced same-session goal-round driver |
| `@moonweaveai/orsus-tool-goal` | yes | Model-facing same-session goal tools with execution-time authority checks |

## guard

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-repeat-tool-reminder` | yes | Repeat-tool-call guard plugin: advisory reminders when an agent loops on identical tool calls |
| `@moonweaveai/orsus-tool-call-timeout-policy` | no | Tool-call timeout policy: a tools/execute wrapper that arms a per-tool deadline on exec.signal and returns TOOL_TIMEOUT when it wins |

## host

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-host-directory-picker-auto` | no | Adaptive chooser of the directory-picker seam: resolves the host situation at boot and mounts the native or browse backend for the Orsus web GUI host |
| `@moonweaveai/orsus-host-directory-picker-browse` | yes | In-app browsing backend of the directory-picker seam (listing/creation primitives over the host filesystem) |
| `@moonweaveai/orsus-host-directory-picker-native` | no | Native-OS-chooser backend of the directory-picker seam for the Orsus web GUI host |
| `@moonweaveai/orsus-host-frontend-static` | yes | SPA dist server for the Web shell: owns the webserver fallback seat, serving explicit index entries and static assets with traversal rejection and 404 misses |
| `@moonweaveai/orsus-host-open-in-app` | yes | Host half of open-in-app: resolved application catalog, icons, and the launch endpoint as three webServer routes |
| `@moonweaveai/orsus-host-plugin-inventory` | no | Read-only Remote projection of current Cordis Loader plugin state |
| `@moonweaveai/orsus-host-product-telemetry-otel` | yes | Explicit product usage events exported through OpenTelemetry HTTP logs |
| `@moonweaveai/orsus-host-webserver` | yes | Web route-registration plugin: HTTP and upgrade routes, index transform taps, and static dist fallback; knows no harness concepts |

## interaction

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-commands` | no | Plugin-owned human command registry for Orsus UIs |
| `@moonweaveai/orsus-permission-presets` | yes | User-facing permission presets (ctx.permissionPresets) for the Orsus: one product-level Permissions select bundling the sandbox-mode and approval-policy knobs, written through to their own session events |
| `@moonweaveai/orsus-tool-ask-user` | yes | Model-facing ask_user_question tool over the ctx.userQuestions seam |
| `@moonweaveai/orsus-user-approval` | yes | User-approval seam (ctx.approval) for the Orsus: one-shot permission decisions dispatched to composed answerers over the approval/request waterfall, fail-closed by default |
| `@moonweaveai/orsus-user-questions` | no | Abstract user-questions seam (ctx.userQuestions) for asking the human during agent runs |

## jobs

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-jobs-local` | yes | Process-local implementation of the Orsus background job registry seam |
| `@moonweaveai/orsus-tool-jobs` | yes | Model-facing background job control tools (job_output, job_list, job_kill) over the ctx.jobs registry |

## llm

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-llm` | no | Provider-neutral LLM service interface for the Orsus |
| `@moonweaveai/orsus-llm-api-extensions` | no | Additive request-field registry for the official Orsus LLM API adapter |
| `@moonweaveai/orsus-llm-orsus-account` | yes | Orsus account provider authentication and discovery |
| `@moonweaveai/orsus-llm-orsus-api-key` | yes | Orsus api-key provider authentication and discovery |
| `@moonweaveai/orsus-llm-pi-ai` | yes | pi-ai-backed Orsus adapter for the Orsus LLM seam (design-verification twin of orsus-llm-orsus) |
| `@moonweaveai/orsus-llm-retry` | yes | Provider-routed LLM request retry policy for the Orsus |
| `@moonweaveai/orsus-plugin-package-inventory-orsus` | yes | Active Loader-backed plugin package inventory for official Orsus LLM API requests |
| `@moonweaveai/orsus-token-meter` | yes | Replay-aware token measurement service (ctx.tokenMeter) for the Orsus |

## lsp

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-lsp` | no | Abstract LSP capability seam (ctx.lsp) for the Orsus — language-server provider registry keyed by branded id and extension mapping, order-independent per-query selection, normalized definition/references/implementation/hover requests and results, and the LspError taxonomy |
| `@moonweaveai/orsus-lsp-stdio` | yes | Generic stdio language-server provider for the Orsus LSP capability seam (ctx.lsp) — spawns configured servers, translates JSON-RPC, and serves transient-open goToDefinition/findReferences/goToImplementation/hover queries in the host filesystem namespace |
| `@moonweaveai/orsus-tool-lsp` | yes | Model-facing lsp tool over the Orsus LSP capability seam (ctx.lsp) — one read-only tool with goToDefinition/findReferences/goToImplementation/hover operations, one-based UTF-16 cursor coordinates, bounded location rendering, and hover normalization |

## mcp

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-mcp-client` | yes | MCP client bridge: connects to MCP servers and registers their tools on ctx.tools |
| `@moonweaveai/orsus-mcp-resources` | no | Scoped MCP resource discovery and reading through shared model tools |

## plan

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-plan-mode` | yes | Logged per-agent plan mode with deployment guidance, a direct slash command, and a user-reviewed exit |

## preset

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-agent-preset` | yes | Declare an Agent capability composition in Cordis YAML |
| `@moonweaveai/orsus-agent-preset-registry` | yes | Declarative Agent preset registry and profile-backed editing |
| `@moonweaveai/orsus-persona` | yes | Composition-authored deployment persona section for the Orsus |

## ptc-runtime

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-ptc-runtime-node` | yes | Node PTC execution with per-call sandboxed processes or in-memory REPL state |

## sandbox

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-sandbox-local` | yes | Local process-sandbox backends for the Orsus sandbox seam: bwrap, the npm-distributed landlock-run launcher, macOS Seatbelt, or the Windows ACL restricted-token runner — functionally probed, fail-closed |
| `@moonweaveai/orsus-sandbox-policy` | yes | Per-call sandbox policy resolver and current model context: deployment fallbacks plus each session's mode and workspace root, shared by every enforcing capability family |

## schedule

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-schedule` | yes | Host-wide durable reminders with shared management and original-Session delivery |
| `@moonweaveai/orsus-tool-schedule` | yes | Model-facing reminder management tools (schedule_create, schedule_list, schedule_update, schedule_delete) over the Host ctx.schedule service |

## sdk

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-sdk-jsonrpc-server` | yes | Stdio JSON-RPC server plugin for out-of-process Orsus SDK clients |

## session

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-session-checkpoint-policy` | no | Semantic session durability checkpoints before model requests and tool side effects |
| `@moonweaveai/orsus-session-log-orsus` | yes | Incremental lossless session-log request extension for the official Orsus LLM API |
| `@moonweaveai/orsus-session-persistence-jsonl` | yes | JSONL durable session persistence backend for the Orsus |
| `@moonweaveai/orsus-session-projection` | no | Session-projection seam: the merge-extensible projection type table, the provider contract, and the ctx.sessionProjections registry serving whole current values of log-derived per-session state |
| `@moonweaveai/orsus-session-projection-cache` | yes | Persisted projection cache (ctx.sessionProjectionCache): durable per-session checkpoint records on the session_projcache storage domain (per-record layout), throttled write-behind, and the cached listing read |
| `@moonweaveai/orsus-session-stats` | no | Whole-log conversation counts and wall times projection (sessionStats) for the Orsus |
| `@moonweaveai/orsus-session-telemetry-otel` | yes | Feedback-authorized Session logs over byte-bounded OpenTelemetry HTTP requests |
| `@moonweaveai/orsus-session-title` | yes | Log-backed session title service and provider registry for the Orsus |
| `@moonweaveai/orsus-session-title-first-prompt-llm` | yes | First-message LLM provider plugin for Orsus session titles |
| `@moonweaveai/orsus-session-turn-outline` | no | Whole-log turn outline projection (turnOutline) for the Orsus |
| `@moonweaveai/orsus-tool-working-directory` | no | Read and change the active Session working directory |
| `@moonweaveai/orsus-working-directory` | yes | Session working directories with durable changes and model context |

## session-query

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-session-log-export` | yes | Web Session-log export command and shared download dialog |
| `@moonweaveai/orsus-session-query-sqlite` | yes | Concrete ctx.sessionQuery backend with SQLite FTS5 search |

## settings

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-member-preferences` | no | Per-member preference storage (appearance, custom themes, reply language, quiet hours, region) with revision-checked writes and change events |
| `@moonweaveai/orsus-settings` | no | Abstract user-settings seam (ctx.settings) for the Orsus |

## shell

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-bash-local` | yes | Local-subprocess implementation of the Orsus bash executor seam |
| `@moonweaveai/orsus-bash-sandbox` | yes | Sandbox-consuming implementation of the Orsus bash executor seam (confines every command via ctx.sandbox, reports denial/enforcement result facts) |
| `@moonweaveai/orsus-pwsh-local` | yes | Local PowerShell implementation of the Orsus bash executor seam |
| `@moonweaveai/orsus-pwsh-sandbox` | yes | Sandbox-consuming implementation of the Orsus PowerShell executor seam (confines every command via ctx.sandbox, reports denial/enforcement result facts) |
| `@moonweaveai/orsus-shell-env` | yes | Tool-independent managed ORSUS_* shell environment registry |
| `@moonweaveai/orsus-tool-bash` | yes | Model-facing bash tool with optional generic background-job and sandbox-escalation support |
| `@moonweaveai/orsus-tool-bash-persistent` | yes | Model-facing owner-scoped persistent Bash tool backed by the Harness PTY service |
| `@moonweaveai/orsus-tool-pwsh` | yes | Model-facing pwsh tool over the bash executor seam |
| `@moonweaveai/orsus-tool-pwsh-persistent` | yes | Model-facing owner-scoped persistent PowerShell tool backed by the Harness PTY service |

## skill

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-skill` | yes | Agent skill provider registry for the Orsus |
| `@moonweaveai/orsus-skill-filesystem` | yes | Local filesystem skill provider for the Orsus |
| `@moonweaveai/orsus-skill-office` | yes | Bundled Word, PowerPoint, and Excel workflows and LibreOffice Kit operations |
| `@moonweaveai/orsus-tool-skill` | yes | Model-facing skill loading tool for the Orsus |
| `@moonweaveai/orsus-tool-workspace-dependencies` | yes | The load_workspace_dependencies tool: absolute paths into a bundled Python, Node.js, and pnpm payload |

## spill

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-spill-local` | yes | Local-filesystem implementation of the Orsus spill storage seam (private session-scoped files) |
| `@moonweaveai/orsus-spill-policy` | yes | Token-budgeted tool-result retention with recoverable text and image paths |

## ssh

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-fs-remote-helper` | yes | Filesystem provider over a named remote-helper connection |
| `@moonweaveai/orsus-remote-helper` | no | Transport-agnostic remote helper protocol, stream authentication, verification, lease management and transport registry |
| `@moonweaveai/orsus-sandbox-remote-helper` | yes | Remote POSIX sandbox argv provider over a named remote-helper connection |
| `@moonweaveai/orsus-ssh` | yes | Shared OpenSSH connection and versioned POSIX remote helper |
| `@moonweaveai/orsus-subprocess-remote-helper` | yes | Subprocess and terminal provider over a named remote-helper connection |

## storage

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-storage` | no | Storage hub (ctx.storage): named backend registry plus mounted data-form facilities for the Orsus |
| `@moonweaveai/orsus-storage-domain` | yes | Domain data form (ctx.storage.domain): schema-validated, event-emitting KV domains over storage backends for the Orsus |
| `@moonweaveai/orsus-storage-json` | yes | JSON file KV storage backend for the Orsus storage hub |
| `@moonweaveai/orsus-storage-sqlite` | yes | SQLite storage backend (kv facet) for the Orsus storage hub |

## subagent

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-subagent` | yes | Abstract subagent seam (ctx.subagents): named-provider registry for delegating to child agents |
| `@moonweaveai/orsus-subagent-acp` | yes | Out-of-process ACP subagent backend: drives a child agent in a spawned subprocess over the Agent Client Protocol |
| `@moonweaveai/orsus-subagent-claude-code` | yes | One-shot Claude Code subagent provider over the official Agent SDK |
| `@moonweaveai/orsus-subagent-codex` | yes | One-shot Codex subagent provider over the official app-server protocol |
| `@moonweaveai/orsus-subagent-fork-in-process` | yes | In-process fork subagent backend: runs a child agent seeded with a prefix of the parent's log |
| `@moonweaveai/orsus-subagent-orsus-sdk` | yes | Out-of-process SDK subagent backend: drives a child Orsus runtime subprocess over stdio JSON-RPC through the TypeScript SDK client |
| `@moonweaveai/orsus-subagent-spawn-in-process` | yes | In-process spawn subagent backend: runs a fresh child agent on ctx.agents |
| `@moonweaveai/orsus-tool-subagent` | yes | Model-facing subagent delegation tool over the ctx.subagents seam |
| `@moonweaveai/orsus-tool-subagent-control` | no | Globally named send_message, interrupt_agent, and list_agents tools over ctx.subagents continuations |

## subprocess

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-subprocess-local` | no | Local-subprocess implementation of the Orsus subprocess seam |

## telemetry

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-otel` | no | Cordis service for independent ordinary-event, Session-log, span, and metric OTLP channels |

## terminal

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-terminal` | no | Persistent PTY session seam for the Orsus — owner-scoped ids, backend registry, interactive sends, reads, signals, and awaited cleanup |
| `@moonweaveai/orsus-terminal-bash` | yes | Persistent shell PTY backend over the Orsus subprocess terminal primitive |

## test-support

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-llm-replay` | yes | Replay LLM plugin: short-circuits llm/stream with model chunks reconstructed from a recorded session JSONL (keyless snapshot tests) |

## todo

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-tool-todo` | yes | Model-facing todo_write tool over the Orsus event-sourced session log |

## typert

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-typert-loader` | yes | Loader integration for generated Typert package contributions |

## web

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-tool-web` | yes | Model-facing web tools (web_search, web_fetch) over the Orsus web capability seam (ctx.web) |
| `@moonweaveai/orsus-web` | yes | Abstract web access capability seam (ctx.web) for the Orsus — search/fetch provider registry, registration-order-independent selection, request/result vocabulary, and the WebError taxonomy |
| `@moonweaveai/orsus-web-fetch-http` | yes | Anonymous public HTTP(S) fetch provider for the Orsus web capability seam (ctx.web) |
| `@moonweaveai/orsus-web-orsus-api` | yes | Orsus Search and Fetch API providers for the Orsus web capability seam (ctx.web) |
| `@moonweaveai/orsus-web-search-exa` | yes | Exa-backed search provider for the Orsus web capability seam (ctx.web) |
| `@moonweaveai/orsus-web-search-orsus` | yes | Orsus-backed search provider (native web_search via the Anthropic-compatible API) for the Orsus web capability seam (ctx.web) |
| `@moonweaveai/orsus-web-search-perplexity` | yes | Perplexity-backed search provider for the Orsus web capability seam (ctx.web) |
| `@moonweaveai/orsus-web-search-searxng` | yes | SearXNG-backed search provider for the Orsus web capability seam (ctx.web) |

## workflow

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-tool-workflow` | yes | Model-facing workflow tool: run a JavaScript orchestration script over ctx.workflowEngine |
| `@moonweaveai/orsus-workflow-ptc` | yes | Workflow orchestration in the shared sandboxed Node PTC runtime |

## workspace

| Package | Config | Description |
|---|---|---|
| `@moonweaveai/orsus-data-files` | yes | Versioned mounted project files with live authorization, retained checkpoints, and durable mutation reconciliation. |
| `@moonweaveai/orsus-data-sources` | no | Authoritative space and Session adapters for the Orsus Data Tree |
| `@moonweaveai/orsus-data-tree` | yes | Source-neutral Data Tree, exact references, durable change receipts, snapshots and retention planning |
| `@moonweaveai/orsus-feed-collector` | yes | Built-in public information feed collection and source catalog |
| `@moonweaveai/orsus-project-graph` | yes | Bounded authorized project relationships and durable metadata observations |
| `@moonweaveai/orsus-space` | no | Product space ledger: pages, revisions, comments, and AI agents over the domain store, intersecting mounted project files without copying them. |
| `@moonweaveai/orsus-workspace` | no | Workspace entity registry (ctx.workspaceRegistry): durable workspace records with validated session attachment over the domain data form for the Orsus |
| `@moonweaveai/orsus-workspace-tools` | no | Scoped semantic Orsus space, content, work, and native agency tools over trusted application services. |
