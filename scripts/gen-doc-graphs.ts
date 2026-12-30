/**
 * Generate the relationship layer above the module, Cordis, and tool catalogs.
 * Enumerable facts come from source; hybrid graphs add manifests for policy the
 * source cannot infer, while curated graphs explain flow and ownership.
 * `--check` verifies the generated set.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import ts from 'typescript'
import { projectCordisCatalog } from '@moonweaveai/orsus-typert-generator'
import { CORDIS_CATALOG_POLICY } from './gen-cordis-catalog.ts'
import type { EventEntry, ServiceEntry } from '@moonweaveai/orsus-typert-generator'
import {
  collectPackageGraph,
  escapeMermaidLabel as escLabel,
  graphNodeId as nodeId,
  type PackageGraphNode,
} from './package-graph.ts'
import { rewriteTranslationLinkLocales } from './translation-links.ts'
import {
  generatedRegions,
  parseTranslationPairingManifest,
  renderGeneratedRegion,
  spliceGeneratedRegion,
  translationPairSourcePredicate,
} from './translation-pairing.ts'
import { TypeScriptProject } from './ts-project.ts'

const root = resolve(import.meta.dirname, '..')
type Pkg = PackageGraphNode

interface GraphDoc {
  rel: string
  content: string
}

interface ServiceRole {
  key: string
  pkg: string
  title: string
  mode: 'core' | 'seam' | 'bundle' | 'service'
  implementations?: string[]
  consumers?: string[]
  companions?: string[]
  note: string
}

interface ExamplePlugin {
  id: string
  name: string
}

interface EventRelation {
  dispatchers: Map<string, Set<string>>
  listeners: Set<string>
}

/** One scanned package source file and its owning package short name. */
export interface PackageSource {
  /** Repository-relative path. */
  rel: string
  /** Package short name from the `packages/<group>/<pkg>/src` path. */
  pkg: string
  /** The bound program source file. */
  sourceFile: ts.SourceFile
}

type EventReceiverKind = 'context' | 'agent-dispatch' | 'events-service'

const GROUP_ORDER = [
  'util',
  'attachment',
  'document',
  'llm',
  'core',
  'typert',
  'goal',
  'experimental',
  'process',
  'bash',
  'pty',
  'sandbox',
  'ssh',
  'fs',
  'skill',
  'compact',
  'subagent',
  'tasks',
  'workflow',
  'web',
  'webhook',
  'spill',
  'todo',
  'plan',
  'cordis',
  'hooks',
  'session-persistence',
  'session-query',
  'session-title',
  'telemetry',
  'storage',
  'workspace',
  'support',
  'acp',
  'ui',
]

