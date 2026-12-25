/**
 * Canonical multi-harness registry and live discovery engine (`ctx.harnessRegistry`).
 * Auto-discovers Orsus Native, Claude Code, Codex CLI, OpenCode, Antigravity,
 * Gemini CLI, and user-registered generic ACP/CLI harnesses with cross-platform
 * binary resolution, version parsing, redacted auth probing, capability matrices,
 * and persistent custom harness storage.
 *
 * @module @moonweaveai/orsus-subagent/harness-registry
 */

import { execFile } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { Context, Service } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import z from '@moonweaveai/schemastery'
import type {
  CustomHarnessSpec,
  HarnessAuthStatus,
  HarnessCapabilities,
  HarnessDescriptor,
  HarnessFamily,
  HarnessHealthState,
  HarnessPermissionMode,
  HarnessProtocol,
  HarnessRunEvent,
  HarnessTelemetry,
} from './harness-types.ts'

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
export interface HarnessProbeCommandResult {
  /** Exit status code (`0` for success; non-zero or `null` for failure). */
  readonly exitCode: number | null
  /** Captured standard output text. */
  readonly stdout: string
  /** Captured standard error text. */
  readonly stderr: string
}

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
}): HarnessExecutionHandle {
  return {
    result: handle.result.then(res => ({
      output: harnessOutputText(res.output),
      stopReason: res.stopReason,
      ...res.diagnostic === undefined ? {} : { diagnostic: res.diagnostic },
      telemetry: handle.telemetry(),
    })),
    steer: message => handle.steer(message),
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
  /** Probe cache TTL in milliseconds for binary/version/auth discovery (default `60000`). */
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
  /** Bypass the TTL cache and run fresh discovery probes. */
  readonly force?: boolean | undefined
}

interface BuiltinHarnessDefinition {
  readonly id: string
  readonly family: HarnessFamily
  readonly displayName: string
  readonly description: string
  readonly protocol: HarnessProtocol
  readonly command: string
  readonly args: readonly string[]
  readonly providerName: string
  readonly versionArgs: readonly string[]
  readonly capabilityCheckArgs?: readonly string[] | undefined
  readonly authEnvVars: readonly string[]
  readonly authCheckArgs?: readonly string[] | undefined
  readonly authConfigPaths?: readonly string[] | undefined
  readonly capabilities: HarnessCapabilities
}

const BUILTIN_HARNESSES: readonly BuiltinHarnessDefinition[] = [
  {
    id: 'orsus',
    family: 'orsus',
    displayName: 'Orsus Native',
    description: 'Built-in Orsus in-process and managed native agent harness',
    protocol: 'native',
    command: 'orsus',
    args: [],
    providerName: 'spawn',
    versionArgs: [],
    authEnvVars: [],
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
  },
  {
    id: 'claude-code',
    family: 'claude-code',
    displayName: 'Claude Code',
    description: 'Anthropic Claude Code CLI and official Agent SDK harness',
    protocol: 'claude-sdk',
    command: 'claude',
    args: [],
    providerName: 'claude-code',
    versionArgs: ['--version'],
    authEnvVars: [
      'ANTHROPIC_API_KEY',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_VERTEX',
    ],
    authCheckArgs: ['auth', 'status'],
    authConfigPaths: ['.claude/.credentials.json', '.claude.json'],
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
  },
  {
    id: 'codex',
    family: 'codex',
    displayName: 'Codex CLI',
    description: 'OpenAI Codex CLI over the official app-server protocol',
    protocol: 'codex-app-server',
    command: 'codex',
    args: ['app-server', '--stdio'],
    providerName: 'codex',
    versionArgs: ['--version'],
    authEnvVars: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
    authCheckArgs: ['login', 'status'],
    authConfigPaths: ['.codex/auth.json'],
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
  },
  {
    id: 'opencode',
    family: 'opencode',
    displayName: 'OpenCode',
    description: 'OpenCode CLI coding agent over Agent Client Protocol (ACP)',
    protocol: 'acp',
    command: 'opencode',
    args: ['acp'],
    providerName: 'opencode',
    versionArgs: ['--version'],
    authEnvVars: [
      'OPENCODE_API_KEY',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'OPENROUTER_API_KEY',
    ],
    authConfigPaths: ['.local/share/opencode/auth.json', '.config/opencode/opencode.json'],
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
  },
  {
    id: 'antigravity',
    family: 'antigravity',
    displayName: 'Antigravity',
    description: 'Antigravity CLI (agy) over Agent Client Protocol (ACP)',
    protocol: 'acp',
    command: 'agy',
    args: ['acp'],
    providerName: 'antigravity',
    versionArgs: ['--version'],
    capabilityCheckArgs: ['acp', '--help'],
    authEnvVars: ['ANTIGRAVITY_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    authConfigPaths: ['.gemini/antigravity', '.gemini/antigravity/credentials.json'],
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
  },
  {
    id: 'gemini-cli',
    family: 'gemini-cli',
    displayName: 'Gemini CLI',
    description: 'Google Gemini CLI coding agent over Agent Client Protocol (ACP)',
    protocol: 'acp',
    command: 'gemini',
    args: ['--experimental-acp'],
    providerName: 'gemini-cli',
    versionArgs: ['--version'],
    authEnvVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_CLOUD_PROJECT'],
    authConfigPaths: ['.gemini/oauth_creds.json', '.gemini/settings.json'],
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
  },
]

const BUILTIN_IDS: ReadonlySet<string> = new Set(BUILTIN_HARNESSES.map(entry => entry.id))
const CUSTOM_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/u
const VERSION_PATTERN = /\b\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?\b/u
const UNAUTH_PATTERN = /\b(not logged in|unauthenticated|login required|missing api key|unauthorized|no credentials)\b/iu
const AUTH_OK_PATTERN = /\b(logged in|authenticated|active|valid|signed in)\b/iu

interface DuckStorageDomain {
  get?<T>(domain: string, key: string): Promise<T | undefined> | T | undefined
  set?(domain: string, key: string, value: unknown): Promise<void> | void
}

interface InternalHarnessEntry {
  readonly id: string
  readonly family: HarnessFamily
  readonly displayName: string
  readonly description: string
  readonly protocol: HarnessProtocol
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly providerName: string
  readonly custom: boolean
  readonly versionArgs: readonly string[]
  readonly capabilityCheckArgs?: readonly string[] | undefined
  readonly authEnvVars: readonly string[]
  readonly authCheckArgs?: readonly string[] | undefined
  readonly authConfigPaths?: readonly string[] | undefined
  readonly baseCapabilities: HarnessCapabilities
  readonly maxConcurrentOverride?: number | undefined
  installed: boolean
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

function isExecutableFile(candidate: string): boolean {
  try {
    if (!existsSync(candidate)) return false
    accessSync(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve an executable name on `PATH` across macOS, Linux, and Windows.
 * @param command - Executable name or explicit filesystem path.
 * @param env - Environment map supplying `PATH` and Windows `PATHEXT`.
 * @returns Resolved executable path, or `undefined` when missing.
 */
export function resolveExecutableOnPath(
  command: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const trimmed = command.trim()
  if (trimmed.length === 0) return undefined
  if (isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
    return isExecutableFile(trimmed) ? trimmed : undefined
  }
  const pathValue = env['PATH'] ?? env['Path'] ?? ''
  if (pathValue.length === 0) return undefined
  const extensions = process.platform === 'win32'
    ? (env['PATHEXT'] ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(ext => ext.length > 0)
    : ['']
  const dirs = pathValue.split(delimiter).filter(dir => dir.length > 0)
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = join(dir, `${trimmed}${ext}`)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return undefined
}

function defaultExecCommand(
  command: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly signal?: AbortSignal | undefined },
): Promise<HarnessProbeCommandResult> {
  return new Promise((resolveResult) => {
    const child = execFile(
      command,
      [...args],
      {
        timeout: options.timeoutMs,
        maxBuffer: 64 * 1024,
        windowsHide: true,
        ...options.signal === undefined ? {} : { signal: options.signal },
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolveResult({ exitCode: 0, stdout, stderr })
          return
        }
        const code = typeof error.code === 'number' ? error.code : 1
        resolveResult({ exitCode: code, stdout, stderr })
      },
    )
    child.stdin?.end()
  })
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
    probeCacheTtlMs: z.number().default(60_000),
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

  /**
   * Construct and register `ctx.harnessRegistry` with all built-in harness definitions.
   * @param ctx - Owning Cordis context.
   * @param config - Probe timeout, cache TTL, default concurrency slots, and optional test/storage overrides.
   */
  constructor(ctx: Context, config: HarnessRegistryConfig = {}) {
    super(ctx, 'harnessRegistry')
    this.probeTimeoutMs = config.probeTimeoutMs ?? 4_000
    this.probeCacheTtlMs = Math.max(0, config.probeCacheTtlMs ?? 60_000)
    this.defaultMaxSlots = config.defaultMaxSlots ?? 2
    this.probeDeps = config.probeDeps ?? {}
    this.customStore = config.customStore ?? this.createDefaultCustomStore(config.persistencePath)

    for (const def of BUILTIN_HARNESSES) {
      const isNative = def.id === 'orsus'
      this.entries.set(def.id, {
        id: def.id,
        family: def.family,
        displayName: def.displayName,
        description: def.description,
        protocol: def.protocol,
        command: def.command,
        args: [...def.args],
        env: {},
        providerName: def.providerName,
        custom: false,
        versionArgs: [...def.versionArgs],
        capabilityCheckArgs: def.capabilityCheckArgs,
        authEnvVars: [...def.authEnvVars],
        authCheckArgs: def.authCheckArgs,
        authConfigPaths: def.authConfigPaths,
        baseCapabilities: def.capabilities,
        installed: isNative,
        version: isNative ? '0.1.0-beta.1' : undefined,
        auth: isNative
          ? { ready: true, method: 'native', detail: 'Orsus built-in runtime' }
          : { ready: false, method: 'none', detail: 'Not yet probed' },
        health: isNative ? 'ready' : 'missing',
        latencyMs: isNative ? 0 : undefined,
        activeSlots: 0,
        maxSlots: this.defaultMaxSlots,
      })
    }

    this.loadPersistedSyncIfAvailable()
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
        writeFileSync(filePath, `${JSON.stringify(specs, null, 2)}\n`, 'utf8')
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
      args: [...(spec.args ?? [])],
      env: { ...(spec.env ?? {}) },
      providerName: spec.providerName ?? spec.id,
      custom: true,
      versionArgs: [...(spec.versionArgs ?? ['--version'])],
      authEnvVars: [...(spec.authEnvVars ?? [])],
      baseCapabilities: defaultCapabilitiesForCustom(protocol, spec.capabilities),
      maxConcurrentOverride: spec.maxConcurrent,
      installed: false,
      auth: { ready: false, method: 'none', detail: 'Not yet probed' },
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
   * and a 60s TTL cache unless `options.force` is true.
   * @param signal - Optional cancellation signal.
   * @param options - Optional cache bypass flags.
   * @returns Updated descriptors for all harnesses.
   */
  async probeAll(
    signal?: AbortSignal,
    options: HarnessProbeOptions = {},
  ): Promise<readonly HarnessDescriptor[]> {
    const force = options.force === true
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
   * Probe one specific harness by id with single-flight deduplication and 60s TTL caching.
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
    return this.probeHarnessCached(id, signal, true, options.force === true)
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
      const entry = this.entries.get(adapter.harnessId)
      if (entry !== undefined && entry.id !== 'orsus') {
        if (!entry.installed && entry.lastProbedAt === undefined) {
          entry.installed = true
          entry.health = 'ready'
          if (!entry.auth.ready) {
            entry.auth = { ready: true, method: 'native', detail: 'Mounted live adapter' }
          }
        }
      }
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
  ): Promise<HarnessDescriptor> {
    const entry = this.entries.get(id)
    if (entry === undefined) {
      return Promise.reject(new Error(`harness-registry: unknown harness "${id}"`))
    }
    if (!force && this.isProbeCacheFresh(entry)) {
      return Promise.resolve(this.toDescriptor(entry))
    }
    const inflight = this.inflightProbes.get(id)
    if (inflight !== undefined && !force) {
      return inflight
    }
    const pending = this.probeHarnessInternal(id, signal, emit)
    this.inflightProbes.set(id, pending)
    void pending.finally(() => {
      if (this.inflightProbes.get(id) === pending) {
        this.inflightProbes.delete(id)
      }
    })
    return pending
  }

  private async probeHarnessInternal(
    id: string,
    signal: AbortSignal | undefined,
    emit: boolean,
  ): Promise<HarnessDescriptor> {
    const entry = this.entries.get(id)
    if (entry === undefined) {
      throw new Error(`harness-registry: unknown harness "${id}"`)
    }
    const now = this.probeDeps.now ?? Date.now
    const started = now()

    if (entry.id === 'orsus') {
      entry.installed = true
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

    const env = this.probeDeps.env ?? process.env
    const resolveBinary = this.probeDeps.resolveBinary
      ?? ((cmd: string) => Promise.resolve(resolveExecutableOnPath(cmd, env)))
    const execCommand = this.probeDeps.execCommand ?? defaultExecCommand
    const fileExists = this.probeDeps.fileExists ?? existsSync
    const home = this.probeDeps.homeDir ?? homedir()

    const resolvedBinary = await resolveBinary(entry.command, signal)
    const mountedAdapter = this.adapters.get(entry.id)
    const mountedProvider = this.ctx.get('subagents')?.getProvider(entry.providerName)

    if (resolvedBinary === undefined && mountedAdapter === undefined && mountedProvider === undefined) {
      entry.installed = false
      entry.resolvedBinary = undefined
      entry.version = undefined
      entry.auth = this.detectEnvAuth(entry, env)
      entry.health = 'missing'
      entry.diagnostic = `Executable "${entry.command}" not found on PATH`
      entry.latencyMs = Math.max(0, now() - started)
      entry.lastProbedAt = now()
      const descriptor = this.toDescriptor(entry)
      if (emit) this.emitChanged(this.listHarnesses())
      return descriptor
    }

    entry.installed = true
    entry.resolvedBinary = resolvedBinary ?? mountedAdapter?.harnessId ?? entry.command

    let version: string | undefined
    let degradedReason: string | undefined

    if (resolvedBinary !== undefined && entry.versionArgs.length > 0) {
      try {
        const versionResult = await execCommand(resolvedBinary, entry.versionArgs, {
          timeoutMs: this.probeTimeoutMs,
          signal,
        })
        const combined = `${versionResult.stdout}\n${versionResult.stderr}`
        version = parseCliVersion(combined)
        if (versionResult.exitCode !== 0 && version === undefined) {
          degradedReason = `Version probe exited with status ${String(versionResult.exitCode)}`
        }
      } catch (error: unknown) {
        degradedReason = `Version probe failed: ${error instanceof Error ? error.message : String(error)}`
      }
    }

    if (
      degradedReason === undefined
      && resolvedBinary !== undefined
      && entry.capabilityCheckArgs !== undefined
      && entry.capabilityCheckArgs.length > 0
    ) {
      try {
        const capResult = await execCommand(resolvedBinary, entry.capabilityCheckArgs, {
          timeoutMs: this.probeTimeoutMs,
          signal,
        })
        if (capResult.exitCode !== 0) {
          degradedReason = `Capability probe "${entry.capabilityCheckArgs.join(' ')}" exited with status ${String(capResult.exitCode)}`
        }
      } catch (error: unknown) {
        degradedReason = `Capability probe failed: ${error instanceof Error ? error.message : String(error)}`
      }
    }

    const auth = await this.probeAuth(entry, resolvedBinary, env, home, fileExists, execCommand, signal)
    entry.version = version
    entry.auth = auth

    if (degradedReason !== undefined) {
      entry.health = 'degraded'
      entry.diagnostic = degradedReason
    } else if (!auth.ready && (entry.authEnvVars.length > 0 || entry.authCheckArgs !== undefined)) {
      entry.health = 'unauthenticated'
      entry.diagnostic = auth.detail ?? `Authentication required for ${entry.displayName}`
    } else {
      entry.health = 'ready'
      entry.diagnostic = undefined
    }

    entry.latencyMs = Math.max(0, now() - started)
    entry.lastProbedAt = now()

    const descriptor = this.toDescriptor(entry)
    if (emit) this.emitChanged(this.listHarnesses())
    return descriptor
  }

  private detectEnvAuth(
    entry: InternalHarnessEntry,
    env: Readonly<Record<string, string | undefined>>,
  ): HarnessAuthStatus {
    const mergedKeys = new Set([...entry.authEnvVars, ...Object.keys(entry.env)])
    for (const key of mergedKeys) {
      const configuredValue = entry.env[key] ?? env[key]
      if (typeof configuredValue === 'string' && configuredValue.trim().length > 0) {
        return { ready: true, method: 'env', detail: `Configured via ${key}` }
      }
    }
    return { ready: false, method: 'none', detail: 'No API key environment variable detected' }
  }

  private async probeAuth(
    entry: InternalHarnessEntry,
    resolvedBinary: string | undefined,
    env: Readonly<Record<string, string | undefined>>,
    home: string,
    fileExists: (path: string) => boolean,
    execCommand: NonNullable<HarnessProbeDeps['execCommand']>,
    signal: AbortSignal | undefined,
  ): Promise<HarnessAuthStatus> {
    const envAuth = this.detectEnvAuth(entry, env)
    if (envAuth.ready) return envAuth

    if (entry.authCheckArgs !== undefined && resolvedBinary !== undefined) {
      try {
        const res = await execCommand(resolvedBinary, entry.authCheckArgs, {
          timeoutMs: this.probeTimeoutMs,
          signal,
        })
        const combined = `${res.stdout}\n${res.stderr}`
        if (res.exitCode === 0 && !UNAUTH_PATTERN.test(combined)) {
          return {
            ready: true,
            method: 'cli-session',
            detail: AUTH_OK_PATTERN.test(combined) ? 'Authenticated CLI session' : 'CLI auth status ready',
          }
        }
        if (UNAUTH_PATTERN.test(combined)) {
          return {
            ready: false,
            method: 'none',
            detail: 'CLI reports unauthenticated session',
          }
        }
      } catch {
        // Fall through to credential file presence hint.
      }
    }

    if (entry.authConfigPaths !== undefined) {
      for (const relPath of entry.authConfigPaths) {
        if (fileExists(join(home, relPath))) {
          return {
            ready: true,
            method: 'cli-session',
            detail: `Local CLI session profile detected (~/${relPath})`,
          }
        }
      }
    }

    if (entry.custom && entry.authEnvVars.length === 0) {
      return { ready: true, method: 'native', detail: 'No explicit auth requirement configured' }
    }

    return {
      ready: false,
      method: 'none',
      detail: entry.authEnvVars.length > 0
        ? `Set ${entry.authEnvVars[0]} or sign in via ${entry.command}`
        : `Sign in via ${entry.command}`,
    }
  }

  private toDescriptor(entry: InternalHarnessEntry): HarnessDescriptor {
    const adapter = this.adapters.get(entry.id)
    const capabilities: HarnessCapabilities = adapter?.capabilities === undefined
      ? entry.baseCapabilities
      : { ...entry.baseCapabilities, ...adapter.capabilities }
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
      health: entry.health,
      installed: entry.installed,
      ...entry.resolvedBinary === undefined ? {} : { resolvedBinary: entry.resolvedBinary },
      ...entry.version === undefined ? {} : { version: entry.version },
      auth: entry.auth,
      ...entry.latencyMs === undefined ? {} : { latencyMs: entry.latencyMs },
      ...entry.diagnostic === undefined ? {} : { diagnostic: entry.diagnostic },
      ...entry.lastProbedAt === undefined ? {} : { lastProbedAt: entry.lastProbedAt },
      activeSlots: entry.activeSlots,
      maxSlots: entry.maxSlots,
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
