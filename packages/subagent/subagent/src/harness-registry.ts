/**
 * Canonical multi-harness registry and live discovery engine (`ctx.harnessRegistry`).
 * Auto-discovers Orsus Native, Claude Code, Codex CLI, OpenCode, Antigravity,
 * Gemini CLI, and user-registered generic ACP/CLI harnesses with cross-platform
 * binary resolution, version parsing, redacted auth probing, capability matrices,
 * and persistent custom harness storage.
 *
 * @module @moonweaveai/orsus-subagent/harness-registry
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { renameSyncWithRetry } from '@moonweaveai/orsus-atomic-write'
import { Context, Service } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import z from '@moonweaveai/schemastery'
import { collectExternalCliEnv, SENSITIVE_ENV_PATTERN } from '@moonweaveai/orsus-subprocess'
import type {
  CustomHarnessSpec,
  HarnessAuthStatus,
  HarnessCapabilities,
  HarnessDescriptor,
  HarnessFamily,
  HarnessHealthState,
  HarnessModelOption,
  HarnessPermissionMode,
  HarnessProtocol,
  HarnessReadinessState,
  HarnessRunEvent,
  HarnessTelemetry,
  HarnessSettings,
} from './harness-types.ts'
import { HARNESS_CATALOG, type HarnessCatalogEntry } from './harness-catalog.ts'
import {
  findAllExecutables,
  findExecutable,
  findWslPrograms,
  launchArgv,
  selectBestBinaryCandidate,
  type HarnessPlatform,
} from './harness-detect.ts'
import { cliFileStamp, CliProbes, codexAppServerArgs, runCliProbe, type CliProbeResult } from './cli-probe.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Canonical multi-harness discovery, probing, and adapter registry. */
    harnessRegistry: HarnessRegistry
  }

  interface Events {
    /**
     * A harness descriptor was added, removed, re-probed, or changed slot occupancy.
     * @param descriptors - Current snapshot of all registered harnesses.
     * @mode emit
     */
    'harness/changed'(descriptors: readonly HarnessDescriptor[]): void
  }
}

/** Command execution result returned by {@link HarnessProbeDeps.execCommand}. */
export type HarnessProbeCommandResult = CliProbeResult

/** Injectable platform dependencies for deterministic cross-platform probing. */
export interface HarnessProbeDeps {
  /** Resolve an executable name or path on `PATH` (cross-platform macOS/Linux/Windows). */
  readonly resolveBinary?: ((command: string, signal?: AbortSignal) => Promise<string | undefined>) | undefined
  /** Run a short non-interactive probe command (e.g. `--version`, `auth status`). */
  readonly execCommand?: ((
    command: string,
    args: readonly string[],
    options: { readonly timeoutMs: number; readonly signal?: AbortSignal | undefined },
  ) => Promise<HarnessProbeCommandResult>) | undefined
  /** Environment snapshot inspected ONLY for variable presence, never exposed. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** Check whether a well-known CLI session file exists without reading secret contents. */
  readonly fileExists?: ((path: string) => boolean) | undefined
  /** Read a small shim/config file in tests without touching the host filesystem. */
  readonly readText?: ((path: string) => string | undefined) | undefined
  /** List a directory in tests without touching the host filesystem. */
  readonly listDir?: ((path: string) => readonly string[]) | undefined
  /** Read `(mtimeMs, size)` of a resolved binary for deterministic cache-invalidation tests. */
  readonly statFile?: ((path: string) => { readonly mtimeMs: number; readonly size: number } | undefined) | undefined
  /** Override target OS platform (`win32`, `darwin`, `linux`) for cross-platform matrix tests. */
  readonly platform?: NodeJS.Platform | undefined
  /** Clock function returning epoch milliseconds. */
  readonly now?: (() => number) | undefined
  /** Override user home directory used for CLI session path hints and default persistence. */
  readonly homeDir?: string | undefined
}

/** Persistence backend for user-registered custom ACP/CLI harnesses. */
export interface HarnessCustomStore {
  /** Load persisted custom harness definitions. */
  load(): Promise<readonly CustomHarnessSpec[]> | readonly CustomHarnessSpec[]
  /** Atomically save custom harness definitions. */
  save(specs: readonly CustomHarnessSpec[]): Promise<void> | void
}

/** Terminal result returned by a {@link HarnessExecutionHandle}. */
export interface HarnessAdapterRunResult {
  /** Final accumulated assistant output text. */
  readonly output: string
  /** Terminal outcome classification. */
  readonly stopReason: 'completed' | 'aborted' | 'error' | 'max-tokens' | 'refusal'
  /** Optional safe diagnostic message. */
  readonly diagnostic?: string | undefined
  /** Optional token and cost telemetry reported by the adapter. */
  readonly telemetry?: HarnessTelemetry | undefined
  /** Whether the failure looks like a startup or quota error eligible for failover. */
  readonly failoverEligible?: boolean | undefined
}

/** Live controllable run handle returned by a {@link HarnessExecutionAdapter}. */
export interface HarnessExecutionHandle {
  /** Durable Orsus Session identifier backing this run, when available. */
  readonly sessionId?: string | undefined
  /** Resolves when the underlying harness run settles (never rejects on ordinary run failures). */
  readonly result: Promise<HarnessAdapterRunResult>
  /** Optional mid-run steering hook. */
  steer?(message: string): Promise<boolean>
  /** Optional mid-run pause hook. */
  pause?(): Promise<boolean>
  /** Optional mid-run resume hook. */
  resume?(): Promise<boolean>
  /** Best-effort cancellation hook. */
  interrupt(): void
  /** Idempotent resource teardown hook. */
  dispose(): Promise<void>
}

/**
 * Join the text blocks of a run's output.
 * @param output - content blocks of the settled run.
 * @returns the concatenated text.
 */
export function harnessOutputText(output: readonly { readonly type: string; readonly text?: string }[]): string {
  return output
    .filter((block): block is { readonly type: 'text'; readonly text: string } => block.type === 'text')
    .map(block => block.text)
    .join('')
}

/**
 * Expose a protocol engine's run as a harness execution handle.
 * @param handle - live run of an ACP or Codex engine.
 * @param options - `steerable: false` for a protocol that takes no message while a turn runs.
 * @returns a handle whose result carries the joined output text and the run telemetry.
 */
export function harnessHandleOf(handle: {
  readonly result: Promise<{
    readonly output: readonly { readonly type: string; readonly text?: string }[]
    readonly stopReason: HarnessAdapterRunResult['stopReason']
    readonly diagnostic?: string | undefined
  }>
  steer(message: string): Promise<boolean>
  pause(): Promise<boolean>
  resume(): Promise<boolean>
  interrupt(): void
  dispose(): Promise<void>
  telemetry(): HarnessTelemetry | undefined
}, options: { readonly steerable?: boolean } = {}): HarnessExecutionHandle {
  return {
    result: handle.result.then(res => ({
      output: harnessOutputText(res.output),
      stopReason: res.stopReason,
      ...res.diagnostic === undefined ? {} : { diagnostic: res.diagnostic },
      telemetry: handle.telemetry(),
    })),
    // Without `steer` the scheduler keeps a message for the worker's next turn.
    ...options.steerable === false ? {} : { steer: (message: string) => handle.steer(message) },
    pause: () => handle.pause(),
    resume: () => handle.resume(),
    interrupt: () => { handle.interrupt() },
    dispose: () => handle.dispose(),
  }
}