const SERVICE_ROLES: ServiceRole[] = [
  {
    key: 'agentBrowserTabs',
    pkg: 'experimental-browser-use-electron-tab',
    title: 'Per-agent Electron browser tab lifecycle',
    mode: 'service',
    note: 'Owns isolated per-agent browser tabs hosted inside the Electron shell.',
  },
  {
    key: 'autoReview',
    pkg: 'experimental-auto-review',
    title: 'Contextual automated risk reviewer',
    mode: 'service',
    note: 'Evaluates contextual action risk verdicts for autonomy gates.',
  },
  {
    key: 'computerEnvironmentThumbnails',
    pkg: 'experimental-computer-use-env',
    title: 'Virtual computer thumbnail cache',
    mode: 'service',
    note: 'Publishes downsampled preview frames for active agent computer environments.',
  },
  {
    key: 'containerRuntime',
    pkg: 'experimental-environment-docker',
    title: 'Docker container runtime service',
    mode: 'service',
    note: 'Manages container lifecycle, staging, and network attachment for isolated environments.',
  },
  {
    key: 'cuaRouter',
    pkg: 'cua',
    title: 'Deterministic CUA action router',
    mode: 'service',
    note: 'Routes computer-use tool actions across live native and virtual desktop backends.',
  },
  {
    key: 'cuaSkillStore',
    pkg: 'cua',
    title: 'Learned CUA skill store',
    mode: 'service',
    note: 'Stores and retrieves recorded computer-use interaction procedures.',
  },
  {
    key: 'harnessFleet',
    pkg: 'subagent',
    title: 'Subagent harness fleet controller',
    mode: 'service',
    note: 'Projects live harness runs, approvals, fan-out groups, and stream events.',
  },
  {
    key: 'harnessRegistry',
    pkg: 'subagent',
    title: 'Subagent harness adapter registry',
    mode: 'service',
    note: 'Registers custom and dynamic ACP execution adapters for delegated subagents.',
  },
  {
    key: 'harnessScheduler',
    pkg: 'subagent',
    title: 'Subagent harness run scheduler',
    mode: 'service',
    note: 'Dispatches, pauses, cancels, and arbitrates fan-out subagent runs.',
  },
  {
    key: 'hostScreen',
    pkg: 'experimental-computer-use-host-screen',
    title: 'Host screen capture and input control',
    mode: 'service',
    note: 'Exposes permission-gated access to the owner host desktop display and input.',
  },
  {
    key: 'screenSession',
    pkg: 'experimental-screen-session',
    title: 'Interactive screen sharing session service',
    mode: 'service',
    note: 'Coordinates live screen-bar takeover, pause, voice, and review sessions.',
  },
  {
    key: 'sshProfiles',
    pkg: 'experimental-environment-ssh',
    title: 'Saved SSH environment profiles',
    mode: 'service',
    note: 'Persists and validates SSH host profiles for remote execution environments.',
  },
  {
    key: 'interfaceLanguage',
    pkg: 'client-locale',
    title: 'Interface language of Host sentences',
    mode: 'service',
    note: 'Tells the Host which language the interface uses when it writes a sentence for the person.',
  },
  {
    key: 'swarmHistory',
    pkg: 'experimental-workspace-comms',
    title: 'Swarm timeline and backfill service',
    mode: 'service',
    note: 'Records and queries collaborative wave and swarm message history.',
  },
  {
    key: 'desktopFeedProvider',
    pkg: 'feed-collector',
    title: 'Desktop feed collection channel',
    mode: 'seam',
    implementations: ['desktop-host'],
    consumers: ['feed-collector'],
    note: 'The Desktop Host app supplies the IPC provider; the collector checks source and account scope for reads, search and details.',
  },
  {
    key: 'feedController',
    pkg: 'feed-collector',
    title: 'Feed catalog and authorized reader',
    mode: 'service',
    consumers: ['client-ui-feed'],
    note: 'Owns source selection, native authorization, scheduled collection and account-scoped retained search and item reads.',
  },
  {
    key: 'messageController',
    pkg: 'experimental-api-messages',
    title: 'Local message management Remote',
    mode: 'service',
    consumers: ['experimental-client-ui-customize'],
    note: 'Delegates source authorization, capture control and history import, export and deletion to the optional message runtime.',
  },
  {
    key: 'wechatFeedOnboarding',
    pkg: 'feed-collector',
    title: 'Local WeChat article source setup',
    mode: 'seam',
    implementations: ['experimental-messages'],
    consumers: ['feed-collector'],
    note: 'Discovers local accounts and saves a source with existing native grants; connection requires a matching reader account.',
  },
  {
    key: 'wechatMessageFeedProvider',
    pkg: 'feed-collector',
    title: 'Delivered WeChat article reader',
    mode: 'seam',
    implementations: ['experimental-messages'],
    consumers: ['feed-collector'],
    note: 'Reads delivered article cards from one authorized local source, including exact publisher selection within that source.',
  },
  {
    key: 'cotTranslation',
    pkg: 'experimental-client-ui-cot-translation',
    title: 'Reasoning translation Remote',
    mode: 'service',
    note: 'Serves reasoning translations, reuses saved results, and joins ordinary Session activation for uncached inactive Sessions.',
  },
  {
    key: 'translator',
    pkg: 'experimental-translator',
    title: 'Anonymous text translation',
    mode: 'service',
    consumers: ['experimental-client-ui-cot-translation'],
    note: 'Resolves Google or Bing requests and retains shared experimental records through the active Session writer.',
  },
  {
    key: 'hmr',
    pkg: 'hmr',
    title: 'Serialized module and configuration reloads',
    mode: 'core',
    consumers: ['app-boot'],
    note: 'Owns module and exact configuration watchers; application mutations share its queue and automatic reloads await the application file lock.',
  },
  {
    key: 'pluginRegistryProbe',
    pkg: 'client-ui-plugin-manager',
    title: 'Host registry response comparison',
    mode: 'core',
    consumers: ['client-ui-plugin-manager'],
    note: 'Races public registry responses on the Host; the Client owns the initial registry recommendation.',
  },
  {
    key: 'pluginManager',
    pkg: 'plugin-manager',
    title: 'Current-profile plugin and bundle management',
    mode: 'core',
    consumers: ['plugin-manager'],
    note: 'Shares profile package operations with the CLI and reports persisted and running state to Web and agent callers.',
  },
  {
    key: 'pluginMarket',
    pkg: 'plugin-market',
    title: 'Plugin market index reader',
    mode: 'core',
    consumers: ['plugin-market'],
    note: 'Fetches and validates the index sources the user configures; installation goes through the plugin manager.',
  },
  {
    key: 'profileContext',
    pkg: 'app-boot',
    title: 'Launcher-owned profile data',
    mode: 'core',
    consumers: ['plugin-manager'],
    note: 'The orsus launcher supplies data-only profile locations and composition inputs; reload scheduling belongs to orsus-hmr.',
  },
  {
    key: 'connection',
    pkg: 'client-connection',
    title: 'Authenticated browser transport',
    mode: 'core',
    consumers: ['api-gateway', 'host-frontend-static'],
    note: 'Owns browser authentication and shared HTTP request dispatch; API adapters register endpoints and streams.',
  },
  {
    key: 'worktrees',
    pkg: 'experimental-worktree',
    title: 'Git worktree creation',
    mode: 'seam',
    implementations: ['experimental-worktree'],
    consumers: ['experimental-tool-worktree'],
    note: 'Explicit experimental creation from a pinned local commit. Existing write permissions govern checkout and shared Git metadata; the working-directory service owns the resulting Session directory.',
  },
  {
    key: 'workingDirectory',
    pkg: 'working-directory',
    title: 'Session working directory',
    mode: 'seam',
    implementations: ['working-directory'],
    consumers: ['tool-working-directory', 'tool-fs', 'tool-bash', 'tool-pwsh', 'subagent', 'sdk-jsonrpc-server'],
    note: 'One Session projection owns the effective execution directory. The filesystem validates changes; user context reports them while original metadata and write grants stay fixed.',
  },
  {
    key: 'mcpResources',
    pkg: 'mcp-resources',
    title: 'Scoped MCP resource access',
    mode: 'seam',
    implementations: ['mcp-client'],
    consumers: ['mcp-resources'],
    note: 'Connection-owned providers serve shared resource tools in the calling agent scope.',
  },
  {
    key: 'browserUse',
    pkg: 'browser-use',
    title: 'Browser-use provider registration',
    mode: 'seam',
    implementations: ['experimental-browser-use-playwright-mcp', 'experimental-browser-use-chrome-devtools-mcp', 'experimental-browser-use-stagehand-native'],
    consumers: ['experimental-browser-use-playwright-mcp', 'experimental-browser-use-chrome-devtools-mcp', 'experimental-browser-use-stagehand-native'],
    note: 'One provider-owned name per service instance. Providers own their tools and browser resources per live Session; the shared service has no browser operation API.',
  },
  {
    key: 'browserEnvironment',
    pkg: 'experimental-browser-use-env',
    title: 'Environment browser runtime',
    mode: 'service',
    note: 'Starts Chromium inside the bound environment and serves each Agent a context-confined loopback DevTools endpoint for the browser-use providers.',
  },
  {
    key: 'computerUse',
    pkg: 'computer-use',
    title: 'Computer-use provider registration',
    mode: 'seam',
    implementations: ['experimental-computer-use-cua-driver-mcp', 'experimental-computer-use-cua-driver-native', 'experimental-computer-use-env'],
    consumers: ['experimental-computer-use-cua-driver-mcp', 'experimental-computer-use-cua-driver-native', 'experimental-computer-use-env'],
    note: 'One provider-owned name per service instance. Each provider also owns its model tools; the service has no common action API, runtime selection, or Session workflow lock.',
  },
  {
    key: 'officeToPdf', pkg: 'office-to-pdf', title: 'Office to PDF conversion',
    mode: 'core', consumers: ['client-ui-sidebar-documentpreview'],
    note: 'Authorized Office bytes are converted on the Host using the declared native target engine, or Node WASM when no native target is declared.',
  },
  {
    key: 'attachments',
    pkg: 'attachment',
    title: 'Durable binary attachment storage',
    mode: 'seam',
    implementations: ['attachment-local'],
    consumers: ['api-session-controller', 'tool-fs', 'llm-pi-ai', 'llm-orsus'],
    note: 'The host commits accepted images before session events; provider adapters resolve authorized durable references into provider-native content.',
  },
  {
    key: 'fileUploads',
    pkg: 'client-file-upload',
    title: 'Agent-scoped staged file uploads',
    mode: 'core',
    consumers: ['api-session-controller'],
    note: 'Owns streaming intake, durable storage, and staged receipt lifetime; the Session controller binds receipts to accepted submissions.',
  },
  {
    key: 'llm',
    pkg: 'llm',
    title: 'LLM adapter registry',
    mode: 'seam',
    implementations: ['llm-orsus', 'llm-pi-ai', 'llm-replay'],
    consumers: ['agent-loop', 'compaction-basic'],
    note: 'Adapters register provider implementations; the loop and compaction call the provider-neutral stream service.',
  },
  {
    key: 'orsusLlmApiExtensions',
    pkg: 'orsus-llm-api-extensions',
    title: 'Official Orsus request extensions',
    mode: 'seam',
    implementations: ['session-log-orsus', 'plugin-package-inventory-orsus'],
    consumers: ['llm-orsus'],
    note: 'Plugins prepare independent top-level fields; the official adapter merges them and commits their delivery state after HTTP acceptance.',
  },
  {
    key: 'tokenMeter',
    pkg: 'token-meter',
    title: 'Replay token measurement',
    mode: 'core',
    consumers: ['compaction-basic'],
    note: 'Owns isolated per-session replay folds; pressure consumers share immutable revisioned measurements.',
  },
  {
    key: 'toolResultPruner',
    pkg: 'compaction-tool-result-pruner',
    title: 'Model-free tool-result pruning',
    mode: 'core',
    consumers: ['compaction-basic'],
    note: 'Rewrites oversized current tool results through replayable single-node surface replacements before summary compaction.',
  },
  {
    key: 'sessions',
    pkg: 'session',
    title: 'In-memory session store',
    mode: 'core',
    consumers: ['agent-loop', 'agent', 'session-persistence', 'session-query', 'session-query-sqlite', 'subagent', 'message-feedback'],
    note: 'Owns append-only Session instances and emits the durable session event feed.',
  },
  {
    key: 'speechController',
    pkg: 'experimental-api-speech-to-text',
    title: 'Experimental transcription Remote',
    mode: 'core',
    note: 'Validates bounded browser audio before provider dispatch.',
  },
  {
    key: 'knowledgePage',
    pkg: 'experimental-client-ui-knowledge',
    title: 'Knowledge question Remote controller',
    mode: 'core',
    note: 'Answers from sources the verified Space member can read and writes pages or tasks under that member.',
  },
  {
    key: 'sessionController',
    pkg: 'api-session-controller',
    title: 'Host Session Remote controller',
    mode: 'core',
    note: 'Owns Session commands, cold reads, durable-event following, live control state, model catalogs, workspace opening, and Agent activation policy.',
  },
  {
    key: 'sessionFileReferences',
    pkg: 'api-session-controller',
    title: 'Session-addressed file-reference Remote adapter',
    mode: 'core',
    note: 'Delegates file-reference discovery through the Session Controller\'s established Agent lookup policy.',
  },
  {
    key: 'sessionSkillCatalog',
    pkg: 'api-session-controller',
    title: 'Session-addressed skill Remote adapter',
    mode: 'core',
    note: 'Lists the Session composition\'s user-invocable skills without activating a cold Agent.',
  },
  {
    key: 'jobController',
    pkg: 'api-job-controller',
    title: 'Host job Remote controller',
    mode: 'core',
    note: 'Streams one background job\'s observation record over the generated Remote namespace; the roster stays on the session control stream.',
  },
  {
    key: 'credentialsController',
    pkg: 'api-settings-controller',
    title: 'Host credential-surface Remote controller',
    mode: 'core',
    note: 'Projects the credential-reference seam onto the generated Remote namespace: batch fan-out, view projection, and refusal mapping live here, not on the seam Definition.',
  },
  {
    key: 'settingsController',
    pkg: 'api-settings-controller',
    title: 'Host settings-surface Remote controller',
    mode: 'core',
    note: 'Projects the user-settings seam onto the generated Remote namespace: the read is always redacted and every refusal is classified here, not on the seam Definition.',
  },
  {
    key: 'memberPreferences',
    pkg: 'member-preferences',
    title: 'Per-member preference service',
    mode: 'core',
    note: 'Stores one revision-checked preference record per member in its own storage domain and emits member-preferences/changed after each committed write.',
  },
  {
    key: 'memberPreferencesController',
    pkg: 'api-settings-controller',
    title: 'Host member-preference Remote controller',
    mode: 'core',
    note: 'Projects the member-preference service onto the generated Remote namespace and maps revision conflicts to refusals.',
  },
  {
    key: 'pluginConfigController',
    pkg: 'api-settings-controller',
    title: 'Host plugin-configuration Remote controller',
    mode: 'core',
    note: 'Reads and writes plugin configuration rows over the generated Remote namespace for the configuration page.',
  },
  {
    key: 'skillFoldersController',
    pkg: 'api-settings-controller',
    title: 'Host project-skill trust Remote controller',
    mode: 'core',
    note: 'Lists trusted project folders and the Workspace folders awaiting trust, and grants or withdraws trust for the owner only.',
  },
  {
    key: 'mcpController',
    pkg: 'api-settings-controller',
    title: 'Host MCP server Remote controller',
    mode: 'core',
    note: 'Lists configured MCP servers, reports their connection state, and starts sign-in and reconnect over the generated Remote namespace.',
  },
  {
    key: 'agentLifecycle',
    pkg: 'experimental-resident-profile-controller',
    title: 'Agent lifecycle service',
    mode: 'core',
    note: 'Creates, configures, retires, and restores resident agents inside the caller\'s grants; every agent is a resident and the Space agent record projects from it.',
  },
  {
    key: 'agentStates',
    pkg: 'experimental-resident-profile-controller',
    title: 'Shared agent state',
    mode: 'core',
    note: 'Tells every page what each agent does now, from live Agent and Session events, open approvals, and pause records.',
  },
  {
    key: 'agentManagement',
    pkg: 'experimental-resident-profile-controller',
    title: 'Member agent management service',
    mode: 'core',
    note: 'Runs agent creation, update, archive, and restore for a named managing member with the same standing checks as the resident profile Remotes.',
  },
  {
    key: 'autonomyAllowances',
    pkg: 'experimental-autonomy',
    title: 'Autonomy allowance service',
    mode: 'core',
    note: 'Stores time-limited allowances granted for one use, one session, or one hour; each use is logged and a member can revoke it.',
  },
  {
    key: 'autonomyAllowanceController',
    pkg: 'experimental-autonomy',
    title: 'Autonomy allowance Remote controller',
    mode: 'core',
    note: 'Serves allowance creation, listing, and revocation to human members over the generated Remote namespace.',
  },
  {
    key: 'workspaceFiles',
    pkg: 'api-workspace-files',
    title: 'Host workspace file Remote service',
    mode: 'core',
    note: 'Serves stat, paged text, byte windows, directory listings, and the change feed for files inside a Session\'s workspace root, confined by lstat, containment, and a stat re-check.',
  },
  {
    key: 'workspaceChanges',
    pkg: 'workspace-changes',
    title: 'Host per-turn changed-file summaries',
    mode: 'core',
    note: 'Serves the summary each workspace/changes event announced and each listed file\'s turn-start and turn-end comparison, by Session and event sequence, until that Session is disposed; the log carries only the turn.',
  },
  {
    key: 'terminalController',
    pkg: 'api-terminal-controller',
    title: 'Session interactive terminal Remote controller',
    mode: 'core',
    note: 'Owns user terminal processes, default shell resolution and bounded screen recovery through the subprocess provider and typed Remote transport.',
  },
  {
    key: 'workspaceController',
    pkg: 'api-workspace-controller',
    title: 'Host Workspace Remote controller',
    mode: 'core',
    note: 'Owns Workspace commands and reconnect-safe Workspace state delivery through the generated Remote namespace.',
  },
  {
    key: 'spaceController',
    pkg: 'api-space-controller',
    title: 'Product space Remote controller',
    mode: 'core',
    consumers: ['client-ui-space'],
    note: 'Authorizes product-space operations, browses linked project files, and binds agent conversations and task execution to existing sessions.',
  },
  {
    key: 'nativeProjectRuns',
    pkg: 'api-space-controller',
    title: 'Durable native project execution',
    mode: 'core',
    consumers: ['api-space-controller'],
    note: 'Coordinates authorized task dependencies, independent milestone verification, and final delivery with retained admission and recovery limits.',
  },
  {
    key: 'nativeReviews',
    pkg: 'api-space-controller',
    title: 'Independent native review admission',
    mode: 'core',
    consumers: ['api-space-controller'],
    note: 'Admits separate reviewer Sessions, verifies fixed evidence and current authorization, and retains decisions and bounded continuation receipts.',
  },
  {
    key: 'teamController',
    pkg: 'api-space-controller',
    title: 'Team members and work Remote controller',
    mode: 'core',
    consumers: ['client-ui-space'],
    note: 'Projects authorized members, tasks, and activity; dispatches committed member messages and records manual task submissions and independent acceptance.',
  },
  {
    key: 'directoryPickerController',
    pkg: 'api-workspace-controller',
    title: 'Host directory-picking Remote controller',
    mode: 'core',
    note: 'Carries the picking seam onto the wire: capability gating, cancellation, and the seam-coded failures a browser directory flow discriminates on.',
  },
  {
    key: 'typert',
    pkg: 'typert-registry',
    title: 'Runtime type registry',
    mode: 'core',
    consumers: ['typert-loader', 'api-gateway'],
    note: 'Plugins register live zod contributions directly or through orsus-typert-loader; the API gateway consumes invocation descriptors and providers, while other runtime consumers query schemas and reflection metadata at their own edges.',
  },
  {
    key: 'typertGateway',
    pkg: 'api-gateway',
    title: 'Typert Host invocation gateway',
    mode: 'core',
    note: 'Associates generated Remote descriptors with live Cordis services, resolves registered identities, and exposes unary calls through the shared Connection RPC carrier.',
  },
  {
    key: 'remoteAccess',
    pkg: 'api-remote-access',
    title: 'Remote method access control',
    mode: 'core',
    consumers: ['api-gateway', 'api-session-controller', 'api-workspace-controller'],
    note: 'Decides which Remote methods a non-owner Peer may call through business-registered role-based policies, filters list results, and streams each Peer access snapshot.',
  },
  {
    key: 'sessionPersistence',
    pkg: 'session-persistence',
    title: 'Durable session persistence seam',
    mode: 'seam',
    implementations: ['session-persistence-jsonl'],
    consumers: ['agent-loop', 'tool-bash', 'hooks-claude-code', 'hooks-codex', 'session-query', 'session-query-sqlite', 'message-feedback'],
    note: 'The JSONL backend persists the SessionEvent vocabulary as one artifact per Session.',
  },
  {
    key: 'configEditor',
    pkg: 'config-editor',
    title: 'Profile configuration edits',
    mode: 'core',
    consumers: ['settings', 'agent-default-model'],
    note: 'Persists profile config patches under the application file lock and HMR queue, then reconciles Loader entries.',
  },
  {
    key: 'settings',
    pkg: 'settings',
    title: 'Plugin configuration forms',
    mode: 'core',
    consumers: ['api-settings-controller'],
    note: 'Forms project volatile Config fields from active profile entries and delegate validated edits to config-editor. Plugins consume their own Config references.',
  },
  {
    key: 'subagentModelSelection',
    pkg: 'tool-subagent',
    title: 'Subagent model-selection preference',
    mode: 'core',
    consumers: ['tool-subagent'],
    note: 'Owns the default-off settings namespace that Agent-scoped delegation tools sample when composing a new top-level Session.',
  },
  {
    key: 'credentials',
    pkg: 'credentials',
    title: 'Credential seam',
    mode: 'seam',
    implementations: ['credentials-local'],
    consumers: ['api-settings-controller', 'llm-orsus', 'llm-pi-ai', 'experimental-environment-egress'],
    note: 'Configuration carries references to secrets; providers own the values. Consumers resolve per operation, so a rotated credential reaches the very next request; the settings controller exposes value-free views and write-only storage.',
  },
  {
    key: 'orsusAccount',
    pkg: 'orsus-account',
    title: 'Orsus account',
    mode: 'seam',
    implementations: ['orsus-account-platform'],
    consumers: ['api-account-controller', 'llm-orsus'],
    note: 'The Host owns browser authorization and local credentials; UI consumers receive state without tokens.',
  },
  {
    key: 'authorization',
    pkg: 'authorization',
    title: 'Authorization flow registry',
    mode: 'seam',
    implementations: [],
    consumers: ['llm-pi-ai'],
    note: 'Flows are registered by the plugin that knows how to obtain one credential and keyed by the record they write; the seam owns the conversation and the one-attempt-per-key lifecycle, never the protocol.',
  },
  {
    key: 'productAnalytics',
    pkg: 'client-product-analytics',
    title: 'Desktop interaction collection',
    mode: 'service',
    note: 'Accepts selected Desktop events, enriches available login identity, and observes live compaction under the live Host collection policy.',
  },
  {
    key: 'otel',
    pkg: 'otel',
    title: 'Shared OTel reporting channels',
    mode: 'service',
    consumers: ['host-product-telemetry-otel', 'session-telemetry-otel'],
    note: 'Product analytics and Session feedback adapters create independent reporting channels through one injected service.',
  },
  {
    key: 'productTelemetry',
    pkg: 'host-product-telemetry-otel',
    title: 'Product usage event sender',
    mode: 'service',
    note: 'Exports explicitly submitted analytics events through OTLP/HTTP; mounting alone collects nothing.',
  },

  {
    key: 'sessionTelemetry',
    pkg: 'session-telemetry',
    title: 'Session telemetry seam',
    mode: 'seam',
    implementations: ['session-telemetry-otel'],
    consumers: [],
    note: 'The seam captures, redacts, and hands session records to one backend; nothing else consumes the service — its output leaves the process.',
  },
  {
    key: 'storage',
    pkg: 'storage',
    title: 'Non-session storage hub',
    mode: 'seam',
    implementations: ['storage-json', 'storage-sqlite'],
    consumers: ['storage-domain'],
    note: 'Backends register side by side under names; data forms (domain first) mount on the hub and translate typed operations into opaque KV-unit primitives.',
  },
  {
    key: 'storageDomain',
    pkg: 'storage-domain',
    title: 'Domain data facility',
    mode: 'core',
    consumers: ['workspace', 'experimental-environment-egress'],
    note: 'Waits for every configured backend, then publishes the domain form as one lifecycle-bound service for typed durable state.',
  },
  {
    key: 'messageFeedback',
    pkg: 'message-feedback',
    title: 'Lifecycle-bound message feedback',
    mode: 'core',
    note: 'Owns per-assistant-message feedback in the canonical Session log, target validation, per-item compare-and-set, and the Host unary Remote contract. Feedback stays outside model history; log export follows the consumer policy.',
  },
  {
    key: 'sessionFeedback',
    pkg: 'command-feedback',
    title: 'Session-level feedback recorder',
    mode: 'core',
    note: 'Records one Session-level remark with its category as a log-only feedback/record event on a live Session through the Host unary Remote contract; the /feedback command shares the same producer.',
  },
  {
    key: 'workspaceRegistry',
    pkg: 'workspace',
    title: 'Workspace entity registry',
    mode: 'core',
    consumers: ['api-workspace-controller', 'api-session-controller'],
    note: 'Owns WorkspaceId-branded records over the domain facility; stable sessionIds accounts drive Host RPC and GUI projections.',
  },
  {
    key: 'spaceRegistry',
    pkg: 'space',
    title: 'Product space ledger',
    mode: 'core',
    consumers: ['api-space-controller'],
    note: 'Stores page revisions, typed properties, access grants, comments, agent identities, session bindings, and task execution records through the domain store.',
  },
  {
    key: 'dataTree', pkg: 'data-tree', title: 'Authorized versioned source data', mode: 'seam',
    implementations: ['data-sources', 'data-files'], consumers: ['api-space-controller', 'workspace-tools'],
    note: 'Source adapters preserve current permissions, stable identities, exact versions and explicit retained-content availability.',
  },
  {
    key: 'projectGraph', pkg: 'project-graph', title: 'Authorized project navigation', mode: 'core',
    consumers: ['api-space-controller', 'workspace-tools'],
    note: 'Projects current business authority and source references into bounded navigation without creating a second task or acceptance ledger.',
  },
  {
    key: 'orsusTools',
    pkg: 'workspace-tools',
    title: 'Scoped native capability providers',
    mode: 'seam',
    implementations: ['workspace-tools'],
    consumers: ['api-space-controller'],
    note: 'The registry defines Agent-scoped installation and provider withdrawal. Its space, content, work, and agency plugin subpaths provide the groups; the Space Controller supplies authenticated application callbacks without registering global tools.',
  },
  {
    key: 'sessionQuery',
    pkg: 'session-query',
    title: 'Session reads, traces, filters, and search',
    mode: 'seam',
    implementations: ['session-query-sqlite'],
    consumers: ['session-reference', 'tool-session-query'],
    note: 'The interface supplies exact reads, filters, and traces; its concrete backend adds full-text reconciliation, ranking, snippets, and cursor generations, while the model consumer owns workspace authority and cursor-free rendering.',
  },
  {
    key: 'fileReferences',
    pkg: 'file-reference',
    title: 'File reference discovery',
    mode: 'seam',
    implementations: ['file-reference-local'],
    consumers: ['api-session-controller'],
    note: 'The interface returns path-only completion candidates within an Agent cwd; providers own namespace access and ranking without reading file contents.',
  },
  {
    key: 'sessionReferenceResolver',
    pkg: 'session-reference',
    title: 'Cross-session snapshot preparation',
    mode: 'core',
    note: 'Projects bounded current-surface conversation snapshots into durable untrusted message context; host adapters own mention syntax.',
  },
  {
    key: 'sessionTitle',
    pkg: 'session-title',
    title: 'Log-backed session titles',
    mode: 'seam',
    implementations: ['session-title-first-prompt-llm', 'session-title-all-prompts-llm'],
    note: 'Owns the deterministic fallback, latest-title fold, and sole optional asynchronous provider registration.',
  },
  {
    key: 'systemPrompt',
    pkg: 'system-prompt',
    title: 'System prompt assembly registry',
    mode: 'core',
    consumers: ['agent-loop', 'tools', 'tool-fs', 'tool-terminal', 'tool-web'],
    note: 'Collects prompt sections and model-facing tool schemas for each step.',
  },
  {
    key: 'tools',
    pkg: 'tools',
    title: 'Tool registry and guarded execution pipeline',
    mode: 'core',
    consumers: ['agent-loop', 'tool-ask-user', 'tool-bash', 'tool-cordis', 'tool-fs', 'tool-terminal', 'tool-skill', 'tool-subagent', 'tool-todo', 'tool-web'],
    note: 'Registers capabilities, owns PTC mode transport, and routes calls through pre-policy, monotonic guards, around dispatch, post-policy, and final-result observation.',
  },
  {
    key: 'userQuestions',
    pkg: 'user-questions',
    title: 'Human question/answer seam',
    mode: 'seam',
    consumers: ['tool-ask-user'],
    note: 'UI front ends provide the active human-answer provider; tool-ask-user pauses a tool call on the provider-neutral ask() promise.',
  },
  {
    key: 'planMode',
    pkg: 'plan-mode',
    title: 'Plan collaboration state',
    mode: 'core',
    note: 'Folds logged plan/mode state, flushes user selections at turn boundaries, renders deployment-owned guidance, registers /plan, and keeps the plan-exit schema stable across transitions.',
  },
  {
    key: 'agentPresets',
    pkg: 'agent-preset-registry',
    title: 'Per-session agent composition',
    mode: 'core',
    note: 'Eagerly mounts YAML-declared preset revisions, binds Agents and cold readers to scoped contributions, and retains retired revisions until their last user releases them.',
  },
  {
    key: 'commands',
    pkg: 'commands',
    title: 'Human command registry',
    mode: 'core',
    note: 'Plugins register direct human commands without sending invocations to the model.',
  },
  {
    key: 'sessionProjections',
    pkg: 'session-projection',
    title: 'Session projection units',
    mode: 'core',
    consumers: ['api-session-controller', 'tool-todo', 'session-title'],
    note: 'Domains register state-driven fold units; the eager drive keeps per-session watermark states and the Session controller serves baselines and pushes changed values.',
  },
  {
    key: 'sessionProjectionCache',
    pkg: 'session-projection-cache',
    title: 'Persisted projection cache',
    mode: 'core',
    consumers: ['api-session-controller', 'session-query', 'session-reference'],
    note: 'Durably checkpoints projection unit states per session (throttled + turn/end/detach mandatory points), serves cached projection views, and accelerates prepared-Session projection hydration.',
  },
  {
    key: 'skills',
    pkg: 'skill',
    title: 'Skill provider registry',
    mode: 'seam',
    implementations: ['sandbox-windows-acl', 'skill-badge', 'skill-filesystem', 'skill-office'],
    consumers: ['tool-skill'],
    note: 'Merges provider skill catalogs; tool-skill renders the session-prefix catalog and loads complete skill bodies.',
  },
  {
    key: 'agents',
    pkg: 'agent',
    title: 'Agent service',
    mode: 'core',
    consumers: ['agent-loop', 'acp', 'subagent'],
    note: 'Owns live Agent handles, the create/resume factory seam, and process-local initiator propagation.',
  },
  {
    key: 'agentDefaultModel',
    pkg: 'agent-default-model',
    title: 'Default Agent model selection',
    mode: 'core',
    consumers: ['api-session-controller', 'headless'],
    note: 'Reads the default ModelSelection from volatile Config and saves selections through the profile editor.',
  },
  {
    key: 'agentLoop',
    pkg: 'agent-loop',
    title: 'Concrete loop driver',
    mode: 'bundle',
    consumers: ['base', 'sdk-minimal'],
    note: 'The one concrete loop plugin; extension packages depend on orsus-agent events and services, not on this package.',
  },
  {
    key: 'schedule',
    pkg: 'schedule',
    title: 'Host scheduled messages',
    mode: 'core',
    note: 'Stores tasks independently of Session activation and queues due messages in the original Session.',
  },
  {
    key: 'scheduleDispatch',
    pkg: 'schedule',
    title: 'Recurring dispatch to local consumers',
    mode: 'core',
    consumers: ['experimental-duty'],
    note: 'Arms recurring rules for trusted local consumers and acknowledges each occurrence after the consumer accepts it.',
  },
  {
    key: 'goals',
    pkg: 'goal',
    title: 'Same-session goal domain',
    mode: 'core',
    note: 'Folds revisioned objective state from the session log and keeps live continuation activation process-local.',
  },
  {
    key: 'remoteHelper',
    pkg: 'remote-helper',
    title: 'Remote-helper connection and transport registry',
    mode: 'core',
    consumers: ['fs-remote-helper', 'subprocess-remote-helper', 'sandbox-remote-helper'],
    note: 'Owns the helper wire protocol, schemas, TLS-PSK stream authentication, artifact verification, lease expiry, HelperTransport seam and named connection registry.',
  },
  {
    key: 'environments',
    pkg: 'environment',
    title: 'Agent environment lifecycle',
    mode: 'seam',
    implementations: ['environment-apple-container', 'environment-docker', 'environment-ssh'],
    note: 'Owns environment records, leases, the capacity queue and the built-in same-world host provider; isolated and remote providers such as environment-apple-container, environment-docker and environment-ssh register through ctx.environments.',
  },
  {
    key: 'environmentBindings',
    pkg: 'environment',
    title: 'Agent environment binding',
    mode: 'core',
    consumers: ['experimental-tool-environment'],
    note: 'Owns binding Agents and residents to environments, the environment/bound and environment/changed Session events, resident charter environment sections claimed through resident/charter-attach, and the maintenance steps (restore, GPU and image changes) that run between an Agent\'s leases.',
  },
  {
    key: 'environmentView',
    pkg: 'client-ui-environment-view',
    title: 'Environment view and takeover stream',
    mode: 'core',
    note: 'Owns the Remote stream that carries an isolated environment\'s browser screencast or VNC bytes to the Environment tab and the human\'s input back, with its viewer limit and relay lifetimes.',
  },
  {
    key: 'environmentTakeover',
    pkg: 'client-ui-environment-view',
    title: 'Human takeover of an Agent environment',
    mode: 'core',
    note: 'Owns the per-Session takeover state, the tool gate that holds the Agent\'s calls while a human is in control, the maximum duration, the summarizer seam, and the logged environment/takeover Session event.',
  },
  {
    key: 'environmentImages',
    pkg: 'environment-images',
    title: 'Environment image catalog',
    mode: 'core',
    note: 'Owns the digest-pinned image catalog, SBOM manifest and shared cache plan that environment providers read to resolve env-core, env-gui and env-gpu.',
  },
  {
    key: 'capabilities',
    pkg: 'capability-catalog',
    title: 'Capability catalog index',
    mode: 'core',
    note: 'Owns the ranked index of plugin market entries, allow-listed MCP registry servers, skills, environment images and domain packs, with per-source reports and a shared scheduled refresh; capability_find and capability_request read it.',
  },
  {
    key: 'capabilityInstalls',
    pkg: 'capability-catalog',
    title: 'Capability install service',
    mode: 'core',
    note: 'Owns the installer per capability kind and the approved install of one catalog entry into the requesting agent, which logs capability/installed; capability_request calls it.',
  },
  {
    key: 'render',
    pkg: 'render',
    title: 'Environment render service',
    mode: 'core',
    note: 'Owns rendering of diagram, chart, document and PDF source to PNG or SVG attachments through the Session environment’s process seam; consumers register environment worlds.',
  },
  {
    key: 'channels',
    pkg: 'channels',
    title: 'External chat channels',
    mode: 'core',
    note: 'Owns channel adapters, sender identities and roles, threads, admission of inbound messages and approval-gated outbound sends.',
  },
  {
    key: 'connectors',
    pkg: 'connectors',
    title: 'Mail and calendar connectors',
    mode: 'core',
    note: 'Owns connector accounts for Gmail and Google Calendar, Microsoft Graph, and IMAP with CalDAV, their duty sources, push intake and model tools.',
  },
  {
    key: 'imapCaldavTransports',
    pkg: 'connectors',
    title: 'IMAP, SMTP and CalDAV transports',
    mode: 'core',
    note: 'Holds the transport factories that the IMAP and CalDAV connector accounts open for each configured server.',
  },
  {
    key: 'evidence',
    pkg: 'evidence',
    title: 'Evidence ledger',
    mode: 'core',
    note: 'Owns content-addressed claims and sources, experiment run reproducibility tuples that gate result claims, and the PROV-O, RO-Crate 1.2, BibTeX and CSL JSON exports.',
  },
  {
    key: 'claimReports',
    pkg: 'tool-present',
    title: 'Claim reports for presented deliveries',
    mode: 'seam',
    implementations: ['experimental-evidence'],
    consumers: ['tool-present'],
    note: 'Describes evidence-ledger claims with their status and source locators so present can show them next to the delivered files.',
  },
  {
    key: 'evidenceRerunner',
    pkg: 'evidence',
    title: 'Experiment run rerunner',
    mode: 'seam',
    consumers: ['experimental-evidence'],
    note: 'Reruns an experiment-run source in a branch environment and reports the metrics hash; evidence_verify fails closed when no provider is mounted.',
  },
  {
    key: 'evidenceComparator',
    pkg: 'evidence',
    title: 'Evidence excerpt comparator',
    mode: 'seam',
    consumers: ['experimental-evidence'],
    note: 'Optional excerpt-to-claim support comparator used by evidence_verify alongside its built-in deterministic polarity and contradiction check.',
  },
  {
    key: 'scholar',
    pkg: 'scholar',
    title: 'Scholar service',
    mode: 'core',
    note: 'Owns per-source polite-pool request spacing and backoff, the scholar_cache response cache, ten source adapters, and the MCP stdio server.',
  },
  {
    key: 'literature',
    pkg: 'scholar',
    title: 'Literature funnel',
    mode: 'core',
    note: 'Owns per-resident watches, scoring against campaigns and interests, notification and digest triage, full-text extraction, the Space literature database rows, and located evidence claims.',
  },
  {
    key: 'heartbeat',
    pkg: 'heartbeat',
    title: 'Resident heartbeat',
    mode: 'core',
    note: 'Owns per-resident ticks with light context, silent acknowledgement, busy deferral, five agenda classes and the idle budget, and the heartbeat tick log.',
  },
  {
    key: 'billsLedger',
    pkg: 'pack-life',
    title: 'Bills ledger',
    mode: 'core',
    note: 'Owns the Bills and Subscriptions database imports, the five ledger checks, and the heartbeat check agenda provider.',
  },
  {
    key: 'packLife',
    pkg: 'pack-life',
    title: 'Daily-life pack templates and trial',
    mode: 'core',
    note: 'Owns the four life role templates, nine life duty templates, and deterministic 14-day simulated trial runner under the D1 cap.',
  },
  {
    key: 'deepResearch',
    pkg: 'deep-research',
    title: 'Deep research workflow',
    mode: 'core',
    note: 'Plans sub-questions, runs breadth-first web and scholar retrieval, records claims in evidence, verifies independent sources, and flags contradictions.',
  },
  {
    key: 'evolve',
    pkg: 'evolve',
    title: 'Evaluator-guided evolution engine',
    mode: 'core',
    note: 'Runs MAP-Elites and multi-island candidate search verified by differential oracles and deterministic instruction-count and peak-RSS measurement.',
  },
  {
    key: 'harnessLearning',
    pkg: 'harness-learning',
    title: 'Gated harness learning',
    mode: 'core',
    note: 'Mines failed or costly turns into eval cases, proposes prompt-only skill or charter updates, gates against regressions, and publishes versioned skills after approval.',
  },
  {
    key: 'researchLoop',
    pkg: 'research-loop',
    title: 'Research campaign loop',
    mode: 'core',
    note: 'Owns the durable campaign state graph, framing/ablation/probe/retract operators, exactly-once checkpoints, and point-in-time cutoff enforcement.',
  },
  {
    key: 'aiResearchPack',
    pkg: 'pack-ai-research',
    title: 'AI research domain pack',
    mode: 'core',
    note: 'Provides deterministic ablation-grid planning, reproducibility tuple checks, experiment report generation, manuscript verification, and publish/PR safety classification.',
  },
  {
    key: 'algorithmsPack',
    pkg: 'pack-algorithms',
    title: 'Algorithms domain pack',
    mode: 'core',
    note: 'Provides differential-oracle harness builders, instruction-count evolution configs, solver validators, and complexity-plot specs.',
  },
  {
    key: 'buildPack',
    pkg: 'pack-build',
    title: 'Build domain pack',
    mode: 'core',
    note: 'Provides STEP/IFC-SPF parsing and non-destructive editing, configurable compliance screening, CAD dimension checks, and professional-seal refusal.',
  },
  {
    key: 'financeMarketData',
    pkg: 'pack-finance',
    title: 'Finance point-in-time market data',
    mode: 'core',
    note: 'Provides read-only point-in-time SEC EDGAR, FRED, AKShare/Baostock, gateway-routed vendor, and public CCXT adapters with strict as-of enforcement.',
  },
  {
    key: 'financePack',
    pkg: 'pack-finance',
    title: 'Finance domain pack',
    mode: 'core',
    note: 'Provides backtest validity verification (lookahead, survivorship, transaction costs) and never-class trade/payment/transfer enforcement.',
  },
  {
    key: 'hardwarePack',
    pkg: 'pack-hardware',
    title: 'Hardware domain pack',
    mode: 'core',
    note: 'Provides VCD/SPICE waveform timing analysis, KiCad ERC/DRC and Gerber/BOM checks, datasheet C register header extraction, and hardware-flash gating.',
  },
  {
    key: 'scienceConnectors',
    pkg: 'pack-science',
    title: 'Science domain pack connectors',
    mode: 'core',
    note: 'Provides read-only polite-pool scientific API connectors with SHA-256 sequence and structure evidence descriptors and formal proof helpers.',
  },
  {
    key: 'systemsPack',
    pkg: 'pack-systems',
    title: 'Systems domain pack',
    mode: 'core',
    note: 'Provides OpenTofu/Terraform plan review, OTLP trace incident analysis, and deploy/publish action-class safety classification.',
  },
  {
    key: 'commerceGuard',
    pkg: 'pack-life',
    title: 'Commerce guard',
    mode: 'core',
    note: 'Owns the control classification, the purchase-confirm and stop-at-cart refusals on the tool pipeline, and the checkout handoff tool.',
  },
  {
    key: 'userModel',
    pkg: 'user-model',
    title: 'User model',
    mode: 'core',
    note: 'Owns the owner preferences, confirmable inferred routines and interruption boundaries kept in memory, the boundary query, and the logged personalization context.',
  },
  {
    key: 'intervention',
    pkg: 'intervention',
    title: 'Intervention policy',
    mode: 'core',
    note: 'Owns the notify tool, the deliver, digest or drop decision with its cost terms and daily budget, per-resident and per-class thresholds, and the intervention_feedback log.',
  },
  {
    key: 'verifiers',
    pkg: 'verify',
    title: 'Verifier registry',
    mode: 'core',
    note: 'Holds named verifiers that check an artifact in the Session environment and record each verdict as an evidence claim with the verifier set.',
  },
  {
    key: 'bench',
    pkg: 'bench',
    title: 'Benchmark runner',
    mode: 'core',
    note: 'Runs fixed task suites in fresh ephemeral environments through the headless profile, stores results per run, task, model and pack version, refuses runs over the cost cap, and gates pass-rate regressions against a stored baseline.',
  },
  {
    key: 'mcpApps',
    pkg: 'mcp-apps-host',
    title: 'MCP Apps host',
    mode: 'core',
    note: 'Stores MCP App documents and audit events and runs app-requested tool calls and resource reads through the MCP client.',
  },
  {
    key: 'mcpPlacement',
    pkg: 'mcp-client',
    title: 'MCP server placement',
    mode: 'seam',
    implementations: ['mcp-environment'],
    note: 'Defines where an MCP server process runs; the mcp-client connection supervisor consumes it and mcp-environment grants the execution world of the Agent\'s bound environment.',
  },
  {
    key: 'media',
    pkg: 'media',
    title: 'Media generation',
    mode: 'core',
    note: 'Owns image and speech generation, editing and upscaling through registered providers, with policy, budget and replay handling.',
  },
  {
    key: 'egress',
    pkg: 'environment-egress',
    title: 'Environment credential gateway and SNI/DNS egress proxy',
    mode: 'core',
    note: 'Owns the Host-side reverse-proxy credential gateway, credentialed git remotes through the gateway, non-intercepting SNI/DNS forward proxy, egress policies, taint switching and audit stream.',
  },
  {
    key: 'ssh',
    pkg: 'ssh',
    title: 'POSIX SSH connection owner',
    mode: 'core',
    consumers: ['fs-remote-helper', 'subprocess-remote-helper', 'sandbox-remote-helper'],
    note: 'Owns one authenticated OpenSSH connection over HelperTransport, installed helper identity, independent program streams and disconnect cleanup for the paired remote providers.',
  },
  {
    key: 'subprocess',
    pkg: 'subprocess',
    title: 'Subprocess seam',
    mode: 'seam',
    implementations: ['subprocess-local', 'subprocess-remote-helper'],
    consumers: ['bash-local', 'bash-sandbox', 'terminal-bash', 'lsp-stdio', 'subagent-acp', 'subagent-codex', 'subagent-claude-code'],
    note: 'The bash executors, the PTY shell backend, the LSP host, and the out-of-process ACP, Codex, and Claude Code subagent backends spawn through ctx.subprocess; the service owns process coordinates, tree/session lifetime, stdio dispositions, terminal mechanics, and kill escalation.',
  },
  {
    key: 'shell',
    pkg: 'shell',
    title: 'Bash executor seam',
    mode: 'seam',
    implementations: ['bash-local', 'bash-sandbox', 'pwsh-local'],
    consumers: ['tool-bash', 'tool-pwsh', 'hooks-claude-code', 'hooks-codex'],
    note: 'The model-facing shell tools and hook bridges consume this seam; sandboxed, remote, or PowerShell executors replace bash-local without touching them.',
  },
  {
    key: 'shellEnv',
    pkg: 'shell-env',
    title: 'Managed bash environment registry',
    mode: 'core',
    consumers: ['tool-bash', 'tool-pwsh'],
    note: 'Plugins declare effect-scoped ORSUS_* facts; each shell tool collects one trusted snapshot per execution and its executor rebuilds the namespace.',
  },
  {
    key: 'terminals',
    pkg: 'terminal',
    title: 'Persistent PTY session registry',
    mode: 'seam',
    implementations: ['terminal-bash'],
    consumers: ['tool-terminal'],
    note: 'The registry owns exact-Agent session identity and cleanup; backends own terminal mechanics, while tool-terminal exposes the owner-scoped model tools.',
  },
  {
    key: 'sandbox',
    pkg: 'sandbox',
    title: 'Process-sandbox seam',
    mode: 'seam',
    implementations: ['sandbox-local', 'sandbox-remote-helper'],
    consumers: ['bash-sandbox', 'terminal-bash'],
    note: 'Consumers hand over the exact argv they are about to spawn; same-world backends wrap it under a per-call policy and report enforcement.',
  },
  {
    key: 'sandboxPolicy',
    pkg: 'sandbox-policy',
    title: 'Sandbox policy home',
    mode: 'core',
    implementations: [],
    consumers: ['bash-sandbox', 'fs-sandbox', 'terminal-bash'],
    note: 'The one home for the deployment default mode + workspace root; only the sandboxed executor and provider read the service (the tool layers use the pure `sandbox/mode` fold it also exports). Both enforcing families read it so bash and fs cannot confine to different roots.',
  },
  {
    key: 'approval',
    pkg: 'user-approval',
    title: 'Approval seam',
    mode: 'seam',
    implementations: [],
    consumers: ['tools', 'tool-bash', 'acp'],
    note: 'One-shot permission decisions dispatched over the `approval/request` waterfall; answerers are listeners (the ACP bridge for its own agents), absence fails closed to `unavailable`.',
  },
  {
    key: 'permissionPresets',
    pkg: 'permission-presets',
    title: 'Permission presets',
    mode: 'core',
    implementations: [],
    note: 'User-facing preset table (`workspace-write`/`danger-full-access`) bundling the sandbox-mode and approval-policy knobs; a switch writes one `permission/preset` event through to both knob events.',
  },
  {
    key: 'ptcRuntime',
    pkg: 'ptc-runtime',
    title: 'PTC execution seam',
    mode: 'seam',
    implementations: ['ptc-runtime-node', 'experimental-ptc-runtime-python'],
    consumers: ['tools', 'workflow-ptc'],
    note: 'Runs programs against host-provided async bindings; tools owns PTC presentation and workflow-ptc owns workflow orchestration.',
  },
  {
    key: 'fs',
    pkg: 'fs',
    title: 'Filesystem provider seam',
    mode: 'seam',
    implementations: ['fs-local', 'fs-sandbox', 'fs-remote-helper'],
    consumers: ['tool-fs'],
    companions: ['fs-observation-policy'],
    note: 'tool-fs executes read/write/edit through ctx.fs; fs-sandbox fences mutations by the shared sandbox mode; fs-observation-policy contributes observed-state checks through the fs/* event gate.',
  },
  {
    key: 'compaction',
    pkg: 'compaction',
    title: 'Compaction seam',
    mode: 'seam',
    implementations: ['compaction-basic'],
    consumers: ['compaction-basic'],
    note: 'The basic backend consumes post-step pressure and request-error recovery events; there is no model-facing compact tool.',
  },
  {
    key: 'subagents',
    pkg: 'subagent',
    title: 'Subagent provider and continuation service',
    mode: 'seam',
    implementations: ['subagent-spawn-in-process', 'subagent-fork-in-process', 'subagent-acp', 'subagent-codex', 'subagent-claude-code', 'subagent-orsus-sdk'],
    consumers: ['tool-subagent', 'tool-subagent-control', 'tool-ralph'],
    note: 'Providers prepare local children or execute external tasks; one activation manager owns both lifecycles. The delegation tool selects a backend, control tools deliver local follow-ups, and workflows await activation results.',
  },
  {
    key: 'speechToText',
    pkg: 'experimental-speech-to-text',
    title: 'Experimental speech recognition providers',
    mode: 'seam',
    implementations: ['experimental-speech-to-text-sensevoice'],
    consumers: ['experimental-api-speech-to-text'],
    note: 'Routes explicit recognizers; the browser uses the authenticated Remote and keeps transcripts in the draft until submission.',
  },
  {
    key: 'agentTeams',
    pkg: 'experimental-agent-team',
    title: 'Agent Teams coordination domain',
    mode: 'core',
    consumers: ['experimental-tool-agent-team'],
    note: 'Owns the implicit-root roster, direct peer inbox delivery, shared task DAG, and continuable-child lifecycle; tool-agent-team contributes model controls.',
  },
  {
    key: 'memory',
    pkg: 'experimental-memory',
    title: 'Resident memory service',
    mode: 'seam',
    implementations: ['experimental-memory-embedded'],
    consumers: ['experimental-tool-memory'],
    note: 'Defines valid-time facts, trust levels, and as-of recall; a provider package stores and indexes them, and residents and memory tools consume the service.',
  },
  {
    key: 'memoryExtractionEvidence',
    pkg: 'experimental-memory',
    title: 'Extraction evidence verification',
    mode: 'seam',
    implementations: ['experimental-memory-embedded'],
    consumers: ['experimental-resident'],
    note: 'Verifies reconstructed durable maintenance Session extraction evidence and atomic receipts without reading current facts or changing records.',
  },
  {
    key: 'claudeCodeMods',
    pkg: 'experimental-claude-code-mods',
    title: 'Claude Code mods bridge',
    mode: 'core',
    note: 'Loads mods that defineMod plugins add, raises their hook chains from harness extension points, and draws the band above the prompt over its Remote.',
  },
  {
    key: 'inspector',
    pkg: 'inspector',
    title: 'Cross-realm runtime inspection',
    mode: 'core',
    note: 'Owns the Worker-hosted CDP target and the transport-independent Host and Client observation and Cordis-tree query API.',
  },
  {
    key: 'jobs',
    pkg: 'jobs',
    title: 'Background job registry',
    mode: 'seam',
    implementations: ['jobs-local'],
    consumers: ['tool-bash', 'tool-pwsh', 'tool-terminal', 'tool-jobs', 'api-job-controller'],
    note: 'Producers (background bash/pwsh and PTY sends) register running work; record-declaring jobs additionally stream raw output for non-consuming observers; tool-jobs is the model-facing controller that reads, lists, and kills it; jobs-local is the process-local registry.',
  },
  {
    key: 'web',
    pkg: 'web',
    title: 'Web access provider registry',
    mode: 'seam',
    implementations: ['web-search-exa', 'web-search-perplexity', 'web-search-orsus', 'web-search-searxng', 'web-orsus-api', 'web-fetch-http'],
    consumers: ['tool-web'],
    note: 'Search and fetch providers register into one ctx.web seam; tool-web owns the stable model-facing names.',
  },
  {
    key: 'spillStore',
    pkg: 'spill',
    title: 'Spill storage seam',
    mode: 'seam',
    implementations: ['spill-local'],
    consumers: ['spill-policy'],
    note: 'The backend saves oversized tool text and returns a model-facing locator plus retrieval hint; spill-policy is the tools/post-execute consumer that decides when to spill.',
  },
  {
    key: 'directoryPicker',
    pkg: 'host-directory-picker',
    title: 'Workspace-directory picking seam',
    mode: 'seam',
    implementations: ['host-directory-picker-native', 'host-directory-picker-browse'],
    consumers: ['api-workspace-controller'],
    note: 'Discriminated interaction capability: the native backend opens one OS chooser on the host display, the browse backend serves listing/creation primitives for the in-app browser; dual-face backends fill ui-workspace directory-flow slots from their browser halves (no wire advertisement).',
  },
  {
    key: 'webServer',
    pkg: 'host-webserver',
    title: 'HTTP route registration',
    mode: 'core',
    consumers: ['client-connection', 'client-modules'],
    note: 'Plain node:http carrier: named-route registry, index transform taps, and the static dist fallback; web-transport plugins register their own routes.',
  },
  {
    key: 'webApp',
    pkg: 'web-app',
    title: 'Served Web GUI',
    mode: 'core',
    consumers: ['harness-dev-context'],
    note: 'The web-runtime row advertises one URL for its Web GUI: the configured publicUrl, otherwise the listener origin; ORSUS_WEB_URL, the startup URL, and harness-dev-context read the same value.',
  },
  {
    key: 'clientModules',
    pkg: 'client-modules',
    title: 'Client plugin graph host',
    mode: 'core',
    consumers: ['client-hmr'],
    note: 'Composes the __ORSUS_BOOT__ entry graph from an incremental orsus.client scan, serves plugin bundles, and notifies rebuilt/graph-changed subscribers.',
  },
  {
    key: 'workflowEngine',
    pkg: 'workflow',
    title: 'Workflow script engine',
    mode: 'seam',
    implementations: ['workflow-ptc'],
    consumers: ['tool-workflow', 'tool-ralph'],
    note: 'One engine per context, as in bash, with no named-provider registry; the general workflow and fixed Ralph consumers start runs whose agent() calls fan out through ctx.subagents.',
  },
  {
    key: 'webhookRuntime',
    pkg: 'webhook',
    title: 'Webhook rule runtime',
    mode: 'core',
    consumers: ['webhook-github'],
    note: 'Provider adapters dispatch authenticated deliveries; trusted plugins register independent process-local rules, and the runtime turns non-null results into ordinary Workspace-backed Sessions without delivery or completion state.',
  },
  {
    key: 'residentCharters',
    pkg: 'experimental-resident',
    title: 'Resident charter proposal service',
    mode: 'core',
    consumers: ['experimental-tool-resident'],
    note: 'Reads the applied charter of the resident bound to the calling Session and records proposed revisions for human review.',
  },
  {
    key: 'residentMemory',
    pkg: 'experimental-resident',
    title: 'Resident memory request service',
    mode: 'core',
    consumers: ['experimental-tool-memory'],
    note: 'Resolves durable resident Session ownership and records pending withdrawal requests after a current-fact check.',
  },
  {
    key: 'residents',
    pkg: 'experimental-resident',
    title: 'Resident agent registry',
    mode: 'core',
    note: 'Owns resident identities and append-only charter revisions in the resident storage domain; changes the charter only by compare-and-set on the revision.',
  },
  {
    key: 'residentBindings',
    pkg: 'experimental-resident',
    title: 'Resident Session ownership',
    mode: 'core',
    consumers: ['experimental-human-inbox'],
    note: 'Reads the exact stored resident binding even when the resident is archived, so Host consumers can check current authority separately.',
  },
  {
    key: 'residentTriage',
    pkg: 'experimental-resident',
    title: 'Restricted resident triage Sessions',
    mode: 'core',
    consumers: ['experimental-duty'],
    note: 'Resolves the configured model and opens the same daily Resident Session under an Agent with no tools.',
  },
  {
    key: 'residentMaintenance',
    pkg: 'experimental-resident',
    title: 'Resident maintenance admission',
    mode: 'core',
    consumers: ['experimental-memory-embedded'],
    note: 'Serializes isolated maintenance turns per resident and releases each maintenance Agent before admitting the next.',
  },
  {
    key: 'duties',
    pkg: 'experimental-duty',
    title: 'Duty admission service',
    mode: 'core',
    note: 'Runs trigger events through the six-stage admission pipeline into resident work threads and appends every decision to the duty_ledger storage domain.',
  },
  {
    key: 'agentBus',
    pkg: 'experimental-agent-bus',
    title: 'Agent envelope bus',
    mode: 'core',
    consumers: ['experimental-tool-agent-bus'],
    note: 'Stores bus threads and envelopes, delivers each envelope as a bus_envelope user message, and freezes a thread when a directed edge repeats or the token budget is exceeded.',
  },
  {
    key: 'spaceChat',
    pkg: 'experimental-space-chat',
    title: 'Space chat channels',
    mode: 'core',
    note: 'Stores chat channels and messages, delivers mentioned and duty-covered posts as a chat user message, mirrors qualifying bus envelopes, and sends card actions back to the bus.',
  },
  {
    key: 'budget',
    pkg: 'experimental-budget',
    title: 'Budget ledger',
    mode: 'core',
    note: 'Records resident model spend on budget_entry, charges the resident and any attributed circle and project, and reports a tripped breaker only for that account.',
  },
  {
    key: 'watchdog',
    pkg: 'experimental-watchdog',
    title: 'Watchdog control service',
    mode: 'core',
    note: 'Serves the restricted watchdog.* Remote methods to one private Peer, tracks live turns by exact event cursor, and stores incidents, thread freezes, and autonomy clamps.',
  },
  {
    key: 'humanInbox',
    pkg: 'experimental-human-inbox',
    title: 'Human inbox service',
    mode: 'core',
    note: 'Queues items for human recipients and commits each item change with its audit row. Its resident approval answerer checks the exact Session binding before granting approval.',
  },
  {
    key: 'workspaceDomain',
    pkg: 'experimental-workspace-domain',
    title: 'Workspace domain',
    mode: 'core',
    consumers: ['experimental-client-workspace-store'],
    note: 'Registers entity kinds and actions, runs every action for members and agents with authority, activity rows, and undo, and publishes entity patches with revisions.',
  },
  {
    key: 'workspaceComms',
    pkg: 'experimental-workspace-comms',
    title: 'Workspace communication',
    mode: 'core',
    consumers: ['experimental-client-workspace-store'],
    note: 'Registers the communication entity kinds and actions on the workspace domain: groups, messages, work sessions, Inbox items, allowances, and checkpoints.',
  },
  {
    key: 'workspace',
    pkg: 'experimental-workspace-domain',
    title: 'Workspace Remote controller',
    mode: 'service',
    consumers: ['experimental-client-workspace-store'],
    note: 'Serves queries, actions, undo, activity, and the change stream of the workspace domain to verified Space members.',
  },
  {
    key: 'org',
    pkg: 'experimental-org',
    title: 'Organization registry',
    mode: 'core',
    consumers: ['experimental-agent-bus'],
    note: 'Stores circles, roles, assignments, and integrative decisions in separate domains, and posts the second unresolved objection round to the human inbox.',
  },
  {
    key: 'workforce',
    pkg: 'experimental-workforce',
    title: 'Resident lifecycle',
    mode: 'core',
    consumers: ['experimental-resident-profile-controller'],
    note: 'Reads stored resident lifecycle records. Nothing writes them.',
  },
  {
    key: 'workforceAdmission',
    pkg: 'experimental-workforce',
    title: 'Workforce admission',
    mode: 'core',
    note: 'Refuses resident thread opens and duty delivery while offboarding reconciliation runs, and for residents whose workforce record is rejected, offboarding, or archived. A record that did not finish hiring or probation takes no outside work.',
  },
  {
    key: 'workforceProbation',
    pkg: 'experimental-workforce',
    title: 'Probation runs',
    mode: 'core',
    note: 'Runs evaluation work for a probationary resident in a fresh ephemeral environment and destroys the environment, with its volumes, before the run settles. Mounted only when enabled in config.',
  },
  {
    key: 'workforceCredentialGrants',
    pkg: 'experimental-workforce',
    title: 'Resident credential grants',
    mode: 'core',
    note: 'Ledger of per-resident credential names that the credential service consults; offboarding revokes the rows.',
  },
  {
    key: 'residentRevocation',
    pkg: 'experimental-workforce',
    title: 'Resident access removal',
    mode: 'core',
    note: 'Fences, drains, and revokes every kind of resident access, and fences unfinished removals again after a restart.',
  },
  {
    key: 'automations',
    pkg: 'experimental-automations',
    title: 'Automation engine',
    mode: 'core',
    note: 'Stores automation rules and runs, rechecks the authorizer before each action, evaluates ctx.autonomy before external dispatch, and passes an a2a-call resident as the A2A client actor after approval.',
  },
  {
    key: 'integrations',
    pkg: 'experimental-integrations',
    title: 'Connected apps',
    mode: 'core',
    note: 'Owns the app registry, the stored connections and their sign-in, permission levels, prepared calls with a preview, receipts, and change events of connected apps.',
  },
  {
    key: 'codeReview',
    pkg: 'experimental-code-review',
    title: 'Code review sources',
    mode: 'core',
    note: 'Merges reviews of connected code servers and local branches, and stores comments, verdicts, and merges at their source.',
  },
  {
    key: 'codeReviewController',
    pkg: 'experimental-code-review',
    title: 'Code review Remote controller',
    mode: 'core',
    consumers: ['client-ui-code-review'],
    note: 'Answers the Code review page for the verified member and starts a Session about a review.',
  },
  {
    key: 'objectives',
    pkg: 'experimental-objectives',
    title: 'Objective tree service',
    mode: 'core',
    note: 'Stores objectives and key results, and refreshes bound key results from registered resolvers.',
  },
  {
    key: 'spaceMemberSearch',
    pkg: 'experimental-space-peer-auth',
    title: 'Space member search',
    mode: 'core',
    note: 'Searches current readable Space pages for the member verified on the active unary connection and returns page identities.',
  },
  {
    key: 'autonomyCaps',
    pkg: 'experimental-autonomy',
    title: 'Autonomy ceiling controls',
    mode: 'core',
    consumers: ['experimental-watchdog'],
    note: 'Stores owner-confirmed autonomy ceilings that only lower a resident level until the owner releases them.',
  },
  {
    key: 'residentControls',
    pkg: 'experimental-resident',
    title: 'Resident thread controls',
    mode: 'core',
    consumers: ['experimental-watchdog'],
    note: 'Freezes and releases resident threads durably and keeps pending input across restarts.',
  },
  {
    key: 'autonomy',
    pkg: 'experimental-autonomy',
    title: 'Resident tool authorization',
    mode: 'core',
    note: 'Classifies resident tool calls, computes the effective autonomy level, turns out-of-level calls into inbox drafts, and rechecks the grant at the tool body.',
  },
  {
    key: 'taint',
    pkg: 'experimental-taint',
    title: 'Session taint and sink gate',
    mode: 'core',
    note: 'Folds the lowest trust that influenced the model from the Session log, asks or refuses sensitive tool calls while it is untrusted, and switches leased environments to strict egress.',
  },
  {
    key: 'residentToolPolicy',
    pkg: 'experimental-resident',
    title: 'Resident tool policy seat',
    mode: 'core',
    consumers: ['experimental-autonomy'],
    note: 'Holds the single body-time authorization delegate and denies bound resident calls while none is installed.',
  },
  {
    key: 'lsp',
    pkg: 'lsp',
    title: 'Language-server navigation seam',
    mode: 'seam',
    implementations: ['lsp-stdio'],
    consumers: ['tool-lsp'],
    note: 'Provider registration and selection plus normalized query execution over exactly four operations; the seam offers no protocol escape hatch, so a backend translates into the normalized request and result.',
  },
  {
    key: 'dynamicCordisRunner',
    pkg: 'cordis-host-runner',
    title: 'Dynamic Cordis package host runner',
    mode: 'core',
    consumers: ['tool-cordis'],
    note: 'Owns the in-memory definition registry, the vm sandbox for host halves, and the request-run round trip; browser pages reach the same service over the wire through its remote namespace.',
  },
  {
    key: 'cordisInspect',
    pkg: 'cordis-host-runner',
    title: 'Dynamic Cordis inspect registry',
    mode: 'core',
    consumers: ['tool-cordis'],
    note: 'Registers host inspect providers, mirrors the client provider manifest, and routes client queries through the dynamic Cordis transport.',
  },
  {
    key: 'spaceRoot',
    pkg: 'space',
    title: 'Space filesystem root registry',
    mode: 'core',
    consumers: ['experimental-workspace-knowledge', 'experimental-workspace-work'],
    note: 'Serializes lazy provisioning and mounting of a Space root directory, watches filesystem edits with debounce, and emits space-fs/touched events.',
  },
  {
    key: 'entityRefs',
    pkg: 'entity-ref',
    title: 'Entity reference URI registry',
    mode: 'core',
    consumers: ['experimental-workspace-domain'],
    note: 'Parses, formats, scans, and resolves canonical `orsus://<kind>/<id>` entity links across markdown, backlinks, and tool outputs.',
  },
  {
    key: 'executionEnvelope',
    pkg: 'experimental-workspace-domain',
    title: 'Execution envelope resolver',
    mode: 'core',
    consumers: ['experimental-workspace-domain', 'experimental-workspace-work'],
    note: 'Propagates Space, actor, root, and authority context from parent sessions to delegated subagents and normalizes local Space scope.',
  },
  {
    key: 'sessionSnapshots',
    pkg: 'experimental-client-ui-session-workbench',
    title: 'Session workspace snapshots',
    mode: 'core',
    consumers: ['experimental-workspace-comms'],
    note: 'Captures, compares, and restores Session workspace file trees through an isolated Git object store without touching the workspace Git history.',
  },
]

