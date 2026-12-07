<!-- 由 scripts/gen-config-catalog.ts 生成——请勿手工编辑。
     运行 `pnpm run gen-config-catalog` 重新生成。 -->

# 插件配置目录

[English](config-catalog.md) | 中文

每个 `config:` 块均可由 `cordis.yml` 条目设置：针对每个可加载的 harness 包，原样列出其 `apply` 函数或服务构造函数接收的配置声明（包括 JSDoc），并附上所有引用类型——包内类型直接粘贴，其他类型则提供链接。粘贴的内容是插件声明的完整配置类型——运行时 schema 有意排除的字段是仅供运行时使用的 seam（其自身的 JSDoc 会如此说明），不能通过 `cordis.yml` 设置。这是以**部署**为轴的参考文档——插件作者所依据的连接方式请参阅各[子系统页面](subsystems/core.zh.md)中的生成 `cordis-surface` 区域，面向模型的工具 schema 请参阅[工具目录](tool-catalog.zh.md)，而 [subsystems/](subsystems/core.zh.md) 则记录了这些声明所引用的类型。

本文件的两种语言版本都由源代码（`scripts/gen-config-catalog.ts`）生成，并通过 `pnpm run verify-config-catalog`（`doc-sync` 的一部分）检查是否最新，请勿手工编辑。声明块使用 `ts config-catalog` 围栏（doc-typecheck 会跳过它，因为引用导入项的声明无法独立编译）。生成器将运行时 Schemastery schema 与所列声明进行核对。当插件通过 Cordis 的 `Volatile<Config>` 句柄接收整份配置时，目录列出底层 `Config` 的字段，仍执行相同的 schema 键检查。

每个包的条目用三个标识符标注：`inject` 列出插件注入的服务键，其 `cordis.yml` 树还必须加载这些服务的提供者；`refs` 列出声明引用、但未粘贴在此处的类型；`source` 链接到声明配置的源文件。范围限定为 harness 层级（`packages/`）；配置树还可能加载的 vendored cordis 插件（控制台日志记录器等）固定为上游源代码（参见 [vendoring policy](../vendor/README.md)），未收录于此目录。

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-acp -->
<a id="moonweaveaicantilune-acp"></a>

## `@moonweaveai/cantilune-acp`

- `inject`: `agents` · `llm` · `sessionPersistence` · `sessions`
- `refs`: `Stream` (`@agentclientprotocol/sdk`)
- `source`: [`packages/acp/acp/src/index.ts:84`](../packages/acp/acp/src/index.ts)

```ts config-catalog
/** Plugin config: the provider/model selection used for each ACP-created agent. */
export interface AcpConfig {
  /** Provider route for created agents. */
  provider?: string
  /** Model name for created agents. */
  model?: string
  /** Maximum summaries returned by one session/list page. */
  sessionListPageSize?: number
  /** Runtime-only transport override; production uses stdio. */
  stream?: Stream
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-acp -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-agent-default-model -->
<a id="moonweaveaicantilune-agent-default-model"></a>

## `@moonweaveai/cantilune-agent-default-model`

- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/core/agent-default-model/src/index.ts:24`](../packages/core/agent-default-model/src/index.ts)

```ts config-catalog
/** Default model selection supplied by plugin configuration. */
export interface Config {
  /** Registered provider route. */
  provider: Volatile<string>
  /** Provider-owned model id. */
  model: Volatile<string>
  /** Adapter-owned reasoning effort; omission follows the provider default. */
  reasoningEffort: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-agent-default-model -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-agent-instructions -->
<a id="moonweaveaicantilune-agent-instructions"></a>

## `@moonweaveai/cantilune-agent-instructions`

- `inject`: `sessionProjections` · `workingDirectory`
- `source`: [`packages/context/agent-instructions/src/config.ts:18`](../packages/context/agent-instructions/src/config.ts)

```ts config-catalog
/** User-facing workspace instruction loader configuration. */
export interface Config {
  /** Directory entries that identify the project root while walking upward from the current working directory. */
  projectRootMarkers?: string[]
  /** UTF-8 byte cap for one rendered baseline or dynamic batch; non-positive or non-finite disables loading. */
  maxBytes: number
  /** Maximum UTF-8 bytes read from one instruction file; larger files are ignored. */
  maxSourceBytes?: number
  /**
   * Ordered same-directory project candidates; every existing file loads, with
   * per-directory trimmed-content duplicates collapsed to the earliest candidate.
   */
  instructionFileCandidates?: string[]
  /**
   * Ordered same-directory local-overlay candidates loaded after the base files
   * under the same per-directory trimmed-content dedup; empty disables the overlay.
   */
  localInstructionFileCandidates?: string[]
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-agent-instructions -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-agent-loop -->
<a id="moonweaveaicantilune-agent-loop"></a>

## `@moonweaveai/cantilune-agent-loop`

- `inject`: `agents` · `sessions` · `llm` · `tools` · `systemPrompt` · `sessionProjections`
- `refs`: [`AgentOptions`](subsystems/core.zh.md) · [`SessionId`](subsystems/core.zh.md) · `Volatile` (`@moonweaveai/cosmokit`)
- `source`: [`packages/core/agent-loop/src/index.ts:302`](../packages/core/agent-loop/src/index.ts)

```ts config-catalog
/** Agent-loop plugin configuration. */
export interface Config {
  /**
   * Maximum parallel-safe calls in flight per agent step. `1` is serial;
   * omission defaults to {@link DEFAULT_MAX_PARALLEL_TOOL_CALLS}.
   */
  maxParallelToolCalls: Volatile<number>
  /**
   * Maximum model steps per turn. When a turn would take a step after this many, it ends with a `step-cap`
   * `turn/end` reason. Omission leaves turns unbounded.
   */
  maxStepsPerTurn: Volatile<number | undefined>
  /** Agents created or resumed at plugin startup. */
  agents: (AgentOptions & {
    /** Stable config label used in logs and as the fresh combined-id prefix. */
    id: string
    /** Optional stable identity; remounts resume its materialized history, while first use creates it fresh. */
    sessionId?: SessionId
    /** Optional workspace for a fresh session. */
    cwd?: string
    /** Persisted session to resume instead of creating a fresh session. */
    resumeSessionId?: SessionId
  })[]
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-agent-loop -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-agent-preset -->
<a id="moonweaveaicantilune-agent-preset"></a>

## `@moonweaveai/cantilune-agent-preset`

- `inject`: `agentPresets`
- `refs`: [`PresetDefinition`](../packages/preset/agent-preset-registry/src/index.ts)
- `source`: [`packages/preset/agent-preset/src/index.ts:9`](../packages/preset/agent-preset/src/index.ts)

```ts config-catalog
/** Definition submitted to the preset registry. */
export type Config = PresetDefinition
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-agent-preset -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-agent-preset-registry -->
<a id="moonweaveaicantilune-agent-preset-registry"></a>

## `@moonweaveai/cantilune-agent-preset-registry`

- `inject`: `loader` · `sessionProjections`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/preset/agent-preset-registry/src/preset.ts:14`](../packages/preset/agent-preset-registry/src/preset.ts)

```ts config-catalog
/** Registry selection policy. */
export interface Config {
  /** Deployment default when the caller omits a preset. */
  default: string
  /** User-selected default; edited through Settings. */
  selectedDefault: Volatile<string | undefined>
  /** Profile-owned preset forms, applied without replacing existing Agent bindings. */
  managedPresets: Volatile<readonly ManagedAgentPreset[]>
}

/** A profile-owned preset edited by the Settings form. Tools are fixed product capabilities. */
export interface ManagedAgentPreset {
  /** Stable profile-generated identity used by Sessions. */
  readonly id: string
  /** Preset name displayed in the roster and session picker. */
  readonly name: string
  /** Optional summary displayed alongside the name; empty omits it. */
  readonly description: string
  /** Literal system prompt text appended for Sessions using this preset. */
  readonly instructions: string
  /** File capabilities exposed through the profile’s filesystem permissions. */
  readonly tools: readonly ManagedAgentTool[]
  /** Omit from new selections while continuing to resolve Sessions that already use it. */
  readonly archived?: boolean
}

/** File capabilities configurable without installing plugins. */
export type ManagedAgentTool = 'read' | 'edit' | 'search'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-agent-preset-registry -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-agent-tool-presentation -->
<a id="moonweaveaicantilune-agent-tool-presentation"></a>

## `@moonweaveai/cantilune-agent-tool-presentation`

- `inject`: `tools`
- `refs`: [`ToolPresentationMode`](subsystems/tools.zh.md)
- `source`: [`packages/core/agent-tool-presentation/src/index.ts:38`](../packages/core/agent-tool-presentation/src/index.ts)

```ts config-catalog
/** Plugin config. */
export interface Config {
  /**
   * The form this agent's model sees. `native` sends every visible schema,
   * `ptc` sends only `run_code` plus a generated SDK.
   * Required rather than defaulted: the deployment default is what a preset
   * without this row already gets, so an omitted value would mean the row was
   * composed for nothing.
   */
  mode: ToolPresentationMode
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-agent-tool-presentation -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-api-gateway -->
<a id="moonweaveaicantilune-api-gateway"></a>

## `@moonweaveai/cantilune-api-gateway`

- `inject`: `typert` · `remoteAccess`
- `source`: [`packages/api/gateway/src/index.ts:157`](../packages/api/gateway/src/index.ts)

```ts config-catalog
/** Gateway transport configuration. */
export interface Config {
  /** WebSocket Ping interval from 1 through 2,147,483,647 milliseconds. @default 2000 */
  readonly websocketHeartbeatIntervalMs?: number
  /** Buffered uplink frame bytes one logical stream may hold before it fails with `gateway/uplink-overflow`. @default 262144 */
  readonly streamInboxBytes?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-api-gateway -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-api-job-controller -->
<a id="moonweaveaicantilune-api-job-controller"></a>

## `@moonweaveai/cantilune-api-job-controller`

- `inject`: `jobs` · `typert`
- `source`: [`packages/api/job-controller/src/index.ts:35`](../packages/api/job-controller/src/index.ts)

```ts config-catalog
/** Job Controller deployment policy. */
export interface Config {
  /** Coalescing window after a registry commit before the next rows or output read, in milliseconds (default 100). */
  readonly observeFlushMs?: number
  /** Soft byte budget per observation output frame (default 65536); one larger chunk ships whole. */
  readonly observeMaxFrameBytes?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-api-job-controller -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-api-session-controller -->
<a id="moonweaveaicantilune-api-session-controller"></a>

## `@moonweaveai/cantilune-api-session-controller`

- `inject`: `agentDefaultModel` · `agents` · `attachments` · `fileUploads` · `fs` · `llm` · `remoteAccess` · `sessions` · `sessionProjections` · `sessionQuery` · `typert` · `workspaceRegistry`
- `source`: [`packages/api/session-controller/src/index.ts:115`](../packages/api/session-controller/src/index.ts)

```ts config-catalog
/** Session Controller deployment policy. */
export interface Config {
  /** Override platform desktop-opener detection. */
  readonly nativeOpen?: boolean
  /** Positive integral milliseconds of list work before yielding between complete rows. */
  readonly listWorkSliceMs?: number
  /** Most side chats open at once across all Sessions. */
  readonly maxSideChats?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-api-session-controller -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-api-settings-controller -->
<a id="moonweaveaicantilune-api-settings-controller"></a>

## `@moonweaveai/cantilune-api-settings-controller`

- `source`: [`packages/api/settings-controller/src/index.ts:43`](../packages/api/settings-controller/src/index.ts)

```ts config-catalog
/** Host integrations replaceable by direct unit tests. */
export interface SettingsControllerInternals {
  /** Host text-editor integration used to open the settings document. */
  readonly openTextFile?: (path: string, signal: AbortSignal) => Promise<void>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-api-settings-controller -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-api-space-controller -->
<a id="moonweaveaicantilune-api-space-controller"></a>

## `@moonweaveai/cantilune-api-space-controller`

- `inject`: `spaceRegistry` · `cantiluneTools` · `systemPrompt` · `dataTree` · `projectGraph` · `storageDomain`
- `source`: [`packages/api/space-controller/src/index.ts:168`](../packages/api/space-controller/src/index.ts)

```ts config-catalog
/** Host limits for space sessions and mounted project observation. */
export interface Config {
  /** Deadline for a comment reply. */
  replyTimeoutMs?: number
  /** Maximum files returned by one project listing. */
  projectListLimit?: number
  /** Maximum content references or session events inspected by one discovery request. */
  referenceListLimit?: number
  /** Maximum concurrently active task attempts per authorized project. */
  projectMaxParallel?: number
  /** Maximum execution attempts for one task in a project run. */
  projectMaxAttemptsPerTask?: number
  /** Maximum tasks admitted by one project run. */
  projectMaxTasks?: number
  /** Maximum review admissions, including decision-recovery grants, per authorization and fixed source version. */
  maxReviewsPerTask?: number
  /** Maximum continuations per initial review or explicitly authorized recovery grant. */
  maxReviewDecisionContinuations?: number
  /** Initial delay before retrying a reviewer without a durable decision. */
  reviewDecisionRetryDelayMs?: number
  /** Maximum exponential delay between decision continuations. */
  reviewDecisionRetryMaxDelayMs?: number
  /** Maximum same-attempt continuations after a project producer reaches its model output limit; zero disables recovery. */
  maxProducerContinuations?: number
  /** Maximum time for one project coordination decision, in milliseconds. */
  dispatchDecisionTimeoutMs?: number
  /** Automatically admit independent reviews for durably authorized submitted tasks. */
  autoReview?: boolean
  /** Maximum concurrent automatic review admissions across tasks. */
  autoReviewMaxParallel?: number
  /** Automatically verify eligible milestones from accepted evidence and deliver after all business tasks pass. */
  autoVerifyCompletedProjects?: boolean
  /** Maximum member, task-group, or activity entries in a Teams page. */
  teamPageLimit?: number
  /** Maximum metadata entries in one on-demand page history request. */
  revisionPageLimit?: number
  /** Maximum duration of an office preview conversion. */
  previewTimeoutMs?: number
  /** Duration of an acquired host writer lease. */
  leaseDurationMs?: number
  /** Maximum mounted-file bytes returned inline. */
  maxInlineBytes?: number
  /** Maximum renderer memory used when a browser cannot stream a project download directly to disk. */
  projectDownloadMemoryBytes?: number
  /** Deadline for an external page HTTP refresh. */
  externalRefreshTimeoutMs?: number
  /** Interval between retention sweeps
 zero disables automatic sweeps. */
  trashSweepIntervalMs?: number
  /** Days a trashed page stays recoverable before a sweep purges it. */
  trashRetentionDays?: number
  /** Maximum decoded bytes of one uploaded project file. */
  maxUploadBytes?: number
  /** Directory that receives deleted project entries; an empty string selects the user's trash on macOS and Linux. */
  projectTrashDirectory?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-api-space-controller -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-api-terminal-controller -->
<a id="moonweaveaicantilune-api-terminal-controller"></a>

## `@moonweaveai/cantilune-api-terminal-controller`

- `inject`: `subprocess` · `sandboxPolicy` · `workingDirectory` · `typert`
- `source`: [`packages/api/terminal-controller/src/index.ts:28`](../packages/api/terminal-controller/src/index.ts)

```ts config-catalog
/** Deployment limits and an optional shell profile. */
export interface Config {
  /** Explicit shell profile; omission uses the execution environment's default shell. */
  readonly shell?: {
    /** Executable path or PATH name, verified by the subprocess provider. */
    path: string
    /** User-visible profile name. */
    name: string
    /** Arguments passed to the interactive shell. */
    args: string[]
  } | undefined
  /** Executable names or paths checked for the new-terminal shell selector. */
  readonly shellCandidates: string[]
  /** Maximum retained terminals and pending allocations per Session. */
  readonly maxTerminals: number
  /** Maximum terminal width in columns. */
  readonly maxCols: number
  /** Maximum terminal height in rows. */
  readonly maxRows: number
  /** Screen history rows retained for reconnecting clients. */
  readonly scrollback: number
  /** Maximum queued UTF-8 frame bytes per output follower and in the Client input buffer. */
  readonly maxBufferedBytes: number
  /** Maximum raw UTF-8 bytes per input command and across unacknowledged Client input. */
  readonly maxInputBytes: number
  /** Provider process-termination grace period in milliseconds. */
  readonly disposeGraceMs: number
  /** Continuous confirmed idle time without window holds before reclamation; zero disables reclamation. */
  readonly unattendedTimeoutMs: number
  /** Interval between unattended shell and process observations. */
  readonly activityPollIntervalMs: number
  /** Delay before retrying failed owned terminal cleanup. */
  readonly cleanupRetryMs: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-api-terminal-controller -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-api-workspace-controller -->
<a id="moonweaveaicantilune-api-workspace-controller"></a>

## `@moonweaveai/cantilune-api-workspace-controller`

- `inject`: `remoteAccess` · `typert` · `workspaceRegistry`
- `source`: [`packages/api/workspace-controller/src/index.ts:42`](../packages/api/workspace-controller/src/index.ts)

```ts config-catalog
/** First-use directory policy for the Host account. */
export interface Config {
  /** Override the system Documents directory with a fully qualified path. */
  documentsDirectory?: string
  /** Maximum duration of the operating system's Documents lookup. */
  documentsLookupTimeoutMs?: number
  /** Maximum duration of one `gitStatus` command. */
  gitStatusTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-api-workspace-controller -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-api-workspace-files -->
<a id="moonweaveaicantilune-api-workspace-files"></a>

## `@moonweaveai/cantilune-api-workspace-files`

- `inject`: `fs` · `sandboxPolicy` · `sessions` · `typert`
- `source`: [`packages/api/workspace-files/src/index.ts:70`](../packages/api/workspace-files/src/index.ts)

```ts config-catalog
/** Deployment caps on one page or one listing. */
export interface Config {
  /**
   * Inclusive byte cap on one page's text and on one byte window.
   *
   * A page above this fails; it is not shortened, because a silently cut page
   * reads as the whole page. A byte window asking for more is refused the same
   * way. The file itself has no size cap: a caller pages through it.
   */
  readonly maxBytes: number
  /** Inclusive byte cap on a complete-file read; larger files are refused, never truncated. */
  readonly maxFileBytes: number
  /** Default and largest page size in lines; a request asking for more is refused. */
  readonly maxLines: number
  /** Cap on returned directory entries; the rest is dropped and reported cut. */
  readonly maxEntries: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-api-workspace-files -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-attachment-local -->
<a id="moonweaveaicantilune-attachment-local"></a>

## `@moonweaveai/cantilune-attachment-local`

- `source`: [`packages/attachment/attachment-local/src/index.ts:61`](../packages/attachment/attachment-local/src/index.ts)

```ts config-catalog
/** Local attachment backend configuration. */
export interface Config {
  /** Explicit harness home; omitted follows `DSH_HOME`, then `~/.dsh`. */
  dshHome?: string
  /** Maximum encoded bytes accepted for one submitted image. Default: 20 MiB. */
  maxImageBytes?: number
  /** Maximum image count accepted in one submitted message. Default: 20. */
  maxImagesPerMessage?: number
  /** Maximum aggregate encoded image bytes accepted in one submitted message. Default: 200 MiB. */
  maxMessageImageBytes?: number
  /** Maximum intrinsic width multiplied by height accepted for one submitted image. Default: 64,000,000. */
  maxImagePixels?: number
  /** Maximum intrinsic width and maximum intrinsic height accepted for one submitted image. Default: 8192px. */
  maxImageDimension?: number
  /** Total-pixel budget of the stored provider-independent normalized image. */
  normalizedImageMaxPixels?: number
  /** Long-edge pixel cap of the stored provider-independent normalized image, applied after the total-pixel budget. */
  normalizedImageMaxDimension?: number
  /**
   * Encoded-byte target of the stored provider-independent normalized image;
   * the smallest quality-ladder output is kept when no quality fits.
   */
  normalizedImageMaxBytes?: number
  /** Maximum simultaneous normalization or request-image transformations in this service instance. */
  imageCompressionConcurrency?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-attachment-local -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-bash-local -->
<a id="moonweaveaicantilune-bash-local"></a>

## `@moonweaveai/cantilune-bash-local`

- `inject`: `subprocess`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/shell/bash-local/src/index.ts:41`](../packages/shell/bash-local/src/index.ts)

```ts config-catalog
/** Validated plugin configuration with live command budgets. */
export interface Config {
  /** Default working directory for commands (default: process.cwd()). */
  cwd: Volatile<string | undefined>
  /** Default foreground timeout in milliseconds. */
  timeoutMs: Volatile<number>
  /** Upper bound for per-call timeout overrides. */
  maxTimeoutMs: Volatile<number>
  /** Per-stream in-memory output cap; overflow spills to a temp file. */
  maxOutputBytes: Volatile<number>
  /** Per-stream spill-file cap; larger streams retain only their in-memory tail. */
  maxSpillBytes: Volatile<number>
  /** Grace period for kill escalation and inherited pipes; at most `MAX_TIMER_DELAY_MS`. */
  graceMs: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-bash-local -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-bash-sandbox -->
<a id="moonweaveaicantilune-bash-sandbox"></a>

## `@moonweaveai/cantilune-bash-sandbox`

- `inject`: `subprocess` · `sandbox` · `sandboxPolicy`
- `refs`: [`LocalConfig`](#moonweaveaicantilune-bash-local)
- `source`: [`packages/shell/bash-sandbox/src/index.ts:36`](../packages/shell/bash-sandbox/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the local executor's knobs, verbatim. The sandbox policy —
 * the default mode and fallback `workspace-write` root — is NOT here: it lives
 * on `ctx.sandboxPolicy` (`@moonweaveai/cantilune-sandbox-policy`), which resolves
 * each calling session's mode and cwd for every enforcing capability. The runner
 * choice is likewise the `ctx.sandbox` provider's config, not this executor's.
 */
export type Config = LocalConfig
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-bash-sandbox -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-cantilune-account-platform -->
<a id="moonweaveaicantilune-cantilune-account-platform"></a>

## `@moonweaveai/cantilune-cantilune-account-platform`

- `inject`: `credentials` · `authorization`
- `source`: [`packages/credentials/cantilune-account-platform/src/index.ts:52`](../packages/credentials/cantilune-account-platform/src/index.ts)

```ts config-catalog
/** Deployment-specific platform and request deadlines. */
export interface Config {
  /** Platform origin serving auth-api and browser pages. */
  platformOrigin?: string
  /** Native desktop identity for Host API and embedded Platform requests; null identifies the client as web. */
  desktopPlatform?: 'darwin' | 'win32' | null
  /** Optional frontend deployment selector for embedded Usage and Top-up pages. */
  embeddedPageDist?: string
  /** Exact HTTP(S) origin allowed to receive account tokens for inference and files. */
  inferenceOrigin?: string
  /** Allow HTTP only on loopback for the development Mock. */
  allowLoopbackHttp?: boolean
  /** Map authorization and completion pages to platformOrigin for private development proxies. */
  rewriteBrowserOrigin?: boolean
  /** Host-only headers sent exclusively to platformOrigin; account authorization cannot be overridden. */
  requestHeaders?: Record<string, string>
  /** Overrides for profile, balance and embedded Platform requests; Cookie pairs merge by name. Logout retains requestHeaders. */
  accountRequestHeaders?: Record<string, string>
  /** Deadline for each platform HTTP request. */
  requestTimeoutMs?: number
  /** Deadline for recharge-wallet queries; timeout returns a failed balance outcome. */
  balanceTimeoutMs?: number
  /** Additional logout attempts after the first request fails, at most five. */
  logoutMaxRetries?: number
  /** Delay before the first logout retry; each later delay doubles. */
  logoutRetryDelayMs?: number
  /** Upper bound for the entire local attempt, even if the server advertises a longer TTL. */
  attemptTimeoutMs?: number
  /** Maximum incorrect passwords per local address before the window closes. */
  passwordMaxFailures?: number
  /** Local password admission window in milliseconds. */
  passwordWindowMs?: number
  /** Maximum addresses tracked by the local password throttle. */
  passwordTrackedAddresses?: number
  /** HTTPS origin that holds Google and GitHub client secrets. Empty keeps provider proof on this Host. */
  authBrokerOrigin?: string
  /** First-party HTTPS OAuth relay origin for one-click Google and GitHub sign-in. Empty disables the relay. */
  oauthRelayOrigin?: string
  /** Google OAuth client id. Empty disables that provider when no broker is configured. */
  googleClientId?: string
  /** Optional Google client secret for a confidential client. */
  googleClientSecret?: string
  /** GitHub OAuth client id. Empty disables that provider. */
  githubClientId?: string
  /** GitHub OAuth client secret. Required when the client id is set. */
  githubClientSecret?: string
  /** Apple Services ID. Empty disables that provider. */
  appleClientId?: string
  /** Apple team id used to sign the client secret. */
  appleTeamId?: string
  /** Apple key id used to sign the client secret. */
  appleKeyId?: string
  /** Apple private key, PEM. */
  applePrivateKey?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-cantilune-account-platform -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-client-connection -->
<a id="moonweaveaicantilune-client-connection"></a>

## `@moonweaveai/cantilune-client-connection`

- `inject`: `credentials`
- `source`: [`packages/client/connection/src/index.ts:103`](../packages/client/connection/src/index.ts)

```ts config-catalog
/** Browser authentication, request limits, and connection recovery configuration. */
export interface ConnectionConfig {
  /** Browser recovery timing, injected into each served page. */
  recovery?: ConnectionRecoveryConfig
  /**
   * Authorities this deployment serves beyond loopback: exact `host:port`, or
   * port-less `host` matching any port. The fence accepts loopback and the
   * listener's own bind IP independently; other remote authorities require
   * an entry here. A non-canonical or non-bare authority fails plugin load.
   */
  trustedHosts?: string[]
  /** Absolute browser and API cookie lifetime in days. Default: 30. */
  cookieMaxAgeDays?: number
  /** Maximum buffered JSON body for every `/api` request. Default: 300 MiB. */
  maxRequestBodyBytes?: number
}

/** Timing for generation readiness and automatic reconnection. */
export interface ConnectionRecoveryConfig {
  /** First-retry delay cap in ms; actual delay is 50–100% of the cap. Default: 500. */
  backoffBaseMs?: number
  /** Finite growth factor of at least 1 per failed attempt; 1 keeps a fixed cap. Default: 2. */
  backoffFactor?: number
  /** Maximum retry delay cap in ms; retries continue at this cap. Default: 10000. */
  backoffMaxMs?: number
  /**
   * Delay before reporting a slow handshake, without cancelling it. Default: 3000.
   * Omitted when readiness, failure, cancellation, or the hard deadline occurs first.
   */
  generationReadyWarnMs?: number
  /** Deadline in ms for readiness, including physical connection setup. Default: 15000. */
  generationReadyTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-client-connection -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-client-hmr -->
<a id="moonweaveaicantilune-client-hmr"></a>

## `@moonweaveai/cantilune-client-hmr`

- `inject`: `clientModules` · `webServer`
- `source`: [`packages/client/hmr/src/index.ts:30`](../packages/client/hmr/src/index.ts)

```ts config-catalog
/** Plugin config, validated by the same-named schemastery schema. */
export interface Config {
  /** Bundle stat-poll interval in milliseconds (default 500, the build-side watcher's polling default). */
  pollIntervalMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-client-hmr -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-client-product-analytics -->
<a id="moonweaveaicantilune-client-product-analytics"></a>

## `@moonweaveai/cantilune-client-product-analytics`

- `inject`: `cantiluneAccount` · `productTelemetry`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/client/product-analytics/src/index.ts:15`](../packages/client/product-analytics/src/index.ts)

```ts config-catalog
/** Application-owned collection policy; no user settings surface. */
export interface Config {
  /** Live application collection policy; ordinary Web does not mount this service. */
  enabled: Volatile<boolean>
  /** Running Desktop release, absent when unavailable. */
  appVersion?: string
  /** Maximum execution time per static environment query, in milliseconds. */
  environmentQueryTimeoutMillis: number
  /** Maximum captured bytes per environment query output stream. */
  environmentQueryMaxOutputBytes: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-client-product-analytics -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-client-shortcuts -->
<a id="moonweaveaicantilune-client-shortcuts"></a>

## `@moonweaveai/cantilune-client-shortcuts`

- `source`: [`packages/client/shortcuts/src/config.ts:5`](../packages/client/shortcuts/src/config.ts)

```ts config-catalog
/** Fixed shortcut sequence settings. */
export interface Config {
  /** Maximum interval between independent Escape presses for stopping a reply, in milliseconds. */
  stopSequenceMs: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-client-shortcuts -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-client-ui-plugin-manager -->
<a id="moonweaveaicantilune-client-ui-plugin-manager"></a>

## `@moonweaveai/cantilune-client-ui-plugin-manager`

- `source`: [`packages/client/ui-plugin-manager/src/index.ts:15`](../packages/client/ui-plugin-manager/src/index.ts)

```ts config-catalog
/** Registry-probe deadline and process-local cache policy. */
export interface Config {
  /** Whether the dialog can compare the public npm registries. */
  registryProbeEnabled: boolean
  /** Deadline for the parallel HTTPS probes, including response cleanup. */
  registryProbeTimeoutMs: number
  /** Lifetime of a winning registry or unavailable result. */
  registryProbeCacheTtlMs: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-client-ui-plugin-manager -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-client-ui-settings-account -->
<a id="moonweaveaicantilune-client-ui-settings-account"></a>

## `@moonweaveai/cantilune-client-ui-settings-account`

- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/client/ui-settings-account/src/index.ts:9`](../packages/client/ui-settings-account/src/index.ts)

```ts config-catalog
/** Public contact options and live device-local onboarding progress. */
export interface Config extends ContactConfig {
  /** Onboarding progress format version. */
  version: Volatile<1>
  /** Last accepted onboarding page. */
  step: Volatile<OnboardingStep>
  /** Selected work scenario. */
  purpose?: Volatile<OnboardingPurpose | null | undefined>
  /** Selected transcript detail. */
  process?: Volatile<OnboardingProcess | null | undefined>
  /** Completion reason, absent until completion. */
  completion?: Volatile<'completed' | 'skipped' | 'api-key' | null | undefined>
  /** Selected usage detail. */
  usage: Volatile<'compact' | 'detailed'>
  /** Selected developer-tool visibility. */
  developerTools: Volatile<boolean>
}

/** Questionnaire destination and bonus notice timings shared by Host and Client. */
export interface ContactConfig {
  /** HTTPS questionnaire URL; override for a test form. */
  contactFormUrl: string
  /** Questionnaire source option; empty until Harness is supported by the form. */
  contactSource: string
  /** First delay before retrying a failed bonus acknowledgement. */
  bonusAckRetryDelayMs: number
  /** Ceiling for the acknowledgement retry backoff. */
  bonusAckRetryMaxDelayMs: number
}

/** Persisted steps; a native top-up page leaves the durable step at credit. */
export type OnboardingStep = 'welcome' | 'credit' | 'purpose' | 'process' | 'done'

/** Work scenarios offered by the desktop introduction. */
export type OnboardingPurpose = 'office' | 'development' | 'both'

/** Work-detail mode applied to Chat when onboarding completes. */
export type OnboardingProcess = 'compact' | 'standard' | 'detailed'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-client-ui-settings-account -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-client-ui-settings-general -->
<a id="moonweaveaicantilune-client-ui-settings-general"></a>

## `@moonweaveai/cantilune-client-ui-settings-general`

- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/client/ui-settings-general/src/index.ts:10`](../packages/client/ui-settings-general/src/index.ts)

```ts config-catalog
/** Runtime preferences projected to the browser. */
export interface Config {
  /** Last acknowledged welcome notice version. */
  welcomeNoticeVersion: Volatile<string | undefined>
  /** Enable anonymous diagnostics subject to the Host collection policy. */
  diagnosticsEnabled: Volatile<boolean>
  /** Maintain the local Space search index. */
  localIndexingEnabled: Volatile<boolean>
  /** First day of the Planner week. */
  weekStartsOn: Volatile<'monday' | 'sunday'>
  /** Show in-app notifications for incoming Inbox items awaiting the member's decision. */
  inboxNotificationsEnabled: Volatile<boolean>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-client-ui-settings-general -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-client-ui-settings-models -->
<a id="moonweaveaicantilune-client-ui-settings-models"></a>

## `@moonweaveai/cantilune-client-ui-settings-models`

- `source`: [`packages/client/ui-settings-models/src/onboarding-config.ts:6`](../packages/client/ui-settings-models/src/onboarding-config.ts)

```ts config-catalog
/** Onboarding options after schema defaults are applied. */
export interface Config {
  /** Offer the browser API-key step when no native shell owns credential onboarding. */
  credentialOnboarding: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-client-ui-settings-models -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-client-ui-sidebar-documentpreview -->
<a id="moonweaveaicantilune-client-ui-sidebar-documentpreview"></a>

## `@moonweaveai/cantilune-client-ui-sidebar-documentpreview`

- `source`: [`packages/client/ui-sidebar-documentpreview/src/config.ts:5`](../packages/client/ui-sidebar-documentpreview/src/config.ts)

```ts config-catalog
/** Transient Office conversion reuse within one Client connection. */
export interface Config {
  /** Retained PDF limits; pending conversions share cancellation by reader lifetime. */
  office: {
    /** Maximum retained completed PDFs. */
    maxCachedEntries: number
    /** Maximum retained PDF bytes, counted by each binary buffer's byteLength. */
    maxCachedBytes: number
    /** Maximum unsettled Host conversion RPCs, including cancellation teardown. */
    maxPending: number
    /** Maximum readers including source and renderer metadata lookups. */
    maxReaders: number
  }
  /** Browser spreadsheet parser and dense cell allocation limits. */
  excel: {
    /** Maximum source file bytes. */
    maxBytes: number
    /** Maximum combined rectangular cell area across worksheets. */
    maxCells: number
    /** Maximum parser Worker lifetime in milliseconds. */
    timeoutMs: number
  }
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-client-ui-sidebar-documentpreview -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-client-ui-theme -->
<a id="moonweaveaicantilune-client-ui-theme"></a>

## `@moonweaveai/cantilune-client-ui-theme`

- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/client/ui-theme/src/index.ts:20`](../packages/client/ui-theme/src/index.ts)

```ts config-catalog
/** Runtime preferences projected to the browser. */
export interface Config {
  /** Browser palette preference. */
  preference: Volatile<ThemePreference>
  /** List row density. */
  density: Volatile<ThemeDensity>
  /** Personal accent preset. */
  accent: Volatile<ThemeAccent>
  /** Browser font size in pixels. */
  fontSize: Volatile<number>
  /** Code-block font size in pixels. */
  codeFontSize: Volatile<number>
  /** Sidebar terminal font size in pixels. */
  terminalFontSize: Volatile<number>
  /** Interface and body text font list; `''` keeps the built-in stack. */
  textFontFamily: Volatile<string>
  /** Code font list; `''` keeps the built-in stack. */
  codeFontFamily: Volatile<string>
  /** Sidebar terminal font list; `''` keeps the built-in stack. */
  terminalFontFamily: Volatile<string>
}

/** Theme preference persisted by the product Appearance row. */
export type ThemePreference = typeof THEME_PREFERENCES[number]

/** Persisted spacing preference for navigation and list rows. */
export type ThemeDensity = typeof THEME_DENSITIES[number]

/** Persisted personal accent preset. */
export type ThemeAccent = typeof THEME_ACCENTS[number]
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-client-ui-theme -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-compaction-basic -->
<a id="moonweaveaicantilune-compaction-basic"></a>

## `@moonweaveai/cantilune-compaction-basic`

- `inject`: `llm` · `tokenMeter` · `sessions`
- `source`: [`packages/compaction/compaction-basic/src/types.ts:40`](../packages/compaction/compaction-basic/src/types.ts)

```ts config-catalog
/** Basic compaction configuration with an optional exact-target policy table. */
export interface BasicCompactionConfig extends CompactionPolicyConfig {
  /** Exact provider/model overrides; duplicate targets fail plugin load. */
  modelPolicies?: ModelCompactPolicyConfig[]
  /** Enable automatic step-boundary pressure and overflow-recovery listeners. Defaults to `true`. */
  auto?: boolean
}

/** Policy fields shared by the default policy and exact model overrides. */
export interface CompactionPolicyConfig {
  /** Window fraction for pressure; capped at context window minus reserved output and `headroomTokens`. Defaults to `0.8`. */
  thresholdRatio?: number
  /** Additional pressure headroom beyond the routed output reservation. Non-negative integer; defaults to `65536`. */
  headroomTokens?: number
  /** Recent context retained as a fraction of context window minus reserved output tokens. Defaults to `0.16`. */
  retainRatio?: number
  /** Absolute recent-context budget; mutually exclusive with `retainRatio`. */
  retainTokens?: number
  /** Summary provider; set together with `summarizationModel`, or inherit the conversation target. */
  summarizationProvider?: string
  /** Summary model; set together with `summarizationProvider`, or inherit the conversation target. */
  summarizationModel?: string
  /** Provider generation cap for summarization. Defaults to the resolved `headroomTokens`; an explicit cap must be positive. */
  maxTokens?: number
  /** Extra attempts after the first compaction when pressure remains above threshold. Defaults to `1`. */
  compactionRetries?: number
  /** Maximum retries after canonical context overflow; `0` disables recovery. Defaults to `1`. */
  maxOverflowRetries?: number
}

/** Exact provider/model override merged over the default compaction policy. */
export interface ModelCompactPolicyConfig extends CompactionPolicyConfig {
  /** Registered provider route to match. */
  provider: string
  /** Exact routed model id to match within `provider`. */
  model: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-compaction-basic -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-compaction-tool-result-pruner -->
<a id="moonweaveaicantilune-compaction-tool-result-pruner"></a>

## `@moonweaveai/cantilune-compaction-tool-result-pruner`

- `inject`: `tokenMeter`
- `source`: [`packages/compaction/compaction-tool-result-pruner/src/types.ts:5`](../packages/compaction/compaction-tool-result-pruner/src/types.ts)

```ts config-catalog
/** Character-budget policy for deterministic tool-result pruning. */
export interface ToolResultPruneConfig {
  /** Prune when total text exceeds this many Unicode code points. Defaults to `8192`. */
  thresholdChars?: number
  /** Maximum leading Unicode code points retained. Defaults to `4096`. */
  headChars?: number
  /** Maximum trailing Unicode code points retained. Defaults to `1024`. */
  tailChars?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-compaction-tool-result-pruner -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-cordis-host-runner -->
<a id="moonweaveaicantilune-cordis-host-runner"></a>

## `@moonweaveai/cantilune-cordis-host-runner`

- `inject`: `tools`
- `source`: [`packages/extensions/cordis-host-runner/src/index.ts:103`](../packages/extensions/cordis-host-runner/src/index.ts)

```ts config-catalog
/** Runner configuration. */
export interface Config {
  /** Maximum synchronous VM evaluation time in milliseconds. */
  vmTimeoutMs?: number
  /** Maximum wait for a valid Client inspect response in milliseconds. */
  clientInspectTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-cordis-host-runner -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-credentials-local -->
<a id="moonweaveaicantilune-credentials-local"></a>

## `@moonweaveai/cantilune-credentials-local`

- `source`: [`packages/credentials/credentials-local/src/index.ts:84`](../packages/credentials/credentials-local/src/index.ts)

```ts config-catalog
/** Plugin config: file location and hot-reload behavior. */
export interface Config {
  /** Credentials document path; defaults to `.credentials.yaml` under the harness home. */
  path?: string
  /** Harness home used when `path` is omitted; defaults to `$DSH_HOME` or `~/.dsh`. */
  dshHome?: string
  /** Watch the document and hot-publish external edits; defaults to true. */
  watch?: boolean
  /** Watcher write-settle window in milliseconds; defaults to 100. */
  debounceMs?: number
  /**
   * Where new secrets are stored: the private `0600` file, or the OS keychain
   * (macOS Keychain, Windows Credential Manager, Linux Secret Service). A
   * host without a usable keychain falls back to the file with a warning.
   * Defaults to `file`.
   */
  storage?: 'file' | 'keychain'
  /** Keychain service name that groups this store's entries; defaults to `moonweaveai-dsh`. */
  keychainService?: string
  /**
   * Move every secret still in the file into the keychain at startup, once the
   * keychain is active. Defaults to false; {@link LocalCredentialProvider.migrateToKeychain} does the same on demand.
   */
  migrate?: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-credentials-local -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-data-files -->
<a id="moonweaveaicantilune-data-files"></a>

## `@moonweaveai/cantilune-data-files`

- `inject`: `dataTree` · `spaceRegistry` · `workspaceRegistry` · `storageDomain`
- `source`: [`packages/workspace/data-files/src/index.ts:19`](../packages/workspace/data-files/src/index.ts)

```ts config-catalog
/** Deployment-owned bounds on source reads and retained index growth. */
export interface Config {
  /** Maximum serialized index bytes, including retained base64 and mutation metadata. */
  maxIndexBytes: number
  /** Maximum directory entries inspected by one reconciliation scan. */
  maxDirectoryEntries: number
  /** Maximum direct children returned by one directory or history query. */
  maxListEntries: number
  /** Maximum whole-file bytes read or replaced in one operation. */
  maxReadBytes: number
  /** Maximum exact bytes retained from one file version. */
  maxRetainedFileBytes: number
  /** Maximum exact file bytes retained by this adapter across mounts. */
  maxRetainedBytes: number
  /** Maximum persistent identities, including tombstones. */
  maxObjects: number
  /** Maximum persistent immutable version observations. */
  maxVersions: number
  /** Maximum durable mutation intents and completed receipts. */
  maxReceipts: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-data-files -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-data-tree -->
<a id="moonweaveaicantilune-data-tree"></a>

## `@moonweaveai/cantilune-data-tree`

- `inject`: `storageDomain`
- `source`: [`packages/workspace/data-tree/src/index.ts:20`](../packages/workspace/data-tree/src/index.ts)

```ts config-catalog
/** Deployment bounds; omission uses the service schema's documented defaults. */
export interface Config {
  /** Maximum source bytes in one read; defaults to 1 MiB. */
  maxReadBytes?: number
  /** Maximum entries in one list/history/observation response; defaults to 100. */
  maxPageSize?: number
  /** Maximum members captured by one snapshot; defaults to 1000. */
  maxSnapshotEntries?: number
  /** Maximum serialized snapshot size, including metadata and retained bytes; defaults to 16 MiB. */
  maxSnapshotBytes?: number
  /** Maximum serialized non-snapshot response size; defaults to 2 MiB. */
  maxResultBytes?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-data-tree -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-agent-bus -->
<a id="moonweaveaicantilune-experimental-agent-bus"></a>

## `@moonweaveai/cantilune-experimental-agent-bus`

- `inject`: `storageDomain` · `residents` · `humanInbox`
- `source`: [`packages/experimental/agent-bus/src/index.ts:43`](../packages/experimental/agent-bus/src/index.ts)

```ts config-catalog
/** Configuration of the agent bus. Misconfiguration fails when the loader reads it. */
export interface Config extends BusLimits {}

/** Numeric limits copied from plugin config. */
export interface BusLimits {
  /** Highest hop a reply may carry. A larger hop escalates instead of sending. */
  readonly maxHop: number
  /** Thread token total that freezes the thread when exceeded. */
  readonly perThreadTokenBudget: number
  /** Messages one sender may address to one recipient in a rolling hour. */
  readonly perPairMessagesPerHour: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-agent-bus -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-agent-team -->
<a id="moonweaveaicantilune-experimental-agent-team"></a>

## `@moonweaveai/cantilune-experimental-agent-team`

- `inject`: `agents` · `sessions` · `sessionPersistence` · `sessionProjections` · `subagents`
- `source`: [`packages/experimental/agent-team/src/types.ts:318`](../packages/experimental/agent-team/src/types.ts)

```ts config-catalog
/** Team-service deployment limits. */
export interface Config {
  /** Maximum immutable teammate names retained by one Team. */
  readonly maxMembers?: number
  /** Maximum non-deleted tasks retained by one Team. */
  readonly maxTasks?: number
  /** Maximum UTF-8 bytes in one complete sender-framed delivery. */
  readonly maxMessageBytes?: number
  /** Maximum milliseconds for shared operation settlement and for each Team child drain. */
  readonly disposalTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-agent-team -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-api-messages -->
<a id="moonweaveaicantilune-experimental-api-messages"></a>

## `@moonweaveai/cantilune-experimental-api-messages`

- `inject`: `messageRuntime` · `typert`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/experimental/api-messages/src/index.ts:11`](../packages/experimental/api-messages/src/index.ts)

```ts config-catalog
/** Content-free management observation timing. */
export interface Config {
  /** Delay between source health snapshots; updates apply to the next wait. */
  statusIntervalMs: Volatile<number>
  /** Maximum UTF-8 bytes retained by one memory-only native export or staged import. */
  exportMaxBytes: Volatile<number>
  /** Maximum native jobs of each archive operation type. */
  exportMaxJobs: Volatile<number>
  /** Maximum raw JSONL bytes returned by one native export page. */
  exportPageBytes: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-api-messages -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-api-speech-to-text -->
<a id="moonweaveaicantilune-experimental-api-speech-to-text"></a>

## `@moonweaveai/cantilune-experimental-api-speech-to-text`

- `inject`: `speechToText` · `typert`
- `source`: [`packages/experimental/api-speech-to-text/src/index.ts:20`](../packages/experimental/api-speech-to-text/src/index.ts)

```ts config-catalog
/** Limits applied before decoding or calling a provider. */
export interface Config {
  /** Maximum decoded WAV bytes per request. */
  maxAudioBytes: number
  /** Maximum PCM recording duration in seconds. */
  maxDurationSeconds: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-api-speech-to-text -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-automations -->
<a id="moonweaveaicantilune-experimental-automations"></a>

## `@moonweaveai/cantilune-experimental-automations`

- `inject`: `storageDomain` · `duties` · `humanInbox` · `spaceRegistry`
- `source`: [`packages/experimental/automations/src/index.ts:63`](../packages/experimental/automations/src/index.ts)

```ts config-catalog
/** Deployment settings. Every field is a tunable with a validated default. */
export interface Config {
  /** Most stored rules. */
  maxRules: number
  /** Most stored rules per scope page. */
  maxRulesPerScope: number
  /** Most actions in one rule. */
  maxActionsPerRule: number
  /** Most condition nodes in one rule, counting groups. */
  maxConditionNodes: number
  /** Most nested condition groups. */
  maxConditionDepth: number
  /** Most characters of one free-text field of a rule. */
  maxTextChars: number
  /** Most characters of serialized `mcp-call` arguments. */
  maxArgsChars: number
  /** Most stored runs. The oldest finished runs are removed first. */
  maxRunsRetained: number
  /** Most ancestors examined when matching a record to a rule's scope. */
  maxScopeDepth: number
  /** Seconds in the window that bounds how often one rule fires for one record. */
  loopWindowSeconds: number
  /** Most times one rule starts for one record within the window; further events are recorded as skipped. */
  maxFiresPerRecordInWindow: number
  /** Seconds between checks for schedule rules. */
  scheduleTickSeconds: number
  /** Minutes between scans for due records. */
  dueScanMinutes: number
  /** Most due records examined for one rule in one scan. */
  maxDueRecordsPerScan: number
  /** Seconds an external executor may run. */
  externalTimeoutSeconds: number
  /** Hours before an approval request for an external action lapses. */
  approvalExpiryHours: number
  /** Minutes in which failed runs of one rule revision with one cause share one open Inbox alert. */
  failureAlertWindowMinutes: number
  /** Hostnames an `http` action may call (`*` allows all http/https hosts when explicitly enabled). Empty denies every host. */
  httpAllowedHosts: string[]
  /** Seconds before an `http` action is aborted. */
  httpTimeoutSeconds: number
  /** Largest `http` request or response body, in bytes. */
  httpMaxBodyBytes: number
  /** Credential reference sent as a bearer token. Empty sends no credential. */
  httpCredentialRef: string
  /** Optional shared secret checked on incoming webhook/OneBot requests via `X-Cantilune-Webhook-Secret` or `Authorization: Bearer`. */
  webhookSecret: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-automations -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-bench -->
<a id="moonweaveaicantilune-experimental-bench"></a>

## `@moonweaveai/cantilune-experimental-bench`

- `inject`: `storageDomain` · `environments`
- `refs`: [`EgressPosture`](../packages/experimental/environment/src/index.ts) · [`FeedbackVerdict`](subsystems/intervention.zh.md#feedback)
- `source`: [`packages/experimental/bench/src/index.ts:93`](../packages/experimental/bench/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-bench`. */
export interface Config {
  /** USD the owner ledger allows bench runs to spend inside one cap window; no default, the owner sets it. */
  costCapUsd: number
  /** Hours a finished task's cost counts against the cap. */
  capWindowHours: number
  /** Largest accepted drop of the pass rate against the baseline, absolute, between 0 and 1. */
  regressionTolerance: number
  /** Seconds one task may last, from provisioning to the grade. */
  taskTimeoutSeconds: number
  /** Preference-ordered isolated provider kinds; absent uses the providers of `ctx.environments`. `host` is refused. */
  providers: string[] | undefined
  /** Network posture of task environments; `disabled` gives them no network. */
  network: EgressPosture
  /** Absolute POSIX path where the task workspace volume is mounted. */
  workspacePath: string
  /** Module specifiers whose default export is a suite; each loads when the plugin starts. */
  suites: string[]
  /** Absolute Host directory of a locally provided dataset copy, by id of a suite in `suites`; the suite's loader reads it. */
  datasets: Record<string, string>
  /** Options by suite id for dataset-backed suites: pin, subset size, image, GPU, hosted services; each id must name a loaded
   * factory suite. */
  suiteOptions: Record<string, SuiteOptions>
  /** `bound-session` runs each task's Agent on the Host bound to the task environment; `external` expects a registered runner. */
  runner: 'bound-session' | 'external'
  /** Agent preset of the Host's `agentPresets` registry that task Agents mount; absent uses its default. */
  agentPreset: string | undefined
  /** Absolute Host directory that keeps Session logs and declared files; required with `bound-session`. */
  artifactDirectory: string | undefined
  /** Largest declared file kept, in bytes. */
  artifactMaxBytes: number
  /** Largest number of bytes kept per output stream of one process in an environment. */
  execOutputMaxBytes: number
  /** Seconds a terminated process has to exit before the helper stops waiting. */
  execGraceSeconds: number
  /** Thresholds of the trace graders that `ctx.bench.traceReport` applies. */
  traces: TraceConfig
}

/** Options the owner sets for one dataset-backed suite in `suiteOptions.<suite id>`. */
export interface SuiteOptions {
  /** Most tasks one run loads; absent uses the suite's default subset size. */
  subsetSize: number | undefined
  /** Upper-bound cost of one task in USD; absent uses the suite's default. */
  costPerTaskUsd: number | undefined
  /** Release or commit of the dataset the local copy was made from; part of the suite version. */
  revision: string | undefined
  /** Lowercase hexadecimal SHA-256 of the dataset's normalized file; the loader refuses a file that differs. */
  sha256: string | undefined
  /** Digest-pinned image the suite's tasks start from; required by suites that declare an `image` requirement. */
  image: string | undefined
  /** Seconds one grading command may run in the task environment; absent uses 600. */
  checkTimeoutSeconds: number
  /** Confirms that the environment provider offers a GPU; required by suites that declare a `gpu` requirement. */
  gpu: boolean
  /** Base URL of each hosted service by requirement name; required by suites that declare a `service` requirement. */
  endpoints: Record<string, string>
}

/** Thresholds the deterministic graders compare a Session against. */
export interface TraceConfig {
  /** Fewest identical tool calls (same tool, same arguments) back to back that count as a loop. */
  loopRepeatThreshold: number
  /** Longest period of a call cycle the loop grader looks for; the shortest is 2. */
  cycleMaxLength: number
  /** Fewest back-to-back repetitions of a call cycle that count as a loop. */
  cycleRepetitions: number
  /** Fewest failures of one tool without a success of that tool in between that count as repeated failure. */
  failureRepeatThreshold: number
  /** Largest cost of one Session in USD, model usage plus media spend; a Session above it is flagged. */
  maxCostUsd: number
  /** Most approvals one Session may ask before it is flagged. */
  maxApprovalsPerTask: number
  /** Most approvals of one action class one Session may ask before it is flagged. */
  maxApprovalsPerClass: number
  /** Ratings that make a delivered notification an unnecessary interruption. */
  interruptionVerdicts: FeedbackVerdict[]
  /** Largest share of heartbeat ticks that may end silent before the Session is flagged `too-silent`. */
  maxSilentTickRatio: number
  /** Smallest share of heartbeat ticks that must end silent; below it the Session is flagged `too-noisy`. */
  minSilentTickRatio: number
  /** Fewest ticks a Session needs before its silent-tick ratio is judged. */
  minTicksForRatio: number
  /** Most event references one finding lists. */
  maxEventRefs: number
  /** Most stored notifications read when the rating of a delivered notification is looked up. */
  notificationLookupLimit: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-bench -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-browser-use-chrome-devtools-mcp -->
<a id="moonweaveaicantilune-experimental-browser-use-chrome-devtools-mcp"></a>

## `@moonweaveai/cantilune-experimental-browser-use-chrome-devtools-mcp`

- `inject`: `browserUse` · `agents` · `tools` · `systemPrompt` · `workingDirectory`
- `refs`: `BrowserMcpConfig` (`@moonweaveai/cantilune-experimental-browser-use-runtime/mcp`)
- `source`: [`packages/experimental/browser-use-chrome-devtools-mcp/src/index.ts:15`](../packages/experimental/browser-use-chrome-devtools-mcp/src/index.ts)

```ts config-catalog
/** Fixed Chromium launch or existing-browser attachment settings. */
export type Config = BrowserMcpConfig
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-browser-use-chrome-devtools-mcp -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-browser-use-env -->
<a id="moonweaveaicantilune-experimental-browser-use-env"></a>

## `@moonweaveai/cantilune-experimental-browser-use-env`

- `inject`: `agents` · `environments` · `environmentBindings` · `remoteHelper`
- `source`: [`packages/experimental/browser-use-env/src/config.ts:8`](../packages/experimental/browser-use-env/src/config.ts)

```ts config-catalog
/** Deployment configuration of the environment browser runtime. */
export interface Config {
  /** Chromium executable inside the environment. */
  chromiumCommand: string
  /** Executable inside the environment that runs the relay source (`node`). */
  relayCommand: string
  /** Persistent Chromium profile directory inside the environment; it must be writable by the environment user. */
  profileDir: string
  /** Managed policy directory of the Chromium distribution in env-gui. */
  policyDir: string
  /** File name of the profile policy the image carries inside `policyDir`. */
  policyFileName: string
  /** Chromium remote-debugging port on the environment's loopback. */
  cdpPort: number
  /** X display (`:99`) for a headed browser; absent runs Chromium headless. */
  display?: string | undefined
  /** Whether Chromium keeps its own process sandbox; the container is the isolation boundary, so the default passes `--no-sandbox`. */
  chromiumSandbox: boolean
  /** Host loopback port of each session endpoint; `0` lets the system choose and makes the endpoint known only through the session. */
  listenPort: number
  /** Milliseconds Chromium may take to answer on its debugging port. */
  startTimeoutMs: number
  /** Milliseconds between readiness probes. */
  pollIntervalMs: number
  /** Milliseconds a relay or browser process may take to exit after termination before it is abandoned. */
  stopGraceMs: number
  /** Maximum simultaneously open relay processes per environment browser. */
  maxRelays: number
  /** Maximum simultaneous CDP connections per Agent endpoint. */
  maxConnections: number
  /** Largest CDP message accepted from a client or the browser, in bytes. */
  maxMessageBytes: number
  /** Longest takeover summary this runtime produces, in UTF-16 code units. */
  summaryMaxChars: number
  /** Most visited page addresses a takeover summary lists. */
  summaryMaxUrls: number
  /** Most cookie domains a takeover summary lists. */
  summaryMaxCookieDomains: number
  /** Most cookie names listed under one domain. */
  summaryMaxNamesPerDomain: number
  /** Most file paths a takeover summary lists. */
  summaryMaxFiles: number
  /** Most workspace entries one before or after listing visits. */
  summaryMaxScanEntries: number
  /** Deepest workspace directory level a takeover listing enters. */
  summaryScanDepth: number
  /** Directory names a takeover listing never enters; the browser profile directory is skipped as well. */
  summaryIgnoredDirectories: string[]
  /** Milliseconds one request to the Agent's own browser may take while a takeover is recorded or summarized. */
  summaryRequestTimeoutMs: number
  /** When `true`, require an `Authorization: Bearer <secret>` header on every CDP gateway HTTP and WebSocket request. */
  requireBearerAuth: boolean
  /** When `true`, allow launching a managed local Chromium when the Agent is bound to the Host (`same-world`) environment. */
  allowHostWorld: boolean
  /**
   * When `true`, register attested CDP browser tools (`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`).
   */
  registerTools: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-browser-use-env -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-browser-use-playwright-mcp -->
<a id="moonweaveaicantilune-experimental-browser-use-playwright-mcp"></a>

## `@moonweaveai/cantilune-experimental-browser-use-playwright-mcp`

- `inject`: `browserUse` · `agents` · `tools` · `systemPrompt` · `workingDirectory`
- `refs`: `BrowserMcpConfig` (`@moonweaveai/cantilune-experimental-browser-use-runtime/mcp`)
- `source`: [`packages/experimental/browser-use-playwright-mcp/src/index.ts:16`](../packages/experimental/browser-use-playwright-mcp/src/index.ts)

```ts config-catalog
/** Fixed Chromium launch or existing-browser attachment settings. */
export type Config = BrowserMcpConfig
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-browser-use-playwright-mcp -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-browser-use-stagehand-native -->
<a id="moonweaveaicantilune-experimental-browser-use-stagehand-native"></a>

## `@moonweaveai/cantilune-experimental-browser-use-stagehand-native`

- `inject`: `browserUse` · `agents` · `tools` · `systemPrompt`
- `refs`: `ModelConfig` (`@browserbasehq/stagehand`)
- `source`: [`packages/experimental/browser-use-stagehand-native/src/index.ts:28`](../packages/experimental/browser-use-stagehand-native/src/index.ts)

```ts config-catalog
/** Profile-owned browser connection and independent Stagehand model credentials. */
export interface Config {
  /** Native Stagehand model and credentials; independent of the Session model. */
  model: StagehandModelConfig
  /** Launch a fresh browser or attach to the configured existing endpoint. */
  mode: 'launch' | 'attach'
  /** CDP HTTP or WebSocket endpoint, required only for attach mode. */
  cdpEndpoint?: string
  /** Optional Stagehand extension id for an existing browser. */
  extensionId?: string
  /** Installed Chrome/Chromium executable used in launch mode. */
  executablePath?: string
  /** Hide an owned browser's window. */
  headless?: boolean
  /** Deadline for Chromium startup and Stagehand navigation/action operations. */
  operationTimeoutMs?: number
  /** Grace for native SDK cleanup before its connection Worker is terminated. */
  shutdownGraceMs?: number
}

/** Profile-owned model settings accepted by the pinned Stagehand SDK. */
export interface StagehandModelConfig {
  /** Provider-prefixed model name from Stagehand's supported model catalog. */
  modelName: ModelConfig['modelName']
  /** Explicit API key sent to Stagehand's browser extension. */
  apiKey: string
  /** Additional headers sent with the extension's model requests. */
  headers?: Record<string, string>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-browser-use-stagehand-native -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-budget -->
<a id="moonweaveaicantilune-experimental-budget"></a>

## `@moonweaveai/cantilune-experimental-budget`

- `inject`: `storageDomain` · `residentBindings` · `tokenMeter` · `sessionProjections`
- `source`: [`packages/experimental/budget/src/index.ts:45`](../packages/experimental/budget/src/index.ts)

```ts config-catalog
/** Deployment settings of the budget ledger. */
export interface Config {
  /** Minutes of spend compared with each account's `breakerRate`. */
  breakerWindowMinutes: number
  /**
   * Terms of the accounts created at startup for unarchived residents that have none, and at rehire. Absent, no
   * account is created and a resident without one is refused.
   */
  residentBackfill?: ResidentAccountTerms | undefined
}

/** Terms of an account created for a resident that has none. */
export interface ResidentAccountTerms {
  /** Daily cap in US dollars for a resident whose charter names no daily cost limit. */
  readonly dailyCostLimitUsd: number
  /** The monthly cap is the daily cap times this many days. */
  readonly monthlyDays: number
  /** The breaker threshold is the daily cap times this fraction. */
  readonly breakerDailyFraction: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-budget -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-capability-catalog -->
<a id="moonweaveaicantilune-experimental-capability-catalog"></a>

## `@moonweaveai/cantilune-experimental-capability-catalog`

- `source`: [`packages/experimental/capability-catalog/src/index.ts:136`](../packages/experimental/capability-catalog/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-capability-catalog`. */
export interface Config {
  /** Seconds between scheduled refreshes. */
  refreshIntervalSeconds: number
  /** Seconds one source read may last before the catalog aborts it. */
  sourceTimeoutSeconds: number
  /** MCP registry source; absent leaves the registry out of the catalog. */
  registry: RegistryConfig | undefined
  /** Absolute directories of domain pack packages. */
  packs: string[]
  /** Publisher trust. */
  trust: TrustConfig
  /** Ranking weights. */
  ranking: RankingConfig
  /** `capability_find` settings. */
  find: FindConfig
  /** `capability_request` settings. */
  install: InstallConfig
}

/** MCP registry source settings. */
export interface RegistryConfig {
  /** Registry base URL, `https` without credentials, query, or fragment. */
  url: string
  /** Server names that may enter the catalog, for example `io.github.owner/server`. */
  allow: string[]
  /** Servers requested per page, 1 to 100. */
  pageSize: number
  /** Most pages one read follows. */
  maxPages: number
  /** Largest accepted page body in bytes. */
  maxBytes: number
}

/** Publisher trust settings. */
export interface TrustConfig {
  /** Trust level per publisher name. */
  publishers: Record<string, TrustLevel>
  /** Level of a publisher that is not listed. */
  defaultLevel: TrustLevel
  /** Score contribution of each level, between 0 and 1, never rising from `official` down to `unknown`. */
  weights: Record<TrustLevel, number>
}

/** Weights of the three parts of an entry's score and of each matched field. */
export interface RankingConfig {
  /** Weight of the text relevance. */
  relevance: number
  /** Weight of the evaluator verdict. */
  evaluator: number
  /** Weight of the publisher trust. */
  trust: number
  /** Relevance of each matched field. */
  fields: FieldWeightsConfig
}

/** `capability_find` settings. */
export interface FindConfig {
  /** Largest number of entries one search returns. */
  maxResults: number
}

/** `capability_request` settings. */
export interface InstallConfig {
  /** Whether a request may name the `deployment` scope; the owner's choice. */
  allowDeploymentScope: boolean
  /** Seconds one install may last before it is aborted. */
  timeoutSeconds: number
}

/** Trust a deployment places in a publisher. */
export type TrustLevel = (typeof TRUST_LEVELS)[number]

/** Relevance of each field a query token matches; between 0 and 1, never rising from `nameToken` down to `publisher`. */
export interface FieldWeightsConfig {
  /** The token is a whole token of the entry name. */
  nameToken: number
  /** The token occurs inside the entry name. */
  nameSubstring: number
  /** The token occurs in the description or cost notes. */
  description: number
  /** The token occurs in the publisher name. */
  publisher: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-capability-catalog -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-channels -->
<a id="moonweaveaicantilune-experimental-channels"></a>

## `@moonweaveai/cantilune-experimental-channels`

- `inject`: `storageDomain` · `duties` · `approval` · `credentials`
- `source`: [`packages/experimental/channels/src/config.ts:126`](../packages/experimental/channels/src/config.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-channels`. */
export interface Config {
  /** Largest accepted message text in UTF-8 bytes of the serialized event data. Absent means 65536. */
  maxMessageBytes?: number | undefined
  /** Adapter settings. Absent means no adapter starts. */
  adapters?: AdaptersConfig | undefined
}

/** Adapters that can start. Every adapter is off unless its `enabled` is `true`. */
export interface AdaptersConfig {
  /** The email adapter. */
  email?: EmailConfig | undefined
  /** The Telegram adapter. */
  telegram?: TelegramConfig | undefined
  /** The WeCom WeChat adapter. */
  wecomWechat?: WecomWechatConfig | undefined
  /** The QQ bot adapter. */
  qq?: QqConfig | undefined
  /** The Slack adapter. */
  slack?: SlackConfig | undefined
  /** The Discord adapter. */
  discord?: DiscordConfig | undefined
}

/** Settings of the email adapter. */
export interface EmailConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Mailbox address; replies are sent from it. Required when enabled. */
  address?: string | undefined
  /** Incoming server. Required when enabled. */
  imap?: MailServerConfig | undefined
  /** Outgoing server. Required when enabled. */
  smtp?: MailServerConfig | undefined
  /** Senders with a standing above `unknown`. Absent means none: nobody is the owner. */
  principals?: PrincipalConfig[] | undefined
  /** Seconds between polls. Absent means 60. */
  pollSeconds?: number | undefined
  /** Largest number of messages per poll. Absent means 20. */
  fetchLimit?: number | undefined
  /** Whether a message without a passing DKIM result is refused. Absent means `true`. */
  requireDkim?: boolean | undefined
}

/** Settings of the Telegram adapter. */
export interface TelegramConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the webhook route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the bot token. Required when enabled. */
  botTokenCredential?: string | undefined
  /** Credential reference holding the webhook secret token that Telegram echoes in a header. Required when enabled. */
  secretTokenCredential?: string | undefined
  /** Senders with a standing above `unknown`. Absent means none: nobody is the owner. */
  principals?: PrincipalConfig[] | undefined
  /** Bot API base URL: `https`, or `http` on a loopback host. Absent means `https://api.telegram.org`. */
  apiBaseUrl?: string | undefined
  /** Largest accepted webhook body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before a Bot API request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
}

/** Settings of the WeCom WeChat adapter: a WeCom self-built app that reaches members through the WeChat plugin. */
export interface WecomWechatConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the callback route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the corp id. Required when enabled. */
  corpIdCredential?: string | undefined
  /** Credential reference holding the numeric agent id of the app. Required when enabled. */
  agentIdCredential?: string | undefined
  /** Credential reference holding the app secret. Required when enabled. */
  secretCredential?: string | undefined
  /** Credential reference holding the callback Token. Required when enabled. */
  tokenCredential?: string | undefined
  /** Credential reference holding the callback EncodingAESKey. Required when enabled. */
  encodingAesKeyCredential?: string | undefined
  /** Members that may write to the app: WeCom user ids with the role `owner` or `member`. Absent means nobody. */
  principals?: PrincipalConfig[] | undefined
  /** WeCom API base URL: `https`, or `http` on a loopback host. Absent means `https://qyapi.weixin.qq.com`. */
  apiBaseUrl?: string | undefined
  /** Largest accepted callback body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before a WeCom API request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
  /** Largest accepted difference in seconds between the callback timestamp and the clock. Absent means 300. */
  replayWindowSeconds?: number | undefined
}

/** Settings of the QQ bot adapter (QQ Bot open platform webhook). */
export interface QqConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the callback route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the bot app id. Required when enabled. */
  appIdCredential?: string | undefined
  /** Credential reference holding the bot secret; it derives the signing keys. Required when enabled. */
  appSecretCredential?: string | undefined
  /** Senders with a standing above `unknown`: QQ user openids. Absent means none: nobody is the owner. */
  principals?: PrincipalConfig[] | undefined
  /** QQ bot API base URL: `https`, or `http` on a loopback host. Absent means `https://api.sgroup.qq.com`. */
  apiBaseUrl?: string | undefined
  /** URL that issues access tokens. Absent means `https://bots.qq.com/app/getAppAccessToken`. */
  tokenUrl?: string | undefined
  /** Largest accepted callback body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before an API request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
  /** Largest accepted difference in seconds between the signed timestamp and the clock. Absent means 300. */
  replayWindowSeconds?: number | undefined
}

/** Settings of the Slack adapter (Events API). */
export interface SlackConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the events route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the bot token. Required when enabled. */
  botTokenCredential?: string | undefined
  /** Credential reference holding the signing secret. Required when enabled. */
  signingSecretCredential?: string | undefined
  /** Senders with a standing above `unknown`: Slack member ids. Absent means none: nobody is the owner. */
  principals?: PrincipalConfig[] | undefined
  /** Slack Web API base URL: `https`, or `http` on a loopback host. Absent means `https://slack.com`. */
  apiBaseUrl?: string | undefined
  /** Largest accepted request body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before a Web API request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
  /** Largest accepted difference in seconds between the signed timestamp and the clock. Absent means 300. */
  replayWindowSeconds?: number | undefined
}

/** Settings of the Discord adapter (interactions endpoint). */
export interface DiscordConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the interactions route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the bot token. Required when enabled. */
  botTokenCredential?: string | undefined
  /** Credential reference holding the application public key as 64 hex characters. Required when enabled. */
  publicKeyCredential?: string | undefined
  /** Senders with a standing above `unknown`: Discord user ids. Absent means none: nobody is the owner. */
  principals?: PrincipalConfig[] | undefined
  /** Discord REST API base URL: `https`, or `http` on a loopback host. Absent means `https://discord.com/api/v10`. */
  apiBaseUrl?: string | undefined
  /** Largest accepted request body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before a REST request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
  /** Largest accepted difference in seconds between the signed timestamp and the clock. Absent means 300. */
  replayWindowSeconds?: number | undefined
  /** Text of the private acknowledgement shown to a user who invoked the command. Absent means `Received.`. */
  acknowledgementText?: string | undefined
}

/** One mail server of the email adapter. */
export interface MailServerConfig {
  /** Server host name. */
  host: string
  /** TCP port. */
  port: number
  /** Whether TLS starts with the connection. Absent means `true`. */
  secure?: boolean | undefined
  /** Login name. */
  user: string
  /** Credential reference holding the password. */
  passwordCredential: string
}

/** Standing that configuration assigns to one sender. */
export interface PrincipalConfig {
  /** Platform sender id: a Telegram user id, or a lowercase mail address. */
  externalId: string
  /** Standing; `owner` is assigned only here. */
  role: PrincipalRole
}

/**
 * Standing of an external sender.
 * - `owner`: the verified owner; replies to this principal are routine.
 * - `member`: a member of the owner's organization.
 * - `contact`: a person the owner knows.
 * - `unknown`: any other sender; the default for a first message.
 */
export type PrincipalRole = (typeof PRINCIPAL_ROLES)[number]
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-channels -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-claude-code-mods -->
<a id="moonweaveaicantilune-experimental-claude-code-mods"></a>

## `@moonweaveai/cantilune-experimental-claude-code-mods`

- `inject`: `workingDirectory`
- `source`: [`packages/experimental/claude-code-mods/src/index.ts:53`](../packages/experimental/claude-code-mods/src/index.ts)

```ts config-catalog
/** Plugin config: the limits mod hooks run under. */
export interface Config {
  /** A hook's own running-time limit in milliseconds (Claude Code: 10 seconds). */
  hookTimeoutMs?: number
  /** A `.catch` handler's running-time limit in milliseconds (Claude Code: 1 second). */
  catchTimeoutMs?: number
  /** Default `$.process.run` and `$.http.fetch` timeout in milliseconds (Claude Code: 30 seconds). */
  processTimeoutMs?: number
  /** Claude Code tool name → harness tool name entries added to the built-in alias table. */
  toolAliases?: Record<string, string>
  /** Columns the band above the prompt reports to `ui.render` as `bodyColumns` and `viewport.columns`. */
  bandColumns?: number
  /** Rows the band reports as `maxRows`. */
  bandRows?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-claude-code-mods -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-cot-translation -->
<a id="moonweaveaicantilune-experimental-client-ui-cot-translation"></a>

## `@moonweaveai/cantilune-experimental-client-ui-cot-translation`

- `inject`: `translator` · `typert` · `sessionController`
- `refs`: [`TranslationProvider`](subsystems/translation.zh.md) · `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/experimental/client-ui-cot-translation/src/index.ts:14`](../packages/experimental/client-ui-cot-translation/src/index.ts)

```ts config-catalog
/** Live preferences presented on the bundle's Plugins page. */
export interface Config {
  /** Explicit translation provider, defaulting to Bing. */
  provider: Volatile<CotTranslationPreferences['provider']>
  /** Target language code; auto follows the browser UI locale. */
  targetLanguage: Volatile<string>
}

/** Translation choices; auto targets the active browser UI language. */
export interface CotTranslationPreferences {
  /** Explicit provider selection; requests never fall back to another provider. */
  provider: TranslationProvider
  /** BCP 47 language code, or auto to follow the UI language. */
  targetLanguage: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-cot-translation -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-environment-view -->
<a id="moonweaveaicantilune-experimental-client-ui-environment-view"></a>

## `@moonweaveai/cantilune-experimental-client-ui-environment-view`

- `inject`: `typert` · `environments` · `environmentBindings` · `systemPrompt` · `sessionProjections`
- `source`: [`packages/experimental/client-ui-environment-view/src/config.ts:6`](../packages/experimental/client-ui-environment-view/src/config.ts)

```ts config-catalog
/** Deployment configuration of the environment view. */
export interface Config {
  /** Minutes after which a takeover returns control by itself; a human who walked away must not stall the Agent forever. */
  maxTakeoverMinutes: number
  /** Milliseconds allowed for baseline collection and, separately, for the return summary. */
  summaryTimeoutMs: number
  /** Milliseconds takeover waits for in-flight agent operations to drain before granting human input. */
  inputDrainTimeoutMs: number
  /** Tool names that keep running during a takeover (for example a tool that lets the Agent ask the human a question). */
  exemptTools: string[]
  /** Maximum simultaneously attached view streams on this Host. */
  maxViewers: number
  /** JPEG quality of browser screencast frames, 1 to 100. */
  screencastQuality: number
  /** Largest screencast frame width in pixels. */
  screencastMaxWidth: number
  /** Largest screencast frame height in pixels. */
  screencastMaxHeight: number
  /** Milliseconds the browser may take to answer one request of the screencast. */
  cdpTimeoutMs: number
  /** Largest message accepted from the browser, in bytes. */
  cdpMaxMessageBytes: number
  /** VNC server port on the environment's loopback; it must match `vncPort` of `experimental-computer-use-env`. */
  vncPort: number
  /** Executable inside the environment that runs the relay source (`node`). */
  relayCommand: string
  /** Milliseconds a relay process may take to exit after termination before it is abandoned. */
  stopGraceMs: number
  /** Largest text input accepted from the Client, in UTF-16 code units. */
  maxInputTextChars: number
  /** Largest VNC chunk accepted from the Client, in bytes before base64. */
  maxVncChunkBytes: number
  /**
   * When `true`, expose the supervised `browser` surface and Takeover even when the Session runs in Host mode.
   */
  allowHostBrowser: boolean
  /**
   * When `true`, expose the supervised `desktop` (CUA) surface even when the Session runs in Host mode.
   */
  allowHostDesktop: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-environment-view -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-goals-dashboards -->
<a id="moonweaveaicantilune-experimental-client-ui-goals-dashboards"></a>

## `@moonweaveai/cantilune-experimental-client-ui-goals-dashboards`

- `inject`: `...new Set([...goalsDomainInject, ...metricsInject])`
- `source`: [`packages/experimental/client-ui-goals-dashboards/src/index.ts:21`](../packages/experimental/client-ui-goals-dashboards/src/index.ts)

```ts config-catalog
/** Goals Space binding and the work metrics due window. */
export type PluginConfig = GoalsDomainConfig & WorkMetricsConfig

/** Optional legacy Space binding of the goals Host; multi-Space requests resolve from `actor.spaceId`. */
export interface GoalsDomainConfig extends LocalPageScope {
  /** Legacy Space id fallback for pre-multi-Space objectives stored without a `spaceId`. */
  readonly spaceId?: string
}

/** Tunables of the work metrics, set under `workMetrics` in the plugin configuration. */
export interface WorkMetricsConfig {
  /** Due-task window of the work metrics. */
  readonly workMetrics: {
    /** A dated task counts as upcoming when it is due within this many hours; overdue tasks always count. */
    readonly dueWindowHours: number
  }
}

/** Host-only policy applied to the controllers mounted by an automatic Space binding. */
export interface LocalPageScope {
  /** When true, the controller serves only the automatically bound local Space. */
  readonly localSpaceOnly?: true
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-goals-dashboards -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-home-inbox -->
<a id="moonweaveaicantilune-experimental-client-ui-home-inbox"></a>

## `@moonweaveai/cantilune-experimental-client-ui-home-inbox`

- `inject`: `...new Set([...homeDomainInject, 'storageDomain'])`
- `source`: [`packages/experimental/client-ui-home-inbox/src/index.ts:24`](../packages/experimental/client-ui-home-inbox/src/index.ts)

```ts config-catalog
/** Home plugin configuration. */
export type PluginConfig = HomeTunables

/** Plugin configuration after defaults are applied. */
export interface HomeTunables {
  /** Home page data tunables. */
  readonly home: HomeConfig
}

/** Tunables of the Home page data, set under `home` in the plugin configuration. */
export interface HomeConfig {
  /** Most due tasks Home lists. */
  dueTaskLimit: number
  /** Most requests Home lists under Waiting on you; `needsCount` still counts all. */
  awaitingLimit: number
  /**
   * Most inbox items Home reads, and the room Inbox leaves for rows other than open decisions. Open items waiting for
   * the viewer are never cut by it.
   */
  inboxScanLimit: number
  /** Most duty ledger records used per resident across the seven-day activity view. */
  ledgerReadLimit: number
  /** Minutes before an open decision expires within which a new agent request raises a toast. */
  urgentWithinMinutes: number
  /** Most ended runs listed in the away summary. */
  awayRunLimit: number
  /** Most inbox items Inbox search reads across all states, newest first. */
  inboxSearchLimit: number
  /** Name of the reserved project that holds a capture made without a project. */
  inboxProjectTitle: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-home-inbox -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-knowledge -->
<a id="moonweaveaicantilune-experimental-client-ui-knowledge"></a>

## `@moonweaveai/cantilune-experimental-client-ui-knowledge`

- `source`: [`packages/experimental/client-ui-knowledge/src/types.ts:7`](../packages/experimental/client-ui-knowledge/src/types.ts)

```ts config-catalog
/** Deployment limits. Every field is a positive integer validated at load. */
export interface KnowledgeConfig {
  /** Maximum question length in UTF-16 code units, measured before trimming. */
  readonly maxQuestionChars: number
  /** Maximum page citations kept after the charter and read checks. */
  readonly maxPageHits: number
  /** Maximum Session citations kept after the binding check. */
  readonly maxSessionHits: number
  /** Maximum fact citations kept after the source-session check. */
  readonly maxFactHits: number
  /** Maximum excerpt length in UTF-16 code units. */
  readonly excerptChars: number
  /** Maximum number of retained evidence records in the Host. */
  readonly maxThreads: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-knowledge -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-space-views -->
<a id="moonweaveaicantilune-experimental-client-ui-space-views"></a>

## `@moonweaveai/cantilune-experimental-client-ui-space-views`

- `source`: [`packages/experimental/client-ui-space-views/src/form/controller.ts:18`](../packages/experimental/client-ui-space-views/src/form/controller.ts)

```ts config-catalog
/** Validated limits for titles, fields, listed automations, and admission. */
export interface FormConfig {
  /** Most characters in a title. The raw title and the trimmed title must both fit. At most 300. */
  readonly maxTitleChars: number
  /** Most characters in one field before trim. */
  readonly maxFieldChars: number
  /** Most configured fields, and most fields in one submission. */
  readonly maxFields: number
  /** Most automation ids stored on the form. */
  readonly maxAutomations: number
  /** Most submissions one member may start in one window, counting retries. */
  readonly maxSubmissionsPerWindow: number
  /** Length in milliseconds of the admission window. */
  readonly submissionWindowMs: number
  /** Most submissions one member may have running at once. */
  readonly maxConcurrentSubmissions: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-client-ui-space-views -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-computer-use-cua-driver-mcp -->
<a id="moonweaveaicantilune-experimental-computer-use-cua-driver-mcp"></a>

## `@moonweaveai/cantilune-experimental-computer-use-cua-driver-mcp`

- `inject`: `computerUse` · `tools`
- `refs`: [`McpClient`](../packages/mcp/mcp-client/src/index.ts)
- `source`: [`packages/experimental/computer-use-cua-driver-mcp/src/index.ts:20`](../packages/experimental/computer-use-cua-driver-mcp/src/index.ts)

```ts config-catalog
/** Installed executable and MCP connection overrides. */
export interface Config {
  /** Executable path or PATH command; defaults to `cua-driver`. */
  command: string
  /** Arguments passed without a shell; defaults to `['mcp']`. */
  args: string[]
  /** Per-call timeout in milliseconds; omission uses the MCP client's default. */
  toolCallTimeoutMs?: number
  /** Reconnection overrides; defaults to the MCP client's policy. */
  reconnect: McpClient.ReconnectConfig
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-computer-use-cua-driver-mcp -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-computer-use-env -->
<a id="moonweaveaicantilune-experimental-computer-use-env"></a>

## `@moonweaveai/cantilune-experimental-computer-use-env`

- `inject`: `agents` · `environments` · `environmentBindings` · `remoteHelper` · `computerUse` · `tools` · `systemPrompt`
- `source`: [`packages/experimental/computer-use-env/src/config.ts:6`](../packages/experimental/computer-use-env/src/config.ts)

```ts config-catalog
/** Deployment configuration of the environment desktop runtime. */
export interface Config {
  /** Display stack: Xvfb with XFCE (`x11`) or a headless Wayland compositor (`wayland`). */
  display: 'x11' | 'wayland'
  /**
   * X display name (`:99`) or Wayland socket name; both live only inside the environment.
   * An X display name must equal the display of the image's on-demand `display` service when it has one.
   */
  displayName: string
  /** Desktop width in pixels; ignored when the environment's own display serves the desktop. */
  width: number
  /** Desktop height in pixels; ignored when the environment's own display serves the desktop. */
  height: number
  /** Environment loopback port of the VNC server that exposes the desktop to takeover; unused when the environment serves VNC. */
  vncPort: number
  /** Directory inside the environment holding the session bus and Wayland sockets. */
  runtimeDir: string
  /** Input backend; absent selects `xdotool` for `x11` and `ydotool` for `wayland`. */
  inputBackend?: 'xdotool' | 'ydotool' | undefined
  /** Milliseconds without a desktop operation after which the display stack stops; the next operation starts it again. */
  idleStopMs: number
  /** Milliseconds for the display, window manager, and provider-owned VNC server to become ready. */
  startTimeoutMs: number
  /** Milliseconds between readiness probes. */
  pollIntervalMs: number
  /** Milliseconds allowed to confirm process exit after requesting termination. */
  stopGraceMs: number
  /** Milliseconds one command (capture, input, accessibility read) may run. */
  commandTimeoutMs: number
  /** Milliseconds `getApp` waits for a launched application to appear in the accessibility tree. */
  launchTimeoutMs: number
  /** Maximum accessibility nodes returned by one `getState`. */
  maxElements: number
  /** Maximum accessibility depth traversed by one `getState`. */
  maxDepth: number
  /** Largest command output accepted, in bytes; larger output fails the command. */
  maxOutputBytes: number
  /** Delay between typed characters, in milliseconds. */
  typeDelayMs: number
  /** Xvfb executable. */
  xvfbCommand: string
  /** Session bus executable. */
  dbusCommand: string
  /** Desktop session executable started on the X display. */
  sessionCommand: string
  /** VNC server executable for the X display. */
  vncCommand: string
  /** Screenshot executable for the X display (ImageMagick `import`). */
  captureCommand: string
  /** X input executable. */
  xdotoolCommand: string
  /** X11 client geometry executable. */
  xwininfoCommand: string
  /** X11 window properties executable. */
  xpropCommand: string
  /** Wayland compositor executable. */
  compositorCommand: string
  /** VNC server executable for the Wayland output. */
  waylandVncCommand: string
  /** Wayland screenshot executable. */
  grimCommand: string
  /** Wayland input executable. */
  ydotoolCommand: string
  /** Wayland input daemon executable. */
  ydotooldCommand: string
  /** Executable that launches a desktop entry by id. */
  launchCommand: string
  /** Python executable with the AT-SPI introspection bindings. */
  pythonCommand: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-computer-use-env -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-connectors -->
<a id="moonweaveaicantilune-experimental-connectors"></a>

## `@moonweaveai/cantilune-experimental-connectors`

- `inject`: `storageDomain` · `duties` · `tools`
- `source`: [`packages/experimental/connectors/src/config.ts:14`](../packages/experimental/connectors/src/config.ts)

```ts config-catalog
/** Settings of the connectors service as written in `cordis.yml`; omitted settings take the defaults in {@link resolveConnectorsConfig}. */
export interface ConfigInput {
  /** Whether the push listener binds. Off by default; accounts without a listener still sync by polling and start-up catch-up. */
  listener?: boolean | null
  /** Bind address of the listener; an IP literal. */
  listenHost?: string | null
  /** Bind port of the listener; `0` picks a free port. */
  listenPort?: number | null
  /** Largest accepted push body in bytes; larger pushes get 413. */
  maxPushBodyBytes?: number | null
  /** Deadline for reading one push request in milliseconds. */
  pushTimeoutMs?: number | null
  /** Largest size in UTF-8 bytes of one admitted event's serialized `data`. */
  maxDataBytes?: number | null
  /** Residents that receive connector events; empty routes by duty triggers alone. */
  residents?: string[] | null
  /** Seconds an event proposal stays valid for `connector_create_event`. */
  proposalTtlSeconds?: number | null
  /** Most event proposals held at once; the oldest is dropped past it. */
  maxProposals?: number | null
  /** Longest message body returned to the model, in UTF-16 code units. */
  maxBodyChars?: number | null
  /** Most results one search returns. */
  maxSearchResults?: number | null
  /** Deadline of one provider call in milliseconds. */
  httpTimeoutMs?: number | null
  /** Largest provider response body in bytes. */
  maxResponseBytes?: number | null
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-connectors -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-cua-macos -->
<a id="moonweaveaicantilune-experimental-cua-macos"></a>

## `@moonweaveai/cantilune-experimental-cua-macos`

- `inject`: `computerUse` · `tools` · `systemPrompt` · `subprocess` · `agents`
- `refs`: [`CuaConfig`](../packages/experimental/cua/src/index.ts)
- `source`: [`packages/experimental/cua-macos/src/index.ts:16`](../packages/experimental/cua-macos/src/index.ts)

```ts config-catalog
/** Native preparation, operation bounds, and profile-local application grants. */
export type Config = CuaConfig
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-cua-macos -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-deep-research -->
<a id="moonweaveaicantilune-experimental-deep-research"></a>

## `@moonweaveai/cantilune-experimental-deep-research`

- `inject`: `evidence`
- `source`: [`packages/experimental/deep-research/src/settings.ts:29`](../packages/experimental/deep-research/src/settings.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-deep-research`. */
export interface Config {
  /** Maximum planned sub-questions per research run across all BFS depths. */
  maxSubQuestions: number
  /** Maximum breadth-first expansion depth (1 runs initial sub-questions only; 2 adds one follow-up frontier). */
  maxDepth: number
  /** Maximum search hits inspected per sub-question per search backend. */
  maxBreadth: number
  /** Overall cap on deduplicated sources read in one research run. */
  maxSourcesPerRun: number
  /** Minimum distinct independent source origins required to mark a claim `supported`. */
  minIndependentSources: number
  /** Maximum claims extracted from one read source. */
  maxClaimsPerSource: number
  /** Maximum UTF-16 code units stored per source excerpt. */
  maxExcerptChars: number
  /** Maximum UTF-16 code units retained from one read page or parsed document. */
  maxDocumentChars: number
  /** Cooperative time budget for one research run, in milliseconds. */
  timeoutMs: number
  /** Scholarly backends queried during breadth-first search when `ctx.scholar` is mounted. */
  scholarSources: SearchableScholarSource[]
  /** Minimum deterministic support score in `(0, 1]` required for an excerpt to support a citing sentence. */
  citationSupportThreshold: number
  /** Minimum character length of content keywords evaluated by the citation verifier. */
  citationMinKeywordLength: number
  /** Minimum weighted score in `(0, 1]` required for a report to pass the cited-report rubric. */
  rubricPassScore: number
  /** Agent ceiling declared in the generated workflow template. */
  workflowMaxTotalAgents: number
  /** Subagent provider name declared in the generated workflow template. */
  subagentProvider: string
}

/** Subset of {@link ScholarSource} that supports `search()`. */
export type SearchableScholarSource = (typeof SEARCHABLE_SCHOLAR_SOURCES)[number]
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-deep-research -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-duty -->
<a id="moonweaveaicantilune-experimental-duty"></a>

## `@moonweaveai/cantilune-experimental-duty`

- `inject`: `storageDomain` · `residents` · `residentTriage` · `sessions` · `sessionPersistence`
- `source`: [`packages/experimental/duty/src/index.ts:66`](../packages/experimental/duty/src/index.ts)

```ts config-catalog
/** Configuration schema for the duty admission plugin. */
export interface Config {
  /** Minutes between automatic resident heartbeat triggers. */
  heartbeatMinutes: number
  /** Jitter in minutes applied to heartbeat trigger intervals. */
  heartbeatJitterMinutes: number
  /** Low-cost model route for stage 4 triage; empty resolves dynamically via configured models. */
  triageModel: string
  /** Maximum candidates in one triage turn. */
  triageBatchSize: number
  /** Maximum queued and active triage candidates across residents. */
  triagePendingLimit: number
  /** Maximum activations permitted globally per day across all duties and direct messages. */
  globalDailyActivationCap: number
  /** Maximum direct messages one resident takes per UTC day. */
  directMessagesPerDay: number
  /** Days after creation during which a new resident only posts digests. */
  digestOnlyDays: number
  /** Maximum concurrent open work threads per resident. */
  maxConcurrentThreads: number
  /** Retention days for duty admission ledger records. */
  ledgerRetentionDays: number
  /** Maximum relevant memory items to recall and inject on cold activation. */
  memoryRecallLimit: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-duty -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment -->
<a id="moonweaveaicantilune-experimental-environment"></a>

## `@moonweaveai/cantilune-experimental-environment`

- `inject`: `storageDomain`
- `source`: [`packages/experimental/environment/src/index.ts:67`](../packages/experimental/environment/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-environment`. */
export interface Config {
  /** Preference-ordered provider kinds probed for isolated requests (residents); never falls back to `'host'`. */
  providers: string[]
  /** Preference-ordered provider kinds probed for work Session requests (`profile: 'session'`). */
  sessionProviders: string[]
  /** Minutes an unleased running environment waits before automatic idle suspend. */
  idleSuspendMinutes: number
  /** Days a suspended environment is kept before it is destroyed (volumes retained). */
  destroyAfterDays: number
  /** Host-wide maximum count of concurrently running environments; the default admits 4 `env-gui` plus 6 `env-core`. */
  maxRunningEnvironments: number
  /** Host-wide maximum aggregate memory in MiB across running environments. */
  maxTotalMemoryMiB: number
  /** Maximum seconds a queued lease waits for host capacity before failing with `ENVIRONMENT_CAPACITY`. */
  leaseWaitSeconds: number
  /** Minutes a lazy GUI display stack stays idle before stopping. */
  guiIdleStopMinutes: number
  /** Milliseconds the helper waits between the terminate signal and the forced kill of an on-demand GUI service. */
  guiProcessGraceMs: number
  /** Default milliseconds exclusive human input waits for already-admitted agent operations to drain. */
  inputDrainTimeoutMs: number
  /** Optional default digest-pinned image reference used by `resolve()` for non-host providers. */
  defaultImage?: string | undefined
  /** Default virtual CPU count filled by `resolve()` when omitted from a request. */
  defaultCpus: number
  /** Default memory allocation (MiB) filled by `resolve()` when omitted from a request. */
  defaultMemoryMiB: number
  /** Default GPU count filled by `resolve()` when omitted from a request. */
  defaultGpus: number
  /** Default egress network posture filled by `resolve()` for isolated providers. */
  defaultEgressPosture: EgressPosture
  /** Action classes that `snapshotBeforeAction()` snapshots before; empty by default. */
  snapshotBeforeActions: SnapshotActionClass[]
  /** Minutes a failed destroy of an expired environment waits before the next attempt. */
  destroyRetryMinutes: number
  /** Resource metering into `ctx.budget`. */
  metering: {
    /** When `true`, CPU seconds, GPU seconds, and disk go to `ctx.budget`; load fails when `ctx.budget` is absent. */
    enabled: boolean
    /** Seconds between samples of a running environment. */
    intervalSeconds: number
  }
}

/** Egress network posture referenced by an environment. */
export type EgressPosture = 'balanced' | 'strict' | 'disabled'

/** One action class from {@link SNAPSHOT_ACTION_CLASSES}. */
export type SnapshotActionClass = (typeof SNAPSHOT_ACTION_CLASSES)[number]
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment-apple-container -->
<a id="moonweaveaicantilune-experimental-environment-apple-container"></a>

## `@moonweaveai/cantilune-experimental-environment-apple-container`

- `inject`: `environments`
- `refs`: [`HelperLaunch`](subsystems/ssh.zh.md)
- `source`: [`packages/experimental/environment-apple-container/src/index.ts:32`](../packages/experimental/environment-apple-container/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-environment-apple-container`. */
export interface Config {
  /** Path or command name of the Apple `container` CLI executable. */
  binaryPath: string
  /** Minimum Darwin kernel major version accepted by `probe()` (`25` corresponds to macOS 26). */
  minDarwinMajor: number
  /** Transport selection: `'auto'` uses `vsock` when available and falls back to `exec-stdio`. */
  transport: AppleContainerTransportPreference
  /** Guest vsock port where the helper accepts its administrative RPC channel. */
  vsockAdminPort: number
  /** Deadline in milliseconds for the hybrid-vsock host socket handshake. */
  vsockHandshakeTimeoutMs: number
  /** Absolute POSIX path of the remote helper entry inside container images. */
  helperPath: string
  /** Absolute POSIX path inside container images holding the helper's lowercase SHA-256 hex digest. */
  helperIntegrityPath: string
  /** Optional host-pinned lowercase SHA-256 of the helper entry; overrides reading `helperIntegrityPath`. */
  helperHash?: string
  /** Helper launch mode inside the container (`executable` or `node-script`). */
  helperLaunch: HelperLaunch
  /** Absolute POSIX default workspace directory inside the container. */
  workspace: string
  /** Mount container root filesystems read-only with a writable `/tmp` tmpfs. */
  readOnlyRootfs: boolean
  /** Host directory storing per-environment persistent volume subdirectories; omit to resolve under the user home. */
  volumesDirectory?: string
  /** Short host directory storing per-environment `/run/cantilune-helper` Unix socket mounts; omit for a per-user `/tmp` path. */
  socketDirectory?: string
  /** Default virtual CPU count applied when creating containers. */
  defaultCpus: number
  /** Default memory allocation in MiB applied when creating containers. */
  defaultMemoryMiB: number
  /** Deadline in milliseconds for control CLI commands (`--version`, `system status`, `create`, `start`, `delete`, `inspect`, `stats`). */
  commandTimeoutMs: number
  /** Graceful stop timeout in seconds passed to `container stop --time`. */
  stopTimeoutSeconds: number
  /** Grace period in milliseconds between `SIGTERM` and `SIGKILL` when terminating owned CLI child processes. */
  killGraceMs: number
  /** Maximum bytes captured from stdout or stderr of one control CLI invocation. */
  maxOutputBytes: number
  /** Administrative RPC request and teardown deadline in milliseconds passed to `@moonweaveai/cantilune-remote-helper`. */
  requestTimeoutMs: number
  /** Maximum JSON payload bytes per helper request or response. */
  maxFrameBytes: number
  /** Maximum concurrent ordinary helper RPC requests. */
  maxPending: number
  /** Remote helper heartbeat lease window in milliseconds. */
  leaseMs: number
}

/** Transport strategy used by {@link AppleContainerEnvironmentProvider.connect}. */
export type AppleContainerTransportPreference = 'auto' | 'vsock' | 'exec-stdio'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment-apple-container -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment-docker -->
<a id="moonweaveaicantilune-experimental-environment-docker"></a>

## `@moonweaveai/cantilune-experimental-environment-docker`

- `inject`: `environments`
- `source`: [`packages/experimental/environment-docker/src/config.ts:22`](../packages/experimental/environment-docker/src/config.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-environment-docker`. */
export interface Config {
  /** Engine Unix socket; empty reads `DOCKER_HOST` (`unix://` only) at load. */
  socketPath: string
  /** Engine API version prefix, `1.41` or newer; empty negotiates the Engine's own newest version from `/version`. */
  apiVersion: string
  /** Prefix of container, network, and volume names. */
  namePrefix: string
  /**
   * How helper data streams reach the Host. `sockets` bind-mounts an owner-only Host directory and dials Unix
   * sockets in it, which needs an Engine on the Host's own kernel (Linux). `admin-only` mounts no Host directory:
   * each stream runs through an Engine exec of the in-image helper's `stream-bridge` mode, so it works where
   * bind-mounted Unix sockets do not reach the Host (Colima, Docker Desktop, OrbStack, rootless Engines, Windows).
   * Empty selects `sockets` on Linux and `admin-only` elsewhere.
   */
  dataStreams: DataStreams | ''
  /**
   * Host directory for per-environment helper socket directories in `sockets` mode; empty uses
   * `<home>/.cantilune/environment-sockets`, which load creates with its missing parents as `0700`. An explicit path
   * must be absolute, owner-only (`0700`) when it exists, have an existing parent, and be short enough that the
   * longest helper socket path stays under the Unix limit (107 bytes on Linux, 103 on macOS); a VM Engine must share it.
   */
  socketRoot: string
  /**
   * Command that starts the in-image egress relay; the relay routes are appended as arguments. With `dataStreams: sockets` it
   * is the container's first process and reaches the Host's egress sockets through a bind mount. With `admin-only` it runs
   * in an Engine exec with `--tunnel --max-streams=<n> --window=<bytes>` before the routes and reaches the Host through
   * the exec's stdio.
   */
  relayCommand: string[]
  /** Maximum concurrent connections of one environment's egress tunnel (`admin-only` only); further connections are reset. */
  egressTunnelMaxStreams: number
  /** Bytes of data each side may have outstanding per tunnel connection (`admin-only` only); at least 16384. */
  egressTunnelWindowBytes: number
  /**
   * Restarts of an egress relay whose exec ended, one per `egressTunnelRestartDelayMs`, before the environment stops with a
   * typed failure; also the retries of its first start.
   */
  egressTunnelRestarts: number
  /** Pause in milliseconds before each egress relay restart. */
  egressTunnelRestartDelayMs: number
  /** Non-root user (and optional group) the helper and tools run as. */
  user: string
  /** In-container workspace path. */
  workspacePath: string
  /**
   * Mount a named volume of the environment at `workspaceVolumePath` so the workspace is writable over the read-only
   * root; a request volume for that path replaces it. The volume lives with the environment: kept on suspend,
   * removed when the environment is destroyed without keeping its volumes.
   */
  workspaceVolume: boolean
  /** In-container mount path of the default workspace volume. */
  workspaceVolumePath: string
  /** In-image helper path. */
  helperPath: string
  /** In-image helper SHA-256 file path. */
  helperIntegrityPath: string
  /**
   * `admin-only` only: in-image Node executable that runs the built-in stream bridge; empty runs the helper's own
   * `stream-bridge` mode, whose startup is far slower.
   */
  bridgeRuntime: string
  /**
   * `admin-only` only: milliseconds a stream bridge waits for the helper to close its socket after the Host ends an
   * input or control stream. After a stream closes, the Host waits up to twice this for the bridge exec to stop.
   */
  streamLingerMs: number
  /** `require` refuses rootful daemons at probe time. */
  rootlessDaemon: RootlessDaemonPolicy
  /** OCI runtime such as `runsc` or `kata`; empty selects the Engine default. */
  runtimeClass: string
  /** Pull and run platform; empty selects the Engine's own. */
  platform: DockerPlatform | ''
  /** `missing` pulls absent images; `never` fails instead. */
  pull: PullPolicy
  /** Device driver for GPU requests. */
  gpuDriver: string
  /** Device capabilities requested next to `gpu` (`compute`, `utility`, `video`, and so on); empty keeps the driver's defaults. */
  gpuCapabilities: string[]
  /** Maximum processes per container. Defaults to 768. */
  pidsLimit: number
  /** Writable tmpfs paths over the read-only root. */
  tmpfs: string[]
  /** Size of each tmpfs in MiB. */
  tmpfsSizeMiB: number
  /** Deadline of one Engine API request in milliseconds. */
  requestTimeoutMs: number
  /** Deadline of one image pull in milliseconds. */
  pullTimeoutMs: number
  /** Seconds a container gets to stop before it is killed. */
  stopTimeoutSeconds: number
  /** Maximum JSON payload bytes per helper frame. */
  maxFrameBytes: number
  /** Maximum concurrent ordinary helper requests. */
  maxPending: number
  /** Helper lease in milliseconds. */
  leaseMs: number
}

/** How helper data streams (process, terminal, and PTC output) reach the Host. */
export type DataStreams = 'sockets' | 'admin-only'

/** Whether a rootful Engine daemon is acceptable. */
export type RootlessDaemonPolicy = 'any' | 'require'

/** Platforms the Engine can be asked to pull and run. */
export type DockerPlatform = 'linux/amd64' | 'linux/arm64'

/** Image acquisition policy. */
export type PullPolicy = 'missing' | 'never'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment-docker -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment-egress -->
<a id="moonweaveaicantilune-experimental-environment-egress"></a>

## `@moonweaveai/cantilune-experimental-environment-egress`

- `inject`: `storageDomain` · `credentials`
- `refs`: [`EgressPosture`](../packages/experimental/environment/src/index.ts)
- `source`: [`packages/experimental/environment-egress/src/config.ts:70`](../packages/experimental/environment-egress/src/config.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-environment-egress`. */
export interface Config {
  /** Default egress posture applied by `resolve()` (`'balanced'`; tainted turns switch to `'strict'`). */
  posture: EgressPosture
  /** Host directory holding per-environment gateway Unix sockets; empty uses `$XDG_RUNTIME_DIR` or tmpdir. */
  socketRoot: string
  /** In-container directory where the per-environment socket directory is mounted. */
  containerSocketDirectory: string
  /** Hostname exposed in container `/etc/hosts` (as `127.0.0.1`) for HTTP gateway access. */
  gatewayHostname: string
  /** Loopback TCP port inside the environment where the relay serves the forward proxy. */
  containerProxyPort: number
  /** Whether to run a per-environment DNS forwarder enforcing domain policy. */
  dnsForwarderEnabled: boolean
  /** Loopback UDP port inside the environment where the relay serves the DNS forwarder. */
  containerDnsPort: number
  /** Loopback TCP port inside the environment where the relay serves the credential gateway and git remotes. */
  containerGatewayPort: number
  /** TTL in seconds of DNS answers returned by the forwarder; kept short so answers do not outlive policy changes. */
  dnsTtlSeconds: number
  /** Maximum byte length of one RFC 1035 DNS message accepted by the DNS stream forwarder. */
  dnsMaxMessageBytes: number
  /** Maximum buffered unread or outgoing bytes per DNS forwarder connection. */
  dnsMaxPendingBytes: number
  /** Maximum concurrent in-flight DNS queries per connection. */
  dnsMaxInFlightPerSocket: number
  /** Maximum concurrent connections accepted by one environment's DNS forwarder. */
  dnsMaxConnections: number
  /** Domain patterns permitted under `'strict'` posture and during tainted turns. */
  strictAllowDomains: string[]
  /** Additional domain patterns permitted under untainted `'balanced'` posture. */
  balancedAllowDomains: string[]
  /** Domain patterns where plain HTTP writes other than `GET`, `HEAD`, and `OPTIONS` are permitted under `'balanced'`. */
  balancedWriteDomains: string[]
  /** Globally denied domain patterns (deny always takes precedence over allow). */
  denyDomains: string[]
  /** Whether untainted `'balanced'` posture allows plain HTTP `GET`, `HEAD`, and `OPTIONS` to non-denied public domains. */
  balancedAllowGeneralHttpRead: boolean
  /** TCP destination ports permitted by the forward proxy. */
  allowedPorts: number[]
  /** Deadline in milliseconds for upstream gateway and forward-proxy connections. */
  upstreamTimeoutMs: number
  /** Deadline in milliseconds for reading the initial TLS ClientHello or HTTP request header. */
  handshakeTimeoutMs: number
  /** Maximum bytes buffered while inspecting a TLS ClientHello for SNI. */
  maxClientHelloBytes: number
  /** Maximum request body bytes accepted by the credential gateway. */
  maxGatewayBodyBytes: number
  /** Largest request body read after the forward proxy or gateway refuses a request; the connection then closes. */
  deniedBodyDrainBytes: number
  /** Deadline in milliseconds for reading the body of a refused request. */
  deniedBodyDrainTimeoutMs: number
  /** Host-only CA certificates (PEM) trusted when the gateway dials configured HTTPS upstreams, for private enterprise CAs. */
  upstreamCaPems: string[]
  /** Maximum retained in-memory audit events per service instance. */
  maxAuditEntries: number
  /** Reverse-proxy credential services keyed by `/<service>` route segment. */
  services: Record<string, GatewayServiceInput>
  /** Git remotes the gateway reverse-proxies at `/<name>/...` with the credential added Host-side, keyed by route segment. */
  gitServices: Record<string, GitCredentialServiceInput>
}

/** One reverse-proxy service configured on the Host credential gateway (unvalidated input). */
export interface GatewayServiceInput {
  /** Upstream HTTPS base URL (for example `'https://api.openai.com/v1'`). */
  upstream: string
  /** Name of the `ctx.credentials` reference resolved per request. */
  credentialRef: string
  /** Rule describing how the resolved secret is attached to the upstream request. */
  inject: CredentialInjectionRule
  /**
   * Principals allowed to invoke this service by default. Each entry is `<owner.kind>:<owner.id>` of the environment's
   * owner (for example `resident:researcher-1`), or the `agentId` given to `attach()`.
   */
  allowedAgents: string[]
  /** Optional list of permitted HTTP methods (uppercase); omitted allows standard methods. */
  allowedMethods?: string[]
  /** Additional request header names stripped from container requests before forwarding. */
  stripRequestHeaders?: string[]
  /** Whether writes (`POST`, `PUT`, `PATCH`, `DELETE`) remain allowed during tainted turns; defaults to `false`. */
  allowWriteWhenTainted?: boolean
}

/** One git remote served through the Host credential gateway (unvalidated input). */
export interface GitCredentialServiceInput {
  /** Target git hostname (for example `'github.com'`). */
  host: string
  /** Optional repository path prefix; the service serves only repositories at or below it. */
  pathPrefix?: string
  /** Name of the `ctx.credentials` reference resolved per request. */
  credentialRef: string
  /** HTTP Basic username the gateway pairs with the resolved secret upstream (defaults to `'x-access-token'`). */
  username?: string
  /**
   * Principals permitted to use this remote. Each entry is `<owner.kind>:<owner.id>` of the environment's owner
   * (for example `resident:researcher-1`), or the `agentId` given to `attach()`.
   */
  allowedAgents: string[]
  /** Whether git requests are still forwarded during tainted turns; defaults to `false` because a push and a fetch share one service. */
  allowWhenTainted?: boolean
}

/** How the credential gateway injects a resolved secret into an outbound upstream request. */
export type CredentialInjectionRule =
  | {
    /** Inject the credential into a single HTTP request header. */
    kind: 'header'
    /** Lowercase or mixed-case HTTP header name (for example `'Authorization'` or `'x-api-key'`). */
    name: string
    /** Optional literal prefix placed before the secret (for example `'Bearer '`). */
    prefix?: string
  }
  | {
    /** Inject the credential as a URL query parameter on the upstream request. */
    kind: 'query'
    /** Query parameter name appended to the upstream URL. */
    param: string
  }
  | {
    /** Inject the credential as HTTP Basic authentication with a configured username. */
    kind: 'basic'
    /** Username paired with the secret password in the Basic header. */
    username: string
  }
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment-egress -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment-images -->
<a id="moonweaveaicantilune-experimental-environment-images"></a>

## `@moonweaveai/cantilune-experimental-environment-images`

- `source`: [`packages/experimental/environment-images/src/index.ts:40`](../packages/experimental/environment-images/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-environment-images`. */
export interface Config {
  /** Absolute path of `images.json`; SBOM files are read from its directory. */
  catalogPath: string
  /** Registry prefix joined to catalog references; empty keeps `cantilune/<name>@sha256:...`. */
  registry: string
  /** Platforms every catalog image must provide; the first is the default for `resolve()`. */
  platforms: ImagePlatform[]
  /** Location of the shared per-owner cache volume. */
  cache: CacheConfig
  /** Evidence recording of documents parsed by the `env-docparse-*` images. */
  documentParsing: DocumentParsingConfig
}

/** OCI platform an image variant runs on. */
export type ImagePlatform = (typeof IMAGE_PLATFORMS)[number]

/** Cache location settings. */
export interface CacheConfig {
  /** Logical name of the per-owner cache volume; the environment service appends the owner suffix at provision. */
  readonly volumeName: string
  /** Absolute mount path inside the environment. */
  readonly mountPath: string
  /** Subdirectory of the mount used by `uv`. */
  readonly uvDir: string
  /** Subdirectory of the mount used by `pixi`. */
  readonly pixiDir: string
}

/** Settings of the document-parsing evidence hook. */
export interface DocumentParsingConfig {
  /** Name the MCP client plugin gives the document-parsing server; its `parse_document` results are recorded as evidence sources. */
  serverName: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment-images -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment-ssh -->
<a id="moonweaveaicantilune-experimental-environment-ssh"></a>

## `@moonweaveai/cantilune-experimental-environment-ssh`

- `inject`: `environments`
- `refs`: [`SshConnectionConfig`](#moonweaveaicantilune-ssh)
- `source`: [`packages/experimental/environment-ssh/src/index.ts:26`](../packages/experimental/environment-ssh/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-environment-ssh`. */
export interface Config {
  /** SSH host aliases bound as environments, keyed by the OpenSSH alias; at least one entry. */
  aliases: Record<string, SshAliasConfig>
}

/**
 * Deployment-owned SSH identity, installed helper, and compute offer for one alias.
 */
export type SshAliasConfig = SshAliasConnectionConfig & {
  /**
   * GPUs the remote host offers to the environments bound to this alias; absent means none. An
   * environment may request at most this many, and the provider refuses a larger request when
   * the environment is created. The host's GPUs are shared by every environment bound to the alias.
   */
  gpus?: number
}

/**
 * Connection fields of one alias: the `@moonweaveai/cantilune-ssh` connection fields except `host`,
 * which is the alias itself. This is what a helper link receives.
 */
export type SshAliasConnectionConfig = Omit<SshConnectionConfig, 'host'>
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-environment-ssh -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-evidence -->
<a id="moonweaveaicantilune-experimental-evidence"></a>

## `@moonweaveai/cantilune-experimental-evidence`

- `inject`: `storageDomain`
- `source`: [`packages/experimental/evidence/src/index.ts:67`](../packages/experimental/evidence/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-evidence`. */
export interface Config {
  /** Longest accepted claim text, in UTF-16 code units. */
  maxClaimTextChars: number
  /** Longest accepted source excerpt, in UTF-16 code units. */
  maxExcerptChars: number
  /** Longest accepted source locator, in UTF-16 code units. */
  maxLocatorChars: number
  /** Longest accepted section, figure, seed, or command text, in UTF-16 code units. */
  maxFieldChars: number
  /**
   * Absolute POSIX path prefixes (such as `/workspace`) that `file` and `dataset` locators may start with
   * because they name paths inside an agent environment; any other absolute path is refused as a Host path.
   */
  agentPathPrefixes: string[]
  /**
   * Case-insensitive names that refuse a URL locator carrying them as query or fragment parameters and whose values are
   * replaced with `[REDACTED]` in run commands, as `NAME=value` assignments and `--name value` arguments.
   */
  sensitiveParams: string[]
  /** Claims `evidence_query` lists when the call omits `limit`. */
  defaultQueryLimit: number
  /** Most claims one `evidence_query` may list. */
  maxQueryLimit: number
  /** Characters of claim text `evidence_query` shows per listed claim. */
  queryTextChars: number
  /** Most sources one `evidence_add` may cite and one `evidence_verify` may check. */
  maxToolSources: number
  /** Cooperative time budget of one `evidence_verify`, in milliseconds. */
  verifyTimeoutMs: number
  /** Largest file or rerun metrics artifact `evidence_verify` reads, in bytes. */
  maxVerifyBytes: number
  /** Most source characters `evidence_verify` converts from one fetched page. */
  maxVerifyChars: number
  /** OCI image repository paired with `run.imageDigest` for branch-environment reruns when no existing environment carries that digest. */
  rerunImageRepository: string
  /** Workspace-relative or environment path of the metrics artifact hashed after a branch-environment rerun. */
  rerunMetricsPath: string
  /** Milliseconds the environment helper waits between terminating a rerun process and killing it. */
  rerunGraceMs: number
  /** Maximum stdout/stderr bytes retained per stream during a branch-environment rerun. */
  rerunOutputMaxBytes: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-evidence -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-evolve -->
<a id="moonweaveaicantilune-experimental-evolve"></a>

## `@moonweaveai/cantilune-experimental-evolve`

- `inject`: `evidence`
- `source`: [`packages/experimental/evolve/src/index.ts:113`](../packages/experimental/evolve/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-evolve`. */
export interface Config {
  /** Hard cap on evolution generations per run. */
  maxGenerations: number
  /** Hard cap on total candidate evaluations (including seed) per run. */
  maxEvaluations: number
  /** Hard cap on cumulative proposer spend in US dollars per run. */
  maxCostUsd: number
  /** Relative POSIX path inside the environment where the population store JSON is persisted. */
  populationPath: string
  /** Number of islands partitioned in the diversity archive. */
  islandCount: number
  /** Maximum elites retained per island-and-feature niche. */
  elitesPerNiche: number
  /** Maximum candidates retained in persisted population history (elites and ancestors are always kept). */
  maxPopulationSize: number
  /** Proposals attempted per generation. */
  proposalsPerGeneration: number
  /** Generations between cross-island elite sharing during parent selection. */
  migrationInterval: number
  /** Deterministic measurement configuration (`perf stat`, cgroup/time peak RSS, repetitions, tolerances, and weights). */
  measure: MeasureConfig
  /** Milliseconds before an evaluation subprocess is terminated. */
  processTimeoutMs: number
  /** Milliseconds a terminated subprocess has to exit cleanly. */
  processGraceMs: number
  /** Bytes of each subprocess output stream retained from the tail. */
  maxOutputBytes: number
  /** Largest file read from the environment, in bytes. */
  maxFileBytes: number
  /** Largest candidate patch accepted from a proposer, in UTF-8 bytes. */
  maxDiffBytes: number
  /** Registered subagent provider that runs proposer activations in this process. */
  subagentProvider: string
  /** Model provider route of the diff proposer; empty with empty `proposerModel` leaves model proposing unconfigured. */
  proposerProvider: string
  /** Model id of the diff proposer. */
  proposerModel: string
}

/** Deployment measurement configuration nested under `measure`. */
export interface MeasureConfig {
  /** Program and arguments that wrap a benchmark with `perf stat` instruction counting. */
  perfCommand: string[]
  /** Absolute POSIX path to cgroup v2 `memory.peak` inside the environment; empty string disables direct cgroup file lookup. */
  cgroupMemoryPeakPath: string
  /** Fallback command (such as `/usr/bin/time -v`) used to capture peak RSS when cgroup `memory.peak` is unavailable. */
  timeCommand: string[]
  /** Repeated benchmark executions per candidate used for stability verification (at least 2). */
  repetitions: number
  /** Maximum relative spread `(max - min) / median` accepted for instruction counts, in `(0, 1]`. */
  instructionToleranceRatio: number
  /** Maximum relative spread `(max - min) / median` accepted for peak RSS bytes, in `(0, 1]`. */
  rssToleranceRatio: number
  /** Positive weight applied to normalized instruction count in the composite score. */
  instructionWeight: number
  /** Non-negative weight applied to normalized peak RSS bytes in the composite score. */
  rssWeight: number
  /** Optional non-negative secondary weight applied to wall-clock time; never used alone. */
  wallClockWeight: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-evolve -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-harness-learning -->
<a id="moonweaveaicantilune-experimental-harness-learning"></a>

## `@moonweaveai/cantilune-experimental-harness-learning`

- `refs`: [`TraceConfig`](../packages/experimental/bench/src/index.ts)
- `source`: [`packages/experimental/harness-learning/src/index.ts:66`](../packages/experimental/harness-learning/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-harness-learning`. */
export interface Config {
  /** Thresholds used when mining Session logs with the bench deterministic trace graders. */
  traceThresholds: TraceConfig
  /** Largest accepted pass-rate drop on the regression set, in `[0, 1]`; `0` requires zero regressions. */
  regressionTolerance: number
  /** Smallest required pass-rate or score gain on the extracted eval set, in `(0, 1]`. */
  minEvalImprovement: number
  /** Maximum incidents returned by one mining pass. */
  maxMinedIncidents: number
  /** Maximum eval cases extracted in one pass. */
  maxEvalCases: number
  /** Allowed relative POSIX path prefixes for skill or charter prompt edits; loop, plugin, and code paths are refused. */
  allowedTargetPrefixes: string[]
  /** Registered subagent provider that runs the learner in this process. */
  subagentProvider: string
  /** Model provider route of the learner subagent; empty with an empty `learnerModel` leaves it unconfigured. */
  learnerProvider: string
  /** Model id of the learner subagent. */
  learnerModel: string
  /** Optional default `ctx.bench` regression suite id. */
  regressionSuite: string
  /** Milliseconds an inbox approval request may wait before expiring. */
  approvalTimeoutMs: number
  /** Maximum stored notifications inspected when mining negative intervention feedback. */
  feedbackLookupLimit: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-harness-learning -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-heartbeat -->
<a id="moonweaveaicantilune-experimental-heartbeat"></a>

## `@moonweaveai/cantilune-experimental-heartbeat`

- `inject`: `storageDomain` · `residents` · `duties`
- `source`: [`packages/experimental/heartbeat/src/index.ts:46`](../packages/experimental/heartbeat/src/index.ts)

```ts config-catalog
/** Deployment configuration of the heartbeat plugin. Charter sections override the first four fields per resident. */
export interface Config {
  /** Minutes between ticks of a resident whose charter section omits the interval. */
  intervalMinutes: number
  /** Maximum jitter in minutes; must be below the interval. */
  jitterMinutes: number
  /** IANA time zone of a charter section that names none. */
  timeZone: string
  /** Share in [0, 1] of the daily cost and token limits that idle ticks may spend when a charter section omits it. */
  idleBudgetShare: number
  /** Daily idle cap per resident in US dollars; absent leaves the charter share as the only bound. */
  dailyIdleCapUsd?: number | undefined
  /** Largest number of agenda items one tick carries. */
  maxAgendaItems: number
  /** Estimated tokens of the compiled memory bundle in a tick. */
  contextTokenBudget: number
  /** Candidate facts and episodes the memory compile considers. */
  memoryLimit: number
  /** Longest working-notes excerpt in a tick, in characters. */
  notesMaxChars: number
  /** Local `HH:MM` after which the daily retrospective is due. */
  reflectAfter: string
  /** Days that stored ticks are kept. */
  retentionDays: number
  /** Longest retrospective stored as an episode summary, in characters. */
  episodeMaxChars: number
  /** Topic hint of heartbeat events; the heartbeat duty's topic key template reads it as `{topicHint}`. */
  topicHint: string
  /** Optional custom lowercase kebab-case agenda classes registered after the five built-in classes. */
  customAgendaClasses: string[]
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-heartbeat -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-human-inbox -->
<a id="moonweaveaicantilune-experimental-human-inbox"></a>

## `@moonweaveai/cantilune-experimental-human-inbox`

- `inject`: `storageDomain` · `residents` · `residentBindings`
- `source`: [`packages/experimental/human-inbox/src/index.ts:60`](../packages/experimental/human-inbox/src/index.ts)

```ts config-catalog
/** Configuration of the human inbox plugin. */
export interface Config {
  /** Phrases (case-insensitive) that make an `approval` item be rejected at post. */
  urgencyPhrases: string[]
  /** Minutes after which an unanswered approval from the answerer expires and is rejected. */
  approvalTtlMinutes: number
  /** Seconds between expiry sweeps of open items. */
  expirySweepSeconds: number
  /** Minutes an approved continuation of a suspended activation stays usable; unused after that, it closes. */
  continuationGrantMinutes: number
  /** Records an audit stream read returns when its query sets no `limit`. */
  auditPageSize: number
  /** Absolute paths inside environments; an audit record may name a path under one (a takeover's touched files), unlike a Host path. */
  auditEnvironmentPathRoots: string[]
  /** Days an audit stream record is kept before the expiry sweep removes it; absent keeps every record. The newest record always stays. */
  auditRetentionDays?: number | undefined
  /** Principals that receive approvals of a resident whose charter escalation names no human. */
  fallbackApprovers: string[]
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-human-inbox -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-inspector -->
<a id="moonweaveaicantilune-experimental-inspector"></a>

## `@moonweaveai/cantilune-experimental-inspector`

- `inject`: `webServer` · `connection`
- `source`: [`packages/experimental/inspector/src/index.ts:66`](../packages/experimental/inspector/src/index.ts)

```ts config-catalog
/** Host plugin configuration. Fetch capture is enabled by default. */
export interface Config extends Omit<InspectorOptions, 'clientOrigins'> {
  /** Browser origins allowed to open the Client ingest WebSocket. */
  clientOrigins?: string[]
}

/** User-facing Host options; every memory and lifecycle bound is configurable. */
export interface InspectorOptions {
  /** Loopback address used by the Worker HTTP and WebSocket endpoint. */
  readonly host?: '127.0.0.1'
  /** First port to bind; occupied ports advance until one is available. */
  readonly port?: number
  /** Additional exact browser origins admitted to the Client ingest socket. */
  readonly clientOrigins?: readonly string[]
  /** Whether to observe calls made through the current global fetch function. */
  readonly captureFetch?: boolean
  /** Maximum request-body prefix retained for one fetch. */
  readonly maxRequestBodyBytes?: number
  /** Maximum response-body prefix retained for one fetch. */
  readonly maxResponseBodyBytes?: number
  /** Maximum raw bytes encoded into one body observation. */
  readonly maxBodyChunkBytes?: number
  /** Maximum total request and response body bytes retained by the Worker. */
  readonly maxJournalBytes?: number
  /** Maximum active and completed fetch requests retained by the Worker. */
  readonly maxRetainedRequests?: number
  /** Maximum encoded bytes accepted in one source transport frame. */
  readonly maxSourceFrameBytes?: number
  /** Maximum observation records accepted in one source batch. */
  readonly maxSourceRecordsPerFrame?: number
  /** Maximum records waiting in one producer queue. */
  readonly maxQueuedRecords?: number
  /** Maximum encoded bytes waiting in one producer queue. */
  readonly maxQueuedBytes?: number
  /** Maximum time allowed for the Worker to become ready. */
  readonly startupTimeoutMs?: number
  /** Grace period before a stopping Worker is terminated. */
  readonly stopTimeoutMs?: number
  /** Initial upper bound for randomized Client reconnect delay. */
  readonly clientReconnectBaseMs?: number
  /** Maximum upper bound for randomized Client reconnect delay. */
  readonly clientReconnectMaxMs?: number
  /** Deadline for one Worker-to-Client Runtime or Sources request. */
  readonly clientRuntimeTimeoutMs?: number
  /** Deadline for one non-CDP semantic query. */
  readonly queryTimeoutMs?: number
  /** Maximum live object handles retained per Client Runtime session. */
  readonly maxClientRuntimeObjects?: number
  /** Maximum descriptors returned by one Client property request. */
  readonly maxClientRuntimeProperties?: number
  /** Maximum encoded bytes read for one Client script or source map. */
  readonly maxClientSourceBytes?: number
  /** Maximum Context and Fiber nodes retained in one realm snapshot. */
  readonly maxCordisNodes?: number
  /** Disconnected Cordis snapshots retained after their live realm closes. */
  readonly maxDisconnectedCordisTrees?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-inspector -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-intervention -->
<a id="moonweaveaicantilune-experimental-intervention"></a>

## `@moonweaveai/cantilune-experimental-intervention`

- `inject`: `storageDomain` · `tools` · `residentCharters` · `humanInbox`
- `refs`: `HeartbeatWindow` (`@moonweaveai/cantilune-experimental-resident/types`)
- `source`: [`packages/experimental/intervention/src/config.ts:13`](../packages/experimental/intervention/src/config.ts)

```ts config-catalog
/** Deployment configuration. Every tunable of the policy lives here. */
export interface Config {
  /** Most immediate messages one human receives per local day. */
  dailyInterruptions: number
  /** Local `HH:MM` times at which pending messages are posted as one brief per resident. */
  digestTimes: string[]
  /** IANA zone in which quiet hours, digest times and the daily budget are read. */
  timeZone: string
  /** Windows in which an immediate message costs `quietCost`; a context source may replace them per human. */
  quietHours: HeartbeatWindow[]
  /** Threshold a resident and class start with: a message is delivered now when its score exceeds it. */
  baseThreshold: number
  /** Lowest threshold feedback can reach. */
  thresholdMin: number
  /** Highest threshold feedback can reach. */
  thresholdMax: number
  /** Largest change of a threshold from one rating. */
  thresholdStep: number
  /** Cost of an immediate message inside quiet hours. */
  quietCost: number
  /** Cost of an immediate message inside a focus block. */
  focusCost: number
  /** Cost per message already delivered to the human today. */
  sentCost: number
  /** Cost of an immediate message when the human is certain to reject it; scales with the calibrated rejection probability. */
  rejectCost: number
  /** Acceptance probability assumed before any rating. */
  acceptancePrior: number
  /** Weight of that assumption, counted as this many ratings. */
  acceptancePriorWeight: number
  /** Smallest `value * urgency * confidence` that is worth a digest entry; lower messages are dropped. */
  digestMinSignal: number
  /** Channel threads that receive urgent immediate messages; needs `@moonweaveai/cantilune-experimental-channels`. */
  channelThreads: string[]
  /** Smallest urgency that sends an immediate message to the channel threads when the human is not active. */
  channelMinUrgency: number
  /** Smallest urgency that sends to the channel threads inside quiet hours. */
  quietOverrideUrgency: number
  /** Most messages one brief lists; the rest stay pending for the next digest. */
  digestMaxEntries: number
  /** Days that stored notifications are kept. */
  retentionDays: number
  /** Longest notification title in characters. */
  titleMaxChars: number
  /** Longest notification body in characters. */
  bodyMaxChars: number
  /** Most evidence entries of one notification. */
  evidenceMaxItems: number
  /** Longest evidence entry in characters. */
  evidenceMaxChars: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-intervention -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-mcp-apps-host -->
<a id="moonweaveaicantilune-experimental-mcp-apps-host"></a>

## `@moonweaveai/cantilune-experimental-mcp-apps-host`

- `inject`: `tools` · `attachments` · `typert` · `sessionController` · `sessionProjections` · `agents`
- `source`: [`packages/experimental/mcp-apps-host/src/index.ts:43`](../packages/experimental/mcp-apps-host/src/index.ts)

```ts config-catalog
/** Deployment configuration of the MCP Apps host. */
export interface Config {
  /** MCP server names allowed to supply apps, or `'*'` for every configured server. */
  servers: '*' | string[]
  /** Largest accepted app HTML document, in bytes. */
  maxResourceBytes: number
  /** Most apps stored from one tool result. */
  maxResourcesPerCall: number
  /** Largest tool result returned to an app, measured as its JSON text in bytes. */
  maxCallResultBytes: number
  /** Longest accepted session id, call id, resource URI, and tool name in an app request, in characters. */
  maxIdentityChars: number
  /** Largest accepted tool arguments from an app, measured as their JSON text in bytes. */
  maxCallArgumentBytes: number
  /** Most tool calls one app may have running at once; further calls are refused. */
  maxConcurrentCalls: number
  /** Most tool calls one app may start within `callWindowMs`; further calls are refused. */
  maxCallsPerWindow: number
  /** Length of the call-rate window, in milliseconds; also the window in which repeated refusals share one Session record. */
  callWindowMs: number
  /**
   * Run app-requested tools although no approval service is mounted. When false, the host does not load without
   * `approval` and refuses app calls while it is absent.
   */
  allowUnapprovedCalls: boolean
  /** Smallest app frame height, in CSS pixels. */
  frameMinHeight: number
  /** App frame height before the app reports its own, in CSS pixels. */
  frameInitialHeight: number
  /** Largest app frame height, in CSS pixels. */
  frameMaxHeight: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-mcp-apps-host -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-media -->
<a id="moonweaveaicantilune-experimental-media"></a>

## `@moonweaveai/cantilune-experimental-media`

- `inject`: `storageDomain` · `attachments` · `tools`
- `source`: [`packages/experimental/media/src/config.ts:13`](../packages/experimental/media/src/config.ts)

```ts config-catalog
/** Deployment settings of the media plugin. */
export interface Config {
  /** Id of the registered provider that serves every call. Required: the plugin refuses to load without it. */
  provider: string
  /** Model ids per operation. */
  models: ModelChoices
  /** Most images one call may request. */
  maxCount: number
  /** Longest prompt or speech text, in characters. */
  maxTextChars: number
  /** Highest estimated cost of one call, in US dollars. A dearer call is refused before the provider runs. */
  maxJobCostUsd: number
  /** Names of private persons the deployment refuses to depict. Matched case-insensitively against prompts. */
  refuseNamedPersons: string[]
}

/** Model ids chosen per operation. An absent operation takes the first model of the provider that serves it. */
export type ModelChoices = Readonly<Partial<Record<MediaOperation, string>>>

/** One operation of `ctx.media`. */
export type MediaOperation = (typeof MEDIA_OPERATIONS)[number]
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-media -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-media-comfyui -->
<a id="moonweaveaicantilune-experimental-media-comfyui"></a>

## `@moonweaveai/cantilune-experimental-media-comfyui`

- `inject`: `media` · `environments` · `remoteHelper`
- `source`: [`packages/experimental/media-comfyui/src/config.ts:10`](../packages/experimental/media-comfyui/src/config.ts)

```ts config-catalog
/** Deployment settings of the ComfyUI provider. */
export interface Config {
  /** Id of the environment that runs the ComfyUI server. Required: the plugin refuses to load without it. */
  environment: string
  /** Provider id that the `media` config selects. */
  providerId: string
  /** Numeric loopback address of the server inside the environment. */
  host: string
  /** TCP port of the server inside the environment. */
  port: number
  /** Executable inside the environment that runs the relay source (`node`). */
  relayCommand: string
  /** Milliseconds a relay process may take to exit before it is abandoned. */
  relayGraceMs: number
  /** Most relay processes one job keeps open at once. */
  maxConnections: number
  /** Absolute directory of workflow template files; absent selects the templates this package ships. */
  templateDirectory?: string | undefined
  /** Milliseconds between checks of a submitted workflow. */
  pollIntervalMs: number
  /** Milliseconds one HTTP request may take. */
  requestTimeoutMs: number
  /** Milliseconds a job may take from submission to its last output, excluding cancellation cleanup. */
  jobTimeoutMs: number
  /** Largest HTTP response body accepted from the server, in bytes. */
  maxOutputBytes: number
  /** Largest input image uploaded to the server, in bytes. */
  maxUploadBytes: number
  /** Price of one generated image in millionths of a US dollar. */
  imageMicros: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-media-comfyui -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-memory-sqlite -->
<a id="moonweaveaicantilune-experimental-memory-sqlite"></a>

## `@moonweaveai/cantilune-experimental-memory-sqlite`

- `source`: [`packages/experimental/memory-sqlite/src/index.ts:90`](../packages/experimental/memory-sqlite/src/index.ts)

```ts config-catalog
/** Provider configuration. */
export interface Config {
  /** Explicit Harness home; omitted follows `DSH_HOME`, then `~/.dsh`. */
  dshHome?: string
  /**
   * SQLite file. A relative path resolves below the Harness home, an absolute path is used as given, and `:memory:`
   * opens an in-process database. Defaults to `memory/memory.sqlite`.
   */
  path?: string
  /** SQLite journal mode; `wal` suits local disks and the others suit filesystems without shared memory. Defaults to `wal`. */
  journalMode?: JournalMode
  /** Factor in [0, 1] applied to the score of `untrusted` facts at recall. Defaults to 0.3. */
  untrustedRecallWeight?: number
  /**
   * `nightly` runs the cron job below; `external` starts no job and leaves consolidation to callers of `maintain`, such
   * as a heartbeat. Defaults to `nightly`.
   */
  consolidationMode?: ConsolidationMode
  /** Five-field cron rule for the nightly consolidation of every resident. Defaults to `0 3 * * *`. */
  consolidationCron?: string
  /** IANA time zone that `consolidationCron` is evaluated in. Defaults to `UTC`. */
  consolidationTimeZone?: string
  /** Characters per estimated token when `compile` measures statements and summaries against its budget. Defaults to 4. */
  charsPerToken?: number
  /** Longest notes snapshot, in UTF-16 code units. Defaults to 65536. */
  maxNotesChars?: number
  /** Maximum candidates each of the text and vector indexes contributes to one recall. Defaults to 200. */
  candidateLimit?: number
  /** Age in days at which the recency term of the recall blend halves. Defaults to 30. */
  recencyHalfLifeDays?: number
  /** A fact must be created and last recalled at least this many days before the pass to decay. Defaults to 60. */
  decayAfterDays?: number
  /** Factor in [0.01, 1] multiplied into a decaying fact's recall weight at each decay. Defaults to 0.5. */
  decayFactor?: number
  /**
   * A fact decays at most once in this many hours, however often passes run, so recall ranking does not depend on how
   * often a scheduler calls `maintain`. Defaults to 20, which lets a nightly pass decay every night despite clock
   * changes of an hour or two.
   */
  decayIntervalHours?: number
  /** Lowest recall weight decay reaches, in [0.01, 1]. Defaults to 0.1. */
  decayFloor?: number
  /** Minimum name similarity for alias discovery supported by two distinct, alone-attributable statements. Defaults to 0.85. */
  aliasSimilarity?: number
  /** Enable logged self-summary maintenance turns; requires jobs and resident maintenance services. */
  consolidationSummary?: ConsolidationSummaryConfig | undefined
  /** Enables the vector index through the named model route; omitted, no vector table exists. */
  embedding?: EmbeddingConfig | undefined
}

/** Supported SQLite journal modes; `wal` is the default and the others serve filesystems without shared memory. */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'

/**
 * Who runs idle-time consolidation: the provider's own cron job (`nightly`) or a scheduler that calls
 * `MemoryService.maintain` (`external`, which starts no job).
 */
export type ConsolidationMode = 'nightly' | 'external'

/** Explicit model route and bounded input for self-summary turns. */
export interface ConsolidationSummaryConfig {
  /** Provider id of the model route. */
  readonly provider: string
  /** Model id requested for self-summary turns. */
  readonly model: string
  /** Maximum output tokens for the summary turn. */
  readonly maxOutputTokens: number
  /** Maximum characters of the complete logged user prompt, including instructions. */
  readonly maxInputChars: number
  /** Maximum current facts included in the prompt. */
  readonly maxFacts: number
}

/** Names the model route that embeds statements and queries, and the length of its vectors. */
export interface EmbeddingConfig {
  /** Model route passed to the {@link MemoryEmbedder}. */
  model: string
  /** Number of entries in every vector the route returns. */
  dimensions: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-memory-sqlite -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-messages -->
<a id="moonweaveaicantilune-experimental-messages"></a>

## `@moonweaveai/cantilune-experimental-messages`

- `inject`: `tools` · `subprocess`
- `source`: [`packages/experimental/messages/src/index.ts:29`](../packages/experimental/messages/src/index.ts)

```ts config-catalog
/** Deployment settings for one local message stream. */
export interface Config {
  /** Native local QQ capture; absent leaves the bridge inactive. */
  qqBridge?: QQBridgeConfig | undefined
  /** Allows runtime activation; false keeps the settings plugin active without opening storage. */
  runtimeEnabled?: boolean
  /** Directory that holds the SQLite file. `:memory:` keeps an isolated store. */
  home: string
  /** Named continuous text sources; empty means no active source configuration. */
  wechatSources?: readonly WeChatSourceConfig[]
  /** Exact configured, authorized article source; paused selections are unavailable, and absence requires one eligible source. */
  wechatArticleSourceId?: string | undefined
  /** Schema-resolved resource limits for sources added through local account discovery. */
  wechatOnboarding?: WechatOnboardingSourceDefaults
  /** Managed QQ provider; absent leaves QQ inactive. No secrets are accepted here. */
  qqProvider?: QQProviderConfig | undefined
  /** Native supervision timing; resolved by the plugin schema before activation. */
  supervision?: SupervisionConfig | undefined
  /** Accounts the host has authorized. */
  accountIds: string[]
  /** Conversations the host has authorized. An empty list allows every conversation in those accounts. */
  conversationIds: string[]
  /** Native lifecycle limits and an executable selector. Leave both selector fields empty for a verified Desktop bundle. */
  native?: {
    /** Absolute path to the native message service, or empty to select the verified Desktop bundle. */
    executable: string
    /** SHA-256 of the accepted executable, or empty with executable to select the verified Desktop bundle. */
    sha256: string
    /** Deadline for an ordinary native request in milliseconds. */
    timeoutMs: number
    /** Maximum number of concurrent native requests. */
    maxInflight: number
    /** Grace period for the native service to stop, in milliseconds. */
    stopTimeoutMs: number
  } | undefined
}

/** Deployment limits for the local QQ bridge. */
export interface QQBridgeConfig {
  /** Host-owned preparation paths for an explicit settings action. */
  preparation?: {
    /** Absolute path to a Python interpreter; omission selects Apple Command Line Tools Python. */
    python?: string | undefined
    /** Absolute path to the official QQ application to copy. */
    source: string
    /** Absolute destination path for the separate capture application. */
    output: string
    /** Deadline for preparing the capture application, in milliseconds. */
    timeoutMs: number
    /** Grace period for the preparation process to stop, in milliseconds. */
    stopTimeoutMs: number
  } | undefined
  /** Optional source-file read authorization; absent retains unavailable media descriptors. */
  media?: QQMediaConfig | undefined
  /** When present, the runtime verifies and restores this prepared QQ copy after socket failure. */
  launch?: {
    /** Application mode uses macOS LaunchServices and keeps QQ online across capture disposal; omission selects an owned process. */
    mode?: 'managed' | 'application' | undefined
    /** Absolute path to the prepared QQ executable. */
    executable: string
    /** SHA-256 of the prepared executable. */
    sha256: string
    /** Absolute path to the prepared bridge entry script. */
    entry: string
    /** SHA-256 of the prepared bridge entry script. */
    entrySha256: string
    /** Absolute path to the prepared copy's state directory. */
    stateDirectory: string
    /** Grace period for the owned capture process to stop, in milliseconds. */
    stopTimeoutMs: number
  } | undefined
  /** Start collection for this bridge when the runtime activates. */
  enabled: boolean
  /** QQ account number, also required in accountIds. */
  account: string
  /** Path to the local bridge's Unix socket. */
  socket: string
  /** Delay between polls and between historical sweep batches, in milliseconds. */
  intervalMs: number
  /** Deadline for each socket request, in milliseconds. */
  requestTimeoutMs: number
  /** Maximum number of bytes accepted in a bridge response. */
  responseBytes: number
  /** Maximum number of history pages or attachment retries processed in a batch. */
  historyPages: number
}

/** One authorized WCDB4 text source and its deployment-selected resource limits. */
export interface WeChatSourceConfig {
  /** Optional full-image cache decoding; absent keeps text-only capture. */
  readonly media?: {
    /** Maximum accepted media file size in bytes. */
    max_bytes: number
    /** Maximum decoded image size in pixels. */
    max_pixels: number
    /** Absolute directories authorized for files downloaded outside the default cache. */
    file_roots?: readonly string[] | undefined
  } | undefined
  /** Unique source name within this message store. */
  readonly id: string
  /** Starts periodic capture when this profile activates. */
  readonly enabled: boolean
  /** Absolute db_storage directory selected by the user. */
  readonly root: string
  /** Native account directory identity; must also be in accountIds. */
  readonly accountId: string
  /** Absolute isolated reader executable, or empty with readerSha256 to select the Desktop bundle. */
  readonly readerExecutable: string
  /** SHA-256 of the accepted reader bytes, or empty with readerExecutable to select the Desktop bundle. */
  readonly readerSha256: string
  /** Delay between completed full sweeps. */
  readonly intervalMs: number
  /** Deadline covering one sweep, including credential access. */
  readonly timeoutMs: number
  /** Process completion check interval, bounded by timeoutMs. */
  readonly checkIntervalMs: number
  /** Maximum decoded UTF-8 body bytes. */
  readonly maxTextBytes: number
  /** Maximum rows in one internal worker batch. */
  readonly batchRows: number
  /** Maximum serialized record bytes per batch, up to the internal frame budget. */
  readonly batchBytes: number
}

/** Deployment-owned limits for a newly selected source; the plugin schema supplies defaults. */
export type WechatOnboardingSourceDefaults = Pick<WeChatSourceConfig,
  'intervalMs' | 'timeoutMs' | 'checkIntervalMs' | 'maxTextBytes' | 'batchRows' | 'batchBytes'>

/** Native provider configuration. Tokens are stored through native authorization, never in this object. */
export interface QQProviderConfig {
  /** Restore the owned provider when the message runtime starts. */
  enabled: boolean
  /** QQ account number, also required in accountIds. */
  account: string
  /** Loopback login service port. */
  web_port: number
  /** Loopback read protocol port. */
  api_port: number
  /** Deadline for one local provider request. */
  request_timeout_ms: number
  /** Deadline for a pinned release download. */
  download_timeout_ms: number
  /** Host deadline for installation, startup, or a native credential prompt. */
  operation_timeout_ms: number
  /** Maximum expanded release bytes. */
  expanded_bytes: number
  /** Maximum entries in an extracted release. */
  archive_entries: number
  /** Maximum bytes in a local provider response. */
  response_bytes: number
  /** Delay between failed live connection attempts. */
  retry_interval_ms: number
  /** Delay between resumable history work rounds. */
  history_interval_ms: number
  /** Maximum historical pages per conversation in one work round. */
  history_pages: number
  /** Requested rows per historical provider page. */
  history_rows: number
}

/** Deployment-selected intervals for an owned continuing native connection. */
export interface SupervisionConfig {
  /** Delay between successful native liveness checks. */
  checkIntervalMs: number
  /** Delay after an unavailable native connection before retrying. */
  retryIntervalMs: number
}

/** Host-authorized cache directories and per-file byte budget. */
export interface QQMediaConfig {
  /** Absolute cache directories authorized for reading QQ attachments. */
  roots: readonly string[]
  /** Maximum number of bytes read for a single attachment. */
  maxBytes: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-messages -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-objectives -->
<a id="moonweaveaicantilune-experimental-objectives"></a>

## `@moonweaveai/cantilune-experimental-objectives`

- `inject`: `storageDomain`
- `source`: [`packages/experimental/objectives/src/index.ts:38`](../packages/experimental/objectives/src/index.ts)

```ts config-catalog
/** Configuration of the objective service. */
export interface Config {
  /** Minutes between refreshes of every bound key result. */
  refreshMinutes: number
  /** Most bound key results resolved at the same time. */
  refreshConcurrency: number
  /** Seconds a resolver may take before its read is aborted. */
  resolveTimeoutSeconds: number
  /** Most levels of the objective tree. */
  maxDepth: number
  /** Most objectives the workspace may hold. */
  maxObjectives: number
  /** Most key results one objective may hold. */
  maxKeyResultsPerObjective: number
  /** Most history points kept per key result. */
  maxHistory: number
  /** Most check-ins one objective may hold, drafts included. */
  maxCheckInsPerObjective: number
  /** Most participants one objective may list. */
  maxParticipantsPerObjective: number
  /** Most linked projects one objective may list. */
  maxProjectsPerObjective: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-objectives -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-org -->
<a id="moonweaveaicantilune-experimental-org"></a>

## `@moonweaveai/cantilune-experimental-org`

- `inject`: `storageDomain` · `humanInbox`
- `source`: [`packages/experimental/org/src/index.ts:43`](../packages/experimental/org/src/index.ts)

```ts config-catalog
/** Configuration of the organization registry. */
export interface Config {
  /** Human principal who receives a decision after two unresolved objection rounds. */
  ownerPrincipal: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-org -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-otel-genai -->
<a id="moonweaveaicantilune-experimental-otel-genai"></a>

## `@moonweaveai/cantilune-experimental-otel-genai`

- `inject`: `otel` · `sessions`
- `source`: [`packages/experimental/otel-genai/src/index.ts:29`](../packages/experimental/otel-genai/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-otel-genai`. */
export interface Config {
  /** Export spans and metrics. When `false` the plugin allocates no reporter, timer, or listener. */
  enabled: boolean
  /** Full OTLP traces endpoint; spans are exported only when set. */
  tracesUrl: string | undefined
  /** Full OTLP metrics endpoint; environment metrics are exported only when set. */
  metricsUrl: string | undefined
  /** Explicit headers for both endpoints; ambient credentials are not inherited. */
  headers: Record<string, string>
  /** Milliseconds one export request may take. */
  timeoutMillis: number
  /** Attach prompt, completion, and tool argument or result text to spans after credential and Host path scrubbing. */
  captureContent: boolean
  /** Characters kept of each captured text value; applies only with `captureContent`. */
  maxContentChars: number
  /** Milliseconds teardown waits for the final metric collection and both channel drains before abandoning them. */
  shutdownTimeoutMillis: number
  /** Count-based span batching. */
  processor: {
    /** Spans waiting for export before new ones are dropped. */
    maxQueueSize: number
    /** Spans per export request; at most `maxQueueSize`. */
    maxExportBatchSize: number
    /** Milliseconds between batch exports. */
    scheduledDelayMillis: number
  }
  /** Environment metric collection. */
  metrics: {
    /** Seconds between collections of every running environment. */
    intervalSeconds: number
  }
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-otel-genai -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-ai-research -->
<a id="moonweaveaicantilune-experimental-pack-ai-research"></a>

## `@moonweaveai/cantilune-experimental-pack-ai-research`

- `refs`: [`BranchEnvMode`](../packages/experimental/research-loop/src/index.ts)
- `source`: [`packages/experimental/pack-ai-research/src/config.ts:69`](../packages/experimental/pack-ai-research/src/config.ts)

```ts config-catalog
/** Configuration input accepted in `cordis.yml`; absent fields receive the validated defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Deployment configuration fields of `@moonweaveai/cantilune-experimental-pack-ai-research`. */
export interface Config {
  /** Default environment image and `pixi` variant (`cpu` or `cuda`). */
  defaultVariant: AiResearchVariant
  /** Shared cache root directory mounted inside AI research environments (`/cache`). */
  cacheRoot: string
  /** Repositories owned by this workspace (`owner/repo` or `owner/*`); PRs or pushes targeting any other repo classify as `publish`. */
  ownedRepositories: string[]
  /**
   * External publication hosts (such as `arxiv.org`, `huggingface.co`, `openreview.net`, `zenodo.org`, `github.com`)
   * whose upload or release calls classify as `publish`.
   */
  publishHosts: string[]
  /** Lowercase tool names inspected as shell or script execution tools by the safety classifier. */
  shellTools: string[]
  /** Argument property names inspected for shell or script command text by the safety classifier. */
  commandArguments: string[]
  /** Default random seeds applied when an ablation grid omits an explicit seed array. */
  defaultSeeds: number[]
  /** Maximum total experiment runs (variants times seeds) allowed in one ablation grid plan. */
  maxAblationRuns: number
  /** Default maximum spend budget in US dollars allowed for one ablation grid plan. */
  maxExperimentCostUsd: number
  /** Default branch environment isolation mode (`worktree` or `snapshot`) assigned to planned `ExperimentSpec` entries. */
  defaultBranchMode: BranchEnvMode
  /** MLflow tracking URI recorded for experiment run reproducibility checks. */
  mlflowTrackingUri: string
  /** Overfull TeX box threshold in points forwarded to `latex-compile-log` manuscript verification. */
  overfullBoundPt: number
  /**
   * Venue style or class files (for example `neurips_2025.sty`) required in compiled manuscript transcripts
   * when not overridden per check.
   */
  requiredVenueStyleFiles: string[]
  /** Maximum manuscript page count enforced by `latex-compile-log`; `0` disables the default page ceiling. */
  maxManuscriptPages: number
  /** Whether `latex-claim-consistency` accepts macros linked to unverified evidence claims; keep `false` for submissions. */
  allowUnverifiedMacros: boolean
  /** Minimum pass rate in `(0, 1]` required across manuscript verifier checks (`latex-claim-consistency` and `latex-compile-log`). */
  minManuscriptPassRate: number
  /** Registered subagent provider id used to compose coding and reviewer subagents through `subagent-*`. */
  codingSubagentProvider: string
}

/** One supported AI research image variant (`cpu` or `cuda`). */
export type AiResearchVariant = (typeof AI_RESEARCH_VARIANTS)[number]
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-ai-research -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-algorithms -->
<a id="moonweaveaicantilune-experimental-pack-algorithms"></a>

## `@moonweaveai/cantilune-experimental-pack-algorithms`

- `source`: [`packages/experimental/pack-algorithms/src/config.ts:10`](../packages/experimental/pack-algorithms/src/config.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-pack-algorithms`; every field has a default. */
export interface Config {
  /** Program and arguments that wrap benchmark execution with `perf stat` instruction counting. */
  perfCommand: string[]
  /** Absolute POSIX path to cgroup v2 `memory.peak` inside the environment; empty string disables direct cgroup reads. */
  cgroupMemoryPeakPath: string
  /** Fallback command (such as `/usr/bin/time -v`) capturing peak RSS when cgroup `memory.peak` is unavailable. */
  timeCommand: string[]
  /** Default repeated benchmark executions per candidate (at least 2 for stability checks). */
  defaultRepetitions: number
  /** Maximum accepted relative spread `(max - min) / median` for instruction counts, in `(0, 1]`. */
  instructionToleranceRatio: number
  /** Maximum accepted relative spread `(max - min) / median` for peak RSS bytes, in `(0, 1]`. */
  rssToleranceRatio: number
  /** Positive composite score weight for normalized instruction counts. */
  instructionWeight: number
  /** Non-negative composite score weight for normalized peak RSS bytes. */
  rssWeight: number
  /** Optional non-negative secondary weight for wall-clock duration; never used alone. */
  wallClockWeight: number
  /** Default subprocess timeout in milliseconds for harness and benchmark commands. */
  defaultTimeoutMs: number
  /** Default deterministic PRNG seed used by differential oracle harnesses. */
  defaultOracleSeed: number
  /** Default number of random differential test cases generated per oracle run. */
  defaultOracleCases: number
  /** Default width in pixels for generated complexity plots. */
  defaultPlotWidth: number
  /** Default height in pixels for generated complexity plots. */
  defaultPlotHeight: number
  /** Maximum accepted solver model input size in UTF-8 bytes. */
  maxSolverInputBytes: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-algorithms -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-build -->
<a id="moonweaveaicantilune-experimental-pack-build"></a>

## `@moonweaveai/cantilune-experimental-pack-build`

- `inject`: `tools`
- `source`: [`packages/experimental/pack-build/src/config.ts:11`](../packages/experimental/pack-build/src/config.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-pack-build`; every field has a validated default. */
export interface Config {
  /** Largest IFC-SPF text document accepted in UTF-16 code units. */
  maxIfcChars: number
  /** Largest number of entities accepted in one IFC-SPF DATA section. */
  maxIfcEntities: number
  /** Maximum entities returned by one `build_ifc_query` query action. */
  maxQueryResults: number
  /** Minimum clear width required for egress doors, in millimeters. */
  minEgressDoorClearWidthMm: number
  /** Minimum clear width required for corridors and egress passages, in millimeters. */
  minCorridorClearWidthMm: number
  /** Minimum clear ceiling height required for habitable and egress spaces, in millimeters. */
  minCeilingHeightMm: number
  /** Whether walls, doors, and slabs matching fire-rated assembly keywords require a non-empty `FireRating` property. */
  requireFireRating: boolean
  /** Case-insensitive keywords identifying elements expected to declare a `FireRating` property. */
  fireRatedWallKeywords: string[]
  /** Default symmetric linear tolerance applied to code-CAD bounding-box checks when a spec omits one, in millimeters. */
  defaultLengthToleranceMm: number
  /** Default minimum wall thickness enforced on code-CAD parts when a spec omits an override, in millimeters. */
  minWallThicknessMm: number
  /** Default minimum distance from a hole perimeter to a bounding-box edge, in millimeters. */
  minHoleEdgeClearanceMm: number
  /** Default minimum web spacing between adjacent hole perimeters, in millimeters. */
  minHoleSpacingMm: number
  /** Default percentage tolerance applied to code-CAD volume and mass checks when a spec omits an override. */
  defaultMassTolerancePercent: number
  /** Extra case-insensitive regular expression sources refused as professional-seal or design-stamping requests. */
  extraSealRefusalPatterns: string[]
  /** IANA time zone used when materializing scheduled build duty templates. */
  timeZone: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-build -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-design -->
<a id="moonweaveaicantilune-experimental-pack-design"></a>

## `@moonweaveai/cantilune-experimental-pack-design`

- `inject`: `tools`
- `source`: [`packages/experimental/pack-design/src/config.ts:14`](../packages/experimental/pack-design/src/config.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-pack-design`; every field has a default. */
export interface Config {
  /** Largest DTCG token JSON document accepted in UTF-8 bytes. */
  maxTokenJsonBytes: number
  /** Maximum nesting depth of DTCG token groups. */
  maxTokenDepth: number
  /** Maximum transitive hops when resolving DTCG token aliases. */
  maxAliasDepth: number
  /** Maximum total leaf tokens accepted in one DTCG document. */
  maxTokens: number
  /** Prefix applied to exported CSS custom properties (for example `ds` yields `--ds-color-primary`). */
  cssVariablePrefix: string
  /** Default WCAG 2.1 conformance level when a contrast request omits one. */
  defaultWcagLevel: WcagLevel
  /** Minimum absolute APCA Lc value required for normal body text. */
  minApcaBodyLc: number
  /** Minimum absolute APCA Lc value required for large text and UI elements. */
  minApcaLargeLc: number
  /** Largest SVG payload accepted for asset inspection in UTF-8 bytes. */
  maxSvgBytes: number
  /** Maximum element count allowed in a checked SVG asset before flagging bloat. */
  maxSvgElements: number
  /** Regular expression patterns matching tool names that publish to shared design files (`publish` action class). */
  publishToolPatterns: string[]
  /** Whether the Figma MCP integration is explicitly enabled after owner Dev-seat confirmation (D10). */
  enableFigmaMcp: boolean
}

/** WCAG 2.1 conformance target level. */
export type WcagLevel = 'AA' | 'AAA'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-design -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-finance -->
<a id="moonweaveaicantilune-experimental-pack-finance"></a>

## `@moonweaveai/cantilune-experimental-pack-finance`

- `source`: [`packages/experimental/pack-finance/src/config.ts:133`](../packages/experimental/pack-finance/src/config.ts)

```ts config-catalog
/** Input accepted from `cordis.yml` or `DSH_FINANCE_MCP_CONFIG`; omitted fields take schema defaults. */
export interface ConfigInput {
  /** Descriptive User-Agent sent to SEC EDGAR and public market-data endpoints. */
  secUserAgent?: string
  /** Subset of read-only market-data adapters enabled for this deployment. */
  enabledAdapters?: string[]
  /** Override public upstream base URLs for non-gateway adapters. */
  baseUrls?: Partial<FinanceBaseUrls>
  /** Host credential gateway base URL required to route optional Tushare, Polygon, or Databento requests. */
  credentialGatewayBaseUrl?: string
  /** Override route service segments under `credentialGatewayBaseUrl` for Tushare, Polygon, and Databento. */
  gatewayServices?: Partial<FinanceGatewayServices>
  /** Declared key descriptors audited at load time to refuse trading, withdrawal, transfer, or margin privileges. */
  configuredKeys?: FinanceKeyDescriptor[]
  /** Whether to inspect environment variables at load time for prohibited exchange, broker, or payment secrets. */
  inspectProcessEnvKeys?: boolean
  /** Minimum spacing in milliseconds between sequential requests per adapter. */
  minIntervalMs?: Record<string, number>
  /** Per-request HTTP timeout in milliseconds. */
  requestTimeoutMs?: number
  /** Maximum HTTP response body size in bytes before aborting. */
  maxResponseBytes?: number
  /** Maximum retry attempts after HTTP 429 or 503 responses. */
  maxRetries?: number
  /** Initial retry backoff delay in milliseconds when `Retry-After` is absent. */
  baseBackoffMs?: number
  /** Maximum accepted retry wait in milliseconds. */
  maxBackoffMs?: number
  /** Default item limit when a query omits `limit`. */
  defaultLimit?: number
  /** Maximum item limit accepted by any query. */
  maxLimit?: number
  /** Shared cache root directory mounted inside finance environments. */
  cacheRoot?: string
  /** Optional default `YYYY-MM-DD` point-in-time cutoff applied when a query omits `asOf`. */
  defaultAsOf?: string
  /** Whether every market-data query must carry a valid `asOf` date or fail with `CUTOFF_VIOLATION`. */
  requireAsOf?: boolean
  /** Override thresholds enforced by the `finance-backtest` validity verifier. */
  backtestDefaults?: Partial<FinanceBacktestDefaults>
  /** Tool names inspected as shell or code execution tools by the safety guard. */
  shellTools?: string[]
  /** Argument property names inspected for command or script text by the safety guard. */
  commandArguments?: string[]
}

/** Configurable public upstream base URLs for non-gateway market-data adapters. */
export interface FinanceBaseUrls {
  /** SEC EDGAR submissions and XBRL companyfacts base URL (for example `https://data.sec.gov`). */
  secEdgar: string
  /** SEC EDGAR full-text search base URL (for example `https://efts.sec.gov`). */
  secEdgarSearch: string
  /** FRED and ALFRED macroeconomic API base URL. */
  fred: string
  /** AKShare / Baostock read-only bridge base URL for China A-shares and Hong Kong equities. */
  akshareBaostock: string
  /** CCXT public REST market-data base URL (public endpoints only, zero authentication). */
  ccxtPublic: string
}

/** Service route segments under `credentialGatewayBaseUrl` for optional paid providers. */
export interface FinanceGatewayServices {
  /** Credential gateway service segment for Tushare read-only queries. */
  tushare: string
  /** Credential gateway service segment for Polygon.io read-only market data. */
  polygon: string
  /** Credential gateway service segment for Databento read-only historical market data. */
  databento: string
}

/** Metadata describing one configured broker, exchange, or market-data key checked at load time. */
export interface FinanceKeyDescriptor {
  /** Provider or venue identifier such as `binance`, `alpaca`, `ibkr`, `coinbase`, `polygon`, or `tushare`. */
  provider: string
  /** Optional human-readable label for diagnostics (never store the raw secret here). */
  label?: string
  /** Declared permission or scope tokens granted to this key (for example `read`, `market_data`, `spot_trade`, `withdraw`). */
  scopes?: string[]
  /** Additional provider-specific permission flags granted to this key. */
  permissions?: string[]
  /** Explicit read-only attestation; exchange and broker keys without `readOnly: true` are refused at load. */
  readOnly?: boolean
}

/** Configurable backtest validity verification thresholds. */
export interface FinanceBacktestDefaults {
  /** Minimum assumed one-way commission in basis points when trades exist. */
  minTransactionCostBps: number
  /** Minimum assumed one-way slippage or market impact in basis points when trades exist. */
  minSlippageBps: number
  /** Maximum annualized portfolio turnover before flagging unrealistic execution assumptions. */
  maxAnnualizedTurnover: number
  /** Maximum findings collected per backtest validity run. */
  maxFindings: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-finance -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-hardware -->
<a id="moonweaveaicantilune-experimental-pack-hardware"></a>

## `@moonweaveai/cantilune-experimental-pack-hardware`

- `source`: [`packages/experimental/pack-hardware/src/config.ts:11`](../packages/experimental/pack-hardware/src/config.ts)

```ts config-catalog
/** Deployment configuration as written in `cordis.yml`; every field has a default. */
export interface Config {
  /** Largest waveform file accepted in bytes. */
  maxWaveformBytes: number
  /** Most signal definitions accepted in one waveform file. */
  maxWaveformSignals: number
  /** Most value-change samples accepted in one waveform file. */
  maxWaveformEvents: number
  /** Default half-window in picoseconds used by transition queries when omitted. */
  defaultWindowPs: number
  /** Default sample count used when exporting WaveDrom specs. */
  defaultWaveDromSamples: number
  /** Maximum sample count permitted in one WaveDrom export. */
  maxWaveDromSamples: number
  /** Maximum signal rows permitted in one WaveDrom export. */
  maxWaveDromSignals: number
  /** Largest KiCad report, BOM, or datasheet document accepted in bytes. */
  maxReportBytes: number
  /** Gerber and drill layer names required for fabrication completeness checks. */
  requiredGerberLayers: string[]
  /** Tool-name regular expression sources classified as `hardware-flash`. */
  flashToolPatterns: string[]
  /** Shell command regular expression sources that flash physical hardware over USB, serial, or JTAG. */
  flashCommandPatterns: string[]
  /** Shell command regular expression sources for virtual simulation, synthesis, and EDA targets. */
  virtualCommandPatterns: string[]
  /** Tool names that execute shell commands inspected by the safety classifier. */
  shellToolNames: string[]
  /** Argument keys on shell tools that carry command text. */
  commandArguments: string[]
  /** Include-guard and macro prefix prepended to generated C register headers. */
  registerHeaderGuardPrefix: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-hardware -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-life -->
<a id="moonweaveaicantilune-experimental-pack-life"></a>

## `@moonweaveai/cantilune-experimental-pack-life`

- `inject`: `tools` · `residents` · `workspaceDomain`
- `source`: [`packages/experimental/pack-life/src/config.ts:11`](../packages/experimental/pack-life/src/config.ts)

```ts config-catalog
/** Deployment configuration as written in `cordis.yml`; every field has a default. */
export interface Config {
  /** Title of the Space database that holds the ledger. */
  databaseTitle: string
  /** ISO 4217 code used when a document names no currency. */
  defaultCurrency: string
  /** IANA time zone of the calendar day a ledger check uses for a resident whose charter has no heartbeat section. */
  timeZone: string
  /** Meaning of a date written `01/02/2026`. */
  slashDateOrder: SlashDateOrder
  /** Largest text one import accepts, in characters. */
  maxImportChars: number
  /** Most ledger rows one import writes. */
  maxImportRows: number
  /** Most ledger rows one check pass reads. */
  maxLedgerRows: number
  /** Days ahead in which a renewal is reported. */
  renewalWindowDays: number
  /** Days ahead in which a trial about to convert is reported. */
  trialWindowDays: number
  /** Days ahead in which a due date is reported; overdue bills are always reported. */
  dueWindowDays: number
  /** Days within which two equal charges of one merchant count as duplicates. */
  duplicateWindowDays: number
  /** Increase, in percent, above which a recurring charge counts as a price increase. */
  priceIncreasePercent: number
  /** Days after a charge during which a price increase or duplicate is still reported. */
  recentChargeDays: number
  /** Charges of one merchant at one interval before the charge counts as recurring. */
  minRecurrences: number
  /** Most agenda items the ledger adds to one heartbeat tick. */
  maxAgendaItems: number
  /** Longest agenda summary, in characters. */
  summaryChars: number
  /** Tool-name patterns (regular expression sources) whose calls click a page control. */
  clickToolPatterns: string[]
  /** Argument names that describe the control a click tool acts on. */
  controlArguments: string[]
  /** Case-insensitive patterns added to the built-in final purchase and confirmation labels. */
  extraFinalPurchasePatterns: string[]
  /** Host patterns (`shop.example.com` or `*.example.com`) of merchants with one-click purchase on a stored method. */
  oneClickMerchants: string[]
  /** Most item lines in one checkout handoff. */
  maxCheckoutItems: number
  /** Days simulated by a daily-life trial run. */
  trialDays: number
  /** Total spend cap in US dollars for a daily-life trial run (D1 cap). */
  trialSpendCapUsd: number
  /** Per-resident daily budget in US dollars whose idle share bounds daily idle heartbeat spend in a trial. */
  trialDailyBudgetUsd: number
  /** Minimum useful intervention rate (`accepted / totalDelivered`) required for a trial run to pass. */
  trialMinUsefulRate: number
  /** Maximum immediate notifications delivered per local day during a trial run. */
  trialDailyInterruptions: number
  /** Local `HH:MM` digest delivery times during a trial run. */
  trialDigestTimes: string[]
  /** Deterministic pseudo-random seed for a simulated trial run. */
  trialSeed: number
}

/** Order of the numbers in a date written with slashes. */
export type SlashDateOrder = 'mdy' | 'dmy'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-life -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-science -->
<a id="moonweaveaicantilune-experimental-pack-science"></a>

## `@moonweaveai/cantilune-experimental-pack-science`

- `source`: [`packages/experimental/pack-science/src/config.ts:91`](../packages/experimental/pack-science/src/config.ts)

```ts config-catalog
/** Input accepted from `cordis.yml` or `DSH_SCIENCE_MCP_CONFIG`; omitted fields take schema defaults. */
export interface ConfigInput {
  /** Contact email forwarded to NCBI Entrez and polite-pool endpoints. */
  contact?: string
  /** User-Agent header sent on all read-only connector requests. */
  userAgent?: string
  /** Tool identifier passed to NCBI E-utilities requests. */
  ncbiTool?: string
  /** Subset of science connectors enabled for this deployment. */
  enabledConnectors?: string[]
  /** Override base URLs for one or more scientific API endpoints. */
  baseUrls?: Partial<ScienceBaseUrls>
  /** Minimum delay between sequential requests per connector, in milliseconds. */
  minIntervalMs?: Record<string, number>
  /** Per-request timeout in milliseconds. */
  requestTimeoutMs?: number
  /** Maximum response body size in bytes before aborting the download. */
  maxResponseBytes?: number
  /** Maximum bounded retries on HTTP 429/503 responses. */
  maxRetries?: number
  /** Initial retry backoff delay in milliseconds. */
  baseBackoffMs?: number
  /** Maximum retry backoff delay in milliseconds. */
  maxBackoffMs?: number
  /** Default item limit used when a search omits `limit`. */
  defaultLimit?: number
  /** Maximum item limit accepted by any search method. */
  maxLimit?: number
  /** Optional Galaxy API key sent exclusively via the `x-api-key` header. */
  galaxyApiKey?: string
  /** Shared cache root directory mounted inside science environments. */
  cacheRoot?: string
  /** Document parsing server references (MinerU, Docling, GROBID). */
  docparseServers?: Partial<DocparseServerRefs>
}

/** Configurable base URLs for each scientific connector and RCSB coordinate downloads. */
export interface ScienceBaseUrls {
  /** NCBI E-utilities base URL. */
  ncbiEntrez: string
  /** UniProt REST API base URL. */
  uniprot: string
  /** RCSB PDB Data API base URL. */
  rcsbPdb: string
  /** RCSB PDB coordinate file download base URL. */
  rcsbPdbFiles: string
  /** AlphaFold DB REST API base URL. */
  alphafoldDb: string
  /** ChEMBL REST API base URL. */
  chembl: string
  /** Reactome Content Service base URL. */
  reactome: string
  /** ClinicalTrials.gov API v2 base URL. */
  clinicaltrials: string
  /** Galaxy server base URL. */
  galaxy: string
}

/** References to the three document parsing servers used for scientific PDF extraction. */
export interface DocparseServerRefs {
  /** MinerU image or server reference. */
  mineru: string
  /** Docling image or server reference. */
  docling: string
  /** GROBID image or server reference. */
  grobid: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-science -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-systems -->
<a id="moonweaveaicantilune-experimental-pack-systems"></a>

## `@moonweaveai/cantilune-experimental-pack-systems`

- `source`: [`packages/experimental/pack-systems/src/config.ts:11`](../packages/experimental/pack-systems/src/config.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-pack-systems`; every field has a default. */
export interface Config {
  /** Largest IaC JSON plan accepted in UTF-16 code units. */
  maxPlanBytes: number
  /** Most resource changes inspected in one IaC plan. */
  maxPlanResources: number
  /** Tag keys required on taggable cloud resources; empty disables missing-tag findings. */
  requiredTags: string[]
  /** Cloud resource type prefixes checked for required tags. */
  taggableResourcePrefixes: string[]
  /** Stateful or high-impact resource types whose replacement or destruction is flagged as critical. */
  sensitiveResourceTypes: string[]
  /** CIDR blocks flagged as wide-open ingress when matched in security or firewall rules. */
  wideOpenCidrs: string[]
  /** Ports allowed on wide-open ingress rules at reduced severity; empty flags every port as critical. */
  wideOpenAllowedPorts: number[]
  /** Resource types checked for explicit encryption-at-rest settings. */
  encryptedResourceTypes: string[]
  /** Largest OTLP JSON trace export accepted in UTF-16 code units. */
  maxTraceBytes: number
  /** Most spans inspected in one trace export. */
  maxTraceSpans: number
  /** Multiple of per-operation median duration above which a span is flagged as a latency anomaly. */
  latencyAnomalyMultiplier: number
  /** Absolute span duration threshold in milliseconds above which a span is flagged as slow. */
  latencyAbsoluteMs: number
  /** Minimum repeated calls to the same `(service, operation)` inside one window to flag a retry storm. */
  retryStormMinCount: number
  /** Sliding time window in milliseconds for grouping repeated calls into a retry storm. */
  retryStormWindowMs: number
  /** Minimum failing parent-to-child span chain depth to flag an error cascade. */
  cascadeMinDepth: number
  /** Shell tool names whose command arguments are inspected for sensitive apply, deploy, and push operations. */
  shellToolNames: string[]
  /** Regular expression sources matching shell commands classified as `deploy`. */
  deployCommandPatterns: string[]
  /** Regular expression sources matching shell commands classified as `publish`. */
  publishCommandPatterns: string[]
  /** Dedicated tool names classified directly as `deploy`. */
  deployToolNames: string[]
  /** Dedicated tool names classified directly as `publish`. */
  publishToolNames: string[]
  /** Most findings returned in one IaC or trace analysis result. */
  maxFindings: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-pack-systems -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-ptc-runtime-python -->
<a id="moonweaveaicantilune-experimental-ptc-runtime-python"></a>

## `@moonweaveai/cantilune-experimental-ptc-runtime-python`

- `inject`: `sandbox` · `sandboxPolicy`
- `source`: [`packages/experimental/ptc-runtime-python/src/index.ts:48`](../packages/experimental/ptc-runtime-python/src/index.ts)

```ts config-catalog
/** Plugin config: every cap, changeable from `cordis.yml` (no hardcoded tunables). */
export interface Config {
  /**
   * RLIMIT_CPU in whole seconds (a positive integer — `setrlimit` in the child
   * rejects a float). The child sets the soft limit to `cpuSeconds` and the
   * hard limit to `cpuSeconds + 1`: the kernel delivers SIGXCPU at the soft
   * limit, which the host classifies as a `timeout`; the +1s hard limit is a
   * SIGKILL backstop for a program that traps SIGXCPU. Granularity is whole seconds.
   */
  cpuSeconds?: number
  /** Wall-clock ceiling in milliseconds; backstops CPU time for programs awaiting a promise nobody resolves. */
  maxWallMs?: number
  /**
   * RLIMIT_AS in mebibytes; caps address space so a runaway allocation fails
   * cleanly. Not applied on Darwin, where the dyld shared cache mapped into
   * every process at exec exceeds any practical cap and the kernel rejects
   * the call; `cpuSeconds` and `maxWallMs` still bound the run there. Bounds
   * `maxLogBytes`/`maxValueBytes` at load on EVERY platform (this static check
   * runs on Darwin too, where only the runtime `setrlimit` is skipped): each
   * budget times a worst-case Unicode expansion must fit this byte count minus a
   * fixed interpreter baseline, so a near-budget output cannot breach the address
   * space during the child's build-and-encode.
   */
  addressSpaceMb?: number
  /**
   * Shared byte budget for captured log text (host-side ledger). Bounded at load
   * against `addressSpaceMb`: the child builds and encodes a near-budget entry
   * under RLIMIT_AS with several copies live at once, so this cap times the
   * worst-case Unicode expansion must fit the address space left after the
   * interpreter baseline (see `addressSpaceMb`) — a load-time rejection, not a
   * runtime clamp. Also bounded at load by the host's configured heap like
   * `maxValueBytes` (see its JSDoc): the effective frame cap minus the frame
   * envelope.
   */
  maxLogBytes?: number
  /**
   * Byte cap for the completion value. Bounded at load against `addressSpaceMb`
   * the same way `maxLogBytes` is: the child builds and encodes a near-budget
   * value under RLIMIT_AS with several copies live at once, so this cap times the
   * worst-case Unicode expansion must fit the address space left after the
   * interpreter baseline. Both budgets are ALSO bounded at load by the host's
   * configured heap: the effective frame cap (the protocol cap, or a lower
   * heap-derived ceiling when the host heap cannot safely parse a near-cap
   * frame — see `hostFrameParseCeiling`) minus the frame envelope, so a budget
   * whose honest frame could OOM the host's own JSON.parse is rejected up
   * front.
   */
  maxValueBytes?: number
  /** SIGTERM→SIGKILL grace period on kill, matching bash-local's default. */
  graceMs?: number
  /**
   * Absolute path, relative path, or basename of a CPython 3.10+ interpreter.
   * Resolved and validated once at plugin load under a five-second force-kill
   * deadline; a basename searches `PATH`. When omitted, the interpreter comes
   * from `uv python find 3.12`; a missing `uv` or 3.12 fails load with a
   * `PythonInterpreterUnavailableError` naming `uv python install 3.12`, and
   * the system `python3` is never used.
   */
  pythonBin?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-ptc-runtime-python -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-render -->
<a id="moonweaveaicantilune-experimental-render"></a>

## `@moonweaveai/cantilune-experimental-render`

- `inject`: `tools` · `attachments`
- `source`: [`packages/experimental/render/src/config.ts:98`](../packages/experimental/render/src/config.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-render`. */
export interface Config {
  /**
   * `'binding'` uses only worlds registered with `registerWorld()`;
   * `'realm'` uses the `fs` and `subprocess` seams of the plugin's own realm.
   */
  world?: RenderWorldMode | undefined
  /** Workspace-relative directory receiving sources and outputs. */
  outputDir?: string | undefined
  /** Milliseconds a terminated renderer gets before force kill. */
  graceMs?: number | undefined
  /** Bytes of renderer stdout and stderr kept for diagnostics. */
  diagnosticBytes?: number | undefined
  /** Request-independent limits. */
  limits?: LimitsConfig | undefined
  /** Option defaults. */
  defaults?: DefaultsConfig | undefined
  /** Settings of the `look` tool. */
  look?: LookConfig | undefined
  /** Renderer overrides keyed by kind. */
  renderers?: Record<string, RendererConfig> | undefined
}

/** Where the renderer's execution world comes from. */
export type RenderWorldMode = 'binding' | 'realm'

/** Limit overrides in `cordis.yml`. */
export interface LimitsConfig {
  /** Largest `width` or `height` in pixels. */
  maxDimension?: number | undefined
  /** Largest `dpi`. */
  maxDpi?: number | undefined
  /** Largest `scale`. */
  maxScale?: number | undefined
  /** Most pages one request may rasterize. */
  maxPages?: number | undefined
}

/** Option default overrides in `cordis.yml`. */
export interface DefaultsConfig {
  /** Default output format. */
  format?: RenderFormat | undefined
  /** Default raster width in pixels. */
  width?: number | undefined
  /** Default raster height in pixels. */
  height?: number | undefined
  /** Default scale factor. */
  scale?: number | undefined
  /** Default rasterization resolution. */
  dpi?: number | undefined
  /** Default CSS background color. */
  background?: string | undefined
}

/** `look` overrides in `cordis.yml`. */
export interface LookConfig {
  /** Largest edge in pixels of a returned image; `size` cannot exceed it. */
  maxEdge?: number | undefined
  /** Largest encoded size in bytes of a returned image. */
  maxBytes?: number | undefined
  /** Largest file in bytes read from the workspace. */
  maxSourceBytes?: number | undefined
  /** Rounds the `check-your-visual-work` skill allows before it stops. */
  maxRounds?: number | undefined
  /** Wall-clock limit for one call in milliseconds. */
  timeoutMs?: number | undefined
  /** Milliseconds a URL page keeps rendering after its load event before the screenshot. */
  settleMs?: number | undefined
  /** Browser viewport for URL targets. */
  viewport?: ViewportConfig | undefined
}

/** Per-kind overrides in `cordis.yml`; omitted fields keep the built-in value. */
export interface RendererConfig {
  /** Replacement argv templates per output format; a listed format replaces the built-in steps for it. */
  commands?: CommandsConfig | undefined
  /** Wall-clock limit for all steps of one render, in milliseconds. */
  timeoutMs?: number | undefined
  /** Largest accepted source in UTF-8 bytes. */
  maxSourceBytes?: number | undefined
  /** Largest accepted output file in bytes. */
  maxOutputBytes?: number | undefined
  /** Environment entries passed to every step, replacing the built-in entries. */
  env?: Record<string, string> | undefined
}

/** Output file format written to the workspace. */
export type RenderFormat = 'png' | 'svg'

/** Browser viewport overrides in `cordis.yml`. */
export interface ViewportConfig {
  /** Viewport width in pixels for URL targets. */
  width?: number | undefined
  /** Viewport height in pixels for URL targets. */
  height?: number | undefined
}

/** Command line overrides of one renderer in `cordis.yml`. */
export interface CommandsConfig {
  /** Argv templates run in order to produce a PNG; replaces the built-in steps. */
  png?: string[][] | undefined
  /** Argv templates run in order to produce an SVG; replaces the built-in steps. */
  svg?: string[][] | undefined
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-render -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-research-loop -->
<a id="moonweaveaicantilune-experimental-research-loop"></a>

## `@moonweaveai/cantilune-experimental-research-loop`

- `inject`: `storageDomain`
- `source`: [`packages/experimental/research-loop/src/config.ts:64`](../packages/experimental/research-loop/src/config.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-research-loop`. */
export interface Config {
  /** Maximum number of nodes stored in one campaign graph. */
  maxNodesPerCampaign: number
  /** Maximum number of edges stored in one campaign graph. */
  maxEdgesPerCampaign: number
  /** Maximum concurrent experiment executions admitted per campaign suite. */
  maxActiveExperiments: number
  /** Cooperative timeout budget for one experiment run, in milliseconds. */
  experimentTimeoutMs: number
  /** Maximum sources examined by one `targeted_literature_probe`. */
  probeMaxSources: number
  /** Cooperative timeout budget for one `targeted_literature_probe`, in milliseconds. */
  probeTimeoutMs: number
  /** Minutes before an unanswered checkpoint inbox item expires. */
  checkpointTtlMinutes: number
  /** Fallback human principal ids notified for checkpoints when a request names no recipients. */
  defaultFallbackApprovers: string[]
  /** Inbox section name used when posting checkpoint approval items. */
  checkpointInboxSection: string
  /** Maximum nodes summarized in one `campaign` `status` tool response. */
  maxStatusNodes: number
  /** Allowed web archive URL prefixes accepted by `web_fetch` when `frame.asOf` is active. */
  archiveUrlPrefixes: string[]
  /** Case-insensitive tool name prefixes treated as market-data tools under `frame.asOf`. */
  marketDataToolPrefixes: string[]
  /** Case-insensitive tool name prefixes treated as scholarly literature tools under `frame.asOf`. */
  scholarToolPrefixes: string[]
  /** Exact tool names treated as memory recall tools under `frame.asOf`. */
  memoryToolNames: string[]
  /** LaTeX compiler argv prefix executed inside the environment (`latexmk` or `tectonic`). */
  latexCompiler: string[]
  /** Cooperative timeout budget for one LaTeX compilation step, in milliseconds. */
  latexCompileTimeoutMs: number
  /** Termination grace period after SIGTERM before force-killing a LaTeX compiler subprocess, in milliseconds. */
  compilerGraceMs: number
  /** Maximum stdout/stderr bytes collected per stream from a LaTeX compiler subprocess. */
  compilerMaxOutputBytes: number
  /** Optional custom venue template specifications registered alongside the seven built-in venues. */
  venues: VenueConfigEntry[]
  /** Maximum manuscript polish rounds executed before stopping when thresholds do not pass. */
  polishMaxRounds: number
  /** Minimum score in `[0, 1]` required from each active manuscript reviewer subagent to pass. */
  minReviewScore: number
  /** Maximum overfull box size in points allowed by `latex-compile-log` during manuscript builds. */
  overfullBoundPt: number
  /** Workspace-relative directory where claim-backed LaTeX macros and table fragments are emitted. */
  manuscriptGeneratedDir: string
  /** Registered subagent provider used to invoke manuscript reviewer subagents. */
  reviewerSubagentProvider: string
  /** Cooperative timeout budget for one manuscript reviewer subagent call, in milliseconds. */
  reviewerTimeoutMs: number
  /** Optional per-role model routes (`provider` + `model`) for built-in and custom manuscript reviewer subagents. */
  reviewerRoutes: ReviewerRoutesConfig
  /** Container image tag or digest providing the arXiv-compatible TeX Live environment. */
  arxivTexImage: string
  /** Compiler argv prefix executed inside the arXiv-compatible TeX Live environment. */
  arxivCompilerCommand: string[]
  /** Glob patterns excluded when assembling a clean reproduction repository (checkpoints, logs, and local env files). */
  reproExcludedGlobs: string[]
  /** External release upload targets permitted when human approval and owner-granted credentials are verified. */
  allowedUploadTargets: ReleaseUploadTarget[]
  /** Cooperative timeout budget for release packaging compilation and upload operations, in milliseconds. */
  packageTimeoutMs: number
}

/** Mutable loader configuration entry for one custom venue template declared under `Config.venues`. */
export interface VenueConfigEntry {
  /** Stable lowercase kebab-case venue identifier. */
  id: string
  /** Human-readable conference, journal, or document venue display name. */
  displayName: string
  /** Optional Agent Skill name; defaults to `venue-<id>`. */
  skillName?: string | undefined
  /** Maximum main-body page count enforced by `latex-compile-log` unless overridden. */
  maxMainPages: number
  /** Single- or two-column page layout. */
  columnMode: 'single' | 'double'
  /** LaTeX `\documentclass` name. */
  documentClass: string
  /** Required `.sty` or `.cls` filenames checked in the `.log` transcript. */
  requiredStyleFiles: string[]
  /** Standard LaTeX citation commands used by the venue template. */
  citationMacros: string[]
  /** Default BibTeX style name. */
  bibliographyStyle: string
  /** Whether initial submissions require double-blind anonymization. */
  anonymousSubmission: boolean
  /** Concise venue-specific formatting and section notes. */
  notes: string
}

/** Per-role model routing overrides for built-in and custom manuscript reviewer subagents; omitted roles use the default route. */
export type ReviewerRoutesConfig = Partial<Record<BuiltinManuscriptReviewerRole, ReviewerModelRoute | undefined>> & {
  [role: string]: ReviewerModelRoute | undefined
}

/**
 * External publication upload target identifier: any of the five defaults (`arxiv`, `github`, `huggingface`,
 * `openreview`, `zenodo`) or a custom target allowlisted in `Config.allowedUploadTargets`.
 */
export type ReleaseUploadTarget = BuiltinReleaseUploadTarget | (string & {})

/** One of the four default manuscript reviewer subagent roles. */
export type BuiltinManuscriptReviewerRole = (typeof MANUSCRIPT_REVIEWER_ROLES)[number]

/** Provider and model identifier assigned to one manuscript reviewer subagent. */
export interface ReviewerModelRoute {
  /** Registered LLM provider route name (for example `anthropic` or `openai`). */
  readonly provider: string
  /** Provider-owned model identifier. */
  readonly model: string
}

/** One of the five built-in external publication upload targets. */
export type BuiltinReleaseUploadTarget = (typeof DEFAULT_RELEASE_UPLOAD_TARGETS)[number]
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-research-loop -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-resident -->
<a id="moonweaveaicantilune-experimental-resident"></a>

## `@moonweaveai/cantilune-experimental-resident`

- `inject`: `storageDomain`
- `source`: [`packages/experimental/resident/src/index.ts:85`](../packages/experimental/resident/src/index.ts)

```ts config-catalog
/** Deployment limits of the resident registry. */
export interface Config {
  /** Most non-archived residents a deployment can hold; provisioning beyond it fails. */
  maxResidents: number
  /** Minutes a work thread may stay idle before it closes. */
  threadIdleCloseMinutes: number
  /** Require a mounted tool policy before bound resident calls can run. */
  requireToolPolicy: boolean
  /** Refuse every resident tool call while no sandbox policy enforces read isolation; requires `requireToolPolicy`. */
  requireReadIsolation: boolean
  /** Refuse resident admission, model requests, and credential access while no budget admission is registered. */
  requireBudgetAdmission: boolean
  /** Refuse resident admission, model requests, and credential access while no Workforce admission is registered. */
  requireWorkforceAdmission: boolean
  /** Enable bounded automatic episode extraction with a dedicated model route. */
  episodeExtraction?: EpisodeExtractionConfig | undefined
}

/** Bounds and model route for automatic episode extraction. */
export interface EpisodeExtractionConfig {
  /** Provider route for the maintenance turn. */
  readonly provider: string
  /** Text model on that route. */
  readonly model: string
  /** Minimum textual characters in a completed work turn. */
  readonly turnMinChars: number
  /** Maximum serialized transcript characters in the maintenance input. */
  readonly excerptMaxChars: number
  /** Maximum output tokens from the model. */
  readonly maxOutputTokens: number
  /** Maximum accepted facts in one reply. */
  readonly maxFacts: number
  /** Maximum unresolved commitment candidates in one reply. */
  readonly maxCommitments: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-resident -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-resident-profile-controller -->
<a id="moonweaveaicantilune-experimental-resident-profile-controller"></a>

## `@moonweaveai/cantilune-experimental-resident-profile-controller`

- `inject`: `spaceRegistry` · `residents` · `residentBindings` · `memory` · `storageDomain`
- `refs`: [`ActionClass`](subsystems/resident.zh.md) · [`AutonomyLevel`](../packages/experimental/resident/src/index.ts) · [`AutonomyVectorName`](../packages/experimental/resident/src/index.ts) · `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/experimental/resident-profile-controller/src/config.ts:42`](../packages/experimental/resident-profile-controller/src/config.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** Limits, autonomy, and support plugins a new agent takes until its charter overrides them. */
  readonly agentDefaults: AgentDefaults
}

/**
 * Charter values a direct creation takes from the deployment; no Remote request can set them. An agent creator never
 * hands out more than it holds: the new agent's autonomy is capped per class at the creator's, and its daily cost
 * limit at what remains of the creator's after the agents it already created.
 */
export interface AgentDefaults {
  /** Agent preset of every directly created agent, and of the plugin catalog. */
  readonly presetId: string
  /**
   * Autonomy limits of a new agent: a vector name or a complete matrix. A `write` plugin permission runs without a
   * prompt only where the limit of the tool's action class allows it. Settings edits it without a restart; read it
   * with {@link currentAutonomy} at each use.
   */
  readonly autonomy: Volatile<AutonomySetting>
  /** Daily model cost limit of a new agent in US dollars. */
  readonly dailyCostLimitUsd: number
  /** Monthly ledger limit as a multiple of the daily limit. */
  readonly monthlyDays: number
  /** Breaker window limit as a fraction of the daily limit. */
  readonly breakerDailyFraction: number
  /** Preset modules every plugin selection mounts without offering them as plugins. */
  readonly supportPlugins: string[]
  /** Most unarchived agents one agent may have created; an agent creator beyond it is refused. */
  readonly maxAgentsPerCreator: number
}

/** A complete autonomy matrix, or the name of a vector over every action class. */
export type AutonomySetting = AutonomyVectorName | Readonly<Record<ActionClass, AutonomyLevel>>
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-resident-profile-controller -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-scholar -->
<a id="moonweaveaicantilune-experimental-scholar"></a>

## `@moonweaveai/cantilune-experimental-scholar`

- `inject`: `storageDomain`
- `source`: [`packages/experimental/scholar/src/config.ts:19`](../packages/experimental/scholar/src/config.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-scholar`. */
export interface Config {
  /**
   * Email address the polite pools of OpenAlex, Crossref, NCBI, and Unpaywall ask for. Sent in `mailto` query
   * parameters and in the `User-Agent` header. Required; there is no default.
   */
  contact: string
  /** Sources the service may query; a request to any other source fails with `SCHOLAR_SOURCE_DISABLED`. */
  enabledSources: string[]
  /** Minimum milliseconds between two requests to the same source, keyed by source id; absent sources keep the built-in spacing. */
  minIntervalMs: Record<string, number>
  /** Milliseconds before one request is abandoned. */
  requestTimeoutMs: number
  /** Largest JSON, Atom, or XML response body, in bytes. */
  maxResponseBytes: number
  /** Largest arXiv source archive, in bytes. */
  maxArchiveBytes: number
  /** Retries after a 429 or 503 answer before the request fails with `SCHOLAR_RATE_LIMITED`. */
  maxRetries: number
  /** Backoff before the first retry when the source sends no `Retry-After`; each retry doubles it. */
  baseBackoffMs: number
  /** Longest wait the service accepts, from `Retry-After` or backoff; a longer request fails with `SCHOLAR_RATE_LIMITED`. */
  maxBackoffMs: number
  /** Redirects followed per request, each inside the source's hosts. */
  maxRedirects: number
  /** Milliseconds a cached result stays fresh; `0` disables the cache. */
  cacheTtlMs: number
  /** Most `scholar_cache` rows kept; the oldest rows are evicted first. */
  cacheMaxEntries: number
  /** Records returned when a request names no limit. */
  defaultLimit: number
  /** Largest limit a request may name. */
  maxLimit: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-scholar -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-space-chat -->
<a id="moonweaveaicantilune-experimental-space-chat"></a>

## `@moonweaveai/cantilune-experimental-space-chat`

- `inject`: `storageDomain` · `residents` · `agentBus`
- `source`: [`packages/experimental/space-chat/src/index.ts:51`](../packages/experimental/space-chat/src/index.ts)

```ts config-catalog
/** Configuration of space-chat. */
export interface Config {
  /** Most recipients besides the creator in one group. */
  readonly maxGroupRecipients: number
  /** Agent envelopes in one handoff thread before it shows as capped and is frozen. */
  readonly maxHandoffHops: number
  /** Days a deleted group stays restorable before it is permanently removed. */
  readonly groupRetentionDays: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-space-chat -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-space-peer-auth -->
<a id="moonweaveaicantilune-experimental-space-peer-auth"></a>

## `@moonweaveai/cantilune-experimental-space-peer-auth`

- `inject`: `connection` · `spaceRegistry`
- `source`: [`packages/experimental/space-peer-auth/src/local-owner.ts:42`](../packages/experimental/space-peer-auth/src/local-owner.ts)

```ts config-catalog
/** Settings as written in cordis.yml; absent fields take the defaults of {@link Config}. */
export interface ConfigInput {
  /** Automatic local-owner binding; absent fields take the defaults of {@link LocalOwnerConfig}. */
  readonly localOwner?: Partial<LocalOwnerConfig>
  /** Browser SAML settings. The public base URL is required to enable the routes. */
  readonly saml?: Pick<SpaceSamlConfig, 'publicBaseUrl'> & Partial<SpaceSamlConfig>
}

/** Deployment settings of the automatic local-owner binding. */
export interface LocalOwnerConfig {
  /** Bind the local Host owner to the Space owner member without a sign-in. Remote-capable Hosts never bind. */
  enabled: boolean
  /** Space the owner binds to; absent selects the only active Space and binds nothing when there are several. */
  spaceId?: string
  /** Owner member the binding names; absent selects the only active human owner member of the Space. */
  principalId?: string
  /**
   * Create one local owner member when the selected Space has no active human owner member.
   * Applies only to loopback-only Hosts, never when `principalId` pins a member, and never when `enabled` is false.
   */
  bootstrap: boolean
  /** Persist the local profile's first authorized Space for organization services. */
  bindOrganization?: boolean
  /** Delay the local browser lease until the profile's organization pages are ready. */
  waitForOrganizationPages?: boolean
}

/** Public location and operational limits for the opt-in browser service provider. */
export interface SpaceSamlConfig {
  /** The exact deployed Web application base URL, with HTTPS in network deployments. */
  publicBaseUrl: string
  /** Maximum lifetime of a sign-in from browser start through redemption, in milliseconds. */
  attemptLifetimeMs: number
  /** Maximum simultaneous browser sign-ins held by one Host. */
  maxPendingAttempts: number
  /** Deadline for retrieving the configured IdP metadata, in milliseconds. */
  metadataTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-space-peer-auth -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-speech-to-text -->
<a id="moonweaveaicantilune-experimental-speech-to-text"></a>

## `@moonweaveai/cantilune-experimental-speech-to-text`

- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/experimental/speech-to-text/src/index.ts:20`](../packages/experimental/speech-to-text/src/index.ts)

```ts config-catalog
/** Live selection read before a transcription starts; `configure()` writes it through the profile. */
export interface Config {
  /** Registered provider selected when the caller omits an id. */
  defaultProvider: Volatile<string>
  /** Provider language hint selected when the caller omits one. */
  language: Volatile<string>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-speech-to-text -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-speech-to-text-sensevoice -->
<a id="moonweaveaicantilune-experimental-speech-to-text-sensevoice"></a>

## `@moonweaveai/cantilune-experimental-speech-to-text-sensevoice`

- `inject`: `speechToText` · `subprocess`
- `source`: [`packages/experimental/speech-to-text-sensevoice/src/config.ts:6`](../packages/experimental/speech-to-text-sensevoice/src/config.ts)

```ts config-catalog
/** Local runtime, inference, and retention settings. */
export interface Config {
  /** Unique registration id; consumers select this exact id. */
  providerId: string
  /** Absolute directory for verified ONNX models. */
  dataRoot: string
  /** Existing directory containing the selected ONNX model and tokens.txt; omission downloads verified files. */
  modelDirectory?: string | undefined
  /** Existing Silero VAD ONNX file; omission downloads the verified model. */
  vadModelPath?: string | undefined
  /** Weight precision; INT8 minimizes first-use download and model storage. */
  precision: 'int8' | 'fp32'
  /** Explicit Hugging Face-compatible origin; bypasses automatic selection and public fallback. */
  modelOrigin?: string | undefined
  /** Hugging Face-compatible origins compared before downloading each missing asset. */
  modelOrigins: string[]
  /** Deadline for concurrent HEAD probes, including redirects to the actual asset. */
  modelProbeTimeoutMs: number
  /** CPU intra-operation thread count. */
  threads: number
  /** Maximum speech segment length passed to the recognizer. */
  segmentSeconds: number
  /** Silero speech probability threshold. */
  vadThreshold: number
  /** Minimum speech duration retained by VAD. */
  minSpeechSeconds: number
  /** Silence separating two speech segments. */
  minSilenceSeconds: number
  /** Recording audio restored ahead of the first VAD segment, which cold start reports late; zero disables it. */
  vadOnsetPaddingSeconds: number
  /** Maximum decoded WAV bytes accepted by the private worker. */
  maxAudioBytes: number
  /** Deadline for runtime preparation and cold model loading. */
  prepareTimeoutMs: number
  /** Deadline for one inference after the worker is ready. */
  inferenceTimeoutMs: number
  /** Idle period before stopping the worker; zero keeps it warm. */
  idleTimeoutMs: number
  /** Maximum accepted running and waiting transcriptions. */
  maxPending: number
  /** Managed process termination grace period. */
  graceMs: number
  /** Maximum retained worker diagnostic bytes. */
  maxLogBytes: number
  /** Maximum transcript response bytes. */
  maxResponseBytes: number
  /** Minimum interval between intermediate download progress notifications. */
  progressIntervalMs: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-speech-to-text-sensevoice -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-taint -->
<a id="moonweaveaicantilune-experimental-taint"></a>

## `@moonweaveai/cantilune-experimental-taint`

- `inject`: `tools` · `sessionProjections` · `storageDomain`
- `source`: [`packages/experimental/taint/src/config.ts:51`](../packages/experimental/taint/src/config.ts)

```ts config-catalog
/** Deployment settings of the taint gate. Every field is optional; {@link resolveTaintSpec} owns the defaults. */
export interface Config {
  /**
   * Policy per sink class while the turn carries untrusted influence; an absent class takes its default (`approve`,
   * except `refuse` for `egress-widen` and `environment-widen`).
   */
  sinks?: Partial<Record<SinkClass, SinkPolicy>>
  /**
   * Rules that make named tools sinks; the default makes shell, terminal, and code tools `external-write` and gates
   * installs, shared writes, and environment widening.
   */
  sinkTools?: SinkToolRule[] | undefined
  /** Sink class of an MCP tool that no provider attested read-only; `none` disables the rule. Default `external-send`. */
  mcpSink?: SinkClass | 'none'
  /** Tool names or `*` patterns whose results are untrusted. */
  untrustedTools?: string[] | undefined
  /**
   * Exact tool names that are routine under taint: they run without a decision unless a sink rule or path check
   * selects the call first. Wildcards are rejected. A tool is also routine when its provider attested it read-only
   * (and no sink rule selects it) or a registered classifier answers `routine`; any other tool is an `unclassified-tool` sink.
   */
  routineTools?: string[] | undefined
  /** Tools whose result lists recalled facts with their trust. Default `memory_recall`. */
  memoryRecallTools?: string[] | undefined
  /** Tools that read files; the result carries the file's label. */
  fileReadTools?: string[] | undefined
  /** Tools that replace a whole file; the file takes the writer's label. */
  fileWriteTools?: string[] | undefined
  /** Tools that change part of a file; the file keeps the lower of its old label and the writer's label. */
  fileEditTools?: string[] | undefined
  /** Tools that read, replace, or edit a file depending on one argument. */
  fileCommandRules?: FileCommandRule[] | undefined
  /** Argument names that hold a file path. Default `file_path` and `path`. */
  pathArguments?: string[] | undefined
  /**
   * Tools that run shell, terminal, or program text; their results are untrusted when the text may read untrusted
   * files, and a tainted call may write any file under the working directory.
   */
  shellTools?: ShellToolRule[] | undefined
  /** Longest argument JSON, in characters, a human is shown in a taint approval; a longer call is refused. Default 100000. */
  maxApprovalArgumentChars?: number
  /**
   * Absolute Host directories whose files the agent did not write but whose content is `internal`; they never apply
   * inside an environment.
   */
  trustedFileRoots?: string[] | undefined
  /**
   * Most `internal` file labels kept in memory; an evicted label reads as unlabeled. `untrusted` labels are never
   * evicted. Default 10000.
   */
  maxTrackedFiles?: number
  /** Whether a tainted Session switches the egress of its leased environments to `strict`. Default true. */
  signalEgress?: boolean
}

/** A sensitive operation class that taint gates. */
export type SinkClass = (typeof SINK_CLASSES)[number]

/** What a sink call does while the turn carries untrusted influence. */
export type SinkPolicy = (typeof SINK_POLICIES)[number]

/** One rule that makes a named tool a sink. */
export interface SinkToolRule {
  /** Exact registered tool name. */
  tool: string
  /** Sink class the call belongs to. */
  sink: SinkClass
  /** When set, the rule applies only when this argument equals one of `values`. */
  argument?: string
  /** Argument values that select the rule; required with `argument`. */
  values?: (string | boolean)[]
}

/** A tool whose `argument` selects one of several operations on a file path. */
export interface FileCommandRule {
  /** Exact registered tool name. */
  tool: string
  /** Argument that names the operation. */
  argument: string
  /** Operations that only read the file. */
  read: string[]
  /** Operations that replace the whole file; any other operation edits part of it. */
  write: string[]
}

/** A tool that runs text in a shell, terminal, or code runtime, so the files it touches cannot be tracked. */
export interface ShellToolRule {
  /** Exact registered tool name. */
  tool: string
  /** Argument that holds the command or program text. */
  argument: string
  /**
   * Whether the text is a program that computes paths and opens files by its own means; its result is then always
   * untrusted. Default false.
   */
  dynamic?: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-taint -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-tool-agent-team -->
<a id="moonweaveaicantilune-experimental-tool-agent-team"></a>

## `@moonweaveai/cantilune-experimental-tool-agent-team`

- `inject`: `agents` · `agentTeams` · `tools` · `systemPrompt`
- `source`: [`packages/experimental/tool-agent-team/src/index.ts:19`](../packages/experimental/tool-agent-team/src/index.ts)

```ts config-catalog
/** Tool routing configuration. */
export interface Config {
  /** Register `interrupt_agent` and its policy guidance. Defaults to true; false leaves the domain API available. */
  readonly interrupt?: boolean
  /** Continuable-subagent provider used for fresh teammates. */
  readonly freshProvider?: string
  /** Continuable-subagent provider used for completed-prefix fork teammates. */
  readonly forkProvider?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-tool-agent-team -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-tool-environment -->
<a id="moonweaveaicantilune-experimental-tool-environment"></a>

## `@moonweaveai/cantilune-experimental-tool-environment`

- `inject`: `tools` · `environments` · `environmentBindings`
- `source`: [`packages/experimental/tool-environment/src/index.ts:33`](../packages/experimental/tool-environment/src/index.ts)

```ts config-catalog
/** Deployment configuration of the forward_port action. */
export interface Config {
  /** Maximum simultaneous forwards of one Agent. */
  maxForwards: number
  /** Maximum simultaneously open connections of one forward. */
  maxForwardedConnections: number
  /** Executable inside the environment that runs the relay source. */
  relayCommand: string
  /** Milliseconds a relay process may take to exit before it is terminated. */
  relayGraceMs: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-tool-environment -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-tool-memory -->
<a id="moonweaveaicantilune-experimental-tool-memory"></a>

## `@moonweaveai/cantilune-experimental-tool-memory`

- `inject`: `tools` · `memory` · `residentMemory`
- `source`: [`packages/experimental/tool-memory/src/index.ts:29`](../packages/experimental/tool-memory/src/index.ts)

```ts config-catalog
/** Bounds on tool arguments and results. */
export interface Config {
  /** Facts a recall returns when the call omits `limit`. */
  defaultRecallLimit: number
  /** Most facts one recall may request. */
  maxRecallLimit: number
  /** Longest query, statement, reason, or entity name, in UTF-16 code units. */
  maxTextChars: number
  /** Most entities one remembered fact may name. */
  maxEntities: number
  /** Estimated tokens a recall bundle may use when the call omits `tokenBudget`. */
  defaultTokenBudget: number
  /** Most estimated tokens one recall may request. */
  maxTokenBudget: number
  /** Tool names whose results may support an `internal` fact when cited; any other cited result makes it `untrusted`. */
  trustedResultTools: string[]
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-tool-memory -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-translator -->
<a id="moonweaveaicantilune-experimental-translator"></a>

## `@moonweaveai/cantilune-experimental-translator`

- `source`: [`packages/experimental/translator/src/index.ts:25`](../packages/experimental/translator/src/index.ts)

```ts config-catalog
/** Routing and bounds for anonymous requests and independent native model translation. */
export interface Config {
  /** Provider selected when a consumer omits it. */
  provider: TranslationProvider
  /** Google-compatible anonymous translation endpoint. */
  googleEndpoint: string
  /** Bing-compatible Microsoft Edge browser translation endpoint. */
  bingEndpoint: string
  /** Deadline covering the request and complete response body, in milliseconds. */
  timeoutMs: number
  /** Maximum UTF-16 code units per request; at least two to admit one supplementary-plane character. */
  maxTextChars: number
  /** Maximum anonymous JSON-body bytes or paid assembled UTF-8 translation bytes. */
  maxResponseBytes: number
  /** Deadline for native admission and complete translation output, in milliseconds. */
  cantiluneTimeoutMs: number
  /** Requested output-token cap for independent native Flash translation. */
  cantiluneMaxOutputTokens: number
}

/** Explicit anonymous endpoint or native paid model route. */
export type TranslationProvider = AnonymousTranslationProvider | PaidTranslationProvider

/** Anonymous browser endpoint selected for one translation. */
export type AnonymousTranslationProvider = 'google' | 'bing'

/** Explicit native Cantilune credential route selected for paid translation. */
export type PaidTranslationProvider = 'cantilune-account' | 'cantilune-official'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-translator -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-user-model -->
<a id="moonweaveaicantilune-experimental-user-model"></a>

## `@moonweaveai/cantilune-experimental-user-model`

- `inject`: `memory`
- `source`: [`packages/experimental/user-model/src/index.ts:52`](../packages/experimental/user-model/src/index.ts)

```ts config-catalog
/** Deployment configuration of the user model. */
export interface Config {
  /** Longest preference value, routine description, and boundary reason, in characters. */
  maxTextChars: number
  /** Facts read per memory page while the model scans a resident's facts. */
  pageSize: number
  /** Words or phrases that block an inferred routine, matched whole and ignoring case. */
  sensitiveTerms: string[]
  /** Seconds between rereads of every resident's boundaries for the intervention policy. */
  boundaryRefreshSeconds: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-user-model -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-verify -->
<a id="moonweaveaicantilune-experimental-verify"></a>

## `@moonweaveai/cantilune-experimental-verify`

- `inject`: `evidence`
- `source`: [`packages/experimental/verify/src/index.ts:51`](../packages/experimental/verify/src/index.ts)

```ts config-catalog
/** Deployment configuration of `@moonweaveai/cantilune-experimental-verify`. */
export interface Config {
  /** Largest file read from the environment, in bytes. */
  maxFileBytes: number
  /** Milliseconds before a verification process is terminated. */
  processTimeoutMs: number
  /** Milliseconds a terminated process has to exit. */
  processGraceMs: number
  /** Bytes of each process output stream retained from the tail. */
  maxOutputBytes: number
  /** Longest excerpt recorded on a claim source, in UTF-16 code units. */
  maxExcerptChars: number
  /** Most findings one verdict lists. */
  maxFindings: number
  /** Most rows the `data` verifier reads. */
  maxDataRows: number
  /** Program and arguments that run Lean 4 over standard input; the working directory holds the Lake project with Mathlib. */
  leanCommand: string[]
  /** Program and arguments that run Z3 over standard input. */
  z3Command: string[]
  /** Program and arguments that run Python with SymPy installed. */
  pythonCommand: string[]
  /** Registered subagent provider that runs judges in this process. */
  subagentProvider: string
  /** Model provider route of the `rubric` judge; empty with an empty `rubricModel` disables it. */
  rubricProvider: string
  /** Model id of the `rubric` judge. */
  rubricModel: string
  /** Model provider route of the `cross-model` reviewer; empty with an empty `crossModelModel` disables it. */
  crossModelProvider: string
  /** Model id of the `cross-model` reviewer. */
  crossModelModel: string
  /** Overfull box size in points above which `latex-compile-log` reports a finding. */
  overfullBoundPt: number
  /** LaTeX environments whose literal numbers are headline claims. */
  headlineEnvironments: string[]
  /** LaTeX environments whose cells are table values. */
  tableEnvironments: string[]
  /** Literals that `latex-claim-consistency` accepts without a macro. */
  exemptLiterals: string[]
  /** Whether a generated macro whose claim is unverified passes `latex-claim-consistency`. */
  allowUnverifiedMacros: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-verify -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-watchdog -->
<a id="moonweaveaicantilune-experimental-watchdog"></a>

## `@moonweaveai/cantilune-experimental-watchdog`

- `inject`: `typert` · `storageDomain` · `connection` · `sessionQuery` · `sessions`
- `source`: [`packages/experimental/watchdog/src/index.ts:74`](../packages/experimental/watchdog/src/index.ts)

```ts config-catalog
/** Configuration for the Host-side watchdog plugin. */
export interface Config {
  /** Tool names counted as external sends. */
  externalSendTools: string[]
  /** Uppercase DSH_WATCHDOG_ variable holding the dedicated watchdog credential. */
  tokenEnv: string
  /** Host environment variable containing the credential's Unix expiry in milliseconds. */
  tokenExpiresAtEnv: string
  /** Whether allowed egress requests are written to the inbox audit stream; denials and policy changes always are. */
  auditEgressAllows: boolean
  /** Principals that receive Host-wide alerts after the resident directory confirms them as human members. */
  operators?: string[] | undefined
  /** Seconds between retries of alerts that Human Inbox has not yet confirmed. */
  alertRetrySeconds?: number | undefined
  /** Longest hold reason, in characters, stored on an environment the watchdog suspends; applied after redaction. */
  holdReasonMaxChars: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-watchdog -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-workforce -->
<a id="moonweaveaicantilune-experimental-workforce"></a>

## `@moonweaveai/cantilune-experimental-workforce`

- `inject`: `storageDomain` · `residents`
- `refs`: [`EgressPosture`](../packages/experimental/environment/src/index.ts)
- `source`: [`packages/experimental/workforce/src/index.ts:85`](../packages/experimental/workforce/src/index.ts)

```ts config-catalog
/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. Keys of removed settings are accepted. */
export interface ConfigInput {
  /** Probation spawner settings. */
  probation?: ProbationConfigInput
  /** Resident credential access settings. */
  credentials?: Partial<CredentialsConfig>
  [removedKey: string]: unknown
}

/** Probation settings as written in `cordis.yml`; absent fields receive the defaults of {@link ProbationConfig}. */
export type ProbationConfigInput = Partial<ProbationConfig>

/** Resident credential access settings. */
export interface CredentialsConfig {
  /**
   * Credential names residents read without a grant: provider API keys and infrastructure references. Every other
   * name, including one that no grant has ever named, is unreadable by residents until an active grant exists.
   */
  residentOpenNames: string[]
  /**
   * Allow active residents to resolve credentials declared by mounted `llm` provider routes (such as API keys
   * configured on the Models page and provider OAuth records) during host-side inference. Defaults to `true`.
   */
  allowConfiguredLlmProviders: boolean
}

/** Settings of the probation spawner; `enabled: false` mounts nothing. */
export interface ProbationConfig {
  /** Mounts `ctx.workforceProbation`; load fails when `ctx.environments` is absent. */
  enabled: boolean
  /** Preference-ordered isolated provider kinds; absent uses the providers of `ctx.environments`. `host` is refused. */
  providers: string[] | undefined
  /** Digest-pinned image of the candidate's environment; absent uses the default image of `ctx.environments`. */
  image: string | undefined
  /** Network posture of the candidate's environment; `disabled` gives it no network. */
  network: EgressPosture
  /** Absolute POSIX path where the candidate's `workspace` volume is mounted. */
  workspacePath: string
  /** Seconds one run may last, counted from the start of provisioning; the run is then cancelled. */
  runTimeoutSeconds: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-workforce -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-workspace-comms -->
<a id="moonweaveaicantilune-experimental-workspace-comms"></a>

## `@moonweaveai/cantilune-experimental-workspace-comms`

- `inject`: `workspaceDomain` · `spaceChat` · `humanInbox` · `autonomyAllowances` · `residents` · `spaceRegistry` · `storageDomain`
- `source`: [`packages/experimental/workspace-comms/src/index.ts:113`](../packages/experimental/workspace-comms/src/index.ts)

```ts config-catalog
/** Configuration of the communication kinds. */
export interface Config {
  /** Most recent messages of a conversation that `query` lists. */
  readonly historyWindow: number
  /** Most Inbox items `query` lists for a member. */
  readonly inboxWindow: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-workspace-comms -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-workspace-domain -->
<a id="moonweaveaicantilune-experimental-workspace-domain"></a>

## `@moonweaveai/cantilune-experimental-workspace-domain`

- `inject`: `storageDomain` · `spaceRegistry` · `residents` · `humanInbox`
- `source`: [`packages/experimental/workspace-domain/src/index.ts:72`](../packages/experimental/workspace-domain/src/index.ts)

```ts config-catalog
/** Configuration of the workspace domain. */
export interface Config {
  /** Minutes an unanswered approval stays open before the inbox expires it. */
  readonly approvalTtlMinutes: number
  /** Most activity rows one `activity` call returns. */
  readonly activityPageSize: number
  /** Most ledger rows one `activity` call reads while it looks for matching rows. */
  readonly activityScanLimit: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-workspace-domain -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-workspace-knowledge -->
<a id="moonweaveaicantilune-experimental-workspace-knowledge"></a>

## `@moonweaveai/cantilune-experimental-workspace-knowledge`

- `inject`: `storageDomain` · `spaceRegistry` · `workspaceDomain`
- `source`: [`packages/experimental/workspace-knowledge/src/index.ts:35`](../packages/experimental/workspace-knowledge/src/index.ts)

```ts config-catalog
/** Configuration of the knowledge kinds. */
export type Config = KnowledgeLimits

/** Limits of the file kind. */
export interface KnowledgeLimits {
  /** Largest file whose text is served in a `get` or written by `writeFile`, in bytes. */
  readonly maxInlineBytes: number
  /** Most entries one disk reconciliation adopts per Space. */
  readonly fileScanLimit: number
  /** Directory under the mounted directory that holds deleted files until they are restored or purged. */
  readonly trashDirectory: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-workspace-knowledge -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-workspace-people -->
<a id="moonweaveaicantilune-experimental-workspace-people"></a>

## `@moonweaveai/cantilune-experimental-workspace-people`

- `inject`: `workspaceDomain` · `storageDomain` · `spaceRegistry` · `org` · `residents` · `agentManagement` · `humanInbox` · `memberPreferences` · `autonomyAllowances`
- `refs`: [`AutonomyMode`](../packages/experimental/resident/src/index.ts)
- `source`: [`packages/experimental/workspace-people/src/index.ts:45`](../packages/experimental/workspace-people/src/index.ts)

```ts config-catalog
/** Configuration of the people kinds. */
export interface Config {
  /** Model route (`provider/model`) of an agent created without one. Empty requires every creation to name a model. */
  readonly defaultAgentModel: string
  /** Autonomy of agents without an override until `setDefaultAutonomy` stores another: `ask`, `auto`, or `full`. */
  readonly defaultAutonomy: Autonomy
}

/** The three unified permission modes: Ask every time (`ask`), Auto (`auto`), and Full access (`full`). */
export type Autonomy = AutonomyMode
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-workspace-people -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-experimental-worktree -->
<a id="moonweaveaicantilune-experimental-worktree"></a>

## `@moonweaveai/cantilune-experimental-worktree`

- `inject`: `workingDirectory` · `fs` · `subprocess` · `sandbox` · `sandboxPolicy`
- `source`: [`packages/experimental/worktree/src/index.ts:19`](../packages/experimental/worktree/src/index.ts)

```ts config-catalog
/** Worktree location, generated names, executables, and subprocess resource limits. */
export interface Config {
  /** Relative checkout pool inside the source repository. */
  directory?: string
  /** Prefix for automatically generated branch and checkout names. */
  namePrefix?: string
  /** Executable name or absolute execution-world path of a Git release that honors `GIT_NO_LAZY_FETCH`. */
  gitCommand?: string
  /** Node executable used for sandboxed directory allocation. */
  nodeCommand?: string
  /** Deadline in milliseconds for one command. */
  timeoutMs?: number
  /** Subprocess termination grace in milliseconds. */
  graceMs?: number
  /** Maximum captured bytes per subprocess output stream. */
  maxOutputBytes?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-experimental-worktree -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-feed-collector -->
<a id="moonweaveaicantilune-feed-collector"></a>

## `@moonweaveai/cantilune-feed-collector`

- `inject`: `typert` · `credentials` · `storageDomain`
- `source`: [`packages/workspace/feed-collector/src/index.ts:170`](../packages/workspace/feed-collector/src/index.ts)

```ts config-catalog
/** Collection limits applied by the Host. */
export interface Config {
  /** Deadline for one provider read, in milliseconds. */
  timeoutMs: number
  /** Maximum response bytes accepted by a Host read. */
  maxBytes: number
  /** Maximum number of items retained in one snapshot. */
  maxItems: number
  /** Maximum UTF-8 bytes retained from a provider-supplied item body. */
  maxItemBodyBytes?: number
  /** Byte limit per native News record-store snapshot, copied database plus WAL, or decoder output. */
  appleNewsCacheMaxBytes?: number
  /** Interval between automatic collection rounds and lifetime of a cached fixed-feed read, in milliseconds. */
  refreshIntervalMs: number
  /** Maximum concurrent reads of caller-selected public URLs. */
  maxInputReads: number
  /** Maximum same-origin redirects for caller-selected public URLs. */
  maxInputRedirects: number
  /** How long a Mastodon code can be submitted after registration. */
  mastodonAuthorizationTimeoutMs: number
  /** Authorization broker that exchanges issuer application codes. */
  authorizationBroker: string
  /** SearXNG engines used for explicit public site searches. Defaults to Bing, DuckDuckGo, Brave, and Google. */
  publicWebEngines?: readonly string[]
  /** Allow agent sessions (Work Sessions, Space Chat, Duty, Subagents) to invoke feed tools. Defaults to true. */
  allowAgentFeedTools?: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-feed-collector -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-file-reference-local -->
<a id="moonweaveaicantilune-file-reference-local"></a>

## `@moonweaveai/cantilune-file-reference-local`

- `inject`: `agents` · `workingDirectory`
- `source`: [`packages/context/file-reference-local/src/index.ts:35`](../packages/context/file-reference-local/src/index.ts)

```ts config-catalog
/** Local file-reference discovery configuration. */
export interface Config {
  /** Maximum ranked candidates returned for one query. */
  maxResults?: number
  /** Maximum indexed files and directories per agent workspace. */
  maxEntries?: number
  /** Directory basenames never traversed or offered. */
  excludedDirectories?: string[]
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-file-reference-local -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-fs-local -->
<a id="moonweaveaicantilune-fs-local"></a>

## `@moonweaveai/cantilune-fs-local`

- `source`: [`packages/fs/fs-local/src/index.ts:45`](../packages/fs/fs-local/src/index.ts)

```ts config-catalog
/** Configuration for the local filesystem backend. */
export interface Config {
  /** Base directory for relative paths. Defaults to `process.cwd()`. */
  cwd?: string
  /**
   * Exclusive UTF-8 byte limit on each overwrite-diff side, capped by the
   * runtime's safe allocation/decode maximum. Defaults to 10 MiB.
   */
  diffBasisMaxBytes?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-fs-local -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-fs-remote-helper -->
<a id="moonweaveaicantilune-fs-remote-helper"></a>

## `@moonweaveai/cantilune-fs-remote-helper`

- `inject`: `sandboxPolicy`
- `refs`: [`RemoteHelperProviderConfig`](../packages/ssh/remote-helper/src/index.ts)
- `source`: [`packages/ssh/fs-remote-helper/src/index.ts:27`](../packages/ssh/fs-remote-helper/src/index.ts)

```ts config-catalog
/** Configuration selecting the remote-helper connection backing this filesystem provider. */
export interface Config extends RemoteHelperProviderConfig {
  /** Logical connection name registered in `ctx.remoteHelper` or provided as a Cordis service (defaults to `'ssh'`). */
  connection?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-fs-remote-helper -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-fs-sandbox -->
<a id="moonweaveaicantilune-fs-sandbox"></a>

## `@moonweaveai/cantilune-fs-sandbox`

- `inject`: `sandboxPolicy`
- `refs`: [`LocalConfig`](#moonweaveaicantilune-fs-local)
- `source`: [`packages/fs/fs-sandbox/src/index.ts:45`](../packages/fs/fs-sandbox/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the local backend's knobs verbatim (`cwd` resolution default
 * and `diffBasisMaxBytes` overwrite-presentation bound). The sandbox default
 * (mode + `workspace-write` fallback root) is NOT here — `ctx.sandboxPolicy`
 * resolves each calling session for every enforcing capability.
 */
export type Config = LocalConfig
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-fs-sandbox -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-goal -->
<a id="moonweaveaicantilune-goal"></a>

## `@moonweaveai/cantilune-goal`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/goal/goal/src/index.ts:172`](../packages/goal/goal/src/index.ts)

```ts config-catalog
/** Deployment defaults for goal creation. */
export interface Config {
  /** Total rounds used when a create request omits its own cap. */
  defaultMaxGoalRounds?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-goal -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-headless -->
<a id="moonweaveaicantilune-headless"></a>

## `@moonweaveai/cantilune-headless`

- `inject`: `agentDefaultModel` · `agents` · `sessions`
- `source`: [`packages/bundle/headless/src/index.ts:43`](../packages/bundle/headless/src/index.ts)

```ts config-catalog
/** Plugin config: the task and run options resolved from this app's injected provider service. */
export interface Config {
  /** The prompt text for the single run; absent when the task arrives on stdin. */
  task?: string
  /** Exact Session identity to adopt; absent for a fresh random identity. An id with no stored Session fails. */
  sessionId?: string
  /** Whether stdout carries the machine-readable event stream instead of final text. */
  json?: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-headless -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-hmr -->
<a id="moonweaveaicantilune-hmr"></a>

## `@moonweaveai/cantilune-hmr`

- `refs`: `ChokidarOptions` (`chokidar`)
- `source`: [`packages/boot/hmr/src/index.ts:56`](../packages/boot/hmr/src/index.ts)

```ts config-catalog
/** Module roots and watcher timing, with Chokidar deployment options. */
export interface HmrConfig extends ChokidarOptions {
  /** Directory resolved against the owning context's base URL. */
  base?: string
  /** Module watch roots; an empty list leaves only explicit configuration watches. */
  root: string[]
  /** Milliseconds for combining module changes. */
  debounce: number
  /** Glob patterns excluded from module watching. */
  ignored: string[]
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-hmr -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-hooks-claude-code -->
<a id="moonweaveaicantilune-hooks-claude-code"></a>

## `@moonweaveai/cantilune-hooks-claude-code`

- `inject`: `shell` · `sessionProjections` · `workingDirectory`
- `source`: [`packages/experimental/hooks-claude-code/src/index.ts:51`](../packages/experimental/hooks-claude-code/src/index.ts)

```ts config-catalog
/** Plugin config: where the CC hook config lives + substitution roots. */
export interface Config {
  /**
   * Path to a `hooks.json` or a settings file whose `hooks` key holds the config.
   * Process-level: read once at load, a relative path resolves against the process
   * launch cwd, so one config applies to the whole process.
   * TODO(per-session-hook-config): per-session discovery of a project-local
   * `hooks.json` from each `session/new.cwd`.
   */
  configPath: string
  /**
   * Replaces `${CLAUDE_PLUGIN_ROOT}` in command strings (the plugin's root dir).
   */
  pluginRoot?: string
  /**
   * Replaces `${CLAUDE_PROJECT_DIR}` in command strings AND is exported as the
   * `CLAUDE_PROJECT_DIR` env var for hook processes. When omitted, the env var
   * defaults per-run to the agent's current directory (the
   * same dir the hook runs in) — Claude Code always exports this var, and common
   * unmodified hooks reference `$CLAUDE_PROJECT_DIR` for project-relative paths.
   */
  projectDir?: string
  /** Default per-hook timeout in ms when a hook sets none (CC default: 600000). */
  defaultTimeoutMs?: number
  /** Character cap for the `hook/result` event's persisted stderr summary. */
  stderrSummaryMaxChars?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-hooks-claude-code -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-hooks-codex -->
<a id="moonweaveaicantilune-hooks-codex"></a>

## `@moonweaveai/cantilune-hooks-codex`

- `inject`: `shell` · `sessionProjections` · `workingDirectory`
- `source`: [`packages/experimental/hooks-codex/src/index.ts:50`](../packages/experimental/hooks-codex/src/index.ts)

```ts config-catalog
/** Plugin config: where the Codex hooks.json lives + the model name for payloads. */
export interface Config {
  /**
   * Path to a Codex `hooks.json`. Process-level: read once at load, a relative
   * path resolves against the process launch cwd.
   * TODO(per-session-hook-config): per-session project-local discovery from each
   * `session/new.cwd`.
   */
  configPath: string
  /** The model name stamped on every payload (Codex includes `model` on each event). */
  model?: string
  /** Default per-hook timeout in ms when a hook sets none (Codex default: 600000). */
  defaultTimeoutMs?: number
  /** Character cap for the `hook/result` event's persisted stderr summary. */
  stderrSummaryMaxChars?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-hooks-codex -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-host-directory-picker-browse -->
<a id="moonweaveaicantilune-host-directory-picker-browse"></a>

## `@moonweaveai/cantilune-host-directory-picker-browse`

- `source`: [`packages/host/directory-picker-browse/src/index.ts:181`](../packages/host/directory-picker-browse/src/index.ts)

```ts config-catalog
/** Validated plugin configuration. */
export interface Config {
  /** Complete-result bound of one listing level; see {@link BrowseDirectoryPicker.Config}. */
  maxEntries: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-host-directory-picker-browse -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-host-frontend-static -->
<a id="moonweaveaicantilune-host-frontend-static"></a>

## `@moonweaveai/cantilune-host-frontend-static`

- `inject`: `webServer` · `connection`
- `source`: [`packages/host/frontend-static/src/index.ts:30`](../packages/host/frontend-static/src/index.ts)

```ts config-catalog
/** Plugin config: the dist anchor. */
export interface Config {
  /** Absolute path of index.html inside the dist root. */
  distIndex: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-host-frontend-static -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-host-open-in-app -->
<a id="moonweaveaicantilune-host-open-in-app"></a>

## `@moonweaveai/cantilune-host-open-in-app`

- `inject`: `webServer` · `connection` · `subprocess`
- `source`: [`packages/host/open-in-app/src/index.ts:50`](../packages/host/open-in-app/src/index.ts)

```ts config-catalog
/** Open-in-app host configuration. */
export interface Config {
  /**
   * Per-command deadline in milliseconds for catalog-resolution host
   * commands (`xcode-select`, the Windows registry reads).
   */
  readonly probeTimeoutMs: number
  /**
   * Per-command deadline in milliseconds for icon-extraction host commands
   * (`plutil`/`sips` on macOS, the PowerShell extraction on Windows).
   */
  readonly iconTimeoutMs: number
  /**
   * Early-failure watch window per launch, in milliseconds: a launcher still
   * running when the window closes counts as launched and keeps running, so
   * this bounds how long the open route holds a successful launch, not how
   * long an application may live.
   */
  readonly launchWatchMs: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-host-open-in-app -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-host-product-telemetry-otel -->
<a id="moonweaveaicantilune-host-product-telemetry-otel"></a>

## `@moonweaveai/cantilune-host-product-telemetry-otel`

- `inject`: `otel`
- `source`: [`packages/host/product-telemetry-otel/src/index.ts:19`](../packages/host/product-telemetry-otel/src/index.ts)

```ts config-catalog
/** Collector routing, application identity, and bounded in-memory batch settings. */
export interface Config {
  /** Full HTTP(S) logs URL. */
  endpoint: string
  /** Collector routing header. */
  channel: string
  /** Resource service.name supplied by the application composition. */
  serviceName: string
  /** Resource service.version supplied by the application composition. */
  serviceVersion: string
  /** Omit to honor OTEL_EXPORTER_OTLP_LOGS_COMPRESSION / OTEL_EXPORTER_OTLP_COMPRESSION. */
  compression?: 'none' | 'gzip'
  /** Maximum records per export; must not exceed maxQueueSize. */
  maxExportBatchSize: number
  /** Maximum queued records; the SDK drops new records when full. */
  maxQueueSize: number
  /** Delay before exporting a partial batch. */
  scheduledDelayMillis: number
  /** Exporter HTTP deadline, including SDK transient-error retries. */
  timeoutMillis: number
  /** Processor deadline for one batch export. */
  exportTimeoutMillis: number
  /** Drain deadline; expiry cancels pending exports before disposal completes. */
  shutdownTimeoutMillis: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-host-product-telemetry-otel -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-host-webserver -->
<a id="moonweaveaicantilune-host-webserver"></a>

## `@moonweaveai/cantilune-host-webserver`

- `source`: [`packages/host/webserver/src/index.ts:76`](../packages/host/webserver/src/index.ts)

```ts config-catalog
/** Web server listen, TLS, and response-compression config. */
export interface Config {
  /**
   * Listen address: a concrete IPv4 or IPv6 literal of one local interface,
   * for example the container's own Pod address from `hostname -i`. A loopback
   * literal (any address in 127/8, `::1`, or a mapped form of either) keeps the
   * server on this machine; any other literal serves the network that address
   * belongs to, over plain HTTP unless `tls` is set. The unspecified address —
   * IPv4 any, IPv6 any, and the IPv4-mapped forms of IPv4 any — is rejected at
   * load: it would expose the port on every interface at once.
   */
  host: string
  /** Listen port; zero requests an OS-assigned port. */
  port: number
  /**
   * Serve HTTPS with this certificate and key instead of plain HTTP. Both files
   * are read once, before the listener binds: an unreadable or empty file,
   * invalid PEM, or a key that does not match the certificate rejects
   * initialization rather than falling back to HTTP. The material is never
   * re-read, so replacing a certificate takes a reload. Omitted or null listens
   * over plain HTTP.
   */
  tls?: TlsConfig
  /** Response compression for socket-backed HTTP requests. @default 'none' */
  compression?: 'none' | 'gzip'
  /** Gzip DEFLATE level from 0 through 9. @default 1 */
  compressionLevel?: number
  /** Minimum known response length eligible for gzip; unknown-length streams are eligible. @default 1024 */
  compressionThresholdBytes?: number
}

/**
 * TLS material for the HTTPS listener: one certificate chain file and the
 * private key file it pairs with. Both hold PEM text and both resolve against
 * the process working directory.
 */
export interface TlsConfig {
  /** Certificate chain file, leaf certificate first, PEM, no passphrase. */
  certFile: string
  /** Private key file for the chain's leaf certificate; unencrypted PEM. */
  keyFile: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-host-webserver -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-jobs-local -->
<a id="moonweaveaicantilune-jobs-local"></a>

## `@moonweaveai/cantilune-jobs-local`

- `source`: [`packages/jobs/jobs-local/src/index.ts:48`](../packages/jobs/jobs-local/src/index.ts)

```ts config-catalog
/** Configuration for the process-local job registry. */
export interface Config {
  /**
   * Maximum `running` plus `stopping` jobs per exact owner or in the shared unowned bucket;
   * omission defaults to 10.
   */
  maxConcurrentJobsPerOwner?: number
  /** Live ring retention per job in UTF-8 bytes; omission defaults to 262144. */
  retainBytes?: number
  /**
   * Ring retention kept after a job settles, in UTF-8 bytes; omission defaults to 16384.
   * Settlement keeps every byte the model cursor has not consumed on top of
   * this cap; the first terminal model read then trims to it.
   */
  settledRetainBytes?: number
  /** Poll interval for a job's pull sources, in milliseconds; omission defaults to 150. */
  pumpPollMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-jobs-local -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-llm-cantilune-account -->
<a id="moonweaveaicantilune-llm-cantilune-account"></a>

## `@moonweaveai/cantilune-llm-cantilune-account`

- `inject`: `llm`
- `refs`: [`CantiluneCatalogModel`](../packages/llm/llm-cantilune/src/index.ts) · [`ProtocolConfig`](../packages/llm/llm-cantilune/src/index.ts) · `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/llm/llm-cantilune-account/src/config.ts:19`](../packages/llm/llm-cantilune-account/src/config.ts)

```ts config-catalog
/** Account route configuration; authentication comes exclusively from the account service. */
export interface Config extends Omit<ProtocolConfig, 'models'> {
  /** Deadline of one listing request, which also bounds a first-use wait (default five seconds). */
  modelsTimeoutMs: Volatile<number>
  /**
   * Listing age after which the next access refreshes it in the background;
   * a failed load retries after the same age (default ten minutes).
   */
  modelsMaxAgeMs: Volatile<number>
  /** Field overrides by model id, layered over the account listing and the built-in catalog. */
  modelOverrides: Volatile<Record<string, ModelOverride>>
}

/** Field overrides for one model; unset fields and empty lists inherit the underlying entry. */
export type ModelOverride = Omit<CantiluneCatalogModel, 'id'>
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-llm-cantilune-account -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-llm-cantilune-api-key -->
<a id="moonweaveaicantilune-llm-cantilune-api-key"></a>

## `@moonweaveai/cantilune-llm-cantilune-api-key`

- `inject`: `llm`
- `refs`: [`ProtocolConfig`](../packages/llm/llm-cantilune/src/index.ts) · `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/llm/llm-cantilune-api-key/src/config.ts:12`](../packages/llm/llm-cantilune-api-key/src/config.ts)

```ts config-catalog
/** Messages configuration with a per-request API-key reference. */
export interface Config extends ProtocolConfig {
  /** Credential reference resolved per request; defaults to CANTILUNE_API_KEY. */
  apiKeyEnv: Volatile<string>
  /** Deadline in milliseconds for an explicit model listing test. */
  modelsTimeoutMs: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-llm-cantilune-api-key -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-llm-pi-ai -->
<a id="moonweaveaicantilune-llm-pi-ai"></a>

## `@moonweaveai/cantilune-llm-pi-ai`

- `inject`: `llm`
- `refs`: `Api` (`@earendil-works/pi-ai`) · `CacheRetention` (`@earendil-works/pi-ai`) · `Model` (`@earendil-works/pi-ai`) · `ModelThinkingLevel` (`@earendil-works/pi-ai`) · `OpenAICompletionsCompat` (`@earendil-works/pi-ai`) · [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts) · `ThinkingBudgets` (`@earendil-works/pi-ai`) · `Transport` (`@earendil-works/pi-ai`) · `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/llm/llm-pi-ai/src/config.ts:222`](../packages/llm/llm-pi-ai/src/config.ts)

```ts config-catalog
/** Plugin configuration: the provider routes this instance owns. */
export interface Config {
  /**
   * pi-ai provider routes, keyed by provider. An empty (or omitted) dict is
   * the dormant settings-driven posture: the adapter mounts with no routes
   * and registers them the moment a settings section supplies profiles.
   */
  providers: Volatile<Record<string, PiAiProviderProfile>>
}

/** Configuration for one pi-ai provider route; the `providers` dict key IS the route. */
export interface PiAiProviderProfile {
  /** Credential reference (environment-variable name) resolved per request through `ctx.credentials`. */
  apiKeyEnv?: string
  /** Name shown by configuration surfaces; defaults to the route key. */
  displayName?: string
  /**
   * Wire protocol every model on this route speaks. Omission keeps each
   * installed catalog model's own protocol, which is why a catalog route needs
   * no protocol at all; a route the catalog does not ship must name one.
   */
  api?: string
  /** Endpoint for this route's models; defaults to the installed catalog's endpoint. */
  baseURL?: string
  /**
   * This route's model catalog. Omission serves the installed catalog for the
   * route unchanged; an explicit list replaces it, each entry defaulting its
   * unset fields from the installed model of the same id.
   */
  models?: PiAiModelProfile[]
  /**
   * Installed-catalog customizations by model id: each entry reshapes that
   * one model with the same fields a {@link models} entry takes, while the
   * rest of the catalog keeps serving untouched. Only meaningful on a catalog
   * route with no `models` list — `models` already replaces the catalog, so
   * an override beside it, on a route the catalog does not ship, or naming a
   * model the catalog does not describe is refused rather than skipped.
   */
  modelOverrides?: Record<string, PiAiModelOverride>
  /**
   * pi-ai wire-compatibility switches defaulting every model on this route
   * whose protocol declares them; each model's own `compat` overrides per
   * field. What neither sets keeps the installed catalog entry's value, then
   * pi-ai's own detection. A switch no model on the route could read is
   * refused rather than left looking applied.
   */
  compat?: PiAiCompatProfile
  /**
   * Context capacity for a model this route lists that neither the entry nor
   * the installed catalog sizes (default 262,144). A guess by construction, so
   * a deployment whose gateway serves smaller models corrects it here.
   */
  defaultContextWindow?: number
  /**
   * Output capability for a model this route lists that neither the entry nor
   * the installed catalog sizes (default 32,768). This sizes the model; it
   * never becomes a per-request cap on its own.
   */
  defaultMaxTokens?: number
  /**
   * Request modalities for a model this route lists that neither its entry's
   * {@link PiAiModelProfile.input} nor the installed catalog declares (default
   * `[text]`). A fallback like the capacities above, not an override: a
   * catalog model keeps the modalities the catalog records for it, and this
   * value never narrows one. A gateway serving vision models the catalog does
   * not describe declares `[text, image]` once here instead of on every entry.
   * Unlike an entry's list, this one may not be empty — nothing sits below it
   * to answer instead.
   */
  defaultInput?: PiAiModality[]
  /** Provider request headers, validated against Fetch when the profile resolves; Harness attribution wins reserved names. */
  headers?: Record<string, string>
  /** Provider-neutral pi-ai reasoning level. */
  reasoning?: ModelThinkingLevel
  /** Token budgets used by reasoning providers that support them. */
  thinkingBudgets?: ThinkingBudgets
  /** Prompt-cache retention preference. */
  cacheRetention?: CacheRetention
  /** Streaming transport preference. */
  transport?: Transport
  /** HTTP/provider SDK timeout in milliseconds. */
  timeoutMs?: number
  /** WebSocket connection timeout in milliseconds. */
  websocketConnectTimeoutMs?: number
  /** Maximum provider idle time while one stream read is outstanding. */
  streamIdleTimeoutMs?: number
  /**
   * Maximum base64-encoded image payload per request. When a request's
   * accumulated images exceed it, the oldest images are replaced by text
   * placeholders until the request fits, so a long session keeps completing
   * requests instead of being rejected by a request-size cap.
   */
  maxRequestImageBytes?: number
  /** Total-pixel budget for each deterministic inline request version. */
  requestImagePixelBudget?: number
  /**
   * Raw encoded-byte target for each deterministic inline request version;
   * the smallest quality-ladder output is used when no quality fits.
   */
  requestImageMaxBytes?: number
  /** Provider-owned model-request retry policy; omission uses normal mode with five retries. */
  retryPolicy?: RetryPolicyConfig
}

/** One configured model entry: an id plus the catalog fields it overrides. */
export interface PiAiModelProfile {
  /** Model id sent to the provider and accepted by {@link GenerateOptions.model}. */
  id: string
  /** Display name for selectors; defaults to the catalog name, then the id. */
  name?: string
  /** Maximum combined request and response context in tokens. */
  contextWindow?: number
  /**
   * Maximum output tokens. Configuring one also makes it this model's
   * per-request default; a value inherited from the installed catalog, or the
   * route's fallback, is the model's capability and never becomes a request
   * default on its own.
   */
  maxTokens?: number
  /**
   * Request modalities this model accepts. Absent — or empty, which describes
   * a model that accepts nothing and so states no answer either — keeps the
   * installed catalog entry's modalities, then the route's `defaultInput`.
   * Declaring images is what makes a hand-declared vision model usable, and
   * declaring text alone corrects a catalog model whose gateway does not serve
   * what the catalog records. This is a claim about the endpoint, not a check
   * of it: nothing interrogates a gateway for what it accepts, so a model
   * claiming images its endpoint refuses is refused by the provider instead,
   * mid-turn.
   */
  input?: PiAiModality[]
  /**
   * Selectable reasoning efforts. Absent inherits the installed catalog
   * entry's capability (a hand-declared model has none and does not reason);
   * `false` declares a non-reasoning model, which is how a profile strips
   * reasoning from a catalog model its gateway cannot serve; a non-empty dict
   * declares the offered levels and their wire spellings.
   */
  reasoningEfforts?: false | PiAiReasoningEfforts
  /** pi-ai wire-compatibility switches for this model, winning over the route's per field; one its protocol does not declare is refused. */
  compat?: PiAiCompatProfile
}

/**
 * Customization of one installed catalog model, keyed by its id in the
 * route's `modelOverrides` dict — the same fields a `models` entry may set,
 * with the id living in the key. Unlike a `models` list, overrides leave the
 * rest of the catalog serving untouched, which is what makes "correct one
 * model, keep the other thirty-seven" a three-line edit.
 */
export type PiAiModelOverride = Omit<PiAiModelProfile, 'id'>

/**
 * pi-ai wire-compatibility switches, set on the route (its models' default) or
 * per model (winning over the route, field by field).
 *
 * pi-ai decides each of these from the provider id and baseURL when no layer
 * sets it, and a private gateway's URL says nothing: for an endpoint it does
 * not recognize the detection answers as though it were OpenAI itself, which
 * is wrong for most OpenAI-compatible gateways. So every field here is one a
 * deployment must be able to state because nothing can infer it, while the
 * fields pi-ai's catalog sets for a named vendor stay withheld.
 *
 * A field belongs to the protocols whose upstream compat type declares it: a
 * model-level switch its protocol does not take fails resolution, and a
 * route-level one skips past models it cannot fit. "The three Responses
 * protocols" below means `openai-responses`, `azure-openai-responses`, and
 * `openai-codex-responses`, which pi-ai gives one shared compat type, so a
 * switch settable on one is settable on all three.
 */
export interface PiAiCompatProfile {
  /** Whether the endpoint accepts `store`; `openai-completions`. */
  supportsStore?: boolean
  /**
   * Whether the endpoint accepts the `developer` role for the system prompt,
   * which pi-ai sends only to a reasoning model; `false` keeps `system`.
   * `openai-completions` and the three Responses protocols.
   */
  supportsDeveloperRole?: boolean
  /** Whether the endpoint accepts `reasoning_effort`; `openai-completions`. */
  supportsReasoningEffort?: boolean
  /** Whether the endpoint accepts `stream_options: {include_usage: true}`; `openai-completions`. */
  supportsUsageInStreaming?: boolean
  /**
   * Whether streams include `finish_reason`; `false` lets pi-ai infer the
   * terminal reason when the stream ends; `openai-completions`.
   */
  supportsFinishReason?: boolean
  /** Which output-cap field the endpoint reads; `openai-completions`. */
  maxTokensField?: NonNullable<OpenAICompletionsCompat['maxTokensField']>
  /** Whether tool results must carry `name`; `openai-completions`. */
  requiresToolResultName?: boolean
  /** Whether a user message after tool results needs an assistant message between; `openai-completions`. */
  requiresAssistantAfterToolResult?: boolean
  /** Whether thinking blocks must travel as text in `<thinking>` delimiters; `openai-completions`. */
  requiresThinkingAsText?: boolean
  /** Whether replayed assistant messages need an empty `reasoning_content` while reasoning is on; `openai-completions`. */
  requiresReasoningContentOnAssistantMessages?: boolean
  /** Reasoning parameter format the endpoint expects; `openai-completions`. */
  thinkingFormat?: PiAiThinkingFormat
  /**
   * Kwargs sent as `chat_template_kwargs`, which pi-ai reads only under the
   * two `chat-template` thinking formats; `openai-completions`. Nothing checks
   * that pairing: the format in force may come from the installed catalog
   * entry or from pi-ai's own baseURL detection, neither of which resolution
   * can read, so kwargs set beside another format are sent nowhere.
   */
  chatTemplateKwargs?: NonNullable<OpenAICompletionsCompat['chatTemplateKwargs']>
  /** Arguments sent as `chat_template_args` under the `baseten` thinking format; `openai-completions`. */
  chatTemplateArgs?: NonNullable<OpenAICompletionsCompat['chatTemplateArgs']>
  /** Alias for `thinkingTokenBudgetField: "thinking_token_budget"`; an explicit field wins. `openai-completions`. */
  supportsThinkingTokenBudget?: boolean
  /** Request field carrying the reasoning budget from `thinkingBudgets`; omitted unless configured. `openai-completions`. */
  thinkingTokenBudgetField?: PiAiThinkingTokenBudgetField
  /** vLLM scheduler `priority`; lower runs earlier, and the server must enable priority scheduling. Omitted unless configured. */
  vllmPriority?: number
  /** Whether `openai-responses` accepts `max_output_tokens`; `false` omits it. Azure and Codex ignore this shared compat field. */
  supportsMaxOutputTokens?: boolean
  /**
   * Whether the endpoint accepts `strict` in tool definitions;
   * `openai-completions`, the three Responses protocols, `bedrock-converse-stream`.
   */
  supportsStrictMode?: boolean
  /** Prompt-cache marker convention; `openai-completions`. */
  cacheControlFormat?: NonNullable<OpenAICompletionsCompat['cacheControlFormat']>
  /**
   * Whether the endpoint accepts long prompt-cache retention;
   * `openai-completions`, the three Responses protocols, `anthropic-messages`.
   */
  supportsLongCacheRetention?: boolean
  /** Whether the endpoint accepts per-tool `eager_input_streaming`; `anthropic-messages`. */
  supportsEagerToolInputStreaming?: boolean
  /** Whether the endpoint accepts `cache_control` on tool definitions; `anthropic-messages`. */
  supportsCacheControlOnTools?: boolean
  /** Whether the endpoint accepts the `temperature` request field; `anthropic-messages`. */
  supportsTemperature?: boolean
  /** Whether to force adaptive thinking regardless of model id; `anthropic-messages`. */
  forceAdaptiveThinking?: boolean
  /** Whether to replay an empty thinking signature instead of converting thinking to text; `anthropic-messages`. */
  allowEmptySignature?: boolean
  /** Whether the endpoint accepts Anthropic strict tool schemas; `anthropic-messages`. */
  supportsStrictTools?: boolean
}

/** One request modality a pi-ai model may accept. */
export type PiAiModality = Model<Api>['input'][number]

/**
 * Selectable reasoning efforts for one model: each key is a level the model
 * offers (and selectors show), and its value is the wire spelling dispatch
 * sends for it. `off` alone may leave its value empty — "supported, send
 * nothing" — because for most providers not thinking is the parameter's
 * absence; every other declared level must name a wire value. A level absent
 * from the dict is not offered.
 */
export type PiAiReasoningEfforts = Partial<Record<ModelThinkingLevel, string | null>>

/** One reasoning-dispatch wire format a profile may name. */
export type PiAiThinkingFormat = NonNullable<OpenAICompletionsCompat['thinkingFormat']>

/** The reasoning-budget field spellings pi-ai accepts. */
export type PiAiThinkingTokenBudgetField = NonNullable<OpenAICompletionsCompat['thinkingTokenBudgetField']>
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-llm-pi-ai -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-llm-replay -->
<a id="moonweaveaicantilune-llm-replay"></a>

## `@moonweaveai/cantilune-llm-replay`

- `inject`: `llm`
- `refs`: [`ModelModality`](../packages/llm/llm/src/index.ts) · [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts) · [`SystemPromptUpdate`](../packages/llm/llm/src/index.ts) · [`ToolUpdate`](../packages/llm/llm/src/index.ts)
- `source`: [`packages/test-support/llm-replay/src/index.ts:1135`](../packages/test-support/llm-replay/src/index.ts)

```ts config-catalog
/** Plugin config: the {@link ReplayConfig} inputs, each defaulting to its `DSH_SNAPSHOT_*` env var in `apply`. */
export interface Config {
  /** Override the fixture path; defaults to `$DSH_SNAPSHOT_FILE`. */
  file?: string
  /** Override the sidecar path; defaults to `$DSH_SNAPSHOT_OVERRIDE`. */
  overrideFile?: string
  /**
   * Override the child-log paths; defaults to `$DSH_SNAPSHOT_CHILD_FILES` (a
   * path-separator-delimited list). Each is a recorded subagent session log for
   * a nested-agent scenario; absent/empty for a single-session scenario.
   */
  childFiles?: string[]
  /** Optional replay-only provider catalog; absent or empty selects catch-all waterfall replay. */
  providers?: ReplayProviderConfig[]
  /** Optional per-chunk pacing delay in ms (see {@link ReplayConfig.paceMs}); absent keeps burst yield. */
  paceMs?: number
}

/** One provider route exposed by the replay adapter. */
export interface ReplayProviderConfig {
  /** Provider route used for replay requests. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Advisory models exposed to replay scenarios that exercise discovery. */
  models?: ReplayModelConfig[]
  /** Optional provider-owned retry policy used by assembled recovery snapshots. */
  retryPolicy?: RetryPolicyConfig
}

/** One model exposed by a replay-only provider catalog. */
export interface ReplayModelConfig {
  /** Model id used for replay requests. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Optional selector description. */
  description?: string
  /** Optional positive integer context capacity published by the replay adapter. */
  contextWindow?: number
  /** Optional declared input modalities, so a scenario can exercise capability gates (e.g. image-capable `read_image`). */
  inputModalities?: readonly ModelModality[]
  /**
   * Optional per-request output cap the replay route materializes when callers
   * omit one, so replay reconstructs the request header a live catalog produced.
   */
  defaultMaxTokens?: number
  /**
   * Optional flat visual-token price the replay route declares for every
   * retained request image, so keyless scenarios exercise route-priced
   * request pressure; each occurrence is priced at this value plus its
   * request-preview handle text. Requires {@link inputModalities} to include
   * `image` — a text-only route never sends visual tokens. Absent declares
   * no image pricing.
   */
  imageRequestTokens?: number
  /** Optional reasoning-effort ids from least to greatest selectable effort. */
  reasoningEfforts?: string[]
  /**
   * Optional effort materialized when callers omit one; must appear in
   * {@link reasoningEfforts} or call resolution rejects the route.
   */
  defaultReasoningEffort?: string
  /** Optional in-history system prompt replacement for a keyless replay route. */
  systemPromptUpdate?: SystemPromptUpdate
  /** Optional mid-conversation tool declaration mode for a keyless replay route. */
  toolUpdate?: ToolUpdate
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-llm-replay -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-llm-retry -->
<a id="moonweaveaicantilune-llm-retry"></a>

## `@moonweaveai/cantilune-llm-retry`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/llm/llm-retry/src/index.ts:25`](../packages/llm/llm-retry/src/index.ts)

```ts config-catalog
/** This policy executor has no config; providers own `retryPolicy`. */
export type Config = Readonly<Record<string, never>>
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-llm-retry -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-lsp-stdio -->
<a id="moonweaveaicantilune-lsp-stdio"></a>

## `@moonweaveai/cantilune-lsp-stdio`

- `inject`: `fs` · `lsp` · `subprocess`
- `source`: [`packages/lsp/lsp-stdio/src/index.ts:82`](../packages/lsp/lsp-stdio/src/index.ts)

```ts config-catalog
/** Plugin configuration: provider id → local language-server configuration. */
export interface Config {
  /** Non-empty table of stable provider ids to independent local server configurations. */
  servers: Record<string, LspLocalServerConfig>
}

/** One configured local language server and its host bounds. */
export interface LspLocalServerConfig {
  /** Executable to spawn (absolute, or resolved on PATH at load). */
  command: string
  /** Lowercase leading-dot extension → LSP language id (e.g. `{ '.ts': 'typescript' }`). */
  extensionToLanguage: Record<string, string>
  /** Arguments passed to the executable (no shell). Default `[]`. */
  args?: string[]
  /** Extra env vars merged on top of the scrubbed ambient env. Default `{}`. */
  env?: Record<string, string>
  /** Static `initialize` options forwarded to the server. Default `null`. */
  initializationOptions?: unknown
  /** Static answer to every `workspace/configuration` item. Default `null`. */
  configuration?: unknown
  /** Largest single framed message accepted from the server (bytes). Default 16000000. */
  maxMessageBytes?: number
  /** Largest stderr tail retained for diagnostics (bytes). Default 1000000. */
  maxStderrBytes?: number
  /** Largest source file this host will open (bytes). Default 4000000. */
  maxDocumentBytes?: number
  /** Graceful `shutdown`/`exit` budget before escalation (ms). Default 5000. */
  shutdownTimeoutMs?: number
  /** Request-cancel and SIGTERM→SIGKILL grace (ms). Default 2000. */
  killGraceMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-lsp-stdio -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-mcp-client -->
<a id="moonweaveaicantilune-mcp-client"></a>

## `@moonweaveai/cantilune-mcp-client`

- `inject`: `tools`
- `source`: [`packages/mcp/mcp-client/src/index.ts:185`](../packages/mcp/mcp-client/src/index.ts)

```ts config-catalog
/** Configuration for one stdio or Streamable HTTP MCP server. */
export type Config = StdioConfig | StreamableHttpConfig

/** Config for connecting to an MCP server via a spawned child process over stdio. */
export interface StdioConfig {
  /** Selects child-process stdio transport. */
  transport: 'stdio'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique across live mcp-client instances.
   */
  serverName: string
  /** Executable used to start the server. */
  command: string
  /** Arguments passed directly, without shell interpolation. */
  args: string[]
  /** Extra env vars merged on top of scrubbed ambient env. */
  env: Record<string, string>
  /** Working directory for the child process. */
  cwd: string
  /** Timeout per tool call or resource request in milliseconds. */
  toolCallTimeoutMs: number
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /** Maximum UTF-8 bytes of attributed server instructions (default 32768). */
  maxInstructionBytes?: number
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
  /** Minimum and fallback Tasks polling interval in milliseconds (default 1000). */
  taskPollIntervalMs?: number
  /** Polling backoff, poll-count, duration, and mid-task input limits for MCP Tasks; defaults apply in resolve. */
  tasks?: TaskPollConfig
  /** MCP specification revision the connection is pinned to; only {@link PINNED_PROTOCOL_VERSION} is accepted (default). */
  protocolVersion?: string
  /** Maximum Multi Round-Trip Request rounds per call (default 10). */
  maxInputRounds?: number
  /**
   * Where the server runs: `host` (default) starts it on the Host; `environment` starts it inside the environment
   * bound to the owning Agent, which needs an Agent-scoped instance and a mounted `ctx.mcpPlacement` provider.
   */
  placement?: McpPlacementKind
  /** Milliseconds a server or relay process inside an environment may take to exit before it is terminated (default 2000). */
  terminateGraceMs?: number
}

/** Config for connecting to an MCP server over Streamable HTTP (SSE). */
export interface StreamableHttpConfig {
  /** Selects Streamable HTTP transport. */
  transport: 'streamable-http'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique across live mcp-client instances.
   */
  serverName: string
  /** MCP endpoint URL. */
  url: string
  /** Additional headers attached to MCP requests. */
  headers: Record<string, string>
  /**
   * Sign in with OAuth 2.1 (PKCE) instead of static headers. Requires the credential store, which keeps the client
   * registration and tokens; the connector page starts and completes the sign-in.
   */
  oauth?: OAuthConfig
  /** Timeout per tool call or resource request in milliseconds. */
  toolCallTimeoutMs: number
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /** Maximum UTF-8 bytes of attributed server instructions (default 32768). */
  maxInstructionBytes?: number
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
  /** Minimum and fallback Tasks polling interval in milliseconds (default 1000). */
  taskPollIntervalMs?: number
  /** Polling backoff, poll-count, duration, and mid-task input limits for MCP Tasks; defaults apply in resolve. */
  tasks?: TaskPollConfig
  /** MCP specification revision the connection is pinned to; only {@link PINNED_PROTOCOL_VERSION} is accepted (default). */
  protocolVersion?: string
  /** Maximum Multi Round-Trip Request rounds per call (default 10). */
  maxInputRounds?: number
  /**
   * Where the server runs: `host` (default) starts it on the Host; `environment` starts it inside the environment
   * bound to the owning Agent, which needs an Agent-scoped instance and a mounted `ctx.mcpPlacement` provider.
   */
  placement?: McpPlacementKind
  /** Milliseconds a server or relay process inside an environment may take to exit before it is terminated (default 2000). */
  terminateGraceMs?: number
  /** Executable inside the environment that runs the port-forward relay; used only with placement `environment` (default `node`). */
  relayCommand?: string
  /** Maximum simultaneously open forwarded connections; used only with placement `environment` (default 16). */
  maxForwardedConnections?: number
}

/** Automatic reconnect policy for one MCP server connection. */
export interface ReconnectConfig {
  /** Reconnect automatically after a lost connection (default true). */
  enabled?: boolean
  /** First reconnect delay in milliseconds; doubles per consecutive failed attempt (default 500). */
  initialDelayMs?: number
  /** Backoff ceiling in milliseconds; also the uptime after which the attempt budget resets (default 30000). */
  maxDelayMs?: number
  /** Consecutive failed attempts per outage before giving up for good (default 10). */
  maxAttempts?: number
}

/** Polling backoff, lifetime, and mid-task input configuration for MCP Tasks. */
export interface TaskPollConfig {
  /** Initial `tasks/get` polling delay in milliseconds (default 1000, or `taskPollIntervalMs` when set). */
  initialPollIntervalMs?: number
  /** Maximum `tasks/get` polling delay after exponential backoff in milliseconds (default 30000). */
  maxPollIntervalMs?: number
  /** Multiplier applied per consecutive `working` poll; must be finite and >= 1 (default 2). */
  backoffMultiplier?: number
  /** Maximum number of `tasks/get` polls per task before failing the job (default 300). */
  maxPollAttempts?: number
  /** Maximum total wall-clock duration of one background task job in milliseconds (default 3600000). */
  maxDurationMs?: number
  /** Foreground wait timeout for mid-task `ask_user_question` input in milliseconds (default 120000). */
  inputTimeoutMs?: number
}

/** Where a server process runs. */
export type McpPlacementKind = 'host' | 'environment'

/** OAuth sign-in settings of one Streamable HTTP server. */
export interface OAuthConfig {
  /** Callback URL the authorization server returns the person to; the host application serves it. */
  redirectUrl: string
  /** Space-separated scopes to request; omitted lets the server's challenge and metadata decide. */
  scope?: string
  /** Name shown on the consent screen. */
  clientName?: string
  /**
   * HTTPS URL of this client's Client ID Metadata Document. When the authorization server supports it, the URL is the
   * client identifier and no dynamic registration happens.
   */
  clientMetadataUrl?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-mcp-client -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-message-feedback -->
<a id="moonweaveaicantilune-message-feedback"></a>

## `@moonweaveai/cantilune-message-feedback`

- `inject`: `sessionPersistence` · `sessions`
- `source`: [`packages/feedback/message-feedback/src/index.ts:40`](../packages/feedback/message-feedback/src/index.ts)

```ts config-catalog
/** Required deployment policy for optional notes. */
export interface Config {
  /** Maximum UTF-8 byte length accepted for one note. */
  readonly maxNoteBytes: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-message-feedback -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-office-to-pdf -->
<a id="moonweaveaicantilune-office-to-pdf"></a>

## `@moonweaveai/cantilune-office-to-pdf`

- `source`: [`packages/document/office-to-pdf/src/index.ts:31`](../packages/document/office-to-pdf/src/index.ts)

```ts config-catalog
/** Provider concurrency and kit rendering/font configuration. */
export interface Config {
  /** Maximum simultaneous conversions; queued callers remain cancellable. */
  maxConcurrentConversions: number
  /** Maximum metadata-only jobs awaiting source admission. */
  maxQueuedJobs: number
  /** Maximum outstanding conversion readers. */
  maxReaders: number
  /** Maximum reserved bytes across admitted source reads and conversions. */
  maxSourceBytes: number
  /** Maximum concurrent background jobs; zero refuses speculative work. */
  maxBackgroundConversions: number
  /** Maximum retained content-addressed PDFs. */
  maxCachedEntries: number
  /** Maximum retained PDF bytes. */
  maxCachedBytes: number
  /** Maximum retained source-version aliases to cached content. */
  maxSourceEntries: number
  /** Conversion deadline in milliseconds; excludes the DSH queue. */
  timeoutMs: number
  /** Maximum authorized source bytes. */
  maxInputBytes: number
  /** Maximum complete PDF bytes. */
  maxOutputBytes: number
  /** Exported raster-image DPI. */
  maxImageResolution: number
  /** Maximum OOXML ZIP entries. */
  maxArchiveEntries: number
  /** Maximum total declared uncompressed OOXML bytes. */
  maxUncompressedBytes: number
  /** Absolute font roots; omission uses the kit's platform defaults. */
  fontDirectories?: string[]
  /** Ordered font-family preference groups; omission retains the kit defaults. */
  fontFallbacks?: string[][]
  /** Maximum physical font files indexed by each converter. */
  maxFontFiles: number
  /** Maximum individual font-file bytes. */
  maxFontFileBytes: number
  /** Maximum original font bytes loaded for a conversion. */
  maxLoadedFontBytes: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-office-to-pdf -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-permission-presets -->
<a id="moonweaveaicantilune-permission-presets"></a>

## `@moonweaveai/cantilune-permission-presets`

- `inject`: `shell` · `approval` · `sessions` · `sessionProjections`
- `refs`: [`ApprovalPolicy`](subsystems/approval.zh.md) · [`SandboxMode`](subsystems/sandbox.zh.md) · `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/interaction/permission-presets/src/index.ts:159`](../packages/interaction/permission-presets/src/index.ts)

```ts config-catalog
/** The {@link PermissionPresetService} config: preset table and composition default. */
export interface Config {
  /**
   * The preset table: name → knob bundle. Defaults to `workspace-write`
   * (workspace-write + ask) and `danger-full-access` (danger-full-access +
   * never). The names `custom` and `auto` are reserved for derived state and
   * the Auto review integration respectively.
   */
  presets: Record<string, PresetSpec>
  /**
   * Default for new sessions. When omitted, the preset matching the composed
   * sandbox and approval defaults is used.
   */
  defaultPreset: Volatile<string | undefined>
}

/** One preset's sandbox/approval bundle and optional client presentation. */
export interface PresetSpec {
  /** The `sandbox/mode` value the preset writes through. */
  sandbox: SandboxMode
  /** The `approval/policy` value the preset writes through. */
  approval: ApprovalPolicy
  /** The display label a client shows for this preset; the raw table key when omitted. */
  name?: string
  /** One user-facing sentence on what the preset means; omitted when not configured. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-permission-presets -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-persona -->
<a id="moonweaveaicantilune-persona"></a>

## `@moonweaveai/cantilune-persona`

- `inject`: `systemPrompt`
- `source`: [`packages/preset/persona/src/index.ts:30`](../packages/preset/persona/src/index.ts)

```ts config-catalog
/** Plugin config: the persona text this composition contributes. */
export interface Config {
  /**
   * Persona prose rendered as the `deployment:persona-prefix` section. A template:
   * complete `{{…}}` groups interpolate strictly against registered prompt
   * variables. Empty text drops the section at render, matching the registry.
   */
  prefix: string
  /**
   * Persona suffix template rendered after first-party guidance. Omitted or empty
   * text shadows the deployment suffix away; interpolation is strict.
   */
  suffix?: string
  /** Make the prefix the complete system prompt, suppressing the suffix and every other section. */
  complete?: boolean
  /** Suppress dynamic runtime-context snapshots for this persona's agent scope. */
  includeRuntimeContext?: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-persona -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-plan-mode -->
<a id="moonweaveaicantilune-plan-mode"></a>

## `@moonweaveai/cantilune-plan-mode`

- `inject`: `tools` · `systemPrompt` · `sessionProjections`
- `source`: [`packages/plan/plan-mode/src/index.ts:69`](../packages/plan/plan-mode/src/index.ts)

```ts config-catalog
/** Deployment-owned plan guidance. */
export interface PlanModeConfig {
  /** Guidance rendered as the `plan:policy` prompt section while plan mode is active. */
  section: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-plan-mode -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-plugin-manager -->
<a id="moonweaveaicantilune-plugin-manager"></a>

## `@moonweaveai/cantilune-plugin-manager`

- `inject`: `loader` · `profileContext`
- `source`: [`packages/boot/plugin-manager/src/index.ts:46`](../packages/boot/plugin-manager/src/index.ts)

```ts config-catalog
/** The pnpm executable, registries, and limits for diagnostics, lookups and connection checks. */
export interface Config {
  /** The pnpm executable name or path; resolved through `PATH` like the `dsh plugin` command. */
  pnpmCommand?: string
  /** Maximum retained package-operation diagnostic bytes. */
  outputBytes?: number
  /** Maximum time to wait for another process's profile package operation. */
  lockWaitMs?: number
  /** Bound on one registry lookup an inspection runs, in milliseconds. */
  inspectTimeoutMs?: number
  /** Maximum duration of the GitHub repository connection check before installation, in milliseconds. */
  githubConnectionTimeoutMs?: number
  /** Maximum time one captured package run may print nothing before the manager terminates it, in milliseconds. */
  idleTimeoutMs?: number
  /** The registry lookups and installations ask first, as an http(s) URL; absent, the one pnpm's own configuration names. */
  registry?: string
  /**
   * Registries asked in turn, as http(s) URLs, while the one before is unreachable or holds no copy of the package.
   * A registry outside this set and `registry` is asked alone, and so is the one pnpm's own configuration names
   * unless that is npm's own registry or one of these.
   */
  fallbackRegistries?: string[]
  /** Trusted publishers: id to the base64 SPKI DER ed25519 public key that verifies their permission signatures. */
  publishers?: Record<string, string>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-plugin-manager -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-plugin-market -->
<a id="moonweaveaicantilune-plugin-market"></a>

## `@moonweaveai/cantilune-plugin-market`

- `inject`: `pluginManager`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/boot/plugin-market/src/index.ts:36`](../packages/boot/plugin-market/src/index.ts)

```ts config-catalog
/** Index sources and fetch limits. */
export interface Config {
  /** Index URLs in display order; Settings and `setIndexes` write this field without remounting the service. */
  indexes: Volatile<string[]>
  /** Deadline for one index fetch, including the body. */
  fetchTimeoutMs: number
  /** Largest accepted index body in bytes. */
  maxBytes: number
  /** Lifetime of a successfully read index document. */
  cacheTtlMs: number
  /** Trusted publishers: id to the base64 SPKI DER ed25519 public key that verifies their permission signatures. */
  publishers: Record<string, string>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-plugin-market -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-plugin-package-inventory-cantilune -->
<a id="moonweaveaicantilune-plugin-package-inventory-cantilune"></a>

## `@moonweaveai/cantilune-plugin-package-inventory-cantilune`

- `inject`: `agents` · `cantiluneLlmApiExtensions` · `loader`
- `source`: [`packages/llm/plugin-package-inventory-cantilune/src/index.ts:32`](../packages/llm/plugin-package-inventory-cantilune/src/index.ts)

```ts config-catalog
/** Plugin-package request contribution configuration. */
export interface Config {
  /** Contribute `dsh_plugin_packages` to official Cantilune requests. Defaults to `true`. */
  enabled?: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-plugin-package-inventory-cantilune -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-project-graph -->
<a id="moonweaveaicantilune-project-graph"></a>

## `@moonweaveai/cantilune-project-graph`

- `inject`: `spaceRegistry` · `storageDomain`
- `source`: [`packages/workspace/project-graph/src/index.ts:30`](../packages/workspace/project-graph/src/index.ts)

```ts config-catalog
/** Deployment caps; requests may select smaller complete-response limits. */
export interface Config {
  /** Maximum graph entries per response; defaults to 100. */
  maxPageSize?: number
  /** Maximum serialized UTF-8 response bytes; defaults to 65536. */
  maxResultBytes?: number
  /** Maximum serialized full projection retained for an observation; defaults to 4 MiB. */
  maxProjectionBytes?: number
  /** Maximum persisted observations per actor and delegated project scope; defaults to 32. */
  maxObservations?: number
  /** Maximum traversal hop count; defaults to 8. */
  maxDepth?: number
  /** Maximum durable project checkpoints per actor and scope; defaults to 1000. */
  maxCheckpoints?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-project-graph -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-ptc-runtime-node -->
<a id="moonweaveaicantilune-ptc-runtime-node"></a>

## `@moonweaveai/cantilune-ptc-runtime-node`

- `inject`: `fs` · `subprocess` · `sandbox` · `sandboxPolicy`
- `source`: [`packages/ptc-runtime/ptc-runtime-node/src/config.ts:7`](../packages/ptc-runtime/ptc-runtime-node/src/config.ts)

```ts config-catalog
/** Deployment-varying runtime bounds and launch choices. */
export interface Config {
  /** Worker invocation in the subprocess world; omitted selects the local carrier. */
  launch?: LaunchConfig
  /** per-call starts fresh processes; persistent-in-memory retains a REPL per owner under the same file policy. */
  executionMode?: 'per-call' | 'persistent-in-memory'
  /** Default elapsed deadline, including nested tool and approval waits. */
  timeoutMs?: number
  /** Maximum numeric elapsed budget accepted by resolve. */
  maxTimeoutMs?: number
  /** Combined serialized logs, completion and diagnostic byte cap. */
  maxOutputBytes?: number
  /** V8 old-generation heap limit in MiB; native allocations are excluded. */
  maxOldGenerationSizeMb?: number
  /** Maximum control frame, outstanding argument and queued control-output bytes. */
  maxMessageBytes?: number
  /** Maximum simultaneous host binding calls accepted from a program. */
  maxPendingCalls?: number
  /** Managed process termination and output-drain grace in milliseconds. */
  graceMs?: number
}

/** Deployment-owned worker invocation in the subprocess execution world. */
export type LaunchConfig = {
  /** Start a separately installed Node executable and JavaScript bootstrap. */
  kind: 'node-script'
  /** Executable name or path resolved by the subprocess provider. */
  executable: string
  /** Absolute preinstalled bootstrap; omitted maps this package's bootstrap into the execution world. */
  bootstrapPath?: string
} | {
  /** Start the private PTC worker embedded in a packaged executable. */
  kind: 'embedded'
  /** Packaged executable name or path resolved by the subprocess provider. */
  executable: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-ptc-runtime-node -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-pwsh-local -->
<a id="moonweaveaicantilune-pwsh-local"></a>

## `@moonweaveai/cantilune-pwsh-local`

- `inject`: `subprocess`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/shell/pwsh-local/src/index.ts:58`](../packages/shell/pwsh-local/src/index.ts)

```ts config-catalog
/** Validated plugin configuration with live command budgets. */
export interface Config {
  /** Default working directory for commands (default: process.cwd()). */
  cwd: Volatile<string | undefined>
  /** Default foreground timeout in milliseconds. */
  timeoutMs: Volatile<number>
  /** Upper bound for per-call timeout overrides. */
  maxTimeoutMs: Volatile<number>
  /** Per-stream in-memory output cap; overflow spills to a temp file. */
  maxOutputBytes: Volatile<number>
  /** Per-stream spill-file cap; larger streams retain only their in-memory tail. */
  maxSpillBytes: Volatile<number>
  /** Grace period for kill escalation and inherited pipes; at most `MAX_TIMER_DELAY_MS`. */
  graceMs: Volatile<number>
  /**
   * Explicit pwsh executable. When omitted, well-known Windows install
   * locations and PATH entries are probed in order (PowerShell 7 install,
   * PATH entries such as the Microsoft Store install, then Windows
   * PowerShell 5.1), falling back to a bare `pwsh` resolved through PATH.
   */
  pwshPath: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-pwsh-local -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-pwsh-sandbox -->
<a id="moonweaveaicantilune-pwsh-sandbox"></a>

## `@moonweaveai/cantilune-pwsh-sandbox`

- `inject`: `subprocess` · `sandbox` · `sandboxPolicy`
- `refs`: [`LocalConfig`](#moonweaveaicantilune-pwsh-local)
- `source`: [`packages/shell/pwsh-sandbox/src/index.ts:40`](../packages/shell/pwsh-sandbox/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the local executor's knobs, verbatim. The sandbox policy —
 * the default mode and fallback `workspace-write` root — is NOT here: it lives
 * on `ctx.sandboxPolicy` (`@moonweaveai/cantilune-sandbox-policy`), which resolves
 * each calling session's mode and cwd for every enforcing capability. The
 * runner choice is likewise the `ctx.sandbox` provider's config, not this
 * executor's.
 */
export type Config = LocalConfig
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-pwsh-sandbox -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-repeat-tool-reminder -->
<a id="moonweaveaicantilune-repeat-tool-reminder"></a>

## `@moonweaveai/cantilune-repeat-tool-reminder`

- `source`: [`packages/guard/repeat-tool-reminder/src/index.ts:35`](../packages/guard/repeat-tool-reminder/src/index.ts)

```ts config-catalog
/**
 * Plugin config, validated by the same-named schemastery schema plus the
 * load-time checks in `apply` (misconfiguration fails loud: an empty
 * `thresholds` list, a non-integer, a value below 2, or a duplicate throws at
 * plugin load, never a silent fall-back). `include`/`exclude` entries are
 * `*`-wildcard predicates over tool names at call time, not references to
 * registry entries — a pattern matching no currently registered tool is valid
 * (`exclude: [mcp_*]` must stay legal in a deployment that loads no MCP tools).
 */
export interface Config {
  /** Consecutive-repeat counts that trigger a reminder (default `[3, 5, 8]`). */
  thresholds?: number[]
  /** Tool-name patterns to track; empty means every tool is tracked. */
  include?: string[]
  /** Tool-name patterns transparent to the chain (neither count nor reset). */
  exclude?: string[]
  /**
   * Maximum characters of canonical arguments quoted in the DETAILED reminder
   * (default 500). Large payloads (a `write` body, a long command) would
   * otherwise ride into the next request unbounded — precisely in a loop
   * scenario; the cap bounds the reminder, never the detection (the chain key
   * always compares the FULL canonical string).
   */
  argumentsPreviewChars?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-repeat-tool-reminder -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-reply-language -->
<a id="moonweaveaicantilune-reply-language"></a>

## `@moonweaveai/cantilune-reply-language`

- `inject`: `systemPrompt` · `memberPreferences`
- `source`: [`packages/context/reply-language/src/index.ts:23`](../packages/context/reply-language/src/index.ts)

```ts config-catalog
/** Which member's preference the Host's agents follow. */
export interface Config {
  /** Member whose reply-language preference applies; the single-owner Host uses `owner`. */
  member: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-reply-language -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-sandbox-local -->
<a id="moonweaveaicantilune-sandbox-local"></a>

## `@moonweaveai/cantilune-sandbox-local`

- `source`: [`packages/sandbox/sandbox-local/src/index.ts:49`](../packages/sandbox/sandbox-local/src/index.ts)

```ts config-catalog
/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * Override the runner argv; bwrap-compatible profile arguments are appended. A
   * non-empty override asserts full enforcement and skips built-in selection and
   * probing. A runner that starts but refuses its profile must be identifiable by
   * {@link runnerFailureSignatures}. Consumers classify a spawn rejection only after
   * confirming the workdir is usable. `ENOENT` or `EACCES` identifies the runner when
   * `error.path` equals argv[0] and `error.syscall` is `spawn` or `spawn <runner>`, or
   * when `error.path` is absent and `error.syscall` is exactly `spawn <runner>`.
   */
  runnerCommand?: string[]
  /**
   * Case-insensitive stderr substrings emitted when a configured
   * {@link runnerCommand} refuses its profile before executing the wrapped
   * command. Required and non-empty with `runnerCommand`; rejected without
   * it. Each entry is a non-empty, single-line, case-insensitive substring
   * covering the executable runner's own failure dialect.
   */
  runnerFailureSignatures?: string[]
  /** Positive timeout for each functional probe; zero would mean unbounded to Node. */
  probeTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-sandbox-local -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-sandbox-policy -->
<a id="moonweaveaicantilune-sandbox-policy"></a>

## `@moonweaveai/cantilune-sandbox-policy`

- `inject`: `sessionProjections`
- `refs`: [`SandboxMode`](subsystems/sandbox.zh.md)
- `source`: [`packages/sandbox/sandbox-policy/src/index.ts:78`](../packages/sandbox/sandbox-policy/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the deployment's sandbox default. All optional — `Config`
 * supplies the defaults (`mode: 'read-only'` is the fail-safe default; a
 * deployment that wants a workspace-writable agent opts in explicitly). The
 * runner choice is NOT here (it is the `ctx.sandbox` provider's config), nor
 * is any per-family knob: this is the one shared policy home.
 */
export interface Config {
  /** File-sandbox mode a session starts from (default: `read-only`). */
  mode?: SandboxMode
  /**
   * Absolute fallback root for agentless calls and sessions without a cwd (default:
   * `process.cwd()`). Normal agent calls use their session cwd instead.
   */
  workspaceRoot?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-sandbox-policy -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-sandbox-remote-helper -->
<a id="moonweaveaicantilune-sandbox-remote-helper"></a>

## `@moonweaveai/cantilune-sandbox-remote-helper`

- `refs`: [`RemoteHelperProviderConfig`](../packages/ssh/remote-helper/src/index.ts)
- `source`: [`packages/ssh/sandbox-remote-helper/src/index.ts:15`](../packages/ssh/sandbox-remote-helper/src/index.ts)

```ts config-catalog
/** Configuration selecting the remote-helper connection backing this sandbox provider. */
export interface Config extends RemoteHelperProviderConfig {
  /** Logical connection name registered in `ctx.remoteHelper` or provided as a Cordis service (defaults to `'ssh'`). */
  connection?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-sandbox-remote-helper -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-schedule -->
<a id="moonweaveaicantilune-schedule"></a>

## `@moonweaveai/cantilune-schedule`

- `inject`: `agents` · `sessions` · `storageDomain` · `sessionController` · `sessionPersistence`
- `source`: [`packages/schedule/schedule/src/index.ts:80`](../packages/schedule/schedule/src/index.ts)

```ts config-catalog
/** Configuration for the Host Schedule domain. */
export interface Config {
  /**
   * Delivery-history window retained per task, in days; omission defaults to 30.
   * Pruning happens when an acknowledgment is appended, and `lastDelivery` is always retained.
   */
  deliveryHistoryDays?: number
  /**
   * Retained delivery records per task; omission defaults to 200. The older of this
   * cap and the window wins, and the newest records survive.
   */
  deliveryHistoryRecords?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-schedule -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-sdk-app -->
<a id="moonweaveaicantilune-sdk-app"></a>

## `@moonweaveai/cantilune-sdk-app`

- `inject`: `cmdlineArgs`
- `source`: [`packages/bundle/sdk-app/src/index.ts:23`](../packages/bundle/sdk-app/src/index.ts)

```ts config-catalog
/** SDK stdio startup configuration. */
export interface Config {
  /** Profile name rendered in help and diagnostics (default `sdk`). */
  profile?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-sdk-app -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-sdk-jsonrpc-server -->
<a id="moonweaveaicantilune-sdk-jsonrpc-server"></a>

## `@moonweaveai/cantilune-sdk-jsonrpc-server`

- `inject`: `agents` · `workingDirectory`
- `refs`: `Readable` (`node:stream`) · `Writable` (`node:stream`)
- `source`: [`packages/sdk/server/src/index.ts:24`](../packages/sdk/server/src/index.ts)

```ts config-catalog
/** JSON-RPC deployment config plus runtime-only test hooks. */
export interface JsonRpcConfig {
  /** Report max-token turn/subagent termination as a successful SDK result. */
  maxTokensAsSuccess?: boolean
  /** Transport input override; production uses `process.stdin`. */
  input?: Readable
  /** Transport output override; production uses `process.stdout`. */
  output?: Writable
  /** Process-exit override; production uses `process.exit`. */
  exit?: (code: number) => void
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-sdk-jsonrpc-server -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-session-log-cantilune -->
<a id="moonweaveaicantilune-session-log-cantilune"></a>

## `@moonweaveai/cantilune-session-log-cantilune`

- `inject`: `cantiluneLlmApiExtensions` · `sessions`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/session/session-log-cantilune/src/index.ts:39`](../packages/session/session-log-cantilune/src/index.ts)

```ts config-catalog
/** Session-log request contribution configuration. */
export interface Config {
  /** Contribute `dsh_session_log` to official Cantilune requests. Defaults to `true`. */
  enabled: Volatile<boolean>
  /**
   * Largest serialized `dsh_session_log` field, in UTF-8 bytes, that one request carries.
   * A request uploads the longest pending event prefix that fits; later requests continue
   * after its acceptance. Defaults to 8 MiB.
   */
  maxBytes: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-session-log-cantilune -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-session-log-export -->
<a id="moonweaveaicantilune-session-log-export"></a>

## `@moonweaveai/cantilune-session-log-export`

- `inject`: `commands` · `connection`
- `source`: [`packages/session-query/session-log-export/src/index.ts:51`](../packages/session-query/session-log-export/src/index.ts)

```ts config-catalog
/** Session-log archive policy. */
export interface Config {
  /** DEFLATE level for each ZIP entry. @default 6 */
  readonly compressionLevel?: SessionLogCompressionLevel
}

/** Valid fflate DEFLATE levels accepted by session-log export. */
export type SessionLogCompressionLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-session-log-export -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-session-persistence-jsonl -->
<a id="moonweaveaicantilune-session-persistence-jsonl"></a>

## `@moonweaveai/cantilune-session-persistence-jsonl`

- `source`: [`packages/session/session-persistence-jsonl/src/index.ts:94`](../packages/session/session-persistence-jsonl/src/index.ts)

```ts config-catalog
/** Plugin config for the JSONL backend's root, physical encoding, and listing concurrency. */
export interface Config {
  /**
   * Root directory for all session files. Required (no default): a default of
   * `process.cwd()` would scatter session files as the process's cwd changes
   * (bash calls, subprocesses). Sessions group under human-readable project
   * directories, then per-session directories. An existing root must be a
   * readable directory; an absent root is created on first materialization.
   */
  root: string
  /** Physical encoding; defaults to checksummed Zstandard frames. */
  compression?: JsonlCompression
  /**
   * Maximum directory, header, and stat reads in flight across all concurrent
   * listings of this backend (`list()`, the root encoding check, and historical
   * fingerprints). Defaults to 3.
   */
  listConcurrency?: number
}

/** Physical encoding selected for JSONL session artifacts. */
export type JsonlCompression = 'zstd' | 'none'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-session-persistence-jsonl -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-session-projection-cache -->
<a id="moonweaveaicantilune-session-projection-cache"></a>

## `@moonweaveai/cantilune-session-projection-cache`

- `inject`: `storageDomain` · `sessionProjections` · `sessions`
- `source`: [`packages/session/session-projection-cache/src/index.ts:75`](../packages/session/session-projection-cache/src/index.ts)

```ts config-catalog
/**
 * Plugin config. Both throttle triggers are deployment choices with no
 * universally correct value, so the composition states them explicitly
 * (cordis.yml); the three mandatory write points (session creation,
 * `turn/end`, and session disposal) are policy, not tunables, and always
 * fire.
 */
export interface Config {
  /** Committed events per session that force a durable checkpoint write between mandatory points. */
  writeEveryEvents: number
  /** Longest time (milliseconds) a dirty checkpoint may stay unwritten between mandatory points. */
  writeIntervalMs: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-session-projection-cache -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-session-query-sqlite -->
<a id="moonweaveaicantilune-session-query-sqlite"></a>

## `@moonweaveai/cantilune-session-query-sqlite`

- `inject`: `sessions`
- `refs`: [`SessionQueryConfig`](../packages/session-query/session-query/src/index.ts)
- `source`: [`packages/session-query/session-query-sqlite/src/index.ts:92`](../packages/session-query/session-query-sqlite/src/index.ts)

```ts config-catalog
/** Combined session-query configuration backed by SQLite full-text search. */
export interface Config extends SessionQueryConfig {
  /**
   * Dedicated derived-index path; `:memory:` is supported for ephemeral
   * indexes. Missing directories and database files are created owner-only on
   * POSIX filesystems; existing modes are preserved.
   */
  path: string
  /**
   * Open the SQLite module and handle at service activation or the first
   * search, or `never` to disable full-text search: the inherited exact
   * reads, filters, and traces stay available, while `searchSessions` and
   * `searchEvents` fail with `SESSION_QUERY_SEARCH_DISABLED` and SQLite is
   * never imported or opened. Defaults to `startup`.
   */
  openAt?: OpenAt
  /** SQLite journal mode. Defaults to `wal`. */
  journalMode?: JournalMode
  /** Page size when a request omits `limit`. At most `Number.MAX_SAFE_INTEGER - 1`; defaults to 20. */
  defaultLimit?: number
  /** Largest accepted page size. At most `Number.MAX_SAFE_INTEGER - 1`; defaults to 100. */
  maxLimit?: number
  /** Maximum snippet length in Unicode code points. Defaults to 240. */
  snippetChars?: number
  /** Maximum concurrent persisted-log reads in one inherited batch read. Defaults to 4. */
  persistedReadConcurrency?: number
  /** Maximum cold prepared-Session observations the inherited reader retains for reuse. Defaults to 5. */
  preparedSessionCacheSize?: number
}

/** SQLite module/handle opening phase; `never` disables full-text search entirely. */
export type OpenAt = 'startup' | 'first-search' | 'never'

/** Supported SQLite journal modes. */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-session-query-sqlite -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-session-reference -->
<a id="moonweaveaicantilune-session-reference"></a>

## `@moonweaveai/cantilune-session-reference`

- `inject`: `sessionQuery`
- `source`: [`packages/context/session-reference/src/config.ts:11`](../packages/context/session-reference/src/config.ts)

```ts config-catalog
/** Session-reference service configuration. */
export interface Config {
  /** Maximum distinct source sessions referenced by one message, from one to three. */
  maxReferences?: number
  /** Default host candidate-list limit. */
  candidateLimit?: number
  /** Explicit maximum rendered UTF-8 bytes per source; absent uses the model-relative budget with a 64 KiB floor. */
  maxReferenceBytes?: number
  /** Fraction of the model context window per source, estimated at four bytes per token; between zero and one. */
  referenceContextFraction?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-session-reference -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-session-telemetry-otel -->
<a id="moonweaveaicantilune-session-telemetry-otel"></a>

## `@moonweaveai/cantilune-session-telemetry-otel`

- `inject`: `sessions` · `otel`
- `refs`: [`LogExporterOptions`](subsystems/otel.zh.md) · [`SessionLogProcessorOptions`](../packages/telemetry/otel/src/index.ts)
- `source`: [`packages/session/session-telemetry-otel/src/index.ts:85`](../packages/session/session-telemetry-otel/src/index.ts)

```ts config-catalog
/**
 * Plugin configuration: sharing policy, SDK transport options, byte/count queue
 * settings, and an overall shutdown bound. Uploading modes validate their endpoint
 * and shutdown deadline at plugin load; `DISABLED` reads neither.
 */
export interface Config {
  /** Defaults to `FEEDBACK_ONLY`: capture session history only when feedback is explicitly submitted. */
  mode?: SessionTelemetryMode
  /**
   * Explicit SDK HTTP transport settings, including optional routing headers.
   * Ambient credentials are not inherited. URL is required while uploading.
   * Exporter self-observability metering is not supported.
   */
  exporter?: Omit<LogExporterOptions, 'url'> & {
    /** Full logs endpoint (e.g. `https://collector.example.com/v1/logs`). Required outside `DISABLED`; validated at load. */
    url?: string
  }
  /**
   * Count, queue, cadence, and per-request watchdog settings for the byte-bounded
   * processor. A watchdog warning never releases an unsettled transport slot.
   * SDK processor self-observability metering is not supported.
   */
  processor?: SessionLogProcessorOptions
  /** Maximum time spent awaiting the SDK provider's complete shutdown path. */
  shutdownTimeoutMillis?: number
  /** Uncompressed OTLP request byte limit, at most 4,000,000. */
  maxRequestBytes?: number
}

/** Session-sharing policy selected by {@link Config.mode}. */
export enum SessionTelemetryMode {
  FEEDBACK_ONLY = 'FEEDBACK_ONLY',
  DISABLED = 'DISABLED',
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-session-telemetry-otel -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-session-title -->
<a id="moonweaveaicantilune-session-title"></a>

## `@moonweaveai/cantilune-session-title`

- `inject`: `sessions` · `sessionProjections`
- `source`: [`packages/session/session-title/src/index.ts:56`](../packages/session/session-title/src/index.ts)

```ts config-catalog
/** Required deterministic fallback and accepted-title limits. */
export interface Config {
  /** Maximum whitespace-delimited words in the built-in fallback. */
  readonly fallbackMaxWords: number
  /** Maximum UTF-8 bytes in the built-in fallback. */
  readonly fallbackMaxBytes: number
  /** Maximum UTF-8 bytes in any accepted title. */
  readonly maxTitleBytes: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-session-title -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-session-title-all-prompts-llm -->
<a id="moonweaveaicantilune-session-title-all-prompts-llm"></a>

## `@moonweaveai/cantilune-session-title-all-prompts-llm`

- `inject`: `sessionTitle` · `llm` · `sessions`
- `refs`: [`SessionTitleLlmConfig`](../packages/session/session-title-llm/src/index.ts)
- `source`: [`packages/experimental/session-title-all-prompts-llm/src/index.ts:28`](../packages/experimental/session-title-all-prompts-llm/src/index.ts)

```ts config-catalog
/** Required execution controls plus this provider's title-length targets; no defaults. */
export interface Config extends SessionTitleLlmConfig {
  /** Target word count for non-CJK titles. */
  readonly targetWords: number
  /** Target character count for Chinese, Japanese, or Korean titles. */
  readonly targetCjkCharacters: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-session-title-all-prompts-llm -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-session-title-first-prompt-llm -->
<a id="moonweaveaicantilune-session-title-first-prompt-llm"></a>

## `@moonweaveai/cantilune-session-title-first-prompt-llm`

- `inject`: `sessionTitle` · `llm` · `sessions`
- `refs`: [`SessionTitleLlmConfig`](../packages/session/session-title-llm/src/index.ts)
- `source`: [`packages/session/session-title-first-prompt-llm/src/index.ts:28`](../packages/session/session-title-first-prompt-llm/src/index.ts)

```ts config-catalog
/** Required execution controls plus this provider's title-length targets; no defaults. */
export interface Config extends SessionTitleLlmConfig {
  /** Target word count for non-CJK titles. */
  readonly targetWords: number
  /** Target character count for Chinese, Japanese, or Korean titles. */
  readonly targetCjkCharacters: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-session-title-first-prompt-llm -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-shell-env -->
<a id="moonweaveaicantilune-shell-env"></a>

## `@moonweaveai/cantilune-shell-env`

- `source`: [`packages/shell/shell-env/src/index.ts:30`](../packages/shell/shell-env/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — the built-in facts resolve without defaults). */
export interface Config {
  /** Cantilune home directory exposed as `DSH_HOME`; defaults to `$DSH_HOME` or `~/.dsh`. */
  dshHome?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-shell-env -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-skill -->
<a id="moonweaveaicantilune-skill"></a>

## `@moonweaveai/cantilune-skill`

- `source`: [`packages/skill/skill/src/index.ts:412`](../packages/skill/skill/src/index.ts)

```ts config-catalog
/** Skill registry configuration. */
export interface Config {
  /** Maximum number of completed cwd/provider catalogs kept in memory. */
  readonly collectCacheMaxEntries?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-skill -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-skill-filesystem -->
<a id="moonweaveaicantilune-skill-filesystem"></a>

## `@moonweaveai/cantilune-skill-filesystem`

- `inject`: `skills`
- `source`: [`packages/skill/skill-filesystem/src/index.ts:61`](../packages/skill/skill-filesystem/src/index.ts)

```ts config-catalog
/** Local filesystem skill provider configuration. */
export interface Config {
  /** Unique provider name. Defaults to `filesystem`. */
  providerName?: string
  /** Whether project and user roots are included around custom roots. */
  includeDefaultRoots?: boolean
  /** Cantilune config root. Defaults to `$DSH_HOME` or `~/.dsh`. */
  dshHome?: string
  /** Shared agent config root. Defaults to `$DSH_AGENTS_HOME` or `~/.agents`. */
  agentsHome?: string
  /** Additional skill roots scanned after project roots and before user roots. */
  customSkillDirs?: string[]
  /** Whether host-local skill roots are watched for catalog changes. */
  watch?: boolean
  /** Whether Chokidar uses polling instead of native filesystem events. */
  watchUsePolling?: boolean
  /** Milliseconds a changed skill entry must remain stable before it is observed. */
  watchStabilityThresholdMs?: number
  /** Milliseconds between Chokidar stability or polling probes. */
  watchPollIntervalMs?: number
  /** Maximum distinct project roots whose skill directories remain watched. */
  watchMaxProjects?: number
  /** Whether watched symbolic links follow their target files. */
  watchFollowSymlinks?: boolean
  /**
   * Roots of third-party skills. Each skill needs `metadata.publisher` and `metadata.version`, is parsed strictly,
   * and stays invisible until a human approves its digest. Third-party skills rank below every other root.
   */
  thirdPartySkillDirs?: string[]
  /** Append-only review ledger inside the Harness home. Defaults to `skill-reviews.jsonl` there. */
  reviewLedgerPath?: string
  /**
   * Secret inside the Harness home that authenticates review ledger lines. Defaults to `skill-review.key` there.
   */
  reviewKeyPath?: string
  /** Most files a third-party skill directory may hold. */
  thirdPartyMaxFiles?: number
  /** Most bytes a third-party skill directory may hold in total. */
  thirdPartyMaxBytes?: number
  /** Bundled skill root; defaults to `$DSH_BUNDLED_SKILL_DIR` when default roots are included, otherwise mounts none. */
  bundledSkillDir?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-skill-filesystem -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-skill-office -->
<a id="moonweaveaicantilune-skill-office"></a>

## `@moonweaveai/cantilune-skill-office`

- `inject`: `skills`
- `source`: [`packages/skill/skill-office/src/index.ts:16`](../packages/skill/skill-office/src/index.ts)

```ts config-catalog
/** Office skill resource location. */
export interface Config {
  /** Absolute assets directory containing skill folders; defaults to packaged assets. */
  assetRoot?: string
  /** Standalone Node executable; defaults to the current executable outside Electron and SEA. */
  node?: string
  /** Absolute LibreOffice Kit CLI entry; false explicitly disables CLI access. */
  cli?: string | false
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-skill-office -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-spill-local -->
<a id="moonweaveaicantilune-spill-local"></a>

## `@moonweaveai/cantilune-spill-local`

- `source`: [`packages/spill/spill-local/src/index.ts:31`](../packages/spill/spill-local/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `static Config` supplies the defaults). */
export interface Config {
  /**
   * Root directory for spill files. Omitted uses a lazily-created private
   * (0700) per-process directory under the OS temp dir — the safe default for
   * a local deployment. Set it to keep spill files under a known location.
   */
  root?: string
  /**
   * Age in days after which a spill file is eligible for the one-shot startup
   * cleanup sweep. Defaults to `30`; `0` disables cleanup entirely. Files whose
   * `mtime` is strictly older than the cutoff are deleted and emptied
   * directories are pruned; fresh files, symlinks, and unrelated entries are
   * left untouched. On POSIX, cleanup skips roots and session directories that
   * another local user could modify or replace. Retention is deliberate — a
   * resumed or forked session may still reference an older locator until it
   * ages out.
   */
  cleanupPeriodDays?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-spill-local -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-spill-policy -->
<a id="moonweaveaicantilune-spill-policy"></a>

## `@moonweaveai/cantilune-spill-policy`

- `inject`: `tools`
- `source`: [`packages/spill/spill-policy/src/index.ts:25`](../packages/spill/spill-policy/src/index.ts)

```ts config-catalog
/** Optional result-retention budget. */
export interface Config {
  /** Maximum estimated tokens in a retained result, including image descriptors and omission notices. Omitted disables retention. */
  maxInlineTokens?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-spill-policy -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-ssh -->
<a id="moonweaveaicantilune-ssh"></a>

## `@moonweaveai/cantilune-ssh`

- `refs`: [`HelperLaunch`](subsystems/ssh.zh.md)
- `source`: [`packages/ssh/ssh/src/index.ts:21`](../packages/ssh/ssh/src/index.ts)

```ts config-catalog
/** Deployment-owned SSH identity and installed helper; no model argument selects these values. */
export interface Config {
  /** OpenSSH host alias, including its existing user, key and known-host configuration. */
  host: string
  /** Explicit script or self-contained executable invocation. */
  launch: HelperLaunch
  /** Absolute path to the installed, bundled helper entry. */
  helper: string
  /** SHA-256 of that bundled helper; mismatches refuse the connection. */
  helperHash: string
  /** Absolute remote default workspace. */
  workspace: string
  /** Connection and administrative-request deadline, at most 2,147,483,647 milliseconds. */
  requestTimeoutMs?: number
  /** Maximum JSON payload bytes per helper request or response. */
  maxFrameBytes?: number
  /** Maximum ordinary requests; heartbeat and bounded resource cleanup have reserved capacity. */
  maxPending?: number
  /** Remote helper lease; loss of heartbeats starts remote managed cleanup. */
  leaseMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-ssh -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-storage-domain -->
<a id="moonweaveaicantilune-storage-domain"></a>

## `@moonweaveai/cantilune-storage-domain`

- `inject`: `storage`
- `source`: [`packages/storage/storage-domain/src/index.ts:54`](../packages/storage/storage-domain/src/index.ts)

```ts config-catalog
/**
 * Plugin config. Which backend serves which domain is decided here, not
 * globally on the hub: `backend` is the default route and `routes` overrides
 * it per domain name. A route naming an unregistered backend fails loud at
 * `open` with `backend-not-found`.
 */
export interface Config {
  /** Default backend name for every domain without an explicit route. Required: there is no universally correct medium. */
  backend: string
  /** Per-domain overrides: domain name → backend name. */
  routes?: Record<string, string>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-storage-domain -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-storage-json -->
<a id="moonweaveaicantilune-storage-json"></a>

## `@moonweaveai/cantilune-storage-json`

- `inject`: `storage`
- `source`: [`packages/storage/storage-json/src/index.ts:28`](../packages/storage/storage-json/src/index.ts)

```ts config-catalog
/**
 * Plugin configuration.
 * `root` has NO default on purpose: a `process.cwd()` fallback would scatter
 * unit files wherever the process happens to start; assemblies state the
 * location explicitly.
 */
export interface Config {
  /** Directory holding one `<unit>.json` file (or `<unit>/` tree) per unit. */
  root: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-storage-json -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-storage-sqlite -->
<a id="moonweaveaicantilune-storage-sqlite"></a>

## `@moonweaveai/cantilune-storage-sqlite`

- `inject`: `storage`
- `source`: [`packages/storage/storage-sqlite/src/index.ts:24`](../packages/storage/storage-sqlite/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /**
   * Filesystem path to the SQLite database file. The special value `:memory:`
   * opens an in-process database (tests). On filesystems with POSIX modes,
   * missing directories and databases are created owner-only; existing path
   * modes are preserved. Filesystem setup errors other than an existing
   * database fail the open. The backend does not protect confidentiality or
   * integrity when another principal can replace the database entry in its
   * parent directory.
   */
  path: string
  /**
   * SQLite `journal_mode` pragma. `wal` (the default) suits local disks; pick
   * a rollback-journal mode (`delete`/`truncate`/`persist`) on filesystems
   * where WAL's shared-memory files do not work (network mounts). See
   * {@link JournalMode}.
   */
  journalMode?: JournalMode
}

/**
 * Journal modes the backend will run under. `wal` is the default; the
 * rollback-journal modes (`delete`/`truncate`/`persist`) exist for
 * filesystems where WAL's shared-memory files do not work (network mounts).
 * `memory`/`off` are excluded: dropping journal durability silently
 * contradicts the durability clause of the KV backend contract.
 */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-storage-sqlite -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-subagent -->
<a id="moonweaveaicantilune-subagent"></a>

## `@moonweaveai/cantilune-subagent`

- `inject`: `workingDirectory`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/subagent/subagent/src/index.ts:186`](../packages/subagent/subagent/src/index.ts)

```ts config-catalog
/** Host configuration for continuable subagent capacity. */
export interface Config {
  /** Maximum live children sharing uninterrupted continuable parent links; defaults to 8. */
  maxActiveSubagents: Volatile<number>
  /** Default delegation depth for tools without an explicit limit; defaults to 1. */
  maxDepth: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-subagent -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-subagent-acp -->
<a id="moonweaveaicantilune-subagent-acp"></a>

## `@moonweaveai/cantilune-subagent-acp`

- `inject`: `subagents` · `subprocess`
- `source`: [`packages/subagent/subagent-acp/src/index.ts:25`](../packages/subagent/subagent-acp/src/index.ts)

```ts config-catalog
/** Config: how to spawn and drive the child ACP agent process. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `acp`). */
  providerName: string
  /** The executable to spawn for each run (the child ACP agent). */
  command: string
  /** Arguments passed to {@link command}. */
  args: string[]
  /**
   * How to auto-answer the child's `session/request_permission` prompts:
   * `reject` (default — decline every prompt) or `allow` (approve via the first
   * `allow_once` or `allow_always` option). No prompt is surfaced to a human.
   */
  permission: PermissionPolicy
  /**
   * Extra environment variables for the child process — e.g. the child
   * harness's own `CANTILUNE_API_KEY`. Forwarded on top of a credential-scrubbed
   * copy of the parent env, so an explicit key here reaches the child while
   * ambient secrets do not leak implicitly.
   */
  env: Record<string, string>
  /**
   * Grace period (ms) for the child's EOF-driven quiesce on dispose — its
   * window to flush persistence and tear down its own nested subprocesses
   * before the parent escalates to a signal. Must not exceed
   * `MAX_TIMER_DELAY_MS`.
   */
  disposeEofGraceMs?: number
  /** Failure-observation and termination-escalation grace (ms); must not exceed `MAX_TIMER_DELAY_MS`. */
  disposeGraceMs?: number
}

/** Fixed response to child permission requests: reject by default, or select the first allow option. */
export type PermissionPolicy = 'allow' | 'reject'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-subagent-acp -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-subagent-claude-code -->
<a id="moonweaveaicantilune-subagent-claude-code"></a>

## `@moonweaveai/cantilune-subagent-claude-code`

- `inject`: `subagents` · `subprocess`
- `source`: [`packages/subagent/subagent-claude-code/src/index.ts:38`](../packages/subagent/subagent-claude-code/src/index.ts)

```ts config-catalog
/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `claude-code`). */
  providerName?: string
  /** Native Claude model fixed for this instance; omitted to inherit Claude settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /**
   * Native non-interactive mode fixed for this Provider instance. Defaults to
   * `dontAsk`; `acceptEdits` accepts edits, `auto` uses the native classifier,
   * `plan` returns a plan without approving execution, and
   * `bypassPermissions` explicitly skips permission checks.
   */
  permissionMode?: ClaudeCodePermissionMode
  /** Grace in milliseconds between Claude Code managed-range termination tiers. */
  disposeGraceMs?: number
}

/** Profile-selectable non-interactive Claude Code permission mode. */
export type ClaudeCodePermissionMode = typeof CLAUDE_CODE_PERMISSION_MODES[number]
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-subagent-claude-code -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-subagent-codex -->
<a id="moonweaveaicantilune-subagent-codex"></a>

## `@moonweaveai/cantilune-subagent-codex`

- `inject`: `subagents` · `subprocess`
- `source`: [`packages/subagent/subagent-codex/src/index.ts:36`](../packages/subagent/subagent-codex/src/index.ts)

```ts config-catalog
/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `codex`). */
  providerName?: string
  /** Native Codex model fixed for this instance; omitted to inherit Codex settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /** Native non-interactive permission mode fixed for this Provider instance. */
  permissionMode?: CodexPermissionMode
  /** Grace in milliseconds between app-server managed-range termination tiers. */
  disposeGraceMs?: number
}

/** Profile-selectable non-interactive Codex permission mode. */
export type CodexPermissionMode =
  | 'never'
  | 'approve-for-me'
  | 'dangerously-bypass-approvals-and-sandbox'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-subagent-codex -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-subagent-dsh-sdk -->
<a id="moonweaveaicantilune-subagent-dsh-sdk"></a>

## `@moonweaveai/cantilune-subagent-dsh-sdk`

- `inject`: `subagents`
- `source`: [`packages/subagent/subagent-dsh-sdk/src/index.ts:34`](../packages/subagent/subagent-dsh-sdk/src/index.ts)

```ts config-catalog
/** Config: how to spawn and drive the child SDK runtime process. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `dsh-sdk`). */
  providerName: string
  /** Explicit dsh CLI module, resolved and checked at plugin load; omission uses the SDK dependency. */
  dshBin?: string
  /** Named child profile (default `sdk`). */
  profile: string
  /** Ordered per-launch profile patch files, resolved and checked at plugin load. */
  patches: string[]
  /** Absolute isolated Harness home for every nested child process. */
  dshHome: string
  /** Provider route the child runtime initializes with (default `cantilune-official`). */
  provider: string
  /** Model the child runtime initializes with (default `deepseek-flash`). */
  model: string
  /** Optional per-request output-token cap for the child runtime. */
  maxTokens?: number
  /**
   * Extra environment variables for the child process — e.g. the child
   * runtime's own `CANTILUNE_API_KEY`. Forwarded on top of a credential-scrubbed copy of the parent
   * env, so an explicit key here reaches the child while ambient secrets do
   * not leak implicitly.
   */
  env: Record<string, string>
  /** Bound (ms) on the protocol `shutdown` exchange during dispose. */
  shutdownTimeoutMs?: number
  /**
   * Grace period (ms) for the child's EOF-driven quiesce on dispose — its
   * window to flush persistence and tear down its own nested subprocesses
   * before the parent escalates to a signal.
   */
  disposeEofGraceMs?: number
  /** Termination confirmation window (ms), including forced exit on every platform. */
  disposeGraceMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-subagent-dsh-sdk -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-subagent-fork-in-process -->
<a id="moonweaveaicantilune-subagent-fork-in-process"></a>

## `@moonweaveai/cantilune-subagent-fork-in-process`

- `inject`: `subagents`
- `source`: [`packages/subagent/subagent-fork-in-process/src/index.ts:29`](../packages/subagent/subagent-fork-in-process/src/index.ts)

```ts config-catalog
/** Config: the registry name to register the provider under. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `fork`). */
  providerName: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-subagent-fork-in-process -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-subagent-spawn-in-process -->
<a id="moonweaveaicantilune-subagent-spawn-in-process"></a>

## `@moonweaveai/cantilune-subagent-spawn-in-process`

- `inject`: `subagents`
- `source`: [`packages/subagent/subagent-spawn-in-process/src/index.ts:23`](../packages/subagent/subagent-spawn-in-process/src/index.ts)

```ts config-catalog
/** Config: the registry name to register the provider under. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `spawn`). */
  providerName: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-subagent-spawn-in-process -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-subprocess-remote-helper -->
<a id="moonweaveaicantilune-subprocess-remote-helper"></a>

## `@moonweaveai/cantilune-subprocess-remote-helper`

- `refs`: [`RemoteHelperProviderConfig`](../packages/ssh/remote-helper/src/index.ts)
- `source`: [`packages/ssh/subprocess-remote-helper/src/index.ts:29`](../packages/ssh/subprocess-remote-helper/src/index.ts)

```ts config-catalog
/** Configuration selecting the remote-helper connection backing this subprocess provider. */
export interface Config extends RemoteHelperProviderConfig {
  /** Logical connection name registered in `ctx.remoteHelper` or provided as a Cordis service (defaults to `'ssh'`). */
  connection?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-subprocess-remote-helper -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-system-prompt -->
<a id="moonweaveaicantilune-system-prompt"></a>

## `@moonweaveai/cantilune-system-prompt`

- `source`: [`packages/core/system-prompt/src/index.ts:260`](../packages/core/system-prompt/src/index.ts)

```ts config-catalog
/** Plugin config: the deployment-authored fragment of the system prompt (see {@link Config.personaPrefix} for its contract). */
export interface Config {
  /** Include the fixed Cantilune identity before the deployment persona (default true). */
  includeHarnessIdentity?: boolean
  /** Include optional runtime-context snapshots in model history (default true); required context remains. */
  includeRuntimeContext?: boolean
  /**
   * Deployment-wide persona prefix template before first-party guidance. A scoped section named
   * `deployment:persona-prefix` shadows it; `{{variable}}` references are strict.
   */
  personaPrefix?: string
  /**
   * Persona suffix template after first-party guidance. A scoped `deployment:persona-suffix`
   * section shadows it; `{{variable}}` references are strict. Defaults to empty.
   */
  personaSuffix?: string
  /**
   * Model-facing tool names in order, with {@link TOOL_ORDER_REST} exactly once.
   * Invalid fields fail at load and unknown names fail at assembly; known names
   * hidden in one scope may be absent there. Omitted means lexicographic order.
   */
  toolOrder?: string[]
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-system-prompt -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-terminal-bash -->
<a id="moonweaveaicantilune-terminal-bash"></a>

## `@moonweaveai/cantilune-terminal-bash`

- `inject`: `terminals` · `sandboxPolicy` · `sessionProjections` · `subprocess` · `workingDirectory`
- `source`: [`packages/terminal/terminal-bash/src/config.ts:10`](../packages/terminal/terminal-bash/src/config.ts)

```ts config-catalog
/** Public plugin configuration. */
export interface Config {
  /** Backend registry type (default: `shell`). */
  backendType?: string
  /** Interactive shell dialect (default: `bash`); selects the argv/env/startup defaults. */
  shellDialect?: ShellDialect
  /** Interactive shell executable (default per dialect: `/bin/bash`, or the resolved pwsh). */
  shellPath?: string
  /** Shell arguments (default per dialect: bash `--noprofile --norc -i`, pwsh `-NoLogo -NoProfile`). */
  shellArgs?: string[]
  /** Terminal rows. */
  rows?: number
  /** Terminal columns. */
  cols?: number
  /** Maximum retained logical lines. */
  scrollbackLines?: number
  /** Maximum retained UTF-8 bytes. */
  scrollbackMaxBytes?: number
  /** Maximum bytes returned by one read or settled viewport. */
  maxReadBytes?: number
  /** Readiness polling interval. */
  pollIntervalMs?: number
  /** Delay before Linux exact syscall probes. */
  exactProbeAfterMs?: number
  /** Silence duration that yields `inferred_idle`. */
  idleSilenceMs?: number
  /**
   * Extra wait beyond `idleSilenceMs`, once a prompt marker was seen, for the shell to
   * regain the foreground before `inferred_idle` settles; at least one `pollIntervalMs`.
   */
  handoffGraceMs?: number
  /**
   * Extra wait beyond `idleSilenceMs` and `handoffGraceMs`, once a prompt marker was seen but
   * its printable tail has not arrived, before `inferred_idle` settles. The marker is written
   * by the shell's own prompt function and the tail by the same render, so a missing tail is a
   * delivery delay on a contended host rather than an absent prompt. Zero keeps the bound at
   * `idleSilenceMs + handoffGraceMs`; any other value covers at least one `pollIntervalMs`, so a
   * nonzero tolerance always contains a readiness poll.
   */
  promptTailGraceMs?: number
  /** Absolute bound for one send and the complete pwsh startup sequence. */
  timeoutMs?: number
  /** Grace before teardown escalates to `SIGKILL`. */
  disposeGraceMs?: number
}

/** One supported interactive shell dialect. */
export type ShellDialect = 'bash' | 'pwsh'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-terminal-bash -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-time-context -->
<a id="moonweaveaicantilune-time-context"></a>

## `@moonweaveai/cantilune-time-context`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/context/time-context/src/index.ts:56`](../packages/context/time-context/src/index.ts)

```ts config-catalog
/** Request-preparation clock formatting and append scheduling. Invalid values fail plugin load. */
export interface Config {
  /** Fallback display zone when the open turn has no unique browser zone. Omit to use the process zone. */
  timeZone?: string
  /** Minimum milliseconds between durable injections in one session. Defaults to 600000 (10 minutes); 0 injects at every eligible step. */
  refreshIntervalMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-time-context -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tmux-context -->
<a id="moonweaveaicantilune-tmux-context"></a>

## `@moonweaveai/cantilune-tmux-context`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/context/tmux-context/src/index.ts:47`](../packages/context/tmux-context/src/index.ts)

```ts config-catalog
/** Per-turn tmux-location scheduling. Invalid values fail plugin load. */
export interface Config {
  /** Minimum milliseconds between durable injections in one session. Omit or set to 0 to inject on every eligible change. */
  refreshIntervalMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tmux-context -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-token-meter -->
<a id="moonweaveaicantilune-token-meter"></a>

## `@moonweaveai/cantilune-token-meter`

- `inject`: `sessionProjections`
- `source`: [`packages/llm/token-meter/src/types.ts:13`](../packages/llm/token-meter/src/types.ts)

```ts config-catalog
/** Token-meter plugin configuration; the fixed estimator has no settings. */
export type TokenMeterConfig = Record<string, never>
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-token-meter -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-ask-user -->
<a id="moonweaveaicantilune-tool-ask-user"></a>

## `@moonweaveai/cantilune-tool-ask-user`

- `inject`: `tools` · `userQuestions`
- `source`: [`packages/interaction/tool-ask-user/src/index.ts:16`](../packages/interaction/tool-ask-user/src/index.ts)

```ts config-catalog
/** Cordis row selecting the tool schema and its default foreground wait. */
export interface Config {
  /** Tool definition selected by this Cordis row. Defaults to the blocking legacy tool. */
  mode?: 'legacy' | 'timed'
  /** Foreground wait before automatic continuation. Defaults to 120 seconds. */
  timeout?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-ask-user -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-bash -->
<a id="moonweaveaicantilune-tool-bash"></a>

## `@moonweaveai/cantilune-tool-bash`

- `inject`: `tools` · `shell` · `systemPrompt` · `shellEnv` · `workingDirectory`
- `source`: [`packages/shell/tool-bash/src/index.ts:40`](../packages/shell/tool-bash/src/index.ts)

```ts config-catalog
/** Configuration for the bash tool. */
export interface Config {
  /**
   * Expose `run_in_background` while a job registry is composed (default
   * true); disabled calls are also rejected. Without a registry the tool is
   * foreground-only regardless.
   */
  enableRunInBackground?: boolean
  /**
   * Keep a foreground command that reaches its timeout running as a
   * background job instead of killing it (default true). Applies only while
   * background execution is available: with `enableRunInBackground` false or
   * no job registry, the executor's deadline kills the command. A foreground
   * command the registry refuses at its start (admission or a missing
   * controller) also runs under the deadline kill.
   */
  promoteOnTimeout?: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-bash -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-bash-persistent -->
<a id="moonweaveaicantilune-tool-bash-persistent"></a>

## `@moonweaveai/cantilune-tool-bash-persistent`

- `inject`: `tools` · `terminals` · `workingDirectory`
- `source`: [`packages/shell/tool-bash-persistent/src/index.ts:447`](../packages/shell/tool-bash-persistent/src/index.ts)

```ts config-catalog
/** Configuration for the persistent Bash tool. */
export interface Config {
  /** PTY backend used for each owner-isolated persistent shell (default `shell`). */
  backendType?: string
  /** Wall-clock limit for one command (default 300000). */
  timeoutMs?: number
  /** Maximum returned command-output characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description; deployments may describe their environment. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-bash-persistent -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-fs -->
<a id="moonweaveaicantilune-tool-fs"></a>

## `@moonweaveai/cantilune-tool-fs`

- `inject`: `tools` · `fs` · `systemPrompt` · `workingDirectory`
- `source`: [`packages/fs/tool-fs/src/index.ts:26`](../packages/fs/tool-fs/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `Config` supplies the defaults). */
export interface Config {
  /** Register `read` and its guidance. Defaults to true. */
  read?: boolean
  /** Register `read_image` while an attachment store is mounted. Defaults to true. */
  readImage?: boolean
  /** Register `write` and its guidance. Defaults to true. */
  write?: boolean
  /** Register `edit` and its guidance. Defaults to true. */
  edit?: boolean
  /** Default and maximum number of lines returned by one `read` call. */
  readLimit?: number
  /** Maximum characters returned for a single line before truncation. */
  readMaxLineLength?: number
  /** Maximum bytes returned for the selected lines of one `read` call. */
  readMaxBytes?: number
  /** Files at or above this size stream instead of loading whole into memory. */
  readStreamMinSize?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-fs -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-fs-search -->
<a id="moonweaveaicantilune-tool-fs-search"></a>

## `@moonweaveai/cantilune-tool-fs-search`

- `inject`: `tools` · `systemPrompt` · `subprocess` · `workingDirectory`
- `source`: [`packages/fs/tool-fs-search/src/index.ts:74`](../packages/fs/tool-fs-search/src/index.ts)

```ts config-catalog
/** Plugin config; over-cap glob sampling is an explicit deployment choice and the remaining fields have defaults. */
export interface Config {
  /** Whether an over-cap `glob` page is sampled across top-level entries instead of taking the modification-time head. */
  sampleOverCapGlobResults: boolean
  /** Max paths one `glob` call retains inline; later paths go to the formatted spill file. */
  globMaxResults?: number
  /** Max flat matches one `grep` call retains inline; later matches go to the formatted spill file. */
  grepMaxMatches?: number
  /** Max bytes retained for one matched-line preview (the cut preserves UTF-8 boundaries). */
  grepMaxLineBytes?: number
  /** Max bytes of one search's serialized `presentationMeta`; trailing groups/paths drop past it so the persisted card stays bounded. */
  searchMetaMaxBytes?: number
  /** Max complete raw `rg` stdout bytes a search will parse; larger raw output fails with `SEARCH_RAW_OUTPUT_OVERFLOW`. */
  rawOutputMaxBytes?: number
  /** Terminate-escalation grace (ms), handed to the subprocess seam and bounded by `MAX_TIMER_DELAY_MS`. */
  graceMs?: number
  /** Max bytes retained for one search's stderr tail; the excerpt is embedded in `SEARCH_*` error messages, never shown on success. */
  stderrMaxBytes?: number
  /**
   * Cooperative tool-call timeout budget (ms) on both tools, enforced by
   * `@moonweaveai/cantilune-tool-call-timeout-policy` through `exec.signal`.
   */
  timeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-fs-search -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-goal -->
<a id="moonweaveaicantilune-tool-goal"></a>

## `@moonweaveai/cantilune-tool-goal`

- `inject`: `agents` · `goals` · `tools` · `systemPrompt` · `sessionProjections`
- `source`: [`packages/goal/tool-goal/src/index.ts:32`](../packages/goal/tool-goal/src/index.ts)

```ts config-catalog
/** Model policy and hard lower bounds for goal-state updates. */
export interface Config {
  /** Minimum admitted goal rounds before the model may self-report `blocked`. */
  blockedAfterConsecutiveRounds?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-goal -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-jobs -->
<a id="moonweaveaicantilune-tool-jobs"></a>

## `@moonweaveai/cantilune-tool-jobs`

- `inject`: `tools` · `jobs` · `systemPrompt`
- `source`: [`packages/jobs/tool-jobs/src/index.ts:41`](../packages/jobs/tool-jobs/src/index.ts)

```ts config-catalog
/** Configures bounded `job_output` waits and completion-notice delivery. */
export interface Config {
  /** Wait duration applied when `job_output` sets `wait` without `timeout_ms` (default 30s). */
  waitTimeoutMs?: number
  /** Hard cap on any single wait; a larger model-supplied `timeout_ms` is clamped down to it (default 10min). */
  maxWaitTimeoutMs?: number
  /** Whether a completion opens a turn on an idle owner (default `wakeup`). */
  completionDelivery?: CompletionDelivery
  /**
   * Turns one owner may have opened by completion wakes before the next
   * notice degrades to injection, reset by any user-authored input. Absent by
   * default: every idle completion wakes its owner. Set it to bound the
   * self-exciting chain where a woken turn starts the job whose completion
   * wakes it again, at the cost of notices past the cap waiting silently for
   * the next user input.
   */
  maxConsecutiveWakes?: number
}

/**
 * How an uncollected completion reaches an owner that is already idle: `wakeup`
 * opens a turn for it, `quiet` leaves it pending until something else wakes the
 * owner. A busy owner is injected either way.
 */
export type CompletionDelivery = 'quiet' | 'wakeup'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-jobs -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-lsp -->
<a id="moonweaveaicantilune-tool-lsp"></a>

## `@moonweaveai/cantilune-tool-lsp`

- `inject`: `tools` · `lsp` · `systemPrompt` · `workingDirectory`
- `source`: [`packages/lsp/tool-lsp/src/index.ts:56`](../packages/lsp/tool-lsp/src/index.ts)

```ts config-catalog
/** Plugin configuration: result caps and the timeout budget. */
export interface Config {
  /** Largest number of rendered locations before an omission marker (default 100). */
  maxLocations?: number
  /** Largest complete rendered result in characters, including truncation metadata (default 16000). */
  maxResultChars?: number
  /** Tool-call timeout budget in ms (default 60000). */
  timeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-lsp -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-present -->
<a id="moonweaveaicantilune-tool-present"></a>

## `@moonweaveai/cantilune-tool-present`

- `inject`: `tools` · `fs` · `sessionProjections` · `workingDirectory`
- `source`: [`packages/deliverables/tool-present/src/index.ts:16`](../packages/deliverables/tool-present/src/index.ts)

```ts config-catalog
/** Per-call delivery limit. */
export interface Config {
  /** Maximum number of files in one call. */
  maxFiles: number
  /** Maximum number of ledger claims shown with one call. */
  maxClaims: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-present -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-pwsh -->
<a id="moonweaveaicantilune-tool-pwsh"></a>

## `@moonweaveai/cantilune-tool-pwsh`

- `inject`: `tools` · `shell` · `systemPrompt` · `shellEnv` · `workingDirectory`
- `source`: [`packages/shell/tool-pwsh/src/index.ts:54`](../packages/shell/tool-pwsh/src/index.ts)

```ts config-catalog
/** Configuration for the pwsh tool. */
export interface Config {
  /**
   * Expose `run_in_background` while a job registry is composed (default
   * true); disabled calls are also rejected. Without a registry the tool is
   * foreground-only regardless.
   */
  enableRunInBackground?: boolean
  /**
   * Keep a foreground command that reaches its timeout running as a
   * background job instead of killing it (default true). Applies only while
   * background execution is available: with `enableRunInBackground` false or
   * no job registry, the executor's deadline kills the command. A foreground
   * command the registry refuses at its start (admission or a missing
   * controller) also runs under the deadline kill.
   */
  promoteOnTimeout?: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-pwsh -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-pwsh-persistent -->
<a id="moonweaveaicantilune-tool-pwsh-persistent"></a>

## `@moonweaveai/cantilune-tool-pwsh-persistent`

- `inject`: `tools` · `terminals` · `workingDirectory`
- `source`: [`packages/shell/tool-pwsh-persistent/src/index.ts:460`](../packages/shell/tool-pwsh-persistent/src/index.ts)

```ts config-catalog
/** Configuration for the persistent pwsh tool. */
export interface Config {
  /** PTY backend used for each owner-isolated persistent shell (default `shell`). */
  backendType?: string
  /** Wall-clock limit for one command (default 300000). */
  timeoutMs?: number
  /** Maximum returned command-output characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description; deployments may describe their environment. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-pwsh-persistent -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-ralph -->
<a id="moonweaveaicantilune-tool-ralph"></a>

## `@moonweaveai/cantilune-tool-ralph`

- `inject`: `tools` · `workflowEngine` · `subagents` · `systemPrompt`
- `source`: [`packages/experimental/tool-ralph/src/index.ts:21`](../packages/experimental/tool-ralph/src/index.ts)

```ts config-catalog
/** Deployment policy for the fixed Ralph workflow. */
export interface Config {
  /** Fresh structured-output provider used for every round (default `spawn`). */
  subagentProvider?: string
  /** Default and deployment ceiling for one call's round count (default 256). */
  maxRounds?: number
  /** Maximum serialized characters in one structured handoff (default 16384). */
  maxHandoffChars?: number
  /** Maximum characters in a successful parent-facing terminal text (default 16384). */
  maxResultChars?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-ralph -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-recall -->
<a id="moonweaveaicantilune-tool-recall"></a>

## `@moonweaveai/cantilune-tool-recall`

- `inject`: `tools` · `sessionQuery`
- `source`: [`packages/compaction/tool-recall/src/config.ts:16`](../packages/compaction/tool-recall/src/config.ts)

```ts config-catalog
/** Config as written in `cordis.yml`. */
export type ConfigInput = Config

/** Deployment limits on what one `history_recall` call returns. */
export interface Config {
  /** Maximum characters of recalled transcript per call; longer segments continue through `offset`. Defaults to 12000. */
  pageChars?: number
  /** Maximum segments one listing returns: the newest `maxSegments`, listed oldest to newest. Defaults to 50. */
  maxSegments?: number
  /** Maximum characters of each segment's summary shown in a listing. Defaults to 160. */
  previewChars?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-recall -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-schedule -->
<a id="moonweaveaicantilune-tool-schedule"></a>

## `@moonweaveai/cantilune-tool-schedule`

- `inject`: `tools`
- `source`: [`packages/schedule/tool-schedule/src/index.ts:33`](../packages/schedule/tool-schedule/src/index.ts)

```ts config-catalog
/** Model-facing reminder permissions configured by the mount's preset. */
export interface Config {
  /** Expose only proposal creation and require approval for every reminder. Defaults to false. */
  reviewOnly?: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-schedule -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-session-query -->
<a id="moonweaveaicantilune-tool-session-query"></a>

## `@moonweaveai/cantilune-tool-session-query`

- `inject`: `tools` · `systemPrompt` · `sessionQuery` · `sessionProjections`
- `source`: [`packages/experimental/tool-session-query/src/index.ts:28`](../packages/experimental/tool-session-query/src/index.ts)

```ts config-catalog
/** Deployment-owned search count and timeout bounds. */
export interface Config {
  /** Maximum authorized hits returned by one search call. Defaults to 100. */
  maxSearchResults?: number
  /** Cooperative full-text search deadline in milliseconds. Defaults to 30000. */
  searchTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-session-query -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-skill -->
<a id="moonweaveaicantilune-tool-skill"></a>

## `@moonweaveai/cantilune-tool-skill`

- `inject`: `agents` · `tools` · `skills` · `workingDirectory`
- `source`: [`packages/skill/tool-skill/src/index.ts:69`](../packages/skill/tool-skill/src/index.ts)

```ts config-catalog
/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
  /**
   * Optional `skill_script` tool that runs bundled scripts in the calling agent's bound environment.
   * Disabled by default so existing model requests keep their tool list.
   */
  scripts?: ScriptsConfig
}

/** Script execution settings as written in `cordis.yml`. */
export interface ScriptsConfig {
  /** Registers the `skill_script` tool. Off by default: the tool schema reaches every model request. */
  enabled?: boolean
  /** Milliseconds a script may run before it is terminated. */
  timeoutMs?: number
  /** Milliseconds the subprocess provider waits between termination steps. */
  graceMs?: number
  /** Bytes kept in memory for each of stdout and stderr; overflow keeps the tail. */
  maxOutputBytes?: number
  /**
   * Interpreter argv by lowercase script extension, merged over the POSIX defaults (`.sh`, `.py`, `.js`, `.mjs`).
   * The script text arrives on stdin and `args` follow the argv.
   */
  interpreters?: Record<string, string[]>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-skill -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-str-replace-editor -->
<a id="moonweaveaicantilune-tool-str-replace-editor"></a>

## `@moonweaveai/cantilune-tool-str-replace-editor`

- `inject`: `tools` · `fs`
- `source`: [`packages/fs/tool-str-replace-editor/src/index.ts:527`](../packages/fs/tool-str-replace-editor/src/index.ts)

```ts config-catalog
/** Configuration for the string-replacement editor tool. */
export interface Config {
  /** Maximum returned view characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-str-replace-editor -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-subagent -->
<a id="moonweaveaicantilune-tool-subagent"></a>

## `@moonweaveai/cantilune-tool-subagent`

- `inject`: `tools` · `subagents` · `systemPrompt` · `sessionProjections`
- `refs`: [`AgentOptions`](subsystems/core.zh.md)
- `source`: [`packages/subagent/tool-subagent/src/index.ts:50`](../packages/subagent/tool-subagent/src/index.ts)

```ts config-catalog
/** Config: which registered provider this tool delegates to, plus child defaults. */
export interface Config extends PresetSelectionConfig {
  /** The `ctx.subagents` provider name to start runs on (e.g. `spawn`, `acp`). */
  provider: string
  /**
   * Model-facing tool name (default `subagent`). Each loaded instance must use
   * a distinct name.
   */
  toolName?: string
  /**
   * Sample the Host `subagent-model-selection` setting for each new top-level
   * Session and inherit that decision in its child Sessions.
   */
  modelSelectionSettings?: boolean
  /**
   * Agent options applied to every child; omitted fields use child-loop defaults.
   */
  agentOptions?: AgentOptions
  /**
   * Maximum child depth: a non-negative safe integer (`0` forbids delegation),
   * or `'provider-managed'` to send no cap. A numeric cap
   * requires the provider's `depthLimit` capability (mount fails loud
   * otherwise). The provider checks the calling agent's current depth at every
   * start; the tool remains model-visible so runtime policy owns rejection.
   * `'provider-managed'` is for an out-of-process provider whose recursion
   * budget belongs to the child runtime or its own deployment. Omission reads
   * the current Host subagent depth setting (default `1`) at each delegation.
   */
  maxDepth?: number | 'provider-managed'
}

/** Optional default and model-selectable preset ids for a spawn tool. */
export interface PresetSelectionConfig {
  /** Default independent preset; omission inherits the parent when the model makes no selection. */
  agentPreset?: string
  /** Non-empty allowlist exposing agent_preset to the model; omission disables model selection. */
  allowedAgentPresets?: string[] | undefined
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-subagent -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-terminal -->
<a id="moonweaveaicantilune-tool-terminal"></a>

## `@moonweaveai/cantilune-tool-terminal`

- `inject`: `terminals` · `tools` · `systemPrompt` · `workingDirectory`
- `source`: [`packages/experimental/tool-terminal/src/index.ts:38`](../packages/experimental/tool-terminal/src/index.ts)

```ts config-catalog
/** Model-facing terminal tool configuration. */
export interface Config {
  /** Expose `run_in_background` and accept background sends (default true). */
  enableRunInBackground?: boolean
  /** Maximum UTF-8 bytes in one complete terminal or task-output result. */
  maxResultBytes?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-terminal -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-todo -->
<a id="moonweaveaicantilune-tool-todo"></a>

## `@moonweaveai/cantilune-tool-todo`

- `inject`: `tools` · `sessionProjections`
- `source`: [`packages/todo/tool-todo/src/index.ts:29`](../packages/todo/tool-todo/src/index.ts)

```ts config-catalog
/** Model-facing todo tool configuration. */
export interface Config {
  /**
   * Required deployment choice for whether several todos may be `in_progress` at once. True suits
   * agents that run work concurrently — subagents, background commands, workflow fan-out — and the
   * description then instructs the model to mark every actively worked task. False restores the
   * single-active discipline: the description asks for exactly one, and a call marking more is
   * rejected.
   */
  allowParallelInProgress: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-todo -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-web -->
<a id="moonweaveaicantilune-tool-web"></a>

## `@moonweaveai/cantilune-tool-web`

- `inject`: `tools` · `web` · `systemPrompt`
- `source`: [`packages/web/tool-web/src/index.ts:37`](../packages/web/tool-web/src/index.ts)

```ts config-catalog
/** Plugin config: which web tools to register, search bounds, per-tool budgets, and the fetch output cap. */
export interface Config {
  /** Register `web_search`. Defaults to true. */
  search?: boolean
  /** Register `web_fetch`. Defaults to true. */
  fetch?: boolean
  /** Upper bound on sources returned by one `web_search` call. */
  searchMaxResults?: number
  /** Upper bound on queries accepted by one `web_search` call. */
  searchMaxQueries?: number
  /** Cooperative timeout budget (ms) for `web_fetch`. Defaults to 30000. */
  fetchTimeoutMs?: number
  /** Cooperative timeout budget (ms) for `web_search`. Defaults to 30000. */
  searchTimeoutMs?: number
  /** Cap on source characters converted and complete `web_fetch` output characters. Defaults to 200000. */
  fetchMaxOutputChars?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-web -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-workflow -->
<a id="moonweaveaicantilune-tool-workflow"></a>

## `@moonweaveai/cantilune-tool-workflow`

- `inject`: `tools` · `workflowEngine` · `systemPrompt`
- `source`: [`packages/workflow/tool-workflow/src/index.ts:44`](../packages/workflow/tool-workflow/src/index.ts)

```ts config-catalog
/** Config: the model-facing tool name plus result rendering caps. */
export interface Config {
  /** The model-facing tool name to register (default `workflow`). */
  toolName?: string
  /** Rendered-result ceiling, in characters: a longer JSON value is truncated with a notice (default 50000). */
  maxResultChars?: number
  /**
   * Expose `run_in_background` (default true); disabled calls are also
   * rejected. A background run needs a live `ctx.jobs` registry with a
   * controller serving the caller (`dsh-jobs-local` plus `dsh-tool-jobs` in
   * the shipped composition); without one the call fails with the missing
   * piece named.
   */
  enableRunInBackground?: boolean
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-workflow -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tool-workspace-dependencies -->
<a id="moonweaveaicantilune-tool-workspace-dependencies"></a>

## `@moonweaveai/cantilune-tool-workspace-dependencies`

- `inject`: `tools`
- `source`: [`packages/skill/tool-workspace-dependencies/src/index.ts:15`](../packages/skill/tool-workspace-dependencies/src/index.ts)

```ts config-catalog
/** Payload location and optional installation directory. */
export interface Config {
  /** Payload directory carrying `runtime.json` and `dependencies/`. */
  readonly source: string
  /**
   * Installation directory under the Harness home. When set, the payload is copied there on the
   * first call (the Desktop behavior); when omitted, the payload is used in place without copying,
   * which suits read-only carriers such as container image layers.
   */
  readonly root?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tool-workspace-dependencies -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-tools -->
<a id="moonweaveaicantilune-tools"></a>

## `@moonweaveai/cantilune-tools`

- `inject`: `systemPrompt`
- `source`: [`packages/core/tools/src/index.ts:698`](../packages/core/tools/src/index.ts)

```ts config-catalog
/** Plugin config: how the registered tools are presented to the model. */
export interface Config {
  /**
   * Model presentation. `native` (default) sends every visible schema; `ptc`
   * sends only `run_code` plus a generated SDK prompt and collapses the
   * executor to the same surface (a model-direct call may only name
   * `run_code`; `run_code` SDK sub-dispatches keep every visible tool).
   * PTC mode requires a `ctx.ptcRuntime` whose `language`
   * has a registered SDK renderer (TypeScript or Python) and fails prompt
   * assembly when it is absent or has no renderer. Under `ptc`, native names
   * in `toolOrder` are invalid.
   */
  mode?: ToolPresentationMode
  /**
   * Concurrency cap for a `run_code` program's overlapping sub-calls
   * (default 10, the loop scheduler's own default). Sub-calls follow the
   * native scheduling contract — only calls whose tools classify
   * concurrency-safe overlap; exclusive calls form barriers — so `1`
   * restores strictly serial dispatch. Must be a positive integer.
   */
  maxParallelSubCalls?: number
}

/** How the registry presents its tools to the model (see {@link Config.mode}). */
export type ToolPresentationMode = 'native' | 'ptc'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-tools -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-typert-loader -->
<a id="moonweaveaicantilune-typert-loader"></a>

## `@moonweaveai/cantilune-typert-loader`

- `inject`: `typert` · `loader`
- `source`: [`packages/typert/loader/src/index.ts:48`](../packages/typert/loader/src/index.ts)

```ts config-catalog
/** Additional package artifacts whose owning plugins are nested behind another Loader entry. */
export interface Config {
  /** Exact npm package names that must resolve and export `./typert`. */
  packages?: string[]
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-typert-loader -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-user-approval -->
<a id="moonweaveaicantilune-user-approval"></a>

## `@moonweaveai/cantilune-user-approval`

- `source`: [`packages/interaction/user-approval/src/index.ts:169`](../packages/interaction/user-approval/src/index.ts)

```ts config-catalog
/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * The deployment's default {@link ApprovalPolicy} for sessions without an
   * `approval/policy` override — `'ask'` delegates to the composed answerers
   * (fail-closed with none); `'never'` auto-rejects every ask without
   * prompting (the deterministic CI/unattended stance).
   */
  readonly policy?: ApprovalPolicy
}

/**
 * A session's approval policy — what happens to an {@link ApprovalService}
 * ask BEFORE any interactive answerer sees it:
 *
 * - `'ask'` (the default) — delegate to the composed answerers; with none
 *   composed the chain falls through to the fail-closed `'unavailable'`.
 * - `'never'` — never prompt anyone: every ask resolves `'rejected'`
 *   deterministically. The strict headless stance (CI, unattended runs) and
 *   the policy whose outcome is knowable without asking.
 */
export type ApprovalPolicy = 'ask' | 'never'
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-user-approval -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-web -->
<a id="moonweaveaicantilune-web"></a>

## `@moonweaveai/cantilune-web`

- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/web/web/src/index.ts:57`](../packages/web/web/src/index.ts)

```ts config-catalog
/**
 * Config for the web seam. `searchProvider` / `fetchProvider` pin which provider
 * wins for each capability; both are optional (a single registered usable
 * provider auto-selects). Each operation reads the current value, so a settings
 * change applies to the next search or fetch without remounting the service.
 * Operational overrides such as environment variables must feed these same
 * fields rather than introduce a hidden priority chain.
 */
export interface WebRuntimeConfig {
  /** Explicit search provider id. Omitted = auto-select when exactly one usable. */
  readonly searchProvider: Volatile<string | undefined>
  /** Explicit fetch provider id. Omitted = auto-select when exactly one usable. */
  readonly fetchProvider: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-web -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-web-app -->
<a id="moonweaveaicantilune-web-app"></a>

## `@moonweaveai/cantilune-web-app`

- `inject`: `webServer`
- `source`: [`packages/bundle/web-app/src/index.ts:55`](../packages/bundle/web-app/src/index.ts)

```ts config-catalog
/** Plugin config: composed deployment settings plus per-invocation command-line values. */
export interface Config {
  /** Permit default-browser handoff after the Loader tree settles; an SSH launch suppresses it. */
  openBrowser: boolean
  /** Print the URL line on activation; a non-interactive layer can turn it off. */
  printUrl: boolean
  /**
   * Register the `DSH_WEB_URL` bash variable naming this GUI. A one-shot
   * non-interactive layer can turn it off when its user is not in the GUI.
   */
  surfaceContext: boolean
  /**
   * Canonical HTTP(S) root to advertise in the printed and opened URL,
   * `DSH_WEB_URL`, and `webApp.getAdvertisedUrl()`, which supplies the Web GUI
   * URL in agent runtime context, e.g. `https://app.example/ui/`, normalized to end in `/`. Configures no routing
   * or authentication; see [public deployments](../README.md#public-deployments).
   * Absent or YAML `null` advertises the bind-address URL.
   */
  publicUrl?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-web-app -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-web-cantilune-api -->
<a id="moonweaveaicantilune-web-cantilune-api"></a>

## `@moonweaveai/cantilune-web-cantilune-api`

- `inject`: `web`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/web/web-cantilune-api/src/index.ts:34`](../packages/web/web-cantilune-api/src/index.ts)

```ts config-catalog
/** Settings read by the next search or fetch without re-registering either provider. */
export interface Config {
  /** Literal Cantilune API key; prefer {@link apiKeyEnv} so no secret enters configuration files. */
  apiKey: Volatile<string | undefined>
  /** Credential reference resolved for each operation; defaults to `CANTILUNE_API_KEY`. */
  apiKeyEnv: Volatile<string>
  /** API base including its path prefix; `/search` and `/fetch` are appended. */
  baseURL: Volatile<string>
  /** Search API results per search, from 1 through 50; a smaller request bound wins. Defaults to 10. */
  count: Volatile<number>
  /** Send the triggering user question, bounded to 128 characters, as `ori_question`. Defaults to true. */
  sendOriginalQuestion: Volatile<boolean>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-web-cantilune-api -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-web-fetch-http -->
<a id="moonweaveaicantilune-web-fetch-http"></a>

## `@moonweaveai/cantilune-web-fetch-http`

- `inject`: `web`
- `source`: [`packages/web/web-fetch-http/src/index.ts:36`](../packages/web/web-fetch-http/src/index.ts)

```ts config-catalog
/** Plugin config: the provider's transport and size limits plus its `User-Agent` (all defaulted). */
export interface Config {
  /** Maximum response body size in bytes. */
  maxResponseBytes?: number
  /** Maximum decoded body length in characters. */
  maxBodyChars?: number
  /** Default fetch timeout in milliseconds, within Node's timer range. */
  timeoutMs?: number
  /** Maximum number of same-origin redirect hops to follow. */
  maxRedirects?: number
  /** `User-Agent` header sent on every request. */
  userAgent?: string
  /** Maximum PDF response size in bytes accepted for transcoding. */
  maxPdfBytes?: number
  /** Maximum PDF pages extracted per fetch. */
  maxPdfPages?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-web-fetch-http -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-web-search-cantilune -->
<a id="moonweaveaicantilune-web-search-cantilune"></a>

## `@moonweaveai/cantilune-web-search-cantilune`

- `inject`: `web`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/web/web-search-cantilune/src/index.ts:49`](../packages/web/web-search-cantilune/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `apply` fills env-var and constant defaults). */
export interface Config {
  /** Literal Cantilune API key; prefer {@link apiKeyEnv} so no secret enters configuration files. */
  apiKey: Volatile<string | undefined>
  /** Credential reference resolved for each search; defaults to `CANTILUNE_API_KEY`. */
  apiKeyEnv: Volatile<string>
  /** Anthropic-compatible endpoint base; `/messages` is appended. */
  baseURL: Volatile<string | undefined>
  /** Upstream Messages model identifier, passed through unchanged. Defaults to `deepseek-flash`. */
  model: Volatile<string>
  /** `anthropic-version` header value. Defaults to `2023-06-01`. */
  apiVersion: Volatile<string>
  /** Upper bound on generated tokens for the Messages request. Defaults to 4096. */
  maxTokens: Volatile<number>
  /** Maximum `web_search` server-tool uses per request. Defaults to 5. */
  maxUses: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-web-search-cantilune -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-web-search-exa -->
<a id="moonweaveaicantilune-web-search-exa"></a>

## `@moonweaveai/cantilune-web-search-exa`

- `inject`: `web`
- `source`: [`packages/web/web-search-exa/src/index.ts:35`](../packages/web/web-search-exa/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `apply` fills env-var and constant defaults). */
export interface Config {
  /** Exa API key. Falls back to `$EXA_API_KEY`. Empty → provider unavailable. */
  apiKey?: string
  /** Endpoint base; `/search` is appended. Defaults to the public API. */
  baseURL?: string
  /** Retrieval mode sent as Exa's `type`. Defaults to `auto`. */
  searchType?: 'auto' | 'keyword' | 'neural'
  /** Default result count when a request carries no `maxResults`. Omitted = none. */
  numResults?: number
  /** Highlight sentences requested per result. Defaults to 1. */
  highlightsPerResult?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-web-search-exa -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-web-search-perplexity -->
<a id="moonweaveaicantilune-web-search-perplexity"></a>

## `@moonweaveai/cantilune-web-search-perplexity`

- `inject`: `web`
- `source`: [`packages/web/web-search-perplexity/src/index.ts:30`](../packages/web/web-search-perplexity/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `apply` fills env-var and constant defaults). */
export interface Config {
  /** Perplexity API key. Falls back to `$PERPLEXITY_API_KEY`. Empty → unavailable. */
  apiKey?: string
  /** Endpoint base; `/chat/completions` is appended. Defaults to the public API. */
  baseURL?: string
  /** Search model name. Defaults to `sonar`. */
  model?: string
  /** Upper bound on generated answer tokens. Defaults to 1024. */
  maxTokens?: number
  /** Recency window sent as `search_recency_filter`. Omitted = no filter. */
  searchRecency?: 'day' | 'week' | 'month' | 'year'
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-web-search-perplexity -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-web-search-searxng -->
<a id="moonweaveaicantilune-web-search-searxng"></a>

## `@moonweaveai/cantilune-web-search-searxng`

- `inject`: `web`
- `refs`: `Volatile` (`@moonweaveai/cordis`)
- `source`: [`packages/web/web-search-searxng/src/index.ts:30`](../packages/web/web-search-searxng/src/index.ts)

```ts config-catalog
/** Plugin config. A blank `baseURL` uses {@link SEARXNG_DEFAULT_BASE_URL}. */
export interface Config {
  /** SearXNG instance origin. `/search` is appended. Blank uses the local default. */
  baseURL: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-web-search-searxng -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-webhook-github -->
<a id="moonweaveaicantilune-webhook-github"></a>

## `@moonweaveai/cantilune-webhook-github`

- `inject`: `webServer` · `webhookRuntime` · `credentials`
- `source`: [`packages/experimental/webhook-github/src/index.ts:17`](../packages/experimental/webhook-github/src/index.ts)

```ts config-catalog
/** Required GitHub ingress configuration. */
export interface Config {
  /** Adapter instance name carried to rules. */
  readonly source: string
  /** Exact absolute route path. */
  readonly path: string
  /** Credential reference containing the shared webhook secret. */
  readonly secretEnv: string
  /** Positive raw body ceiling in bytes. */
  readonly maxBodyBytes: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-webhook-github -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-workflow-ptc -->
<a id="moonweaveaicantilune-workflow-ptc"></a>

## `@moonweaveai/cantilune-workflow-ptc`

- `inject`: `subagents` · `ptcRuntime` · `sandboxPolicy` · `workingDirectory`
- `source`: [`packages/workflow/workflow-ptc/src/index.ts:33`](../packages/workflow/workflow-ptc/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `static Config` supplies the defaults). */
export interface Config {
  /** The `ctx.subagents` provider children run on (default `spawn`). */
  provider?: string
  /** Concurrent `agent()` ceiling; `0` (the default) auto-resolves to `min(16, max(1, cores - 2))`. */
  maxConcurrentAgents?: number
  /** Total `agent()` calls one run may start — the runaway-loop backstop (default 1000). */
  maxTotalAgents?: number
  /** Items accepted by a single `parallel()`/`pipeline()` call (default 4096). */
  maxItemsPerCall?: number
  /** VM timeout for the script's initial synchronous slice (default 5000 ms). */
  syncTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-workflow-ptc -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-working-directory -->
<a id="moonweaveaicantilune-working-directory"></a>

## `@moonweaveai/cantilune-working-directory`

- `inject`: `fs` · `sessionProjections` · `systemPrompt`
- `source`: [`packages/session/working-directory/src/index.ts:56`](../packages/session/working-directory/src/index.ts)

```ts config-catalog
/** Deployment default for Sessions without an original project directory. */
export interface Config {
  /** Absolute execution-world fallback directory; omitted values use the launch directory. */
  defaultDirectory?: string
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-working-directory -->

<!-- BEGIN GENERATED config-catalog:@moonweaveai/cantilune-workspace-changes -->
<a id="moonweaveaicantilune-workspace-changes"></a>

## `@moonweaveai/cantilune-workspace-changes`

- `inject`: `subprocess` · `fs`
- `source`: [`packages/deliverables/workspace-changes/src/index.ts:37`](../packages/deliverables/workspace-changes/src/index.ts)

```ts config-catalog
/** Snapshot, capture, and comparison bounds. Invalid values fail plugin load. */
export interface Config {
  /** Milliseconds one git command may run before the turn's record is abandoned. */
  timeoutMs: number
  /** Bytes of git output retained per command; a larger diff listing abandons the record. */
  outputMaxBytes: number
  /** Maximum files carried by one summary; `total` still reports the complete count. */
  maxFiles: number
  /**
   * Bytes a file may hold to be captured around a file-tool edit or read from a snapshot for its comparison.
   * A larger file gets no comparison; one captured around a file-tool edit is also listed without counts.
   */
  maxFileBytes: number
  /** Milliseconds a line comparison may run before it degrades to whole-file replacement. */
  diffTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@moonweaveai/cantilune-workspace-changes -->

## 无配置的可加载插件

这些插件通过 `cordis.yml` 中不含 `config:` 块的条目加载；它们未声明任何配置接口。

<!-- BEGIN GENERATED config-catalog:no-config -->
| `package` | `inject` | `source` |
| --- | --- | --- |
| `@moonweaveai/cantilune-acp-app` | `cmdlineArgs` | [`packages/bundle/acp-app/src/index.ts`](../packages/bundle/acp-app/src/index.ts) |
| `@moonweaveai/cantilune-agent` | — | [`packages/core/agent/src/index.ts`](../packages/core/agent/src/index.ts) |
| `@moonweaveai/cantilune-api-account-controller` | `cantiluneAccount` · `agents` | [`packages/api/account-controller/src/index.ts`](../packages/api/account-controller/src/index.ts) |
| `@moonweaveai/cantilune-api-remote-access` | — | [`packages/api/remote-access/src/index.ts`](../packages/api/remote-access/src/index.ts) |
| `@moonweaveai/cantilune-api-remotes` | `typertGateway` | [`packages/api/remotes/src/index.ts`](../packages/api/remotes/src/index.ts) |
| `@moonweaveai/cantilune-authorization` | `credentials` | [`packages/credentials/authorization/src/index.ts`](../packages/credentials/authorization/src/index.ts) |
| `@moonweaveai/cantilune-browser-use` | — | [`packages/browser-use/browser-use/src/index.ts`](../packages/browser-use/browser-use/src/index.ts) |
| `@moonweaveai/cantilune-cantilune-llm-api-extensions` | — | [`packages/llm/cantilune-llm-api-extensions/src/index.ts`](../packages/llm/cantilune-llm-api-extensions/src/index.ts) |
| `@moonweaveai/cantilune-cantilune-tools` | `tools` · `systemPrompt` | [`packages/workspace/cantilune-tools/src/index.ts`](../packages/workspace/cantilune-tools/src/index.ts) |
| `@moonweaveai/cantilune-client-file-upload` | `agents` · `attachments` · `commands` · `connection` · `sessions` | [`packages/client/file-upload/src/index.ts`](../packages/client/file-upload/src/index.ts) |
| `@moonweaveai/cantilune-client-locale` | — | [`packages/client/locale/src/index.ts`](../packages/client/locale/src/index.ts) |
| `@moonweaveai/cantilune-client-modules` | `loader` | [`packages/client/modules/src/index.ts`](../packages/client/modules/src/index.ts) |
| `@moonweaveai/cantilune-client-resources` | — | [`packages/client/resources/src/index.ts`](../packages/client/resources/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-agent-preset` | — | [`packages/client/ui-agent-preset/src/index.ts`](../packages/client/ui-agent-preset/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-approval` | — | [`packages/client/ui-approval/src/index.ts`](../packages/client/ui-approval/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-attachment` | — | [`packages/client/ui-attachment/src/index.ts`](../packages/client/ui-attachment/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-brand-official` | — | [`packages/client/ui-brand-official/src/index.ts`](../packages/client/ui-brand-official/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-cantilune-model-label-1017` | — | [`packages/client/ui-cantilune-model-label-1017/src/index.ts`](../packages/client/ui-cantilune-model-label-1017/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-chat` | — | [`packages/client/ui-chat/src/index.ts`](../packages/client/ui-chat/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-commands` | — | [`packages/client/ui-commands/src/index.ts`](../packages/client/ui-commands/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-conversation` | — | [`packages/client/ui-conversation/src/index.ts`](../packages/client/ui-conversation/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-cordis` | — | [`packages/extensions/ui-cordis/src/index.ts`](../packages/extensions/ui-cordis/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-deliverables` | `systemPrompt` · `connection` · `sessionQuery` · `sessionController` · `workspaceFiles` · `fs` · `sandboxPolicy` · `workspaceChanges` · `storageDomain` | [`packages/client/ui-deliverables/src/index.ts`](../packages/client/ui-deliverables/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-directory-picker-browse` | — | [`packages/client/ui-directory-picker-browse/src/index.ts`](../packages/client/ui-directory-picker-browse/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-directory-picker-native` | — | [`packages/client/ui-directory-picker-native/src/index.ts`](../packages/client/ui-directory-picker-native/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-entity-surface` | — | [`packages/client/ui-entity-surface/src/index.ts`](../packages/client/ui-entity-surface/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-feed` | — | [`packages/client/ui-feed/src/index.ts`](../packages/client/ui-feed/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-goal` | — | [`packages/client/ui-goal/src/index.ts`](../packages/client/ui-goal/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-input-trigger` | — | [`packages/client/ui-input-trigger/src/index.ts`](../packages/client/ui-input-trigger/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-jobs` | — | [`packages/client/ui-jobs/src/index.ts`](../packages/client/ui-jobs/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-layout` | — | [`packages/client/ui-layout/src/index.ts`](../packages/client/ui-layout/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-message-feedback` | — | [`packages/client/ui-message-feedback/src/index.ts`](../packages/client/ui-message-feedback/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-model-selection` | — | [`packages/client/ui-model-selection/src/index.ts`](../packages/client/ui-model-selection/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-open-in-app` | — | [`packages/client/ui-open-in-app/src/index.ts`](../packages/client/ui-open-in-app/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-permission-presets` | — | [`packages/client/ui-permission-presets/src/index.ts`](../packages/client/ui-permission-presets/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-plan` | — | [`packages/client/ui-plan/src/index.ts`](../packages/client/ui-plan/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-reference` | — | [`packages/client/ui-reference/src/index.ts`](../packages/client/ui-reference/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-renderer` | — | [`packages/client/ui-renderer/src/index.ts`](../packages/client/ui-renderer/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-schedule` | — | [`packages/client/ui-schedule/src/index.ts`](../packages/client/ui-schedule/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-secret-mask` | — | [`packages/client/ui-secret-mask/src/index.ts`](../packages/client/ui-secret-mask/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-session` | — | [`packages/client/ui-session/src/index.ts`](../packages/client/ui-session/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-settings` | — | [`packages/client/ui-settings/src/index.ts`](../packages/client/ui-settings/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-settings-agent-loop` | — | [`packages/client/ui-settings-agent-loop/src/index.ts`](../packages/client/ui-settings-agent-loop/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-settings-session-log` | — | [`packages/client/ui-settings-session-log/src/index.ts`](../packages/client/ui-settings-session-log/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-settings-shell` | — | [`packages/client/ui-settings-shell/src/index.ts`](../packages/client/ui-settings-shell/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-settings-web-search` | — | [`packages/client/ui-settings-web-search/src/index.ts`](../packages/client/ui-settings-web-search/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-shortcuts` | — | [`packages/client/ui-shortcuts/src/index.ts`](../packages/client/ui-shortcuts/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-sidebar` | — | [`packages/client/ui-sidebar/src/index.ts`](../packages/client/ui-sidebar/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-sidebar-browser` | — | [`packages/client/ui-sidebar-browser/src/index.ts`](../packages/client/ui-sidebar-browser/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-sidebar-right` | — | [`packages/client/ui-sidebar-right/src/index.ts`](../packages/client/ui-sidebar-right/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-sidebar-terminal` | — | [`packages/client/ui-sidebar-terminal/src/index.ts`](../packages/client/ui-sidebar-terminal/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-skill` | — | [`packages/client/ui-skill/src/index.ts`](../packages/client/ui-skill/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-space` | — | [`packages/client/ui-space/src/index.ts`](../packages/client/ui-space/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-subagent` | — | [`packages/client/ui-subagent/src/index.ts`](../packages/client/ui-subagent/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-tool` | — | [`packages/client/ui-tool/src/index.ts`](../packages/client/ui-tool/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-trajectory` | — | [`packages/client/ui-trajectory/src/index.ts`](../packages/client/ui-trajectory/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-user-questions` | — | [`packages/client/ui-user-questions/src/index.ts`](../packages/client/ui-user-questions/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-workflow-run` | — | [`packages/client/ui-workflow-run/src/index.ts`](../packages/client/ui-workflow-run/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-workspace` | — | [`packages/client/ui-workspace/src/index.ts`](../packages/client/ui-workspace/src/index.ts) |
| `@moonweaveai/cantilune-command-compact` | `commands` · `compaction` | [`packages/compaction/command-compact/src/index.ts`](../packages/compaction/command-compact/src/index.ts) |
| `@moonweaveai/cantilune-command-feedback` | `commands` · `sessions` | [`packages/feedback/command-feedback/src/index.ts`](../packages/feedback/command-feedback/src/index.ts) |
| `@moonweaveai/cantilune-command-goal` | `commands` · `goals` | [`packages/goal/command-goal/src/index.ts`](../packages/goal/command-goal/src/index.ts) |
| `@moonweaveai/cantilune-commands` | — | [`packages/interaction/commands/src/index.ts`](../packages/interaction/commands/src/index.ts) |
| `@moonweaveai/cantilune-compaction-image-offload` | `agents` · `sessions` | [`packages/compaction/compaction-image-offload/src/index.ts`](../packages/compaction/compaction-image-offload/src/index.ts) |
| `@moonweaveai/cantilune-computer-use` | — | [`packages/computer-use/computer-use/src/index.ts`](../packages/computer-use/computer-use/src/index.ts) |
| `@moonweaveai/cantilune-config-editor` | `loader` · `profileContext` | [`packages/boot/config-editor/src/index.ts`](../packages/boot/config-editor/src/index.ts) |
| `@moonweaveai/cantilune-cordis-client-runner` | — | [`packages/extensions/cordis-client-runner/src/index.ts`](../packages/extensions/cordis-client-runner/src/index.ts) |
| `@moonweaveai/cantilune-data-sources` | `dataTree` · `spaceRegistry` · `sessionQuery` | [`packages/workspace/data-sources/src/index.ts`](../packages/workspace/data-sources/src/index.ts) |
| `@moonweaveai/cantilune-entity-ref` | — | [`packages/context/entity-ref/src/index.ts`](../packages/context/entity-ref/src/index.ts) |
| `@moonweaveai/cantilune-experimental-auto-review` | `approval` · `llm` · `permissionPresets` · `sessions` · `tools` · `workingDirectory` | [`packages/experimental/auto-review/src/index.ts`](../packages/experimental/auto-review/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-agent-team` | — | [`packages/experimental/client-ui-agent-team/src/index.ts`](../packages/experimental/client-ui-agent-team/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-claude-code-mods` | — | [`packages/experimental/client-ui-claude-code-mods/src/index.ts`](../packages/experimental/client-ui-claude-code-mods/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-command-palette` | — | [`packages/experimental/client-ui-command-palette/src/index.ts`](../packages/experimental/client-ui-command-palette/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-comms` | — | [`packages/experimental/client-ui-comms/src/index.ts`](../packages/experimental/client-ui-comms/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-customize` | — | [`packages/experimental/client-ui-customize/src/index.ts`](../packages/experimental/client-ui-customize/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-docs` | — | [`packages/experimental/client-ui-docs/src/index.ts`](../packages/experimental/client-ui-docs/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-files` | — | [`packages/experimental/client-ui-files/src/index.ts`](../packages/experimental/client-ui-files/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-messages` | — | [`packages/experimental/client-ui-messages/src/index.ts`](../packages/experimental/client-ui-messages/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-people` | — | [`packages/experimental/client-ui-people/src/index.ts`](../packages/experimental/client-ui-people/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-session-workbench` | `connection` · `subprocess` | [`packages/experimental/client-ui-session-workbench/src/index.ts`](../packages/experimental/client-ui-session-workbench/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-voice-input` | — | [`packages/experimental/client-ui-voice-input/src/index.ts`](../packages/experimental/client-ui-voice-input/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-ui-work` | — | [`packages/experimental/client-ui-work/src/index.ts`](../packages/experimental/client-ui-work/src/index.ts) |
| `@moonweaveai/cantilune-experimental-client-workspace-store` | — | [`packages/experimental/client-workspace-store/src/index.ts`](../packages/experimental/client-workspace-store/src/index.ts) |
| `@moonweaveai/cantilune-experimental-computer-use-cua-driver-native` | `computerUse` · `tools` · `systemPrompt` | [`packages/experimental/computer-use-cua-driver-native/src/index.ts`](../packages/experimental/computer-use-cua-driver-native/src/index.ts) |
| `@moonweaveai/cantilune-experimental-mcp-environment` | `agents` · `environments` · `environmentBindings` · `remoteHelper` | [`packages/experimental/mcp-environment/src/index.ts`](../packages/experimental/mcp-environment/src/index.ts) |
| `@moonweaveai/cantilune-experimental-session-inspector` | — | [`packages/experimental/session-inspector/src/index.ts`](../packages/experimental/session-inspector/src/index.ts) |
| `@moonweaveai/cantilune-experimental-tool-agent-bus` | `tools` · `agentBus` · `residentBindings` | [`packages/experimental/tool-agent-bus/src/index.ts`](../packages/experimental/tool-agent-bus/src/index.ts) |
| `@moonweaveai/cantilune-experimental-tool-resident` | `tools` · `residentCharters` | [`packages/experimental/tool-resident/src/index.ts`](../packages/experimental/tool-resident/src/index.ts) |
| `@moonweaveai/cantilune-experimental-tool-worktree` | `tools` · `worktrees` | [`packages/experimental/tool-worktree/src/index.ts`](../packages/experimental/tool-worktree/src/index.ts) |
| `@moonweaveai/cantilune-experimental-workspace-work` | `storageDomain` · `workspaceDomain` | [`packages/experimental/workspace-work/src/index.ts`](../packages/experimental/workspace-work/src/index.ts) |
| `@moonweaveai/cantilune-fs-observation-policy` | — | [`packages/fs/fs-observation-policy/src/index.ts`](../packages/fs/fs-observation-policy/src/index.ts) |
| `@moonweaveai/cantilune-goal-round-driver` | `agents` · `goals` · `sessions` | [`packages/goal/goal-round-driver/src/index.ts`](../packages/goal/goal-round-driver/src/index.ts) |
| `@moonweaveai/cantilune-harness-dev-context` | `systemPrompt` · `sessionProjections` · `webApp` | [`packages/context/harness-dev-context/src/index.ts`](../packages/context/harness-dev-context/src/index.ts) |
| `@moonweaveai/cantilune-host-directory-picker-auto` | `webServer` · `connection` · `loader` | [`packages/host/directory-picker-auto/src/index.ts`](../packages/host/directory-picker-auto/src/index.ts) |
| `@moonweaveai/cantilune-host-directory-picker-native` | — | [`packages/host/directory-picker-native/src/index.ts`](../packages/host/directory-picker-native/src/index.ts) |
| `@moonweaveai/cantilune-host-plugin-inventory` | `loader` | [`packages/host/plugin-inventory/src/index.ts`](../packages/host/plugin-inventory/src/index.ts) |
| `@moonweaveai/cantilune-llm` | — | [`packages/llm/llm/src/index.ts`](../packages/llm/llm/src/index.ts) |
| `@moonweaveai/cantilune-lsp` | — | [`packages/lsp/lsp/src/index.ts`](../packages/lsp/lsp/src/index.ts) |
| `@moonweaveai/cantilune-mcp-resources` | `tools` | [`packages/mcp/mcp-resources/src/index.ts`](../packages/mcp/mcp-resources/src/index.ts) |
| `@moonweaveai/cantilune-member-preferences` | `storageDomain` | [`packages/settings/member-preferences/src/index.ts`](../packages/settings/member-preferences/src/index.ts) |
| `@moonweaveai/cantilune-otel` | — | [`packages/telemetry/otel/src/index.ts`](../packages/telemetry/otel/src/index.ts) |
| `@moonweaveai/cantilune-remote-helper` | — | [`packages/ssh/remote-helper/src/index.ts`](../packages/ssh/remote-helper/src/index.ts) |
| `@moonweaveai/cantilune-session` | — | [`packages/core/session/src/index.ts`](../packages/core/session/src/index.ts) |
| `@moonweaveai/cantilune-session-checkpoint-policy` | `llm` · `sessionPersistence` · `sessions` · `tools` | [`packages/session/session-checkpoint-policy/src/index.ts`](../packages/session/session-checkpoint-policy/src/index.ts) |
| `@moonweaveai/cantilune-session-projection` | — | [`packages/session/session-projection/src/index.ts`](../packages/session/session-projection/src/index.ts) |
| `@moonweaveai/cantilune-session-stats` | `sessionProjections` | [`packages/session/session-stats/src/index.ts`](../packages/session/session-stats/src/index.ts) |
| `@moonweaveai/cantilune-session-turn-outline` | `sessionProjections` | [`packages/session/session-turn-outline/src/index.ts`](../packages/session/session-turn-outline/src/index.ts) |
| `@moonweaveai/cantilune-settings` | `configEditor` · `profileContext` | [`packages/settings/settings/src/index.ts`](../packages/settings/settings/src/index.ts) |
| `@moonweaveai/cantilune-skill-badge` | `skills` | [`packages/experimental/skill-badge/src/index.ts`](../packages/experimental/skill-badge/src/index.ts) |
| `@moonweaveai/cantilune-space` | `storageDomain` | [`packages/workspace/space/src/index.ts`](../packages/workspace/space/src/index.ts) |
| `@moonweaveai/cantilune-storage` | — | [`packages/storage/storage/src/index.ts`](../packages/storage/storage/src/index.ts) |
| `@moonweaveai/cantilune-subprocess-local` | — | [`packages/subprocess/subprocess-local/src/index.ts`](../packages/subprocess/subprocess-local/src/index.ts) |
| `@moonweaveai/cantilune-terminal` | — | [`packages/terminal/terminal/src/index.ts`](../packages/terminal/terminal/src/index.ts) |
| `@moonweaveai/cantilune-tool-call-timeout-policy` | `tools` | [`packages/guard/timeout-policy/src/index.ts`](../packages/guard/timeout-policy/src/index.ts) |
| `@moonweaveai/cantilune-tool-cordis` | `tools` · `cordisInspect` | [`packages/extensions/tool-cordis/src/index.ts`](../packages/extensions/tool-cordis/src/index.ts) |
| `@moonweaveai/cantilune-tool-subagent-control` | `tools` · `subagents` | [`packages/subagent/tool-subagent-control/src/index.ts`](../packages/subagent/tool-subagent-control/src/index.ts) |
| `@moonweaveai/cantilune-tool-working-directory` | `tools` · `workingDirectory` | [`packages/session/tool-working-directory/src/index.ts`](../packages/session/tool-working-directory/src/index.ts) |
| `@moonweaveai/cantilune-user-questions` | — | [`packages/interaction/user-questions/src/index.ts`](../packages/interaction/user-questions/src/index.ts) |
| `@moonweaveai/cantilune-webhook` | `agents` · `agentDefaultModel` · `agentPresets` · `permissionPresets` · `sessionTitle` · `workspaceRegistry` | [`packages/experimental/webhook/src/index.ts`](../packages/experimental/webhook/src/index.ts) |
| `@moonweaveai/cantilune-workspace` | `storageDomain` · `sessionPersistence` | [`packages/workspace/workspace/src/index.ts`](../packages/workspace/workspace/src/index.ts) |
<!-- END GENERATED config-catalog:no-config -->

## Seam 包（不可直接加载）

抽象服务类——部署时应改为加载具体的实现包（参见[能力 seam](../.agents/notes/implemented/architecture/2026-06-13-capability-seams.zh.md)）。

<!-- BEGIN GENERATED config-catalog:seam -->
| `package` | `class` | `inject` | `source` |
| --- | --- | --- | --- |
| `@moonweaveai/cantilune-attachment` | `AttachmentStore` | — | [`packages/attachment/attachment/src/index.ts`](../packages/attachment/attachment/src/index.ts) |
| `@moonweaveai/cantilune-cantilune-account` | `CantiluneAccount` | — | [`packages/credentials/cantilune-account/src/index.ts`](../packages/credentials/cantilune-account/src/index.ts) |
| `@moonweaveai/cantilune-compaction` | `CompactionEngine` | — | [`packages/compaction/compaction/src/index.ts`](../packages/compaction/compaction/src/index.ts) |
| `@moonweaveai/cantilune-credentials` | `CredentialProvider` | — | [`packages/credentials/credentials/src/index.ts`](../packages/credentials/credentials/src/index.ts) |
| `@moonweaveai/cantilune-file-reference` | `FileReferenceService` | — | [`packages/context/file-reference/src/index.ts`](../packages/context/file-reference/src/index.ts) |
| `@moonweaveai/cantilune-fs` | `FileSystem` | — | [`packages/fs/fs/src/index.ts`](../packages/fs/fs/src/index.ts) |
| `@moonweaveai/cantilune-host-directory-picker` | `DirectoryPicker` | — | [`packages/host/directory-picker/src/index.ts`](../packages/host/directory-picker/src/index.ts) |
| `@moonweaveai/cantilune-jobs` | `JobRegistry` | — | [`packages/jobs/jobs/src/index.ts`](../packages/jobs/jobs/src/index.ts) |
| `@moonweaveai/cantilune-ptc-runtime` | `PtcRuntime` | — | [`packages/ptc-runtime/ptc-runtime/src/index.ts`](../packages/ptc-runtime/ptc-runtime/src/index.ts) |
| `@moonweaveai/cantilune-sandbox` | `SandboxProvider` | — | [`packages/sandbox/sandbox/src/index.ts`](../packages/sandbox/sandbox/src/index.ts) |
| `@moonweaveai/cantilune-session-persistence` | `SessionPersistence` | — | [`packages/session/session-persistence/src/index.ts`](../packages/session/session-persistence/src/index.ts) |
| `@moonweaveai/cantilune-session-query` | `SessionQueryEngine` | — | [`packages/session-query/session-query/src/index.ts`](../packages/session-query/session-query/src/index.ts) |
| `@moonweaveai/cantilune-shell` | `ShellExecutor` | — | [`packages/shell/shell/src/index.ts`](../packages/shell/shell/src/index.ts) |
| `@moonweaveai/cantilune-spill` | `SpillStore` | — | [`packages/spill/spill/src/index.ts`](../packages/spill/spill/src/index.ts) |
| `@moonweaveai/cantilune-subprocess` | `SubprocessRuntime` | — | [`packages/subprocess/subprocess/src/index.ts`](../packages/subprocess/subprocess/src/index.ts) |
| `@moonweaveai/cantilune-workflow` | `WorkflowEngine` | — | [`packages/workflow/workflow/src/index.ts`](../packages/workflow/workflow/src/index.ts) |
<!-- END GENERATED config-catalog:seam -->

## 库包（无插件入口）

由其他包作为库导入；`cordis.yml` 无法加载它们。

<!-- BEGIN GENERATED config-catalog:library -->
| `package` | `inject` | `source` |
| --- | --- | --- |
| `@moonweaveai/cantilune-agent-loop-testkit` | — | [`packages/test-support/agent-loop-testkit/src/index.ts`](../packages/test-support/agent-loop-testkit/src/index.ts) |
| `@moonweaveai/cantilune-anonymous-user-id` | — | [`packages/identity/anonymous-user-id/src/index.ts`](../packages/identity/anonymous-user-id/src/index.ts) |
| `@moonweaveai/cantilune-app-boot` | — | [`packages/boot/app-boot/src/index.ts`](../packages/boot/app-boot/src/index.ts) |
| `@moonweaveai/cantilune-atomic-write` | — | [`packages/util/atomic-write/src/index.ts`](../packages/util/atomic-write/src/index.ts) |
| `@moonweaveai/cantilune-base` | — | [`packages/bundle/base/src/index.ts`](../packages/bundle/base/src/index.ts) |
| `@moonweaveai/cantilune-brand` | — | [`packages/util/brand/src/index.ts`](../packages/util/brand/src/index.ts) |
| `@moonweaveai/cantilune-chunked-list` | — | [`packages/util/chunked-list/src/index.ts`](../packages/util/chunked-list/src/index.ts) |
| `@moonweaveai/cantilune-client-store` | — | [`packages/client/store/src/index.ts`](../packages/client/store/src/index.ts) |
| `@moonweaveai/cantilune-client-test-runtime` | — | [`packages/test-support/client-runtime/src/index.ts`](../packages/test-support/client-runtime/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-dockkit` | — | [`packages/client/ui-dockkit/src/index.ts`](../packages/client/ui-dockkit/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-primitives` | — | [`packages/client/ui-primitives/src/index.ts`](../packages/client/ui-primitives/src/index.ts) |
| `@moonweaveai/cantilune-client-ui-slots` | — | [`packages/client/ui-slots/src/index.ts`](../packages/client/ui-slots/src/index.ts) |
| `@moonweaveai/cantilune-client-web` | — | [`packages/client/web/src/index.ts`](../packages/client/web/src/index.ts) |
| `@moonweaveai/cantilune-cmdline` | — | [`packages/boot/cmdline/src/index.ts`](../packages/boot/cmdline/src/index.ts) |
| `@moonweaveai/cantilune-cua` | — | [`packages/experimental/cua/src/index.ts`](../packages/experimental/cua/src/index.ts) |
| `@moonweaveai/cantilune-deque` | — | [`packages/util/deque/src/index.ts`](../packages/util/deque/src/index.ts) |
| `@moonweaveai/cantilune-experimental-agent-team-profile` | — | [`packages/experimental/agent-team-profile/src/index.ts`](../packages/experimental/agent-team-profile/src/index.ts) |
| `@moonweaveai/cantilune-experimental-autonomy` | — | [`packages/experimental/autonomy/src/index.ts`](../packages/experimental/autonomy/src/index.ts) |
| `@moonweaveai/cantilune-experimental-badge-skill-bundle` | — | [`packages/experimental/badge-skill-bundle/src/index.ts`](../packages/experimental/badge-skill-bundle/src/index.ts) |
| `@moonweaveai/cantilune-experimental-browser-use-runtime` | — | [`packages/experimental/browser-use-runtime/src/index.ts`](../packages/experimental/browser-use-runtime/src/index.ts) |
| `@moonweaveai/cantilune-experimental-cot-translation-bundle` | — | [`packages/experimental/cot-translation-bundle/src/index.ts`](../packages/experimental/cot-translation-bundle/src/index.ts) |
| `@moonweaveai/cantilune-experimental-inspector-profile` | — | [`packages/experimental/inspector-profile/src/index.ts`](../packages/experimental/inspector-profile/src/index.ts) |
| `@moonweaveai/cantilune-experimental-media-cloud` | — | [`packages/experimental/media-cloud/src/index.ts`](../packages/experimental/media-cloud/src/index.ts) |
| `@moonweaveai/cantilune-experimental-memory` | — | [`packages/experimental/memory/src/index.ts`](../packages/experimental/memory/src/index.ts) |
| `@moonweaveai/cantilune-experimental-messages-profile` | — | [`packages/experimental/messages-profile/src/index.ts`](../packages/experimental/messages-profile/src/index.ts) |
| `@moonweaveai/cantilune-experimental-org-profile` | — | [`packages/experimental/org-profile/src/index.ts`](../packages/experimental/org-profile/src/index.ts) |
| `@moonweaveai/cantilune-experimental-org-system-profile` | — | [`packages/experimental/org-system-profile/src/index.ts`](../packages/experimental/org-system-profile/src/index.ts) |
| `@moonweaveai/cantilune-experimental-plugin-market-bundle` | — | [`packages/experimental/plugin-market-bundle/src/index.ts`](../packages/experimental/plugin-market-bundle/src/index.ts) |
| `@moonweaveai/cantilune-experimental-ralph-bundle` | — | [`packages/experimental/ralph-bundle/src/index.ts`](../packages/experimental/ralph-bundle/src/index.ts) |
| `@moonweaveai/cantilune-experimental-session-search` | — | [`packages/experimental/session-search/src/index.ts`](../packages/experimental/session-search/src/index.ts) |
| `@moonweaveai/cantilune-experimental-session-titles-bundle` | — | [`packages/experimental/session-titles-bundle/src/index.ts`](../packages/experimental/session-titles-bundle/src/index.ts) |
| `@moonweaveai/cantilune-experimental-terminal-bundle` | — | [`packages/experimental/terminal-bundle/src/index.ts`](../packages/experimental/terminal-bundle/src/index.ts) |
| `@moonweaveai/cantilune-experimental-voice-input-bundle` | — | [`packages/experimental/voice-input-bundle/src/index.ts`](../packages/experimental/voice-input-bundle/src/index.ts) |
| `@moonweaveai/cantilune-experimental-watchdog-profile` | — | [`packages/experimental/watchdog-profile/src/index.ts`](../packages/experimental/watchdog-profile/src/index.ts) |
| `@moonweaveai/cantilune-experimental-webworker-packer` | — | [`packages/experimental/webworker-packer/src/index.ts`](../packages/experimental/webworker-packer/src/index.ts) |
| `@moonweaveai/cantilune-experimental-webworker-runtime` | — | [`packages/experimental/webworker-runtime/src/index.ts`](../packages/experimental/webworker-runtime/src/index.ts) |
| `@moonweaveai/cantilune-home-paths` | — | [`packages/util/home-paths/src/index.ts`](../packages/util/home-paths/src/index.ts) |
| `@moonweaveai/cantilune-hook-protocol` | — | [`packages/experimental/hook-protocol/src/index.ts`](../packages/experimental/hook-protocol/src/index.ts) |
| `@moonweaveai/cantilune-http-proxy` | — | [`packages/util/http-proxy/src/index.ts`](../packages/util/http-proxy/src/index.ts) |
| `@moonweaveai/cantilune-launch-environment` | — | [`packages/util/launch-environment/src/index.ts`](../packages/util/launch-environment/src/index.ts) |
| `@moonweaveai/cantilune-lazy-require` | — | [`packages/util/lazy-require/src/index.ts`](../packages/util/lazy-require/src/index.ts) |
| `@moonweaveai/cantilune-llm-cantilune` | — | [`packages/llm/llm-cantilune/src/index.ts`](../packages/llm/llm-cantilune/src/index.ts) |
| `@moonweaveai/cantilune-llm-mock-server` | — | [`packages/test-support/llm-mock-server/src/index.ts`](../packages/test-support/llm-mock-server/src/index.ts) |
| `@moonweaveai/cantilune-loader-smoke` | — | [`packages/test-support/loader-smoke/src/index.ts`](../packages/test-support/loader-smoke/src/index.ts) |
| `@moonweaveai/cantilune-native-command` | — | [`packages/util/native-command/src/index.ts`](../packages/util/native-command/src/index.ts) |
| `@moonweaveai/cantilune-output-retention` | — | [`packages/util/output-retention/src/index.ts`](../packages/util/output-retention/src/index.ts) |
| `@moonweaveai/cantilune-package-manifest` | — | [`packages/util/package-manifest/src/index.ts`](../packages/util/package-manifest/src/index.ts) |
| `@moonweaveai/cantilune-plugin-market-index` | — | [`packages/util/plugin-market-index/src/index.ts`](../packages/util/plugin-market-index/src/index.ts) |
| `@moonweaveai/cantilune-remote-mock` | — | [`packages/test-support/remote-mock/src/index.ts`](../packages/test-support/remote-mock/src/index.ts) |
| `@moonweaveai/cantilune-sandbox-windows-acl` | — | [`packages/sandbox/sandbox-windows-acl/src/index.ts`](../packages/sandbox/sandbox-windows-acl/src/index.ts) |
| `@moonweaveai/cantilune-scope` | — | [`packages/core/scope/src/index.ts`](../packages/core/scope/src/index.ts) |
| `@moonweaveai/cantilune-sdk-client` | — | [`packages/sdk/client/src/index.ts`](../packages/sdk/client/src/index.ts) |
| `@moonweaveai/cantilune-sdk-minimal` | — | [`packages/bundle/sdk-minimal/src/index.ts`](../packages/bundle/sdk-minimal/src/index.ts) |
| `@moonweaveai/cantilune-sdk-protocol` | — | [`packages/sdk/protocol/src/index.ts`](../packages/sdk/protocol/src/index.ts) |
| `@moonweaveai/cantilune-session-format` | — | [`packages/session/session-format/src/index.ts`](../packages/session/session-format/src/index.ts) |
| `@moonweaveai/cantilune-session-format-catalog` | — | [`packages/session/session-format-catalog/src/index.ts`](../packages/session/session-format-catalog/src/index.ts) |
| `@moonweaveai/cantilune-session-format-v0-to-v1` | — | [`packages/session/session-format-v0-to-v1/src/index.ts`](../packages/session/session-format-v0-to-v1/src/index.ts) |
| `@moonweaveai/cantilune-session-format-v1-to-v2` | — | [`packages/session/session-format-v1-to-v2/src/index.ts`](../packages/session/session-format-v1-to-v2/src/index.ts) |
| `@moonweaveai/cantilune-session-format-v2-to-v3` | — | [`packages/session/session-format-v2-to-v3/src/index.ts`](../packages/session/session-format-v2-to-v3/src/index.ts) |
| `@moonweaveai/cantilune-session-format-v3-to-v4` | — | [`packages/session/session-format-v3-to-v4/src/index.ts`](../packages/session/session-format-v3-to-v4/src/index.ts) |
| `@moonweaveai/cantilune-session-snapshot` | — | [`packages/test-support/session-snapshot/src/index.ts`](../packages/test-support/session-snapshot/src/index.ts) |
| `@moonweaveai/cantilune-session-telemetry` | — | [`packages/session/session-telemetry/src/index.ts`](../packages/session/session-telemetry/src/index.ts) |
| `@moonweaveai/cantilune-session-title-llm` | — | [`packages/session/session-title-llm/src/index.ts`](../packages/session/session-title-llm/src/index.ts) |
| `@moonweaveai/cantilune-ssh-helper-runtime` | — | [`packages/ssh/ssh-helper-runtime/src/index.ts`](../packages/ssh/ssh-helper-runtime/src/index.ts) |
| `@moonweaveai/cantilune-timeout` | — | [`packages/util/timeout/src/index.ts`](../packages/util/timeout/src/index.ts) |
| `@moonweaveai/cantilune-typert-generator` | — | [`packages/typert/generator/src/index.ts`](../packages/typert/generator/src/index.ts) |
| `@moonweaveai/cantilune-typert-protocol` | — | [`packages/typert/protocol/src/index.ts`](../packages/typert/protocol/src/index.ts) |
| `@moonweaveai/cantilune-typert-registry` | — | [`packages/typert/registry/src/index.ts`](../packages/typert/registry/src/index.ts) |
| `@moonweaveai/cantilune-util-code-language` | — | [`packages/util/code-language/src/index.ts`](../packages/util/code-language/src/index.ts) |
| `@moonweaveai/cantilune-util-crypto` | — | [`packages/util/crypto/src/index.ts`](../packages/util/crypto/src/index.ts) |
| `@moonweaveai/cantilune-util-time` | — | [`packages/util/time/src/index.ts`](../packages/util/time/src/index.ts) |
| `@moonweaveai/cantilune-util-values` | — | [`packages/util/values/src/index.ts`](../packages/util/values/src/index.ts) |
| `@moonweaveai/cantilune-util-workspace-path` | — | [`packages/util/workspace-path/src/index.ts`](../packages/util/workspace-path/src/index.ts) |
| `@moonweaveai/cantilune-win32-process` | — | [`packages/subprocess/win32-process/src/index.ts`](../packages/subprocess/win32-process/src/index.ts) |
<!-- END GENERATED config-catalog:library -->