/** Invocation context passed to a {@link HarnessExecutionAdapter}. */
export interface HarnessExecutionRequest {
  /** Scheduler-minted run identifier. */
  readonly runId: string
  /** Target harness descriptor. */
  readonly descriptor: HarnessDescriptor
  /** Task prompt text. */
  readonly prompt: string
  /** Short task label. */
  readonly label: string
  /** Effective working directory (isolated worktree path when isolated). */
  readonly cwd: string
  /** Cancellation signal tied to run lifecycle. */
  readonly signal: AbortSignal
  /** Optional live parent Agent when invoked inside a session turn. */
  readonly parent?: Agent | undefined
  /** Permission mode governing tool approvals for this execution (`ask`, `auto`, `full`). */
  readonly permissionMode?: HarnessPermissionMode | undefined
  /** Explicit environment overrides configured on custom harnesses. */
  readonly env?: Readonly<Record<string, string>> | undefined
  /** Prior CLI session or thread identifier for multi-turn continuation, when available. */
  readonly cliSessionId?: string | undefined
  /** Latest follow-up user message when continuing an existing CLI thread without replaying history. */
  readonly followUpPrompt?: string | undefined
  /** Normalized event sink forwarding live chunks, tool calls, approvals, telemetry, and diffs. */
  readonly onEvent: (event: HarnessRunEvent) => void
}

/** Live execution adapter mounted by Orsus, Claude Code, Codex, or ACP packages. */
export interface HarnessExecutionAdapter {
  /** Target harness id (e.g. `claude-code`, `codex`, `opencode`, `antigravity`, `gemini-cli`, or custom). */
  readonly harnessId: string
  /** Optional family classification when updating a built-in entry. */
  readonly family?: HarnessFamily | undefined
  /** Optional capability refinements advertised while this adapter is mounted. */
  readonly capabilities?: Partial<HarnessCapabilities> | undefined
  /** Optional matching `ctx.subagents` provider name. */
  readonly providerName?: string | undefined
  /** Start one live execution on this harness. */
  start(request: HarnessExecutionRequest): Promise<HarnessExecutionHandle>
}

/** Dynamic launcher registered by `subagent-acp` for any ACP-protocol harness descriptor. */
export type DynamicAcpLauncher = (request: HarnessExecutionRequest) => Promise<HarnessExecutionHandle>

/** Configuration for {@link HarnessRegistry}. */
export interface HarnessRegistryConfig {
  /** Timeout in milliseconds for individual version/auth probe subprocesses (default `4000`). */
  readonly probeTimeoutMs?: number | undefined
  /** Probe cache TTL in milliseconds for binary/version/auth discovery (default `600000`). */
  readonly probeCacheTtlMs?: number | undefined
  /** Default maximum concurrent slots advertised per harness before scheduler overrides (default `2`). */
  readonly defaultMaxSlots?: number | undefined
  /** Optional injectable probe dependencies for deterministic tests. */
  readonly probeDeps?: HarnessProbeDeps | undefined
  /** Optional injectable custom harness store (overrides `storageDomain` and `$ORSUS_HOME`). */
  readonly customStore?: HarnessCustomStore | undefined
  /** Optional explicit persistence file path when `customStore` and `storageDomain` are absent. */
  readonly persistencePath?: string | undefined
}

/** Optional controls for {@link HarnessRegistry.probeAll} and {@link HarnessRegistry.probeHarness}. */
export interface HarnessProbeOptions {
  /**
   * For {@link HarnessRegistry.probeAll}: answer at once from the kept results once every harness has one, and check
   * the outdated ones afterwards; `harness/changed` carries the new results.
   */
  readonly acceptKept?: boolean | undefined
  /** Bypass the TTL cache and run fresh discovery probes. */
  readonly force?: boolean | undefined
}

interface BuiltinHarnessDefinition extends Omit<HarnessCatalogEntry, 'docsUrl' | 'signInCommand'> {
  readonly signInCommand?: string | undefined
  readonly docsUrl?: string | undefined
}

const NATIVE_HARNESS: BuiltinHarnessDefinition = {
  id: 'orsus', family: 'orsus', displayName: 'Orsus Native', protocol: 'native', binaries: ['orsus'], args: [],
}

const BUILTIN_HARNESSES: readonly BuiltinHarnessDefinition[] = [NATIVE_HARNESS, ...HARNESS_CATALOG]

function capabilitiesOf(protocol: HarnessProtocol): HarnessCapabilities {
  const conversational = protocol !== 'cli' && protocol !== 'stream-json'
  return {
    streaming: true,
    worktree: true,
    steer: conversational,
    approvalForwarding: conversational,
    mcp: conversational,
    structuredDiff: true,
  }
}

const BUILTIN_IDS: ReadonlySet<string> = new Set(BUILTIN_HARNESSES.map(entry => entry.id))
const CUSTOM_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/u
const VERSION_PATTERN = /\b\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?\b/u
const UNAUTH_PATTERN = new RegExp([
  '\\b(not (?:logged|signed) in|unauthenticated|login required|please (?:log|sign) ?in|missing api key|unauthorized|no credentials)\\b',
  '"loggedIn"\\s*:\\s*false',
  '尚未登录|未登录|请先登录',
].join('|'), 'iu')

/** Start arguments that the CLI's own `--help` selects over the catalogued ones. */
function adaptCatalogArgs(id: string, defaultArgs: readonly string[], help: CliProbeResult): readonly string[] {
  const words = `${help.stdout}\n${help.stderr}`
  if (id === 'copilot' && /--stdio\b/u.test(words)) return ['--acp', '--stdio']
  if ((id === 'gemini-cli' || id === 'qwen') && !/--acp\b/u.test(words) && /--experimental-acp\b/u.test(words)) {
    return ['--experimental-acp']
  }
  if (id === 'aider' && !/--yes-always\b/u.test(words) && /--yes\b/u.test(words)) {
    return defaultArgs.map(arg => arg === '--yes-always' ? '--yes' : arg)
  }
  return [...defaultArgs]
}

/** The variable that signs the CLI in: explicit entry env, allowlisted external CLI env, or non-sensitive ambient env. */
function findConfiguredAuthEnv(
  names: readonly string[] | undefined,
  ambientEnv: Readonly<Record<string, string | undefined>>,
  entryEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
): string | undefined {
  const same = (left: string, right: string): boolean =>
    platform === 'win32' ? left.toUpperCase() === right.toUpperCase() : left === right
  const reaching = [
    ...Object.entries(entryEnv),
    ...Object.entries(collectExternalCliEnv(ambientEnv)),
    ...Object.entries(ambientEnv).filter(([key]) => !SENSITIVE_ENV_PATTERN.test(key)),
  ]
  return names?.find(name => reaching.some(([key, value]) => same(key, name) && (value?.trim().length ?? 0) > 0))
}

interface DuckStorageDomain {
  get?<T>(domain: string, key: string): Promise<T | undefined> | T | undefined
  set?(domain: string, key: string, value: unknown): Promise<void> | void
}