function generatedHeader(title: string): string[] {
  return [
    '<!-- Generated by scripts/gen-doc-graphs.ts - do not edit by hand.',
    '     Run `pnpm run gen-doc-graphs` to regenerate. -->',
    '',
    `# ${title}`,
    '',
  ]
}

function maintenanceFooter(source: string): string[] {
  return [`Maintenance mode: ${source}.`, '']
}

function graphIndexLink(rel: string): string {
  return relative('docs', rel).replaceAll('\\', '/')
}

function linkFromDoc(docRel: string, targetRel: string): string {
  return relative(dirname(docRel), targetRel).replaceAll('\\', '/')
}

function mermaidCode(value: string): string {
  return `<code>${value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code>`
}

function repoLink(path: string, label: string, up = '..'): string {
  return `[${label}](${up}/${path})`
}

function sourceLink(source: string, up = '..'): string {
  return repoLink(source.split(':')[0] ?? source, `\`${source}\``, up)
}

function pkgLink(pkg: Pkg | undefined, fallback: string, up = '..'): string {
  return pkg ? repoLink(pkg.rel, `\`${pkg.short}\``, up) : `\`${fallback}\``
}

function pkgList(names: string[] | undefined, pkgsByShort: Map<string, Pkg>): string {
  if (!names || names.length === 0) return '-'
  return names.map(name => pkgLink(pkgsByShort.get(name), name)).join(', ')
}

function tableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, '<br>')
}

function assertServiceRolesComplete(services: readonly ServiceEntry[]): void {
  const discovered = new Set(services.map(service => service.key))
  const classified = new Set(SERVICE_ROLES.map(role => role.key))
  const missing = [...discovered].filter(key => !classified.has(key)).sort()
  const stale = [...classified].filter(key => !discovered.has(key)).sort()
  if (missing.length || stale.length) {
    throw new Error([
      missing.length ? `missing service role classification: ${missing.join(', ')}` : '',
      stale.length ? `stale service role classification: ${stale.join(', ')}` : '',
    ].filter(Boolean).join('; '))
  }
}

function renderCapabilitySeams(pkgs: Pkg[], services: readonly ServiceEntry[]): string {
  assertServiceRolesComplete(services)
  const pkgsByShort = new Map(pkgs.map(pkg => [pkg.short, pkg]))
  const maintenance = 'hybrid: services are discovered from Cordis declarations; interface/implementation/consumer roles are classified in `scripts/gen-doc-graphs.ts` with a completeness guard'
  const nodes = new Map<string, string>()
  const edges = new Set<string>()
  const companionEdges = new Set<string>()
  const addNode = (id: string, label: string): void => {
    if (!nodes.has(id)) nodes.set(id, `  ${id}["${escLabel(label)}"]`)
  }
  const addEdge = (from: string, to: string): void => { edges.add(`  ${from} --> ${to}`) }
  const lines = generatedHeader('Capability Seams And Core Services')
  lines.push(
    'A service can be a core spine service, a swappable capability seam, a bundle/composition point, or a standalone service. The graph shows the package that owns the service declaration, known implementation packages, and packages that consume the service directly.',
    '',
    '```mermaid',
    'flowchart LR',
  )
  for (const role of SERVICE_ROLES) {
    const svc = nodeId('svc', role.key)
    const owner = nodeId('pkg', role.pkg)
    addNode(owner, role.pkg)
    addNode(svc, `ctx.${role.key}<br/>${role.title}`)
    addEdge(owner, svc)
    for (const impl of role.implementations ?? []) {
      addNode(nodeId('pkg', impl), impl)
      addEdge(nodeId('pkg', impl), svc)
    }
    for (const consumer of role.consumers ?? []) {
      addNode(nodeId('pkg', consumer), consumer)
      addEdge(svc, nodeId('pkg', consumer))
    }
    for (const companion of role.companions ?? []) {
      addNode(nodeId('pkg', companion), companion)
      companionEdges.add(`  ${svc} -. event gate .-> ${nodeId('pkg', companion)}`)
    }
  }
  lines.push(...nodes.values(), ...[...edges].sort(), ...[...companionEdges].sort())
  lines.push('```', '', '| ctx key | Role | Owner | Implementations | Direct consumers | Companion plugins | Note |', '| --- | --- | --- | --- | --- | --- | --- |')
  for (const role of SERVICE_ROLES) {
    lines.push(`| \`ctx.${role.key}\` | \`${role.mode}\` | ${pkgLink(pkgsByShort.get(role.pkg), role.pkg)} | ${pkgList(role.implementations, pkgsByShort)} | ${pkgList(role.consumers, pkgsByShort)} | ${pkgList(role.companions, pkgsByShort)} | ${tableCell(role.note)} |`)
  }
  lines.push('', ...maintenanceFooter(maintenance))
  return lines.join('\n')
}