interface StoredSettings {
  enabled?: boolean
  model?: string
  permissionMode?: HarnessPermissionMode
  readConversation?: boolean
  /** Models the CLI offered in its last session. */
  models?: readonly HarnessModelOption[]
}

function isModelOption(value: unknown): value is HarnessModelOption {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Readonly<Record<string, unknown>>
  return typeof record['id'] === 'string' && typeof record['name'] === 'string'
}

interface InternalHarnessEntry {
  readonly id: string
  readonly family: HarnessFamily
  readonly displayName: string
  readonly description: string
  readonly protocol: HarnessProtocol
  readonly command: string
  readonly binaries: readonly string[]
  readonly homeDirs?: readonly string[] | undefined
  readonly defaultArgs: readonly string[]
  args: readonly string[]
  readonly helpProbeArgs?: readonly string[] | undefined
  readonly promptArgs?: readonly string[] | undefined
  readonly modelFlag?: string | undefined
  readonly readOnlyArgs?: readonly string[] | undefined
  readonly noRepositoryArgs?: readonly string[] | undefined
  readonly signInCommand?: string | undefined
  readonly updateCommand?: string | undefined
  readonly docsUrl?: string | undefined
  readonly env: Readonly<Record<string, string>>
  readonly providerName: string
  readonly custom: boolean
  readonly versionArgs: readonly string[]
  readonly authCheckArgs?: readonly string[] | undefined
  readonly authEnvVars?: readonly string[] | undefined
  readonly baseCapabilities: HarnessCapabilities
  readonly maxConcurrentOverride?: number | undefined
  installed: boolean
  needsUpdate: boolean
  /** Not installed here, but a running WSL distribution has it. */
  wslOnly?: boolean | undefined
  resolvedBinary?: string | undefined
  version?: string | undefined
  auth: HarnessAuthStatus
  health: HarnessHealthState
  latencyMs?: number | undefined
  diagnostic?: string | undefined
  lastProbedAt?: number | undefined
  activeSlots: number
  maxSlots: number
}

function defaultCapabilitiesForCustom(
  protocol: 'acp' | 'cli',
  overrides: Partial<HarnessCapabilities> | undefined,
): HarnessCapabilities {
  return {
    streaming: overrides?.streaming ?? true,
    worktree: overrides?.worktree ?? true,
    steer: overrides?.steer ?? (protocol === 'acp'),
    approvalForwarding: overrides?.approvalForwarding ?? (protocol === 'acp'),
    mcp: overrides?.mcp ?? (protocol === 'acp'),
    structuredDiff: overrides?.structuredDiff ?? true,
  }
}

/**
 * Parse a semantic version token from CLI `--version` output.
 * @param output - Raw stdout/stderr emitted by a version command.
 * @returns Clean version string, or `undefined` when unparseable.
 */
export function parseCliVersion(output: string): string | undefined {
  const trimmed = output.trim()
  if (trimmed.length === 0) return undefined
  const firstLine = trimmed.split(/\r?\n/u)[0]?.trim() ?? ''
  const matched = VERSION_PATTERN.exec(firstLine) ?? VERSION_PATTERN.exec(trimmed)
  if (matched !== null) return matched[0]
  return firstLine.length > 0 && firstLine.length <= 48 ? firstLine : undefined
}

/**
 * Resolve an executable name on `PATH` and the usual install folders across macOS, Linux, and Windows.
 * @param command - Executable name or explicit filesystem path.
 * @param env - Environment map supplying `PATH` and Windows `PATHEXT`.
 * @returns Resolved executable path, or `undefined` when missing.
 */
export function resolveExecutableOnPath(
  command: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  return findExecutable([command], { platform: process.platform, env, home: homedir() })
}

function resolveDefaultPersistencePath(
  env: Readonly<Record<string, string | undefined>>,
  homeDirectory: string,
): string {
  const customHome = env['ORSUS_HOME']?.trim()
  const baseDir = customHome !== undefined && customHome.length > 0
    ? customHome
    : join(homeDirectory, '.orsus')
  return join(baseDir, 'harnesses.json')
}

function normalizeCustomSpec(spec: CustomHarnessSpec): CustomHarnessSpec {
  const id = spec.id.trim().toLowerCase()
  if (!CUSTOM_ID_PATTERN.test(id)) {
    throw new Error(
      `harness-registry: custom harness id "${spec.id}" must match /^[a-z0-9][a-z0-9_-]{0,47}$/`,
    )
  }
  if (BUILTIN_IDS.has(id)) {
    throw new Error(`harness-registry: cannot register custom harness with built-in id "${id}"`)
  }
  const displayName = spec.displayName.trim()
  if (displayName.length === 0) {
    throw new Error('harness-registry: custom harness displayName must not be empty')
  }
  const command = spec.command.trim()
  if (command.length === 0) {
    throw new Error('harness-registry: custom harness command must not be empty')
  }
  const rawProtocol: string = spec.protocol ?? 'acp'
  if (rawProtocol !== 'acp' && rawProtocol !== 'cli') {
    throw new Error(`harness-registry: unsupported custom harness protocol "${rawProtocol}"`)
  }
  const protocol: 'acp' | 'cli' = rawProtocol
  if (spec.maxConcurrent !== undefined && (!Number.isSafeInteger(spec.maxConcurrent) || spec.maxConcurrent < 1)) {
    throw new Error('harness-registry: custom harness maxConcurrent must be a positive integer')
  }
  return {
    id,
    displayName,
    ...spec.description === undefined ? {} : { description: spec.description.trim() },
    protocol,
    command,
    args: spec.args === undefined ? (protocol === 'acp' ? ['acp'] : []) : [...spec.args],
    ...spec.env === undefined ? {} : { env: { ...spec.env } },
    versionArgs: spec.versionArgs === undefined ? ['--version'] : [...spec.versionArgs],
    authEnvVars: spec.authEnvVars === undefined ? [] : [...spec.authEnvVars],
    ...spec.capabilities === undefined ? {} : { capabilities: { ...spec.capabilities } },
    providerName: spec.providerName?.trim() || id,
    ...spec.maxConcurrent === undefined ? {} : { maxConcurrent: spec.maxConcurrent },
  }
}

function parsePersistedCustomSpecs(raw: unknown): CustomHarnessSpec[] {
  if (!Array.isArray(raw)) return []
  const result: CustomHarnessSpec[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Readonly<Record<string, unknown>>
    if (typeof rec['id'] !== 'string' || typeof rec['displayName'] !== 'string' || typeof rec['command'] !== 'string') {
      continue
    }
    try {
      result.push(normalizeCustomSpec(item as CustomHarnessSpec))
    } catch {
      // Ignore malformed persisted entries rather than breaking startup.
    }
  }
  return result
}

/**
 * Central multi-harness registry and live discovery engine.
 * Tracks all 7 canonical harness families, live version/auth/health probes,
 * mounted execution adapters, slot utilization, and persistent custom ACP/CLI harnesses.
 */
export class HarnessRegistry extends Service {
  static Config = z.object({
    probeTimeoutMs: z.number().default(4_000),
    probeCacheTtlMs: z.number().default(600_000),
    defaultMaxSlots: z.number().default(2),
  })

  private readonly probeTimeoutMs: number
  private readonly probeCacheTtlMs: number
  private readonly defaultMaxSlots: number
  private readonly probeDeps: HarnessProbeDeps
  private readonly customStore: HarnessCustomStore
  private readonly entries = new Map<string, InternalHarnessEntry>()
  private readonly customSpecs = new Map<string, CustomHarnessSpec>()
  private readonly adapters = new Map<string, HarnessExecutionAdapter>()
  private readonly inflightProbes = new Map<string, Promise<HarnessDescriptor>>()
  private inflightProbeAll: Promise<readonly HarnessDescriptor[]> | undefined
  /** Launchers of the mounted ACP plugins, oldest first. */
  private readonly dynamicAcpLaunchers: { readonly launch: DynamicAcpLauncher }[] = []
  private customLoaded = false
  private readonly settings = new Map<string, StoredSettings>()
  private readonly settingsPath: string | undefined
  /** Version and help probes, shared with the plugins that start these programs. */
  readonly cliProbes: CliProbes = new CliProbes(file => this.fileStamp(file))
  /** Names asked of WSL by the checks of one turn, answered by one command. */
  private wslAsk:
    | { readonly binaries: Set<string>; readonly homeDirs: Set<string>; readonly found: Promise<ReadonlySet<string>> }
    | undefined

  /**
   * Construct and register `ctx.harnessRegistry` with all built-in harness definitions.
   * @param ctx - Owning Cordis context.
   * @param config - Probe timeout, cache TTL, default concurrency slots, and optional test/storage overrides.
   */
  constructor(ctx: Context, config: HarnessRegistryConfig = {}) {
    super(ctx, 'harnessRegistry')
    this.probeTimeoutMs = config.probeTimeoutMs ?? 4_000
    this.probeCacheTtlMs = Math.max(0, config.probeCacheTtlMs ?? 600_000)
    this.defaultMaxSlots = config.defaultMaxSlots ?? 2
    this.probeDeps = config.probeDeps ?? {}
    this.customStore = config.customStore ?? this.createDefaultCustomStore(config.persistencePath)

    for (const def of BUILTIN_HARNESSES) {
      const isNative = def.id === 'orsus'
      this.entries.set(def.id, {
        id: def.id,
        family: def.family,
        displayName: def.displayName,
        description: def.displayName,
        protocol: def.protocol,
        command: def.binaries[0] as string,
        binaries: def.binaries,
        homeDirs: def.homeDirs,
        defaultArgs: [...def.args],
        args: [...def.args],
        helpProbeArgs: def.helpProbeArgs,
        promptArgs: def.promptArgs,
        modelFlag: def.modelFlag,
        readOnlyArgs: def.readOnlyArgs,
        noRepositoryArgs: def.noRepositoryArgs,
        signInCommand: def.signInCommand,
        updateCommand: def.updateCommand,
        docsUrl: def.docsUrl,
        env: {},
        providerName: isNative ? 'spawn' : def.id,
        custom: false,
        versionArgs: isNative ? [] : ['--version'],
        authCheckArgs: def.authCheckArgs,
        authEnvVars: def.authEnvVars,
        baseCapabilities: capabilitiesOf(def.protocol),
        installed: isNative,
        needsUpdate: false,
        auth: isNative ? { ready: true, method: 'native' } : { ready: false, method: 'none' },
        health: isNative ? 'ready' : 'missing',
        activeSlots: 0,
        maxSlots: this.defaultMaxSlots,
      })
    }

    this.loadPersistedSyncIfAvailable()
    this.settingsPath = config.customStore !== undefined ? undefined
      : join(dirname(config.persistencePath ?? resolveDefaultPersistencePath(config.probeDeps?.env ?? process.env, config.probeDeps?.homeDir ?? homedir())), 'cli-agents.json')
    this.loadSettings()
  }

  private createDefaultCustomStore(explicitPath: string | undefined): HarnessCustomStore {
    const env = this.probeDeps.env ?? process.env
    const home = this.probeDeps.homeDir ?? homedir()
    const filePath = explicitPath ?? resolveDefaultPersistencePath(env, home)
    return {
      load: async () => {
        const storageDomain = this.ctx.get('storageDomain' as string) as DuckStorageDomain | undefined
        if (typeof storageDomain?.get === 'function') {
          try {
            const loaded = await storageDomain.get<unknown>('harness-registry', 'custom-harnesses')
            if (loaded !== undefined) return parsePersistedCustomSpecs(loaded)
          } catch {
            // Fall through to filesystem fallback when storageDomain is unavailable.
          }
        }
        try {
          if (!existsSync(filePath)) return []
          return parsePersistedCustomSpecs(JSON.parse(readFileSync(filePath, 'utf8')))
        } catch {
          return []
        }
      },
      save: async (specs) => {
        const storageDomain = this.ctx.get('storageDomain' as string) as DuckStorageDomain | undefined
        if (typeof storageDomain?.set === 'function') {
          try {
            await storageDomain.set('harness-registry', 'custom-harnesses', specs)
            return
          } catch {
            // Fall through to filesystem persistence.
          }
        }
        mkdirSync(dirname(filePath), { recursive: true })
        const tmpPath = `${filePath}.${String(process.pid)}.${randomUUID().slice(0, 8)}.tmp`
        try {
          writeFileSync(tmpPath, `${JSON.stringify(specs, null, 2)}\n`, 'utf8')
          renameSyncWithRetry(tmpPath, filePath)
        } catch (error: unknown) {
          rmSync(tmpPath, { force: true })
          throw error
        }
      },
    }
  }

  private loadPersistedSyncIfAvailable(): void {
    try {
      const maybe = this.customStore.load()
      if (Array.isArray(maybe)) {
        this.applyLoadedCustomSpecs(maybe)
        this.customLoaded = true
      } else {
        void Promise.resolve(maybe).then((loaded) => {
          if (!this.customLoaded) {
            this.applyLoadedCustomSpecs(loaded)
            this.customLoaded = true
          }
        }).catch(() => {
          this.customLoaded = true
        })
      }
    } catch {
      this.customLoaded = true
    }
  }

  private async ensureCustomLoaded(): Promise<void> {
    if (this.customLoaded) return
    this.customLoaded = true
    try {
      const loaded = await this.customStore.load()
      this.applyLoadedCustomSpecs(loaded)
    } catch {
      // Keep built-in harnesses functional if custom persistence is unreadable.
    }
  }

  private applyLoadedCustomSpecs(specs: readonly CustomHarnessSpec[]): void {
    for (const raw of specs) {
      try {
        const spec = normalizeCustomSpec(raw)
        if (!this.entries.has(spec.id)) {
          this.customSpecs.set(spec.id, spec)
          this.entries.set(spec.id, this.entryFromCustomSpec(spec))
        }
      } catch {
        // Skip invalid persisted entries.
      }
    }
  }