function parseExampleCordis(rel: string): ExamplePlugin[] {
  const text = readFileSync(resolve(root, rel), 'utf8')
  const plugins: ExamplePlugin[] = []
  let current: { id: string; name?: string } | null = null
  const flush = (): void => {
    if (current?.name) plugins.push({ id: current.id, name: current.name })
  }
  for (const line of text.split('\n')) {
    // Top-level rows (`- id:`) and bundle-patch insert rows (`    - id:`).
    const id = /^\s*-\s+id:\s+(.+?)\s*$/.exec(line)
    if (id?.[1] !== undefined) {
      flush()
      current = { id: stripYamlScalar(id[1]) }
      continue
    }
    const name = /^\s+name:\s+(.+?)\s*$/.exec(line)
    if (name?.[1] !== undefined && current) current.name = stripYamlScalar(name[1])
  }
  flush()
  return plugins
}

function stripYamlScalar(value: string): string {
  return value.trim().replace(/^['"]|['"]$/g, '')
}

const APP_EXAMPLES = [
  {
    id: 'orsus_base',
    rel: 'apps/cli/composition.md',
    title: 'Orsus Base Composition',
    label: 'packages/bundle/base/cordis.patch.yml',
    config: 'packages/bundle/base/cordis.patch.yml',
    summary: 'The orsus-base bundle patch shared by the web, headless, sdk, and acp profiles; their mode bundles and user layers patch over it, while sdk-minimal owns a separate standalone tree.',
  },
]

type AppExample = typeof APP_EXAMPLES[number]

function renderAppComposition(example: AppExample): string {
  const plugins = parseExampleCordis(example.config)
  const maintenance = 'hybrid: the patch row list is parsed from its `cordis.yml`; app package expansion is curated from package source'
  const lines = generatedHeader(example.title)
  lines.push(
    example.summary,
    '',
    '```mermaid',
    'flowchart LR',
    `  cfg["${escLabel(example.label)}<br/>cordis.yml"]`,
  )
  for (const plugin of plugins) {
    const pluginNode = nodeId(`plugin_${example.id}`, plugin.id)
    lines.push(`  ${pluginNode}["${escLabel(plugin.id)}<br/>${escLabel(plugin.name)}"]`)
    lines.push(`  cfg --> ${pluginNode}`)
  }
  lines.push(
    '```',
    '',
    '| Plugin id | Package / module |',
    '| --- | --- |',
    ...plugins.map(plugin => `| \`${plugin.id}\` | \`${plugin.name}\` |`),
    '',
    `Source config: [\`${example.config}\`](${linkFromDoc(example.rel, example.config)}).`,
  )
  lines.push('', ...maintenanceFooter(maintenance))
  return lines.join('\n')
}

type CallSiteIndex = Map<ts.SignatureDeclaration | ts.JSDocSignature, ts.CallExpression[]>

/**
 * The only method names visitSource classifies; receiver typing runs on these
 * alone. Obligation: every method name matched by a branch inside visitSource
 * must appear here — the prefilter drops non-members before any branch runs,
 * so a branch for an unlisted name is silently dead.
 */
const EVENT_API_METHODS = new Set(['on', 'once', 'emit', 'parallel', 'serial', 'waterfall', 'dispatch'])
const CONTEXT_SOURCE = 'vendor/cordis/src/context.ts'
const EVENTS_SERVICE_SOURCE = 'vendor/cordis/src/events.ts'
const AGENT_DISPATCH_SOURCE = 'packages/core/agent/src/dispatch.ts'

/**
 * Collect event dispatch/listener relations from real cross-file receiver types.
 *
 * TODO: the program is seeded from the host aggregate alone (ts-project.ts
 * documents why: one program cannot hold both faces' Context merges), so a
 * Client package enters only when a host file imports it. Client-face
 * listeners on client-face events are therefore under-reported —
   * `connection/reset` omits `ui-skill`/`ui-agent-preset`. Closing it needs a
   * second Client program whose relations merge into these, not a wider seed.
 */
export class EventRelationCollector {
  private readonly relations = new Map<string, EventRelation>()
  private readonly fileCallSites = new Map<ts.SourceFile, CallSiteIndex>()
  private readonly localCalleeProofs = new Map<ts.FunctionDeclaration, boolean>()
  private globalCallSites: CallSiteIndex | null = null
  private readonly contextType: ts.Type
  private readonly agentDispatchType: ts.Type
  private readonly eventsServiceType: ts.Type
  private readonly packageSourceFiles: ReadonlySet<ts.SourceFile>

  constructor(
    private readonly project: TypeScriptProject,
    private readonly sources: readonly PackageSource[],
  ) {
    this.contextType = this.declaredType(CONTEXT_SOURCE, 'Context')
    this.agentDispatchType = this.declaredType(AGENT_DISPATCH_SOURCE, 'AgentEventDispatch')
    this.eventsServiceType = this.declaredType(EVENTS_SERVICE_SOURCE, 'EventsService')
    this.packageSourceFiles = new Set(sources.map(source => source.sourceFile))
  }

  /** Return all event relations discovered from the Program. */
  collect(): Map<string, EventRelation> {
    for (const source of this.sources) this.visitSource(source)
    return this.relations
  }

  /** Resolve one named class/interface declaration to its merged instance type. */
  private declaredType(relativePath: string, name: string): ts.Type {
    const sourceFile = this.project.sourceFile(relativePath)
    const declaration = sourceFile.statements.find((statement): statement is ts.ClassDeclaration | ts.InterfaceDeclaration => {
      return (ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)) && statement.name?.text === name
    })
    const symbol = declaration?.name && this.project.checker.getSymbolAtLocation(declaration.name)
    if (!symbol) throw new Error(`cannot resolve TypeScript type ${name} from ${relativePath}`)
    return this.project.checker.getDeclaredTypeOfSymbol(symbol)
  }

  /** Index resolved function calls in the given files for narrow argument-flow recovery. */
  private buildCallSiteIndex(files: Iterable<ts.SourceFile>): CallSiteIndex {
    const index: CallSiteIndex = new Map()
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const declaration = this.project.checker.getResolvedSignature(node)?.declaration
        if (declaration) {
          const calls = index.get(declaration) ?? []
          calls.push(node)
          index.set(declaration, calls)
        }
      }
      ts.forEachChild(node, visit)
    }
    for (const file of files) visit(file)
    return index
  }

  /**
   * Return every indexed call resolving to one local helper declaration.
   * Fast path: when every same-file reference to the non-exported helper is
   * provably a direct callee, module scoping confines all of its calls to that
   * file, so only that file is indexed. Any other reference form may alias
   * the function value outward, so the original full package-source index
   * decides instead.
   */
  private callSitesFor(owner: ts.FunctionDeclaration): ts.CallExpression[] {
    if (!this.globalCallSites && !this.provenLocalCallee(owner)) {
      this.globalCallSites = this.buildCallSiteIndex(this.packageSourceFiles)
    }
    if (this.globalCallSites) return this.globalCallSites.get(owner) ?? []
    const file = owner.getSourceFile()
    let index = this.fileCallSites.get(file)
    if (!index) {
      index = this.buildCallSiteIndex([file])
      this.fileCallSites.set(file, index)
    }
    return index.get(owner) ?? []
  }

  /**
   * Prove every same-file reference to one helper is a direct callee. The
   * proof owns its premises: an exported helper or a helper in a global
   * script file (no import/export means program-wide scope, callable from
   * another file with no same-file reference at all) fails immediately.
   * Alias escapes (re-export statements, default exports, value reads)
   * resolve back to the owner symbol at a non-callee position and fail the
   * proof, as does anything the scan cannot positively classify.
   */
  private provenLocalCallee(owner: ts.FunctionDeclaration): boolean {
    const cached = this.localCalleeProofs.get(owner)
    if (cached !== undefined) return cached
    if (hasExportModifier(owner) || !ts.isExternalModule(owner.getSourceFile())) {
      this.localCalleeProofs.set(owner, false)
      return false
    }
    const name = owner.name
    const ownerSymbol = name && this.project.checker.getSymbolAtLocation(name)
    let proven = !!ownerSymbol
    const refersToOwner = (identifier: ts.Identifier): boolean => {
      // Shorthand properties resolve to the property symbol; ask for the value side.
      const local = ts.isShorthandPropertyAssignment(identifier.parent)
        ? this.project.checker.getShorthandAssignmentValueSymbol(identifier.parent)
        : this.project.checker.getSymbolAtLocation(identifier)
      if (!local) return false
      const symbol = local.flags & ts.SymbolFlags.Alias
        ? this.project.checker.getAliasedSymbol(local)
        : local
      return symbol === ownerSymbol
    }
    const visit = (node: ts.Node): void => {
      if (!proven) return
      if (ts.isIdentifier(node) && node !== name && node.text === name?.text
        && !isDirectCallee(node) && refersToOwner(node)) {
        proven = false
        return
      }
      ts.forEachChild(node, visit)
    }
    visit(owner.getSourceFile())
    this.localCalleeProofs.set(owner, proven)
    return proven
  }

  /** Walk one package source file and classify event API calls by receiver type. */
  private visitSource(source: PackageSource): void {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        if (this.isAgentEventEmitter(node.expression)) {
          const event = node.arguments[2]
          if (event) {
            for (const name of this.finiteStringValues(event) ?? []) {
              this.addDispatcher(name, source.pkg, 'emitAgentEvent')
            }
          }
        } else if (ts.isPropertyAccessExpression(node.expression) && EVENT_API_METHODS.has(node.expression.name.text)) {
          const receiverKind = this.receiverKind(node.expression.expression)
          const method = node.expression.name.text
          if (receiverKind === 'events-service' && method === 'dispatch') {
            const argumentList = node.arguments[1]
            if (argumentList) {
              for (const event of this.eventNamesFromArgumentList(argumentList, new Set())) {
                this.addDispatcher(event, source.pkg, 'events.dispatch')
              }
            }
          } else if (receiverKind === 'context' || receiverKind === 'agent-dispatch') {
            const eventNames = this.eventNamesFromCall(node, receiverKind)
            if (method === 'on' || method === 'once') {
              for (const event of eventNames) this.ensure(event).listeners.add(source.pkg)
            } else if (method === 'emit' || method === 'parallel' || method === 'serial' || method === 'waterfall') {
              for (const event of eventNames) this.addDispatcher(event, source.pkg, method)
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source.sourceFile)
  }

  /** Match the exported contained-notification helper by declaration identity. */
  private isAgentEventEmitter(expression: ts.Expression): boolean {
    if (!ts.isIdentifier(expression)) return false
    const local = this.project.checker.getSymbolAtLocation(expression)
    if (!local) return false
    const symbol = local.flags & ts.SymbolFlags.Alias
      ? this.project.checker.getAliasedSymbol(local)
      : local
    const declarations = symbol.declarations ?? []
    return declarations.some((declaration) => {
      return ts.isFunctionDeclaration(declaration)
        && declaration.name?.text === 'emitAgentEvent'
        && this.project.relativePath(declaration.getSourceFile()) === AGENT_DISPATCH_SOURCE
    })
  }

  /** Classify a receiver using assignability to the repository's actual event API types. */
  private receiverKind(receiver: ts.Expression): EventReceiverKind | undefined {
    const check = (expr: ts.Expression): EventReceiverKind | undefined => {
      const type = this.project.checker.getTypeAtLocation(expr)
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return undefined
      if (this.project.checker.isTypeAssignableTo(type, this.eventsServiceType)) return 'events-service'
      if (this.project.checker.isTypeAssignableTo(type, this.contextType)) return 'context'
      if (this.project.checker.isTypeAssignableTo(type, this.agentDispatchType)) return 'agent-dispatch'
      return undefined
    }
    const direct = check(receiver)
    if (direct !== undefined) return direct
    // Narrow structural emit casts (`(ctx as { emit(...): void }).emit('event', ...)`) still dispatch on Context.
    const unwrapped = unwrapExpression(receiver)
    return unwrapped === receiver ? undefined : check(unwrapped)
  }

  /** Resolve the event-name argument for Context and fused agent dispatch calls. */
  private eventNamesFromCall(call: ts.CallExpression, receiverKind: Exclude<EventReceiverKind, 'events-service'>): Set<string> {
    const candidates = receiverKind === 'context' ? call.arguments.slice(0, 2) : call.arguments.slice(0, 1)
    for (const candidate of candidates) {
      const values = this.finiteStringValues(candidate)
      if (values) return values
    }
    return new Set()
  }

  /** Recover the event slot from the argument array handed to EventsService.dispatch(). */
  private eventNamesFromArgumentList(expression: ts.Expression, seen: Set<ts.Node>): Set<string> {
    const current = unwrapExpression(expression)
    if (seen.has(current)) return new Set()
    seen.add(current)

    if (ts.isArrayLiteralExpression(current)) {
      for (const element of current.elements.slice(0, 2)) {
        if (ts.isOmittedExpression(element) || ts.isSpreadElement(element)) continue
        const values = this.finiteStringValues(element)
        if (values) return values
      }
      return new Set()
    }
    if (ts.isConditionalExpression(current)) {
      return unionSets(
        this.eventNamesFromArgumentList(current.whenTrue, new Set(seen)),
        this.eventNamesFromArgumentList(current.whenFalse, new Set(seen)),
      )
    }
    if (!ts.isIdentifier(current)) return new Set()

    const symbol = this.project.checker.getSymbolAtLocation(current)
    if (!symbol) return new Set()
    const events = new Set<string>()
    for (const declaration of symbol.declarations ?? []) {
      if (ts.isVariableDeclaration(declaration) && declaration.initializer && isConstDeclaration(declaration)) {
        addAll(events, this.eventNamesFromArgumentList(declaration.initializer, new Set(seen)))
      } else if (ts.isParameter(declaration)) {
        addAll(events, this.eventNamesFromParameter(declaration, seen))
      }
    }
    return events
  }

  /** Follow a non-exported local helper parameter back to every resolved call site. */
  private eventNamesFromParameter(parameter: ts.ParameterDeclaration, seen: Set<ts.Node>): Set<string> {
    const owner = parameter.parent
    if (!ts.isFunctionDeclaration(owner) || hasExportModifier(owner)) return new Set()
    const index = owner.parameters.indexOf(parameter)
    if (index < 0) return new Set()
    const events = new Set<string>()
    for (const call of this.callSitesFor(owner)) {
      const argument = call.arguments[index]
      if (argument) addAll(events, this.eventNamesFromArgumentList(argument, new Set(seen)))
    }
    return events
  }

  /** Return a finite string-literal value set, rejecting widened and generic strings. */
  private finiteStringValues(expression: ts.Expression): Set<string> | undefined {
    const current = unwrapExpression(expression)
    if (ts.isStringLiteralLike(current)) return new Set([current.text])
    if (this.isForwardedAgentEventParameter(current)) return undefined
    return finiteStringTypeValues(this.project.checker.getTypeAtLocation(current))
  }

  /** Reject the contextual parameter inside the AgentEventDispatch forwarding object. */
  private isForwardedAgentEventParameter(expression: ts.Expression): boolean {
    if (!ts.isIdentifier(expression)) return false
    const declarations = this.project.checker.getSymbolAtLocation(expression)?.declarations ?? []
    return declarations.some((declaration) => {
      if (!ts.isParameter(declaration)) return false
      const method = declaration.parent
      if (!ts.isMethodDeclaration(method) || !ts.isObjectLiteralExpression(method.parent)) return false
      const contextualType = this.project.checker.getContextualType(method.parent)
      return contextualType !== undefined
        && this.project.checker.isTypeAssignableTo(contextualType, this.agentDispatchType)
    })
  }

  /** Get or create one relation row. */
  private ensure(event: string): EventRelation {
    const existing = this.relations.get(event)
    if (existing) return existing
    const relation = { dispatchers: new Map<string, Set<string>>(), listeners: new Set<string>() }
    this.relations.set(event, relation)
    return relation
  }

  /** Add one dispatcher method without duplicating package/method labels. */
  private addDispatcher(event: string, pkg: string, method: string): void {
    const relation = this.ensure(event)
    const methods = relation.dispatchers.get(pkg) ?? new Set<string>()
    methods.add(method)
    relation.dispatchers.set(pkg, methods)
  }
}

/** Return whether an identifier is the callee of a call, seen through value-preserving wrappers. */
function isDirectCallee(identifier: ts.Identifier): boolean {
  let current: ts.Node = identifier
  while (
    ts.isParenthesizedExpression(current.parent)
    || ts.isAsExpression(current.parent)
    || ts.isTypeAssertionExpression(current.parent)
    || ts.isNonNullExpression(current.parent)
    || ts.isSatisfiesExpression(current.parent)
  ) {
    current = current.parent
  }
  return ts.isCallExpression(current.parent) && current.parent.expression === current
}

/** Peel syntax-only wrappers that do not change an expression's runtime value. */
function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression
  while (
    ts.isParenthesizedExpression(current)
    || ts.isAsExpression(current)
    || ts.isTypeAssertionExpression(current)
    || ts.isNonNullExpression(current)
    || ts.isSatisfiesExpression(current)
  ) {
    current = current.expression
  }
  return current
}