  private entryFromCustomSpec(spec: CustomHarnessSpec): InternalHarnessEntry {
    const protocol = spec.protocol ?? 'acp'
    return {
      id: spec.id,
      family: 'acp-custom',
      displayName: spec.displayName,
      description: spec.description ?? `Custom ${protocol.toUpperCase()} harness (${spec.command})`,
      protocol,
      command: spec.command,
      binaries: [spec.command],
      defaultArgs: [...(spec.args ?? [])],
      args: [...(spec.args ?? [])],
      promptArgs: undefined,
      env: { ...(spec.env ?? {}) },
      providerName: spec.providerName ?? spec.id,
      custom: true,
      versionArgs: [...(spec.versionArgs ?? ['--version'])],
      ...spec.authEnvVars === undefined || spec.authEnvVars.length === 0 ? {} : { authEnvVars: [...spec.authEnvVars] },
      baseCapabilities: defaultCapabilitiesForCustom(protocol, spec.capabilities),
      maxConcurrentOverride: spec.maxConcurrent,
      installed: false,
      needsUpdate: false,
      auth: { ready: false, method: 'none' },
      health: 'missing',
      activeSlots: 0,
      maxSlots: spec.maxConcurrent ?? this.defaultMaxSlots,
    }
  }

  /**
   * Snapshot every registered harness (built-in and custom) in stable order.
   * @returns Detached immutable harness descriptors.
   */
  listHarnesses(): readonly HarnessDescriptor[] {
    return [...this.entries.values()].map(entry => this.toDescriptor(entry))
  }

  /**
   * Look up one harness descriptor by id.
   * @param id - Harness identifier.
   * @returns Detached descriptor, or `undefined` when absent.
   */
  getHarness(id: string): HarnessDescriptor | undefined {
    const entry = this.entries.get(id)
    return entry === undefined ? undefined : this.toDescriptor(entry)
  }

  /**
   * Look up explicit environment overrides configured on a custom harness.
   * @param id - Harness identifier.
   * @returns Detached copy of configured environment variables.
   */
  getHarnessEnv(id: string): Readonly<Record<string, string>> {
    const entry = this.entries.get(id)
    return entry === undefined ? {} : { ...entry.env }
  }

  /**
   * Probe all registered harnesses concurrently for binary availability, version,
   * redacted auth readiness, latency, and health state. Uses single-flight deduplication
   * and the TTL cache unless `options.force` is true.
   * @param signal - Optional cancellation signal; it does not cancel a check that runs after a kept answer.
   * @param options - Optional cache flags.
   * @returns Updated descriptors for all harnesses.
   */
  async probeAll(
    signal?: AbortSignal,
    options: HarnessProbeOptions = {},
  ): Promise<readonly HarnessDescriptor[]> {
    const force = options.force === true
    if (!force && options.acceptKept === true) {
      await this.ensureCustomLoaded()
      if ([...this.entries.values()].every(entry => entry.lastProbedAt !== undefined)) {
        const kept = this.listHarnesses()
        void this.probeAll().catch((error: unknown) => { this.ctx.logger.warn(error, 'harness-registry: background check failed') })
        return kept
      }
    }
    if (!force && this.inflightProbeAll !== undefined) {
      return this.inflightProbeAll
    }
    const run = (async (): Promise<readonly HarnessDescriptor[]> => {
      await this.ensureCustomLoaded()
      const ids = [...this.entries.keys()]
      const staleIds = force ? ids : ids.filter(id => !this.isProbeCacheFresh(this.entries.get(id)))
      if (staleIds.length === 0) {
        return this.listHarnesses()
      }
      await Promise.all(staleIds.map(id => this.probeHarnessCached(id, signal, false, force)))
      const snapshot = this.listHarnesses()
      this.emitChanged(snapshot)
      return snapshot
    })()
    if (!force) {
      this.inflightProbeAll = run
      void run.finally(() => {
        if (this.inflightProbeAll === run) {
          this.inflightProbeAll = undefined
        }
      })
    }
    return run
  }

  /**
   * Probe one specific harness by id with single-flight deduplication. A kept answer is used within its TTL only
   * while it says the harness is ready, so an installation or sign-in since then is seen before work is refused.
   * @param id - Harness identifier to probe.
   * @param signal - Optional cancellation signal.
   * @param options - Optional cache bypass flags.
   * @returns Updated descriptor for the probed harness.
   */
  async probeHarness(
    id: string,
    signal?: AbortSignal,
    options: HarnessProbeOptions = {},
  ): Promise<HarnessDescriptor> {
    await this.ensureCustomLoaded()
    return this.probeHarnessCached(id, signal, true, options.force === true, true)
  }

  /**
   * Register and persist a user-configured generic ACP or CLI harness, then probe it.
   * @param spec - Custom harness definition.
   * @param signal - Optional cancellation signal for initial probe.
   * @returns Probed descriptor for the newly registered harness.
   */
  async registerCustomHarness(spec: CustomHarnessSpec, signal?: AbortSignal): Promise<HarnessDescriptor> {
    await this.ensureCustomLoaded()
    const normalized = normalizeCustomSpec(spec)
    this.customSpecs.set(normalized.id, normalized)
    this.entries.set(normalized.id, this.entryFromCustomSpec(normalized))
    await this.customStore.save([...this.customSpecs.values()])
    const probed = await this.probeHarnessCached(normalized.id, signal, false, true)
    this.emitChanged(this.listHarnesses())
    return probed
  }

  /**
   * Remove a previously registered custom harness and update persistence.
   * Built-in harnesses cannot be unregistered.
   * @param id - Custom harness id to remove.
   * @returns `true` if a custom harness was removed, `false` if not found.
   */
  async unregisterCustomHarness(id: string): Promise<boolean> {
    await this.ensureCustomLoaded()
    const normalizedId = id.trim().toLowerCase()
    if (BUILTIN_IDS.has(normalizedId)) {
      throw new Error(`harness-registry: built-in harness "${normalizedId}" cannot be unregistered`)
    }
    const existed = this.customSpecs.delete(normalizedId)
    this.entries.delete(normalizedId)
    this.adapters.delete(normalizedId)
    this.inflightProbes.delete(normalizedId)
    if (!existed) return false
    await this.customStore.save([...this.customSpecs.values()])
    this.emitChanged(this.listHarnesses())
    return true
  }

  /**
   * Register a live execution adapter for a harness (effect-scoped and HMR-safe).
   * @param adapter - Live adapter mounted by Claude Code, Codex, ACP, or native provider.
   * @returns Cordis effect disposer removing the adapter.
   */
  registerAdapter(adapter: HarnessExecutionAdapter): () => Promise<void> {
    return this.ctx.effect(() => {
      this.adapters.set(adapter.harnessId, adapter)
      this.emitChanged(this.listHarnesses())
      return () => {
        if (this.adapters.get(adapter.harnessId) === adapter) {
          this.adapters.delete(adapter.harnessId)
          this.emitChanged(this.listHarnesses())
        }
      }
    }, `harnessRegistry.registerAdapter(${adapter.harnessId})`)
  }

  /**
   * Look up a mounted live execution adapter for a harness id.
   * @param harnessId - Harness identifier.
   * @returns Mounted execution adapter, or `undefined` when absent.
   */
  getAdapter(harnessId: string): HarnessExecutionAdapter | undefined {
    return this.adapters.get(harnessId)
  }