/** Return every value only when a type is a closed string-literal union. */
function finiteStringTypeValues(type: ts.Type): Set<string> | undefined {
  if (type.flags & ts.TypeFlags.StringLiteral) {
    return new Set([(type as ts.StringLiteralType).value])
  }
  if (type.flags & ts.TypeFlags.Never) return new Set()
  if (!type.isUnion()) return undefined
  const values = new Set<string>()
  for (const member of type.types) {
    const memberValues = finiteStringTypeValues(member)
    if (!memberValues) return undefined
    addAll(values, memberValues)
  }
  return values
}

/** Return whether a variable declaration belongs to a const declaration list. */
function isConstDeclaration(declaration: ts.VariableDeclaration): boolean {
  return (declaration.parent.flags & ts.NodeFlags.Const) !== 0
}

/** Return whether a declaration is visible to callers outside its source module. */
function hasExportModifier(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((modifier) => {
    return modifier.kind === ts.SyntaxKind.ExportKeyword || modifier.kind === ts.SyntaxKind.DefaultKeyword
  }) ?? false)
}

/** Add every member of source to target. */
function addAll<T>(target: Set<T>, source: ReadonlySet<T>): void {
  for (const value of source) target.add(value)
}

/** Return the union of two sets without mutating either input. */
function unionSets<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): Set<T> {
  const out = new Set(left)
  addAll(out, right)
  return out
}

const EVENT_PACKAGE_SOURCE = /^packages\/[^/]+\/([^/]+)\/src\/.+\.ts$/

/**
 * Select the package source files of one project in deterministic order.
 * @param project - the loaded repository TypeScript project.
 * @returns `packages/<group>/<pkg>/src` files tagged with their package name.
 */
export function collectPackageSources(project: TypeScriptProject): PackageSource[] {
  return project.sourceFiles().flatMap((sourceFile): PackageSource[] => {
    const rel = project.relativePath(sourceFile)
    const match = EVENT_PACKAGE_SOURCE.exec(rel)
    return match?.[1] ? [{ rel, pkg: match[1], sourceFile }] : []
  }).sort((left, right) => left.rel.localeCompare(right.rel))
}

/**
 * Load the Host package sources and the Cordis declarations used to classify receivers.
 * @param projectRoot - repository root containing the Host face config.
 * @returns The project used to collect event relations.
 */
export function createEventRelationProject(projectRoot: string): TypeScriptProject {
  return new TypeScriptProject(projectRoot, 'host', (_file, rel) =>
    EVENT_PACKAGE_SOURCE.test(rel) || rel === CONTEXT_SOURCE || rel === EVENTS_SERVICE_SOURCE)
}

function collectEventRelations(): Map<string, EventRelation> {
  const project = createEventRelationProject(root)
  return new EventRelationCollector(project, collectPackageSources(project)).collect()
}

function relationPackages(map: Map<string, Set<string>>, pkgsByShort: Map<string, Pkg>): string {
  if (map.size === 0) return '-'
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pkg, methods]) => `${pkgLink(pkgsByShort.get(pkg), pkg)} (${[...methods].sort().map(m => `\`${m}\``).join(', ')})`)
    .join(', ')
}

function listenerPackages(listeners: Set<string>, pkgsByShort: Map<string, Pkg>): string {
  if (listeners.size === 0) return '-'
  return [...listeners].sort().map(pkg => pkgLink(pkgsByShort.get(pkg), pkg)).join(', ')
}

function renderEventRelations(pkgs: Pkg[], events: readonly EventEntry[]): string {
  const relations = collectEventRelations()
  const pkgsByShort = new Map(pkgs.map(pkg => [pkg.short, pkg]))
  const maintenance = 'generated: Cordis event declarations and producer/listener edges are resolved from the repository TypeScript Program'
  const lines = generatedHeader('Event Producer And Consumer Matrix')
  lines.push(
    'This matrix shows which packages dispatch each harness-owned event and which packages listen to it. Events are many-to-many, so the dense relation data is presented as a table rather than one large graph. Receiver and event-name types also cover contained dispatch sites that deliberately bypass `ctx.emit`, such as subagent lifecycle containment.',
    '',
    'The [Duty package](../packages/experimental/duty/README.md) queues messages with the `duty-trigger` source through the Agent inbox. Session records each accepted message as `user/message`. Model assembly reads it through Session projection, and the SDKs preserve its data in raw `session.event` notifications. See [Duty admission](subsystems/duty.md#trigger-message) for metadata and historical records. The `duty-triage` source records each classification batch in its restricted daily Session.',
    '',
    'The [agent bus](../packages/experimental/agent-bus/README.md) delivers an envelope as a `user/message` whose source kind is `bus_envelope`. A running resident thread receives it with `steer`; an idle thread receives it with `followup` after `openThread` resumes the session. See [Agent bus](subsystems/agent-bus.md#envelope-message) for the frame and source fields.',
    '',
    'The [space-chat package](../packages/experimental/space-chat/README.md) delivers a channel message as a `user/message` whose source kind is `chat`. A running resident thread receives it with `steer`; an idle thread receives it with `followup` after `openThread` resumes the session. See [Space platform](subsystems/space-platform.md#chat-message) for the frame and source fields.',
    '',
  )
  const rows = ['| Event | Mode | Declared in | Dispatchers | Listeners |', '| --- | --- | --- | --- | --- |']
  for (const event of [...events].sort((a, b) => a.name.localeCompare(b.name))) {
    const relation = relations.get(event.name) ?? { dispatchers: new Map<string, Set<string>>(), listeners: new Set<string>() }
    rows.push(`| \`${event.name}\` | \`${event.mode}\` | ${sourceLink(event.source)} | ${relationPackages(relation.dispatchers, pkgsByShort)} | ${listenerPackages(relation.listeners, pkgsByShort)} |`)
  }
  lines.push(renderGeneratedRegion('event-producer-consumer:events', rows.join('\n')))
  // Every declared event needs a dispatcher: zero means dead vocabulary or an
  // unrecognized semantic dispatch form. Listener-free extension points remain
  // valid. Client-declared events are exempt: the relation scan seeds the HOST
  // aggregate program only (host+client cannot share one program — the cordis
  // Context merges collide), so client dispatch sites are structurally
  // invisible here; their rows stay in the table for the declarations' sake.
  const undispatched = [...events]
    .filter(event => !event.source.startsWith('packages/client/'))
    .filter(event => (relations.get(event.name)?.dispatchers.size ?? 0) === 0)
    .map(event => event.name)
    .sort()
  if (undispatched.length > 0) {
    throw new Error(
      `event-producer-consumer matrix: no dispatcher found for declared event${undispatched.length > 1 ? 's' : ''} `
      + `${undispatched.map(name => `"${name}"`).join(', ')} — dead vocabulary, or a dispatch form the semantic scan misses `
      + '(teach scripts/gen-doc-graphs.ts that form)',
    )
  }
  const declared = new Set(events.map(event => event.name))
  const extra = [...relations.keys()].filter(event => !declared.has(event)).sort()
  if (extra.length > 0) {
    const extraRows = ['| Event string | Dispatchers | Listeners |', '| --- | --- | --- |']
    for (const event of extra) {
      const relation = relations.get(event)
      if (!relation) continue
      extraRows.push(`| \`${event}\` | ${relationPackages(relation.dispatchers, pkgsByShort)} | ${listenerPackages(relation.listeners, pkgsByShort)} |`)
    }
    lines.push(
      '',
      '## Non-harness or undeclared event strings seen in package source',
      '',
      renderGeneratedRegion('event-producer-consumer:undeclared', extraRows.join('\n')),
    )
  }
  lines.push('', ...maintenanceFooter(maintenance))
  return lines.join('\n')
}

function renderLifecycle(): string {
  const maintenance = 'curated Mermaid sequence; exact event signatures live in the generated Cordis catalog'
  return [
    ...generatedHeader('Agent Turn And Step Lifecycle'),
    'This sequence is the visual companion to [architecture.md](architecture.md#turn-flow). It keeps durable replay facts on `session/event` and live control/status on `agent/*`.',
    '',
    '```mermaid',
    'sequenceDiagram',
    '  participant User',
    '  participant Agent',
    '  participant Driver',
    '  participant Hooks as hook listeners',
    '  participant Prompt as ctx.systemPrompt',
    '  participant LLM as ctx.llm',
    '  participant Tools as ctx.tools',
    '  participant Session',
    '  participant SDK as UI or SDK listener',
    '  User->>Agent: followup(content)',
    `  Agent-->>SDK: ${mermaidCode('agent/inbox/spliced')}`,
    `  Agent-->>SDK: ${mermaidCode('agent/inbox/inserted')} { message }`,
    '  Agent->>Driver: queued work wakes driver',
    `  Driver-->>SDK: ${mermaidCode('agent/status')} running`,
    `  Driver->>Session: ${mermaidCode('turn/start')}`,
    '  Note over Agent,Driver: claim pending next-step input plus one queued prompt',
    `  Driver-->>SDK: ${mermaidCode('agent/inbox/spliced')} pure deletion`,
    `  Driver-->>SDK: ${mermaidCode('agent/inbox/claimed')} { message, turn } per message`,
    `  Driver->>Prompt: ${mermaidCode('system-prompt/assemble')} waterfall`,
    `  Driver->>Hooks: ${mermaidCode('agent/pre-step')} waterfall`,
    '  Hooks-->>Driver: authoritative reject or enter(messages)',
    '  alt proposed step rejected, first batch empty, or pre-step failed',
    '    Driver-->>Driver: claimed batch stays removed, the open turn spends no step',
    '  else enter proposed step',
    `  Driver->>Session: ${mermaidCode('step/start')}`,
    `  Driver->>Hooks: ${mermaidCode('agent/request')} waterfall`,
    '  Driver->>LLM: prepareCall(config, signal)',
    '  Note over Driver,LLM: cancellation during either async phase commits neither system nor users',
    '  Note over Driver,Session: synchronous admission using the prepared call capability',
    `  Driver->>Session: ${mermaidCode('system/message')} ordered per-node reconciliation`,
    `  Driver->>Session: ${mermaidCode('user/message')} per entered message`,
    `  Driver->>Session: ${mermaidCode('request/header')} and ${mermaidCode('request/context')} as needed`,
    '  Driver->>Driver: derive and freeze request from the log',
    `  Driver->>LLM: bound prepared call through ${mermaidCode('llm/stream')} waterfall`,
    '  LLM-->>Driver: StreamChunk*',
    `  Driver-->>SDK: ${mermaidCode('agent/assistant-stream')} chunk*`,
    '  alt final adapter or terminal in-band request failure',
    `    Driver->>Session: ${mermaidCode('assistant/attempt')}`,
    `    Driver-->>SDK: ${mermaidCode('agent/assistant-stream')} committed end`,
    `    Driver->>Hooks: ${mermaidCode('agent/request-error')} waterfall`,
    '    Hooks-->>Driver: return retry action or preserve the original error',
    '    Note over Driver,LLM: retry in the open step: prepare and reconcile the same rendered assembly without repeating pre-step or users',
    '  else model request succeeded',
    `  Driver->>Session: ${mermaidCode('assistant/message')}`,
    `  Driver-->>SDK: ${mermaidCode('agent/assistant-stream')} committed end`,
    '  Driver->>Tools: classify pending call by executionMode',
    '  loop barriers and bounded rolling pool, reclassify before start',
    '    opt call starts',
    `      Driver->>Session: ${mermaidCode('tool/call')}`,
    '      Driver->>Tools: ordered pre, concurrent execute',
    '      Tools-->>Session: tool-owned events when applicable',
    '    end',
    '    opt next model-order result ready',
    '      Driver->>Tools: ordered post',
    `      Driver->>Session: ${mermaidCode('tool/result')}`,
    '    end',
    '  end',
    `  Driver->>Session: ${mermaidCode('step/end')}`,
    '  opt natural stop and next-step inbox empty',
    `    Driver->>Hooks: ${mermaidCode('agent/turn-stopping')} serial terminal checkpoint`,
    '  end',
    '  opt next-step input is pending',
    '    Driver-->>Driver: claim pending next-step input',
    `    Driver-->>SDK: ${mermaidCode('agent/inbox/claimed')} { message, turn } per message`,
    `    Driver->>Hooks: ${mermaidCode('agent/pre-step')} waterfall`,
    '    Hooks-->>Driver: authoritative reject or enter(messages)',
    '  end',
    '  end',
    '  end',
    `  Driver->>Session: ${mermaidCode('turn/end')}`,
    `  Driver-->>SDK: ${mermaidCode('agent/status')} idle`,
    '```',
    '',
    'The `assistant/message` event records every successful provider call, including content-less and `max-tokens` finishes, and embeds the exact compact timed stream. Empty content stays out of derived history. A failed, retried, cancelled, or stream-error attempt that reaches settlement without a surface message records its stream as `assistant/attempt`. Live `agent/assistant-stream` chunk frames are transient; replay reads either durable settlement, and a hard process loss before settlement leaves no durable attempt stream.',
    '',
    '`orsus-compaction-basic` uses `agent/pre-step` for pressure before request derivation and `agent/request-error` only for canonical context overflow. Once either trigger qualifies, optional tool-result pruning runs before summary selection. Recovery runs within the open step and retries only when pruning or summarization advances the surface replacement generation; otherwise the original request error remains authoritative. Each retry prepares its call and reconciles the retained rendered assembly before request derivation, without repeating assembly, pre-step, or user admission.',
    '',
    'The returned `agent/pre-step` decision is authoritative; listeners wrapping `next()` preserve downstream messages and `startsRequestSeries` unless replacement is intentional. Steering and injected context pass through the same waterfall after a later claim operation takes their next-step batch.',
    '',
    'SDK users that need replayable transcript data should consume `session/event`; `agent/*` is the live coordination API for queue/status, prompt interception, request construction, steering, continuation, and errors.',
    '',
    ...maintenanceFooter(maintenance),
  ].join('\n')
}