  /**
   * Register the shared ACP dynamic launcher (owned by `subagent-acp`) so any
   * ACP preset or user-registered custom ACP harness executes on one unified protocol engine.
   * The oldest registration serves; the next one takes over when it is disposed.
   * @param launcher - Dynamic ACP execution launcher.
   * @returns Cordis effect disposer.
   */
  registerDynamicAcpLauncher(launcher: DynamicAcpLauncher): () => Promise<void> {
    return this.ctx.effect(() => {
      const registration = { launch: launcher }
      this.dynamicAcpLaunchers.push(registration)
      return () => {
        this.dynamicAcpLaunchers.splice(this.dynamicAcpLaunchers.indexOf(registration), 1)
      }
    }, 'harnessRegistry.registerDynamicAcpLauncher()')
  }

  /**
   * Resolve the shared ACP dynamic launcher when `subagent-acp` is mounted.
   * @returns Mounted dynamic ACP launcher, or `undefined`.
   */
  getDynamicAcpLauncher(): DynamicAcpLauncher | undefined {
    return this.dynamicAcpLaunchers[0]?.launch
  }

  /**
   * Update live concurrency slot counts reported on one harness descriptor.
   * @param harnessId - Target harness identifier.
   * @param activeSlots - Currently running tasks occupying slots on this harness.
   * @param maxSlots - Effective maximum concurrent slots allowed for this harness.
   */
  setSlotUsage(harnessId: string, activeSlots: number, maxSlots: number): void {
    const entry = this.entries.get(harnessId)
    if (entry === undefined) return
    const effectiveMax = entry.maxConcurrentOverride ?? maxSlots
    if (entry.activeSlots === activeSlots && entry.maxSlots === effectiveMax) return
    entry.activeSlots = Math.max(0, activeSlots)
    entry.maxSlots = Math.max(1, effectiveMax)
    this.emitChanged(this.listHarnesses())
  }

  /**
   * Read the per-harness concurrency cap override if configured on a custom harness.
   * @param harnessId - Target harness identifier.
   * @returns Configured slot limit, or `undefined` to inherit the scheduler default.
   */
  getMaxConcurrentOverride(harnessId: string): number | undefined {
    return this.entries.get(harnessId)?.maxConcurrentOverride
  }

  private isProbeCacheFresh(entry: InternalHarnessEntry | undefined): boolean {
    if (entry === undefined || entry.lastProbedAt === undefined || this.probeCacheTtlMs <= 0) {
      return false
    }
    const now = this.probeDeps.now ?? Date.now
    return now() - entry.lastProbedAt < this.probeCacheTtlMs
  }

  private probeHarnessCached(
    id: string,
    signal: AbortSignal | undefined,
    emit: boolean,
    force: boolean,
    keptOnlyWhenReady = false,
  ): Promise<HarnessDescriptor> {
    const entry = this.entries.get(id)
    if (entry === undefined) {
      return Promise.reject(new Error(`harness-registry: unknown harness "${id}"`))
    }
    if (!force && this.isProbeCacheFresh(entry) && (!keptOnlyWhenReady || entry.health === 'ready')) {
      return Promise.resolve(this.toDescriptor(entry))
    }
    const inflight = this.inflightProbes.get(id)
    if (inflight !== undefined && !force) {
      return inflight
    }
    const pending = this.probeHarnessInternal(id, signal, emit, force)
    this.inflightProbes.set(id, pending)
    void pending.finally(() => {
      if (this.inflightProbes.get(id) === pending) {
        this.inflightProbes.delete(id)
      }
    })
    return pending
  }

  private fileStamp(file: string): string | undefined {
    if (this.probeDeps.statFile !== undefined) {
      const stats = this.probeDeps.statFile(file)
      return stats === undefined ? undefined : `${String(stats.mtimeMs)}:${String(stats.size)}`
    }
    // Injected programs have no file to watch.
    return this.probeDeps.resolveBinary !== undefined || this.probeDeps.execCommand !== undefined
      ? undefined
      : cliFileStamp(file)
  }

  private runProbe(command: string, args: readonly string[], signal: AbortSignal | undefined): Promise<CliProbeResult> {
    const options = { timeoutMs: this.probeTimeoutMs, signal }
    return (this.probeDeps.execCommand ?? runCliProbe)(command, args, options)
  }

  /** Whether a running WSL distribution has the program; the checks of one scan share one question. */
  private async foundInWsl(binaries: readonly string[], homeDirs: readonly string[], at: HarnessPlatform): Promise<boolean> {
    if (at.platform !== 'win32') return false
    let ask = this.wslAsk
    if (ask === undefined) {
      const names = new Set<string>()
      const folders = new Set<string>()
      ask = {
        binaries: names,
        homeDirs: folders,
        found: Promise.resolve().then(() => {
          this.wslAsk = undefined
          return findWslPrograms([...names], [...folders], (command, args) => this.runProbe(command, args, undefined), at)
        }),
      }
      this.wslAsk = ask
    }
    for (const name of binaries) ask.binaries.add(name)
    for (const folder of homeDirs) ask.homeDirs.add(folder)
    const found = await ask.found
    return binaries.some(name => found.has(name))
  }

  private async probeHarnessInternal(
    id: string,
    signal: AbortSignal | undefined,
    emit: boolean,
    force = false,
  ): Promise<HarnessDescriptor> {
    const entry = this.entries.get(id)
    if (entry === undefined) {
      throw new Error(`harness-registry: unknown harness "${id}"`)
    }
    const now = this.probeDeps.now ?? Date.now
    const started = now()

    if (entry.id === 'orsus') {
      entry.installed = true
      entry.needsUpdate = false
      entry.wslOnly = false
      entry.resolvedBinary = process.execPath
      entry.version = '0.1.0-beta.1'
      entry.auth = { ready: true, method: 'native', detail: 'Orsus built-in runtime' }
      entry.health = 'ready'
      entry.diagnostic = undefined
      entry.latencyMs = Math.max(0, now() - started)
      entry.lastProbedAt = now()
      const descriptor = this.toDescriptor(entry)
      if (emit) this.emitChanged(this.listHarnesses())
      return descriptor
    }

    const at = this.platform()
    const resolveBinary = this.probeDeps.resolveBinary
    let resolvedBinary: string | undefined
    let preProbedVersion: PromiseSettledResult<CliProbeResult | undefined> | undefined
    if (resolveBinary !== undefined) {
      resolvedBinary = await resolveBinary(entry.command, signal)
    } else {
      const candidates = findAllExecutables(entry.binaries, at, entry.homeDirs)
      if (candidates.length <= 1 || entry.versionArgs.length === 0) {
        resolvedBinary = candidates[0]
      } else {
        const probedCandidates = await Promise.all(candidates.map(async (candidate) => {
          try {
            const answer = await this.cliProbes.ask(candidate, entry.versionArgs, async (stop) => {
              const [program, ...rest] = launchArgv(candidate, entry.versionArgs, at)
              return this.runProbe(program as string, rest, stop)
            }, signal, force)
            const version = parseCliVersion(`${answer.stdout}\n${answer.stderr}`)
            const working = answer.exitCode === 0 || version !== undefined
            return { path: candidate, version, working, settled: { status: 'fulfilled' as const, value: answer } }
          } catch (reason: unknown) {
            return { path: candidate, version: undefined, working: false, settled: { status: 'rejected' as const, reason } }
          }
        }))
        const chosen = selectBestBinaryCandidate(probedCandidates, at.platform)
        resolvedBinary = chosen?.path
        preProbedVersion = chosen?.settled
      }
    }
    const mounted = this.adapters.has(entry.id) || this.ctx.get('subagents')?.getProvider(entry.providerName) !== undefined
    // An SDK adapter can bring its own program, so a mounted backend without a binary is not installed for the person.
    entry.installed = resolvedBinary !== undefined || (entry.custom && mounted)
    entry.wslOnly = !entry.installed && resolveBinary === undefined
      && await this.foundInWsl(entry.binaries, entry.homeDirs ?? [], at)
    entry.resolvedBinary = resolvedBinary
    entry.version = undefined
    entry.needsUpdate = false
    entry.args = [...entry.defaultArgs]
    entry.diagnostic = undefined
    entry.auth = { ready: true, method: 'native' }
    entry.health = 'ready'
    if (!entry.installed) {
      entry.health = 'missing'
      entry.auth = { ready: false, method: 'none' }
      if (entry.wslOnly) {
        entry.diagnostic = `${entry.displayName} is installed only inside WSL. Orsus cannot start it there; install it in Windows too.`
      }
    } else if (resolvedBinary !== undefined) {
      const run = async (args: readonly string[]): Promise<CliProbeResult> => {
        const [program, ...rest] = launchArgv(resolvedBinary, args, at)
        return this.runProbe(program as string, rest, signal)
      }
      // Kept while the program file is unchanged, and shared with whoever starts the program.
      const ask = (args: readonly string[]): Promise<CliProbeResult> => this.cliProbes.ask(resolvedBinary, args, async (stop) => {
        const [program, ...rest] = launchArgv(resolvedBinary, args, at)
        return this.runProbe(program as string, rest, stop)
      }, signal, force)
      const [versionAnswer, helpAnswer, signInAnswer] = await Promise.allSettled([
        preProbedVersion !== undefined
          ? (preProbedVersion.status === 'fulfilled'
            ? Promise.resolve(preProbedVersion.value)
            : Promise.reject(preProbedVersion.reason))
          : entry.versionArgs.length > 0 ? ask(entry.versionArgs) : Promise.resolve(undefined),
        entry.helpProbeArgs === undefined ? Promise.resolve(undefined) : ask(entry.helpProbeArgs),
        entry.authCheckArgs === undefined ? Promise.resolve(undefined) : run(entry.authCheckArgs),
      ])
      if (versionAnswer.status === 'rejected') {
        const error: unknown = versionAnswer.reason
        entry.health = 'degraded'
        entry.diagnostic = error instanceof Error ? error.message : String(error)
      } else if (versionAnswer.value !== undefined) {
        const { stdout, stderr, exitCode } = versionAnswer.value
        entry.version = parseCliVersion(`${stdout}\n${stderr}`)
        if (exitCode !== 0 && entry.version === undefined) {
          entry.health = 'degraded'
          entry.diagnostic = `Version check exited with status ${String(exitCode)}`
        }
      }
      const help = helpAnswer.status === 'fulfilled' ? helpAnswer.value : undefined
      if (entry.health === 'ready' && help !== undefined) {
        const appServer = entry.id === 'codex' ? codexAppServerArgs(help) : adaptCatalogArgs(entry.id, entry.defaultArgs, help)
        if (appServer === undefined) {
          entry.needsUpdate = true
          entry.health = 'degraded'
          entry.diagnostic = `${entry.displayName} ${entry.version ?? ''} has no app-server mode`.replace('  ', ' ')
            + (entry.updateCommand === undefined ? '' : `; update with "${entry.updateCommand}"`)
        } else {
          entry.args = [...appServer]
        }
      }
      const envAuthKey = findConfiguredAuthEnv(entry.authEnvVars, at.env, entry.env, at.platform)
      if (entry.health === 'ready' && entry.authCheckArgs !== undefined) {
        const result = signInAnswer.status === 'fulfilled' ? signInAnswer.value : undefined
        if (result === undefined) {
          if (envAuthKey !== undefined) entry.auth = { ready: true, method: 'env', detail: envAuthKey }
        } else if (UNAUTH_PATTERN.test(`${result.stdout}\n${result.stderr}`)) {
          if (envAuthKey !== undefined) {
            entry.auth = { ready: true, method: 'env', detail: envAuthKey }
          } else {
            entry.health = 'unauthenticated'
            entry.auth = { ready: false, method: 'none' }
          }
        } else if (result.exitCode === 0) {
          entry.auth = { ready: true, method: 'cli-session' }
        }
      } else if (entry.health === 'ready' && entry.authEnvVars !== undefined && entry.authEnvVars.length > 0) {
        if (envAuthKey !== undefined) {
          entry.auth = { ready: true, method: 'env', detail: envAuthKey }
        } else if (entry.custom) {
          entry.health = 'unauthenticated'
          entry.auth = { ready: false, method: 'none' }
        }
      }
    }
    entry.latencyMs = Math.max(0, now() - started)
    entry.lastProbedAt = now()
    const descriptor = this.toDescriptor(entry)
    if (emit) this.emitChanged(this.listHarnesses())
    return descriptor
  }

  private platform(): HarnessPlatform {
    const exists = this.probeDeps.fileExists
    const readText = this.probeDeps.readText
    const listDir = this.probeDeps.listDir
    return {
      platform: this.probeDeps.platform ?? process.platform,
      env: this.probeDeps.env ?? process.env,
      home: this.probeDeps.homeDir ?? homedir(),
      ...exists === undefined ? {} : { isExecutable: exists },
      ...readText === undefined ? {} : { readText },
      ...listDir === undefined ? {} : { listDir },
    }
  }

  /**
   * Store the member's choices for one CLI agent.
   * @param id - harness identifier.
   * @param patch - fields to change; `null` clears a choice.
   * @returns the updated descriptor.
   */
  updateSettings(id: string, patch: HarnessSettings): Promise<HarnessDescriptor> {
    const entry = this.entries.get(id)
    if (entry === undefined) return Promise.reject(new Error(`harness-registry: unknown harness "${id}"`))
    const next: StoredSettings = { ...this.settings.get(id) }
    if (patch.enabled !== undefined) next.enabled = patch.enabled
    if (patch.model !== undefined) {
      if (patch.model === null || patch.model.trim() === '') delete next.model
      else next.model = patch.model.trim()
    }
    if (patch.permissionMode !== undefined) {
      if (patch.permissionMode === null) delete next.permissionMode
      else next.permissionMode = patch.permissionMode
    }
    if (patch.readConversation !== undefined) next.readConversation = patch.readConversation
    this.settings.set(id, next)
    this.saveSettings()
    this.emitChanged(this.listHarnesses())
    return Promise.resolve(this.toDescriptor(entry))
  }