function renderToolPipeline(): string {
  const maintenance = 'curated Mermaid flow; exact tool schemas and event signatures live in generated catalogs'
  return [
    ...generatedHeader('Tool Execution Pipeline'),
    'This graph shows where policy, hooks, sandboxing, filesystem guards, result rewriting, final-outcome observation, and UI rendering run without changing the loop. The `tools/pre-execute` waterfall runs first, monotonic guards run next, and the `tools/execute` and `tools/post-execute` waterfalls follow; the three waterfalls may transform a call. Definition-owned `projectContent` installs prepared content before post-execute; `finalizeContent` and `tools/result` run afterward.',
    '',
    '```mermaid',
    'flowchart TD',
    '  model["Assistant message contains tool-call block"]',
    `  toolCall["Session event: ${mermaidCode('tool/call')}<br/>logged before execution"]`,
    '  presentCall["UI pending card<br/>presentCall(args)"]',
    `  pre["${mermaidCode('tools/pre-execute')} waterfall<br/>hooks, permission, sandbox"]`,
    '  guards["Registered monotonic guards<br/>deny or abstain; identity protected"]',
    '  denied["denied or approval refused<br/>tool body skipped"]',
    `  approval["${mermaidCode('ctx.approval')} one-shot prompt<br/>absent or unanswerable: deny"]`,
    `  around["${mermaidCode('tools/execute')} waterfall<br/>timeout, retry, metrics (around dispatch)"]`,
    '  toolBody["Registered tool execute() body"]',
    `  fsGate["${mermaidCode('fs/write-intent')} or ${mermaidCode('fs/edit-intent')}<br/>tool-fs mutations only"]`,
    `  owned["Tool-owned session events<br/>${mermaidCode('todo/write')}, ${mermaidCode('fs/observed')}, ${mermaidCode('hook/invoked')}, ${mermaidCode('hook/result')}, ${mermaidCode('tool/ptc-dispatch')}"]`,
    '  project["ToolDefinition.projectContent<br/>execution-prepared text and images"]',
    `  post["${mermaidCode('tools/post-execute')} waterfall<br/>accept, block, replace, add context"]`,
    '  normalized["Registry outer normalization<br/>pipeline/result snapshot throws become isError"]',
    '  finalize["ToolDefinition.finalizeContent<br/>last content-only invariant"]',
    `  final["${mermaidCode('tools/result')} synchronous notification<br/>frozen authoritative outcome"]`,
    '  context["Active-batch additionalContexts FIFO<br/>injected user/message after recorded tool results"]',
    `  toolResult["Session event: ${mermaidCode('tool/result')}<br/>single model-facing outcome"]`,
    '  allResults["Tool batch settled<br/>recorded tool/result events complete"]',
    '  presentResult["UI completed card<br/>presentResult(args, result)"]',
    '  model --> toolCall',
    '  toolCall --> presentCall',
    '  toolCall --> pre',
    '  pre -->|allow| guards',
    '  guards -->|allow| around',
    '  guards -->|deny| denied',
    '  guards -.->|throw| normalized',
    '  around --> toolBody',
    '  pre -->|deny| denied',
    '  pre -->|ask| approval',
    '  approval -->|allowed-once| guards',
    '  approval -->|rejected, cancelled, unavailable| denied',
    '  approval -.->|throw| normalized',
    '  denied --> project',
    '  pre -.->|throw| normalized',
    '  toolBody --> fsGate',
    '  fsGate --> toolBody',
    '  toolBody --> owned',
    '  toolBody --> around',
    '  around --> project',
    '  project --> post',
    '  project -.->|throw| normalized',
    '  around -.->|wrapper throws| normalized',
    '  post -.->|throw| normalized',
    '  post --> finalize',
    '  normalized --> finalize',
    '  finalize --> final',
    '  final --> toolResult',
    '  toolResult --> presentResult',
    '  toolResult --> allResults',
    '  allResults --> context',
    '```',
    '',
    'Filesystem read-before-edit checks stay below `tool-fs` on `fs/*` events. Generic pre/post waterfalls host hooks and approval policy; `ctx.approval` resolves asks before monotonic guards, and owner policy that must not be reordered remains a registered guard. Around-dispatch concerns such as timeouts wrap `tools/execute`. The registry losslessly snapshots the candidate result and normalizes a snapshot failure before the visible definition\'s snapshotted `finalizeContent` callback enforces its synchronous content-only invariant. `tools/result` then observes the immutable, lossless-JSON outcome. This lets hooks span tool families without coupling the tools to one policy service. PTC mode sends both the reserved `run_code` transport and its serialized sub-calls through the pipeline; sub-calls carry the parent token, log `tool/ptc-dispatch`, return denials as binding rejections, and omit `additionalContexts` to preserve call/result adjacency.',
    '',
    ...maintenanceFooter(maintenance),
  ].join('\n')
}

function renderDocs(): GraphDoc[] {
  const pkgs = collectPackageGraph(root, GROUP_ORDER, 'gen-doc-graphs')
  const { model } = projectCordisCatalog(root, CORDIS_CATALOG_POLICY)
  const docs: GraphDoc[] = [
    { rel: 'docs/capability-seams.md', content: renderCapabilitySeams(pkgs, model.services) },
    ...APP_EXAMPLES.map(example => ({ rel: example.rel, content: renderAppComposition(example) })),
    { rel: 'docs/event-producer-consumer.md', content: renderEventRelations(pkgs, model.events) },
    { rel: 'docs/agent-lifecycle.md', content: renderLifecycle() },
    { rel: 'docs/tool-execution-pipeline.md', content: renderToolPipeline() },
  ]
  docs.unshift({ rel: 'docs/graph-atlas.md', content: renderIndex(docs) })
  const events = docs.find(doc => doc.rel === 'docs/event-producer-consumer.md')
  if (events !== undefined) docs.push(spliceChineseRegions(events))
  return docs
}

/**
 * Splice a generated page's regions into its authored Chinese counterpart,
 * localizing paired-document links; the surrounding Chinese prose stays authored.
 */
function spliceChineseRegions(doc: GraphDoc): GraphDoc {
  const rel = doc.rel.replace(/\.md$/, '.zh.md')
  const context = {
    repoRoot: root,
    sourcePath: rel,
    isTranslationPairSource: translationPairSourcePredicate(parseTranslationPairingManifest(
      readFileSync(resolve(root, 'scripts/translation-pairing.manifest.json'), 'utf8'),
    )),
  }
  let content = readFileSync(resolve(root, rel), 'utf8')
  for (const region of generatedRegions(doc.content)) {
    content = spliceGeneratedRegion(content, rewriteTranslationLinkLocales(region.text, context).content)
  }
  return { rel, content }
}

function renderIndex(docs: GraphDoc[]): string {
  const labels: Record<string, string> = {
    'docs/capability-seams.md': 'capability seams and core services',
    'apps/cli/composition.md': 'orsus shared base composition',
    'docs/event-producer-consumer.md': 'event producer/consumer matrix',
    'docs/agent-lifecycle.md': 'agent turn and step lifecycle',
    'docs/tool-execution-pipeline.md': 'tool execution pipeline',
  }
  const modes: Record<string, string> = {
    'docs/capability-seams.md': 'hybrid generated',
    'apps/cli/composition.md': 'hybrid generated',
    'docs/event-producer-consumer.md': 'hybrid generated',
    'docs/agent-lifecycle.md': 'curated',
    'docs/tool-execution-pipeline.md': 'curated',
  }
  const rows = [
    '| [module dependency graph](module-graph.md) | `generated` |',
    '| [tool schema catalog and package map](tool-catalog.md) | `generated` |',
    ...docs.map((doc) => {
      const link = graphIndexLink(doc.rel)
      return `| [${labels[doc.rel] ?? link}](${link}) | \`${modes[doc.rel] ?? 'generated'}\` |`
    }),
  ]
  const maintenance = 'mixed: each linked page declares generated, hybrid, or curated mode'
  return [
    ...generatedHeader('Documentation Graph Index'),
    'These diagrams show relationships that the generated catalogs do not. Use them to find package relationships, capability seams, event flow, model-facing tools, app composition, and runtime lifecycle paths. Exact signatures and type definitions still live in the [subsystem pages](subsystems/core.md) (types + the generated Cordis API regions) and [tool-catalog.md](tool-catalog.md).',
    '',
    'The process decision behind this index is recorded in [the documentation graph Agent Note](../.agents/notes/archived/process/2026-07-03-documentation-graph-atlas.md).',
    '',
    '| Graph | Mode |',
    '| --- | --- |',
    ...rows,
    '',
    'Regenerate with `pnpm run gen-doc-graphs`; verify freshness with `pnpm run verify-doc-graphs`.',
    '',
    ...maintenanceFooter(maintenance),
  ].join('\n')
}

function memoize<A extends readonly unknown[], R>(
  compute: (...args: A) => R,
  key: (...args: A) => string,
  copy: (value: R) => R,
): (...args: A) => R {
  const results = new Map<string, R>()
  return (...args) => {
    const id = key(...args)
    const recorded = results.get(id)
    if (recorded !== undefined) return copy(recorded)
    const value = compute(...args)
    results.set(id, value)
    return copy(value)
  }
}

/**
 * Run read-only analysis with memoized TypeScript filesystem probes.
 *
 * While `run` executes, `fileExists`, `directoryExists`, `realpath`, `readDirectory`,
 * and `getDirectories` on `system` return the first result recorded for each distinct
 * argument list, so every compiler host and config parse built on it, including the
 * Typert programs and the event-relation Program, shares one view of the filesystem.
 * The workspace must not change while `run` executes. A probe that throws records
 * nothing, and array results are copied for each caller. The original methods are
 * restored when `run` returns or throws. The memo patches `system` itself, so `run`
 * must be synchronous and must not call this function again.
 * @param run - read-only analysis that runs under the memo.
 * @param system - TypeScript system whose probes are memoized.
 * @returns the value returned by `run`.
 */
export function withMemoizedFileSystemProbes<T>(run: () => T, system: ts.System = ts.sys): T {
  const probes = ['fileExists', 'directoryExists', 'realpath', 'readDirectory', 'getDirectories'] as const
  const descriptors = probes.map(name => [name, Object.getOwnPropertyDescriptor(system, name)] as const)
  const original: ts.System = { ...system }
  const same = <V>(value: V): V => value
  const copied = (value: string[]): string[] => [...value]
  system.fileExists = memoize((path: string) => original.fileExists(path), path => path, same)
  system.directoryExists = memoize((path: string) => original.directoryExists(path), path => path, same)
  if (original.realpath !== undefined) system.realpath = memoize(original.realpath.bind(original), path => path, same)
  system.readDirectory = memoize(
    (path: string, extensions?: readonly string[], exclude?: readonly string[], include?: readonly string[], depth?: number) =>
      original.readDirectory(path, extensions, exclude, include, depth),
    (path, extensions, exclude, include, depth) => JSON.stringify([path, extensions, exclude, include, depth]),
    copied,
  )
  system.getDirectories = memoize((path: string) => original.getDirectories(path), path => path, copied)
  try {
    return run()
  } finally {
    for (const [name, descriptor] of descriptors) {
      if (descriptor === undefined) Reflect.deleteProperty(system, name)
      else Object.defineProperty(system, name, descriptor)
    }
  }
}

function main(): void {
  // renderDocs reads the workspace only; generated pages are written after the memo is removed.
  const docs = withMemoizedFileSystemProbes(renderDocs)
  if (process.argv.includes('--check')) {
    const stale: string[] = []
    for (const doc of docs) {
      const abs = resolve(root, doc.rel)
      const committed = existsSync(abs) ? readFileSync(abs, 'utf8') : null
      if (committed !== doc.content) stale.push(doc.rel)
    }
    if (stale.length === 0) {
      console.log(`gen-doc-graphs: ${docs.length} graph doc(s) are up to date.`)
      return
    }
    console.error(`gen-doc-graphs: stale graph doc(s): ${stale.join(', ')}. Run \`pnpm run gen-doc-graphs\` and commit the result.`)
    process.exit(1)
  }

  for (const doc of docs) {
    mkdirSync(dirname(resolve(root, doc.rel)), { recursive: true })
    writeFileSync(resolve(root, doc.rel), doc.content)
  }
  console.log(`gen-doc-graphs: wrote ${docs.length} graph doc(s).`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  main()
}