  /**
   * Remember the models a CLI offered, so the member can choose one.
   * @param id - harness identifier.
   * @param models - the offered models.
   */
  reportModels(id: string, models: readonly HarnessModelOption[]): void {
    const entry = this.entries.get(id)
    if (entry === undefined || models.length === 0) return
    if (JSON.stringify(this.settings.get(id)?.models) === JSON.stringify(models)) return
    this.settings.set(id, { ...this.settings.get(id), models: [...models] })
    this.saveSettings()
    this.emitChanged(this.listHarnesses())
  }

  /**
   * The program of one CLI on this computer.
   * @param id - harness identifier.
   * @returns the path the last check found, or the one found now; `undefined` when not installed.
   */
  executableOf(id: string): string | undefined {
    const entry = this.entries.get(id)
    return entry === undefined ? undefined : entry.resolvedBinary ?? findExecutable(entry.binaries, this.platform(), entry.homeDirs)
  }

  /**
   * The argv that starts one built-in or user-added CLI on this computer.
   * @param id - harness identifier.
   * @param extra - arguments after the fixed ones.
   * @returns argv, or `undefined` when the CLI is not installed.
   */
  launchCommand(id: string, extra: readonly string[] = []): string[] | undefined {
    const entry = this.entries.get(id)
    if (entry === undefined) return undefined
    const at = this.platform()
    // The program the last check found is the one to start.
    const executable = entry.resolvedBinary ?? findExecutable(entry.binaries, at, entry.homeDirs)
    return executable === undefined ? undefined : launchArgv(executable, [...entry.args, ...extra], at)
  }

  /**
   * How a one-shot CLI takes its prompt.
   * @param id - harness identifier.
   * @returns the prompt, model and reading-mode flags, or `undefined` when the CLI reads the prompt from standard input.
   */
  promptFlags(id: string): {
    readonly promptArgs: readonly string[]
    readonly modelFlag?: string | undefined
    readonly readOnlyArgs?: readonly string[] | undefined
    readonly noRepositoryArgs?: readonly string[] | undefined
  } | undefined {
    const entry = this.entries.get(id)
    return entry?.promptArgs === undefined
      ? undefined
      : {
        promptArgs: entry.promptArgs, modelFlag: entry.modelFlag,
        readOnlyArgs: entry.readOnlyArgs, noRepositoryArgs: entry.noRepositoryArgs,
      }
  }

  private loadSettings(): void {
    const file = this.settingsPath
    if (file === undefined || !existsSync(file)) return
    try {
      const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (typeof raw !== 'object' || raw === null) return
      for (const [id, value] of Object.entries(raw)) {
        if (typeof value !== 'object' || value === null) continue
        const record = value as Readonly<Record<string, unknown>>
        const stored: StoredSettings = {}
        if (typeof record['enabled'] === 'boolean') stored.enabled = record['enabled']
        if (typeof record['model'] === 'string') stored.model = record['model']
        const mode = record['permissionMode']
        if (mode === 'ask' || mode === 'auto' || mode === 'full') stored.permissionMode = mode
        if (typeof record['readConversation'] === 'boolean') stored.readConversation = record['readConversation']
        if (Array.isArray(record['models'])) stored.models = record['models'].filter(isModelOption)
        this.settings.set(id, stored)
      }
    } catch (error: unknown) {
      this.ctx.logger.warn('harness-registry: unreadable CLI agent settings: %o', error)
    }
  }

  private saveSettings(): void {
    const file = this.settingsPath
    if (file === undefined) return
    mkdirSync(dirname(file), { recursive: true })
    const tmpPath = `${file}.${String(process.pid)}.${randomUUID().slice(0, 8)}.tmp`
    try {
      writeFileSync(tmpPath, `${JSON.stringify(Object.fromEntries(this.settings), null, 2)}\n`, 'utf8')
      renameSyncWithRetry(tmpPath, file)
    } catch (error: unknown) {
      rmSync(tmpPath, { force: true })
      throw error
    }
  }

  private toDescriptor(entry: InternalHarnessEntry): HarnessDescriptor {
    const adapter = this.adapters.get(entry.id)
    const capabilities: HarnessCapabilities = adapter?.capabilities === undefined
      ? entry.baseCapabilities
      : { ...entry.baseCapabilities, ...adapter.capabilities }
    const readiness: HarnessReadinessState = !entry.installed
      ? entry.wslOnly === true ? 'wsl-only' : 'not-installed'
      : entry.needsUpdate
        ? 'needs-update'
        : entry.health === 'unauthenticated'
          ? 'needs-sign-in'
          : entry.health === 'degraded'
            ? 'degraded'
            : 'ready'
    return {
      id: entry.id,
      family: entry.family,
      displayName: entry.displayName,
      description: entry.description,
      protocol: entry.protocol,
      command: entry.command,
      args: [...entry.args],
      providerName: adapter?.providerName ?? entry.providerName,
      custom: entry.custom,
      capabilities,
      launcherAvailable: adapter !== undefined || entry.protocol === 'cli' || entry.protocol === 'stream-json'
        || (entry.protocol === 'acp' && this.getDynamicAcpLauncher() !== undefined),
      health: entry.health,
      readiness,
      ...entry.needsUpdate ? { needsUpdate: true } : {},
      ...entry.updateCommand === undefined ? {} : { updateCommand: entry.updateCommand },
      installed: entry.installed,
      ...entry.resolvedBinary === undefined ? {} : { resolvedBinary: entry.resolvedBinary },
      ...entry.version === undefined ? {} : { version: entry.version },
      auth: entry.auth,
      ...entry.latencyMs === undefined ? {} : { latencyMs: entry.latencyMs },
      ...entry.diagnostic === undefined ? {} : { diagnostic: entry.diagnostic },
      ...entry.lastProbedAt === undefined ? {} : { lastProbedAt: entry.lastProbedAt },
      activeSlots: entry.activeSlots,
      maxSlots: entry.maxSlots,
      // A program that runs once cannot ask Orsus before it acts, so it is off until the member switches it on.
      enabled: this.settings.get(entry.id)?.enabled ?? (entry.protocol !== 'cli' && entry.protocol !== 'stream-json'),
      ...entry.readOnlyArgs === undefined ? {} : { canOnlyRead: true },
      ...this.settings.get(entry.id)?.model === undefined ? {} : { model: this.settings.get(entry.id)?.model },
      ...this.settings.get(entry.id)?.permissionMode === undefined ? {} : { permissionMode: this.settings.get(entry.id)?.permissionMode },
      // Claude's SDK and Codex's app-server take a model per session; an ACP CLI only when it lists its models.
      takesModel: entry.protocol === 'claude-sdk' || entry.protocol === 'codex-app-server'
        || entry.modelFlag !== undefined || (this.settings.get(entry.id)?.models?.length ?? 0) > 0,
      ...this.settings.get(entry.id)?.models === undefined ? {} : { models: this.settings.get(entry.id)?.models },
      readConversation: this.settings.get(entry.id)?.readConversation === true,
      ...entry.signInCommand === undefined ? {} : { signInCommand: entry.signInCommand },
      ...entry.docsUrl === undefined ? {} : { docsUrl: entry.docsUrl },
    }
  }

  private emitChanged(descriptors: readonly HarnessDescriptor[]): void {
    try {
      this.ctx.emit('harness/changed', descriptors)
    } catch {
      // Observer failures must not destabilize registry mutations.
    }
  }
}

export default HarnessRegistry
