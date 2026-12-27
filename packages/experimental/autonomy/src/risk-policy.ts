/**
 * Unified 4-tier risk classification and smart auto-approval policy engine shared by
 * ordinary Work Sessions and Resident sessions.
 *
 * Combines:
 * - Protected guardrail paths (`.git/`, `.orsus/`, `.agents/`, `.claude/`, `.codex/`,
 *   `.env*`, SSH/AWS/GPG/keychain credentials) that always escalate even inside the workspace.
 * - Quote-aware shell command compound/pipeline/subshell/redirection analysis where the
 *   highest risk segment governs the whole command.
 * - Static `allow` / `ask` / `deny` glob/prefix rules and session-scoped remembered patterns.
 * - Fail-safe contextual reviewer integration (such as `ctx.autoReview`) for Tier 2 actions.
 * - Structured per-session audit records and localized escalation copy with `riskLevel`,
 *   `riskReason`, and `impactScope`.
 *
 * @module @moonweaveai/orsus-experimental-autonomy/risk-policy
 */

import { basename, posix, resolve } from 'node:path'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { ToolDefinition, ToolEffect, ToolExecution } from '@moonweaveai/orsus-tools'
import type { ApprovalRiskLevel } from '@moonweaveai/orsus-user-approval'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { ActionClassKind, AutonomyActionClass } from './action-classes.ts'
import { isInternetToolCall, isRiskyShellCommand, isWithinRoots } from './classifier.ts'
import { safetyFloorVerdict, shellCommandOf } from './safety-floor.ts'

/** Unified 3-mode permission stance shared across Work Sessions and Resident sessions. */
export type PermissionMode = 'ask' | 'auto' | 'full'

/** Four-tier risk ladder from read-only safe (0) to hard-escalated destructive/exfiltration (3). */
export type RiskTier = 0 | 1 | 2 | 3

/** Affected surface label attached to audit entries and approval prompts. */
export type RiskImpactScope =
  | 'read-only'
  | 'workspace'
  | 'dev-command'
  | 'web-read'
  | 'external-file'
  | 'protected-path'
  | 'credentials'
  | 'network-write'
  | 'package-install'
  | 'config-mutation'
  | 'external-mcp'
  | 'browser-mutation'
  | 'destructive-shell'
  | 'privilege-escalation'
  | 'remote-exec'
  | 'git-history'
  | 'external-send'
  | 'merge-deploy'
  | 'spend'
  | 'workforce'
  | 'unknown-command'

/** Action taken when a static policy rule matches a tool call. */
export type RiskRuleEffect = 'allow' | 'ask' | 'deny'

/** Configurable static policy rule matching a tool name and optional glob/prefix pattern. */
export interface RiskRule {
  /** Optional stable rule identifier surfaced in audit records. */
  readonly id?: string
  /** Rule effect: `deny` outranks `ask`, which outranks `allow`. */
  readonly effect: RiskRuleEffect
  /** Exact tool name or glob pattern (for example `bash`, `mcp__github__*`, or `*`). */
  readonly tool: string
  /** Optional glob or prefix pattern matched against command text, file path, URL, or host. */
  readonly pattern?: string
  /** Optional human-readable explanation logged on audit and escalation. */
  readonly reason?: string
}

/** Localized approval prompt text shown in the approval card. */
export interface LocalizedRiskReason {
  readonly [locale: string]: string
  readonly en: string
  readonly zh: string
  readonly 'zh-CN': string
}

/** Risk classification of one individual segment extracted from a compound shell command. */
export interface ShellSegmentAssessment {
  readonly raw: string
  readonly command: string
  readonly tier: RiskTier
  readonly impactScope: RiskImpactScope
  readonly rule: string
  readonly reason: string
  readonly usesInternet: boolean
  readonly patternKey?: string
  readonly protectedPath?: string
}

/** Deterministic risk assessment for one tool invocation before mode/reviewer evaluation. */
export interface RiskAssessment {
  readonly tier: RiskTier
  readonly riskLevel: ApprovalRiskLevel
  readonly impactScope: RiskImpactScope
  readonly rule: string
  readonly reason: string
  readonly displayReason: LocalizedRiskReason
  readonly usesInternet: boolean
  /** Canonical pattern key used by session-scoped "remember allowed pattern" for Tier 2 actions. */
  readonly patternKey?: string
  /** Individual shell segments analyzed when evaluating a shell tool call. */
  readonly shellSegments?: readonly ShellSegmentAssessment[]
  /** Protected or credential path matched, when applicable. */
  readonly protectedPath?: string
}

/** Input passed to {@link RiskPolicyEvaluator.assess}. */
export interface RiskAssessmentInput {
  readonly toolName: string
  readonly arguments: unknown
  readonly writeRoots: readonly string[]
  readonly tool?: Readonly<ToolDefinition> | undefined
  readonly actionClass?: AutonomyActionClass | undefined
  readonly actionClassFallback?: boolean | undefined
  readonly stage2PolicyKind?: ActionClassKind | undefined
  readonly scopeViolationReason?: string | undefined
  readonly effect?: ToolEffect | undefined
  readonly isReadOnlyUnattested?: boolean | undefined
  readonly unattested?: boolean | undefined
}

/** Input passed to a {@link ContextualRiskReviewer} when a Tier 2 call is reviewed under `auto`. */
export interface ContextualReviewRequest {
  readonly agent: Agent
  readonly exec: ToolExecution
  readonly assessment: RiskAssessment
  readonly signal: AbortSignal
}

/** Outcome returned by a {@link ContextualRiskReviewer}; non-`allow` verdicts fail safe to prompting. */
export type ContextualReviewVerdict =
  | { readonly decision: 'allow'; readonly risk: 'low' | 'medium'; readonly reason?: string }
  | { readonly decision: 'ask' | 'deny' | 'uncertain'; readonly risk: 'low' | 'medium' | 'high'; readonly reason: string }

/** Contextual reviewer seam (for example `ctx.autoReview`) consulted for Tier 2 calls in `auto` mode. */
export interface ContextualRiskReviewer {
  /**
   * Review one Tier 2 action in context of the session conversation.
   * @param request - agent, pending execution, deterministic assessment, and abort signal.
   * @returns verdict deciding whether smart auto-approval may proceed or must prompt the user.
   */
  review(request: ContextualReviewRequest): Promise<ContextualReviewVerdict>
}

/** Structured audit entry recorded for every evaluated smart-policy decision. */
export interface RiskAuditEntry {
  readonly timestamp: number
  readonly sessionId: SessionId
  readonly residentId?: ResidentId | undefined
  readonly toolName: string
  readonly callId?: ToolCallId | undefined
  readonly mode: PermissionMode
  readonly tier: RiskTier
  readonly riskLevel: ApprovalRiskLevel
  readonly impactScope: RiskImpactScope
  readonly decision: 'auto-approved' | 'escalated' | 'denied'
  readonly rule: string
  readonly reason: string
  readonly reviewerOutcome?: 'allow' | 'ask' | 'deny' | 'uncertain' | 'skipped' | undefined
}

/** Full policy decision produced by {@link RiskPolicyEvaluator.evaluate}. */
export interface RiskPolicyDecision {
  readonly action: 'allow' | 'ask' | 'deny'
  readonly decision: 'auto-approved' | 'escalated' | 'denied'
  readonly rule: string
  readonly assessment: RiskAssessment
  readonly reason: string
  readonly displayReason: LocalizedRiskReason
  readonly riskLevel: ApprovalRiskLevel
  readonly impactScope: RiskImpactScope
  readonly source: 'auto-policy' | 'auto-review' | 'policy'
  readonly reviewerOutcome?: 'allow' | 'ask' | 'deny' | 'uncertain' | 'skipped' | undefined
  readonly audit: RiskAuditEntry
}

/** Options accepted by {@link RiskPolicyEvaluator}. */
export interface RiskPolicyEvaluatorOptions {
  /** Static `allow` / `ask` / `deny` rules evaluated ahead of default mode logic. */
  readonly rules?: readonly RiskRule[] | undefined
  /** Maximum audit entries retained in memory per session (defaults to 500). */
  readonly maxAuditEntriesPerSession?: number | undefined
  /** Maximum global audit entries retained across sessions (defaults to 2000). */
  readonly maxGlobalAuditEntries?: number | undefined
  /** Previously persisted audit entries hydrated at startup so audit history survives restarts. */
  readonly initialAuditEntries?: readonly RiskAuditEntry[] | undefined
  /** Whether to retain session audit records in memory after `disposeSession` (true when backed by durable storage). */
  readonly retainAuditsOnDispose?: boolean | undefined
  /** Time source in epoch milliseconds (defaults to `Date.now`). */
  readonly now?: (() => number) | undefined
  /** Optional observer invoked for every recorded audit entry. */
  readonly onAudit?: ((entry: RiskAuditEntry) => void) | undefined
}

const DEFAULT_MAX_AUDIT_ENTRIES = 500
const DEFAULT_MAX_GLOBAL_AUDIT_ENTRIES = 2_000

const TIER0_LOCAL_READ_TOOLS: ReadonlySet<string> = new Set([
  'read', 'read_image', 'grep', 'glob', 'look',
  'workspace_list', 'workspace_get', 'workspace_schema', 'workspace_activity',
  // Puts a question to the Session's own user; nothing outside the Session changes.
  'ask_user_question',
])

const TIER0_INTERNET_READ_TOOLS: ReadonlySet<string> = new Set([
  'web_search', 'scholar_search',
  'feed_read', 'feed_search', 'feed_list', 'feed_sources',
  'canti_feed_search', 'canti_feed_read',
])

const FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit'])
const SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh', 'terminal_send'])

const BROWSER_READ_TOOLS: ReadonlySet<string> = new Set([
  'browser_navigate', 'browser_snapshot', 'browser_screenshot',
  'browser_console_messages', 'browser_network_requests', 'browser_tabs',
  'browser_wait_for', 'browser_get_text', 'browser_get_url',
])

const BROWSER_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  'browser_click', 'browser_type', 'browser_fill', 'browser_fill_form',
  'browser_press_key', 'browser_select_option', 'browser_evaluate',
  'browser_file_upload', 'browser_drag', 'browser_submit', 'browser_handle_dialog',
  'stagehand_act',
])

const PROTECTED_WRITE_SEGMENTS: ReadonlySet<string> = new Set([
  '.git', '.orsus', '.agents', '.claude', '.codex',
])

const CREDENTIAL_SEGMENTS: ReadonlySet<string> = new Set([
  '.ssh', '.aws', '.gnupg', '.kube', '.secrets', 'keychains',
])

const CREDENTIAL_BASENAMES: ReadonlySet<string> = new Set([
  '.env', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa',
  'authorized_keys', '.npmrc', '.netrc', '.pypirc',
  'credentials', 'credentials.json', 'shadow', 'master.passwd',
])

const CREDENTIAL_EXTENSIONS: readonly string[] = ['.pem', '.key', '.p12', '.pfx', '.kdbx']

const MODERATE_CONFIG_BASENAMES: ReadonlySet<string> = new Set([
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb',
  'cargo.lock', 'poetry.lock', 'uv.lock', 'dockerfile',
  'docker-compose.yml', 'docker-compose.yaml', '.gitlab-ci.yml',
  'jenkinsfile', 'cordis.yml', 'cordis.patch.yml',
])

const LOCAL_HOSTNAMES: ReadonlySet<string> = new Set([
  'localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0',
])

const PRIVILEGE_COMMANDS: ReadonlySet<string> = new Set([
  'sudo', 'su', 'doas', 'pkexec', 'runas',
])

const TRANSPARENT_WRAPPERS: ReadonlySet<string> = new Set([
  'env', 'command', 'time', 'nice', 'nohup', 'builtin',
])

const DOWNLOADER_COMMANDS: ReadonlySet<string> = new Set([
  'curl', 'wget', 'fetch', 'http', 'https', 'httpie', 'lwp-download',
])

const SHELL_INTERPRETER_COMMANDS: ReadonlySet<string> = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'pwsh', 'powershell',
  'python', 'python3', 'node', 'deno', 'bun', 'perl', 'ruby', 'php', 'eval',
])

const TIER0_SHELL_COMMANDS: ReadonlySet<string> = new Set([
  'ls', 'll', 'la', 'dir', 'pwd', 'cd', 'pushd', 'popd', 'echo', 'printf', 'cat', 'head', 'tail', 'wc',
  'rg', 'ripgrep', 'fd', 'fdfind', 'grep', 'egrep', 'fgrep', 'ag', 'ack', 'tree',
  'stat', 'file', 'which', 'where', 'whereis', 'type', 'basename', 'dirname',
  'realpath', 'readlink', 'du', 'df', 'uname', 'whoami', 'id', 'date',
  'true', 'false', 'test', '[', 'sort', 'uniq', 'cut', 'tr', 'diff', 'comm',
  'jq', 'yq', 'less', 'more', 'nl', 'od', 'hexdump', 'strings', 'shasum', 'sha256sum', 'md5sum',
])

const TIER1_DEV_RUNNERS: ReadonlySet<string> = new Set([
  'vitest', 'jest', 'mocha', 'ava', 'playwright', 'cypress',
  'tsc', 'tsx', 'ts-node', 'esbuild', 'vite', 'webpack', 'rollup', 'tsdown', 'tsup', 'swc',
  'eslint', 'oxlint', 'biome', 'prettier', 'stylelint', 'dprint',
  'pytest', 'mypy', 'ruff', 'black', 'flake8', 'isort', 'pyright',
  'gofmt', 'rustc', 'javac', 'rspec', 'phpunit', 'ctest',
])

const TIER1_WORKSPACE_FILE_OPS: ReadonlySet<string> = new Set([
  'mkdir', 'touch', 'cp', 'mv', 'rmdir',
])

const PACKAGE_MANAGERS: ReadonlySet<string> = new Set([
  'pnpm', 'npm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx',
])

const SAFE_PM_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'test', 't', 'lint', 'typecheck', 'check', 'build', 'format', 'fmt',
  'dev', 'start', 'ci', 'ls', 'list', 'why', 'outdated', 'audit',
  'vitest', 'jest', 'tsc', 'eslint', 'oxlint', 'biome', 'prettier',
])

const INSTALL_PM_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'install', 'i', 'add', 'remove', 'uninstall', 'rm', 'up', 'update', 'upgrade', 'link', 'unlink', 'dlx', 'create',
])

const NETWORK_CLI_COMMANDS: ReadonlySet<string> = new Set([
  'curl', 'wget', 'http', 'https', 'httpie', 'ssh', 'scp', 'sftp', 'rsync', 'nc', 'ncat', 'netcat', 'telnet', 'ftp',
])

const SYSTEM_DESTRUCTIVE_COMMANDS: ReadonlySet<string> = new Set([
  'shutdown', 'reboot', 'halt', 'poweroff', 'dd', 'shred', 'fdisk', 'parted', 'mkfs', 'killall',
])

const GIT_READ_ONLY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status', 'diff', 'log', 'show', 'rev-parse', 'describe',
  'ls-files', 'ls-tree', 'blame', 'shortlog', 'grep', 'cat-file', 'rev-list',
])

const GIT_SAFE_LOCAL_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'add', 'commit', 'switch', 'restore', 'cherry-pick', 'apply', 'am', 'init',
])

const HIGH_RISK_SCRIPT_KEYWORDS = /(?:^|[:._-])(?:deploy|publish|release|destroy|nuke|wipe|drop-db|migrate-prod)(?:$|[:._-])/iu

/** Read a string property from an untrusted tool-argument object. */
function stringArg(input: unknown, key: string): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const value = (input as Readonly<Record<string, unknown>>)[key]
  return typeof value === 'string' ? value : undefined
}

/**
 * Map a numeric risk tier to the approval card's severity badge.
 * @param tier - 4-tier classification level (0–3).
 * @param critical - true for catastrophic safety-floor or `never`-class blocks.
 * @returns wire-safe {@link ApprovalRiskLevel}.
 */
export function riskLevelForTier(tier: RiskTier, critical = false): ApprovalRiskLevel {
  if (critical) return 'critical'
  if (tier >= 3) return 'high'
  if (tier === 2) return 'medium'
  return 'low'
}

/** Build a bilingual explanation record for an escalation or audit entry. */
function localizedReason(en: string, zh: string, actorName?: string): LocalizedRiskReason {
  const fullEn = actorName === undefined ? en : `${actorName}: ${en}`
  const fullZh = actorName === undefined ? zh : `${actorName}：${zh}`
  return { en: fullEn, zh: fullZh, 'zh-CN': fullZh }
}

/** Normalize a path to forward-slash POSIX segments while preserving home prefixes. */
function normalizePathForGuard(rawPath: string, writeRoots: readonly string[]): {
  readonly normalized: string
  readonly segments: readonly string[]
  readonly base: string
  readonly isHomeRelative: boolean
} {
  const trimmed = rawPath.trim().replace(/^['"]|['"]$/gu, '')
  const posixRaw = trimmed.replaceAll('\\', '/')
  const isHomeRelative = posixRaw === '~' || posixRaw.startsWith('~/')
    || posixRaw.startsWith('$HOME/') || posixRaw.startsWith('${HOME}/')
  let normalized: string
  if (isHomeRelative) {
    const stripped = posixRaw.replace(/^(?:~|\$HOME|\$\{HOME\})/u, '')
    normalized = posix.normalize(`/${stripped}`)
  } else if (posixRaw.startsWith('/') || /^[a-zA-Z]:\//u.test(posixRaw)) {
    normalized = posix.normalize(posixRaw)
  } else if (writeRoots[0] !== undefined) {
    normalized = resolve(writeRoots[0], trimmed).replaceAll('\\', '/')
  } else {
    normalized = posix.normalize(posixRaw)
  }
  const segments = normalized.split('/').filter(seg => seg.length > 0 && seg !== '.')
  const base = basename(normalized)
  return { normalized, segments, base, isHomeRelative }
}

/** Result of checking one file path against protected guardrails and moderate config patterns. */
export interface PathGuardVerdict {
  readonly tier: RiskTier
  readonly impactScope: RiskImpactScope
  readonly rule: string
  readonly reason: string
  readonly zhReason: string
  readonly protectedPath?: string
}

/**
 * Check a file path against protected guardrail paths (credentials, `.git/`, `.orsus/`,
 * `.agents/`, `.claude/`, `.codex/`, `.env*`, SSH/AWS/GPG/keychain) and moderate config/lockfiles.
 * @param rawPath - raw path argument from a file tool or shell token.
 * @param writeRoots - permitted workspace roots.
 * @param operation - whether the operation reads or mutates the path.
 * @returns a guard verdict when the path is protected, external, or a moderate config file; otherwise undefined.
 */
export function inspectPathGuardrail(
  rawPath: string,
  writeRoots: readonly string[],
  operation: 'read' | 'write',
): PathGuardVerdict | undefined {
  const { normalized, segments, base, isHomeRelative } = normalizePathForGuard(rawPath, writeRoots)
  const lowerBase = base.toLowerCase()
  const lowerNormalized = normalized.toLowerCase()
  const lowerSegments = segments.map(seg => seg.toLowerCase())

  // 1. Credentials & secret material: Tier 3 on BOTH read and write!
  const isEnvSecret = lowerBase === '.env'
    || (lowerBase.startsWith('.env.') && !['.env.example', '.env.sample', '.env.template'].includes(lowerBase))
  const isCredentialBase = CREDENTIAL_BASENAMES.has(lowerBase)
    || CREDENTIAL_EXTENSIONS.some(ext => lowerBase.endsWith(ext))
  const isCredentialSegment = lowerSegments.some(seg => CREDENTIAL_SEGMENTS.has(seg))
  const isGitConfig = lowerNormalized.endsWith('/.git/config') || lowerNormalized === '.git/config'
  const isDockerAuth = lowerNormalized.endsWith('/.docker/config.json')
  const isKeychain = lowerNormalized.includes('keychain')

  if (isEnvSecret || isCredentialBase || isCredentialSegment || isGitConfig || isDockerAuth || isKeychain) {
    return {
      tier: 3,
      impactScope: 'credentials',
      rule: 'tier3:protected-credential-path',
      reason: `Access to protected credential or secret path '${rawPath}' requires human confirmation.`,
      zhReason: `访问受保护的凭据或敏感路径「${rawPath}」需要人工确认。`,
      protectedPath: rawPath,
    }
  }

  // 2. Protected repository/agent guardrail directories on write/edit/delete: Tier 3 even inside workspace!
  if (operation === 'write') {
    const matchedGuard = segments.find(seg => PROTECTED_WRITE_SEGMENTS.has(seg))
    if (matchedGuard !== undefined) {
      return {
        tier: 3,
        impactScope: 'protected-path',
        rule: `tier3:protected-dir:${matchedGuard}`,
        reason: `Modifying protected directory '${matchedGuard}' ('${rawPath}') requires human confirmation.`,
        zhReason: `修改受保护目录「${matchedGuard}」（${rawPath}）需要人工确认。`,
        protectedPath: rawPath,
      }
    }

    // 3. Outside workspace roots: Tier 3!
    if (isHomeRelative || !isWithinRoots(writeRoots, rawPath)) {
      return {
        tier: 3,
        impactScope: 'external-file',
        rule: 'tier3:outside-workspace',
        reason: `Writing outside the workspace ('${rawPath}') requires human confirmation.`,
        zhReason: `在工作区外部写入文件（${rawPath}）需要人工确认。`,
        protectedPath: rawPath,
      }
    }

    // 4. CI / lockfile / build config files inside workspace: Tier 2!
    const isCiWorkflow = lowerNormalized.includes('/.github/workflows/') || lowerNormalized.startsWith('.github/workflows/')
    if (isCiWorkflow || MODERATE_CONFIG_BASENAMES.has(lowerBase)) {
      return {
        tier: 2,
        impactScope: 'config-mutation',
        rule: 'tier2:config-or-lockfile',
        reason: `Modifying CI workflow, lockfile, or harness configuration ('${rawPath}') requires review.`,
        zhReason: `修改 CI、锁文件或配置文件（${rawPath}）需要审核确认。`,
      }
    }
  }

  return undefined
}

/** Check whether a URL targets localhost, link-local cloud metadata, or private RFC1918 IP space. */
function classifyUrl(rawUrl: string): {
  readonly kind: 'public' | 'local' | 'metadata-or-private' | 'invalid'
  readonly host?: string
} {
  const trimmed = rawUrl.trim()
  if (/^file:/iu.test(trimmed)) return { kind: 'metadata-or-private', host: 'file' }
  if (!/^https?:\/\//iu.test(trimmed)) return { kind: 'invalid' }
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    if (LOCAL_HOSTNAMES.has(host)) return { kind: 'local', host }
    if (
      host === '169.254.169.254'
      || host === 'metadata.google.internal'
      || host === 'metadata.azure.com'
      || /^169\.254\./u.test(host)
      || /^10\./u.test(host)
      || /^192\.168\./u.test(host)
      || /^172\.(?:1[6-9]|2\d|3[01])\./u.test(host)
      || host.endsWith('.internal')
      || host.endsWith('.local')
    ) {
      return { kind: 'metadata-or-private', host }
    }
    return { kind: 'public', host }
  } catch (_error: unknown) {
    // Unparseable URL strings are treated conservatively by callers.
    return { kind: 'invalid' }
  }
}

/** Raw segment produced by the quote-aware shell splitter. */
interface ParsedShellSegment {
  readonly raw: string
  readonly pipedToNext: boolean
}

/** Quote and escape state carried from one shell character to the next. */
interface ShellQuoting {
  inSingle: boolean
  inDouble: boolean
  escaped: boolean
}

/** What one shell character does to the quoting; `plain` leaves it unchanged and is interpreted by the caller. */
type ShellCharRole = 'escaped' | 'backslash' | 'quote' | 'plain'

function advanceShellQuoting(quoting: ShellQuoting, ch: string): ShellCharRole {
  if (quoting.escaped) {
    quoting.escaped = false
    return 'escaped'
  }
  if (ch === '\\' && !quoting.inSingle) {
    quoting.escaped = true
    return 'backslash'
  }
  if (ch === '\'' && !quoting.inDouble) {
    quoting.inSingle = !quoting.inSingle
    return 'quote'
  }
  if (ch === '"' && !quoting.inSingle) {
    quoting.inDouble = !quoting.inDouble
    return 'quote'
  }
  return 'plain'
}

/** Scan an arithmetic expansion body `$((...))` for genuine nested `$(...)` or backtick command substitutions. */
function extractNestedCommandSubstitutions(body: string, subshells: string[]): void {
  const quoting: ShellQuoting = { inSingle: false, inDouble: false, escaped: false }
  for (let i = 0; i < body.length; i += 1) {
    const ch = body.charAt(i)
    const next = body[i + 1]
    if (advanceShellQuoting(quoting, ch) !== 'plain') continue
    if (!quoting.inSingle && ch === '$' && next === '(') {
      if (body[i + 2] === '(') {
        const nestedArith = extractBalancedParens(body, i + 2)
        if (nestedArith !== undefined) {
          extractNestedCommandSubstitutions(nestedArith.body.slice(1, -1), subshells)
          i = nestedArith.endIndex
          continue
        }
      }
      const extracted = extractBalancedParens(body, i + 2)
      if (extracted !== undefined) {
        if (extracted.body.trim().length > 0) subshells.push(extracted.body.trim())
        i = extracted.endIndex
        continue
      }
    }
    if (!quoting.inSingle && ch === '`') {
      let end = i + 1
      let btBody = ''
      let btEscaped = false
      while (end < body.length) {
        const bch = body.charAt(end)
        if (btEscaped) {
          btBody += bch
          btEscaped = false
        } else if (bch === '\\') {
          btEscaped = true
        } else if (bch === '`') {
          break
        } else {
          btBody += bch
        }
        end += 1
      }
      if (end < body.length) {
        if (btBody.trim().length > 0) subshells.push(btBody.trim())
        i = end
      }
    }
  }
}

/** Extract top-level segments and nested `$(...)` / backtick / `<(...)` subshells from a shell command. */
function splitShellCommand(command: string): {
  readonly segments: readonly ParsedShellSegment[]
  readonly subshells: readonly string[]
} {
  const segments: ParsedShellSegment[] = []
  const subshells: string[] = []
  let current = ''
  const quoting: ShellQuoting = { inSingle: false, inDouble: false, escaped: false }
  let groupParenDepth = 0
  let groupBraceDepth = 0

  const flush = (pipedToNext: boolean): void => {
    const trimmed = current.trim()
    if (trimmed.length > 0) segments.push({ raw: trimmed, pipedToNext })
    current = ''
  }

  for (let i = 0; i < command.length; i += 1) {
    const ch = command.charAt(i)
    const next = command[i + 1]

    if (advanceShellQuoting(quoting, ch) !== 'plain') {
      current += ch
      continue
    }

    // Extract $(...) command substitutions outside single quotes, skipping arithmetic expansion `$((...))`.
    if (!quoting.inSingle && ch === '$' && next === '(') {
      if (command[i + 2] === '(') {
        const arith = extractBalancedParens(command, i + 2)
        if (arith !== undefined) {
          extractNestedCommandSubstitutions(arith.body.slice(1, -1), subshells)
          current += `$(${arith.body})`
          i = arith.endIndex
          continue
        }
      }
      const extracted = extractBalancedParens(command, i + 2)
      if (extracted !== undefined) {
        if (extracted.body.trim().length > 0) subshells.push(extracted.body.trim())
        current += `$(${extracted.body})`
        i = extracted.endIndex
        continue
      }
    }

    // Extract <(...) and >(...) process substitutions outside quotes.
    if (!quoting.inSingle && !quoting.inDouble && (ch === '<' || ch === '>') && next === '(') {
      const extracted = extractBalancedParens(command, i + 2)
      if (extracted !== undefined) {
        if (extracted.body.trim().length > 0) subshells.push(extracted.body.trim())
        current += `${ch}(${extracted.body})`
        i = extracted.endIndex
        continue
      }
    }

    // Extract backtick command substitutions outside single quotes.
    if (!quoting.inSingle && ch === '`') {
      let end = i + 1
      let body = ''
      let btEscaped = false
      while (end < command.length) {
        const bch = command.charAt(end)
        if (btEscaped) {
          body += bch
          btEscaped = false
        } else if (bch === '\\') {
          btEscaped = true
        } else if (bch === '`') {
          break
        } else {
          body += bch
        }
        end += 1
      }
      if (end < command.length) {
        if (body.trim().length > 0) subshells.push(body.trim())
        current += `\`${body}\``
        i = end
        continue
      }
    }

    // Strip bare grouping parentheses `(...)` and compound command braces `{ ...; }` outside quotes.
    if (!quoting.inSingle && !quoting.inDouble) {
      if (ch === '(' && current.trim().length === 0) {
        groupParenDepth += 1
        continue
      }
      if (ch === ')' && groupParenDepth > 0) {
        groupParenDepth -= 1
        continue
      }
      if (ch === '{' && current.trim().length === 0 && (next === undefined || /[\s;(]/u.test(next))) {
        groupBraceDepth += 1
        continue
      }
      if (ch === '}' && groupBraceDepth > 0 && (current.trim().length === 0 || /[\s;)]/u.test(command.charAt(i - 1)))) {
        groupBraceDepth -= 1
        continue
      }
      if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
        flush(false)
        i += 1
        continue
      }
      if (ch === '|' && next === '&') {
        flush(true)
        i += 1
        continue
      }
      if (ch === '|') {
        flush(true)
        continue
      }
      if (ch === ';' || ch === '\n') {
        flush(false)
        continue
      }
      if (ch === '&' && command[i - 1] !== '>' && next !== '>') {
        flush(false)
        continue
      }
    }

    current += ch
  }
  flush(false)
  return { segments, subshells }
}

/** Read balanced parentheses starting immediately after `(` while respecting quotes. */
function extractBalancedParens(text: string, start: number): { readonly body: string; readonly endIndex: number } | undefined {
  let depth = 1
  const quoting: ShellQuoting = { inSingle: false, inDouble: false, escaped: false }
  for (let i = start; i < text.length; i += 1) {
    const ch = text.charAt(i)
    if (advanceShellQuoting(quoting, ch) !== 'plain') continue
    if (!quoting.inSingle && !quoting.inDouble) {
      if (ch === '(') depth += 1
      else if (ch === ')') {
        depth -= 1
        if (depth === 0) return { body: text.slice(start, i), endIndex: i }
      }
    }
  }
  return undefined
}

/** Tokenize one shell segment into words and extract output redirection target paths. */
function tokenizeShellSegment(segment: string): {
  readonly tokens: readonly string[]
  readonly outputRedirects: readonly string[]
} {
  const tokens: string[] = []
  const outputRedirects: string[] = []
  let current = ''
  const quoting: ShellQuoting = { inSingle: false, inDouble: false, escaped: false }
  let expectingRedirect = false

  const pushToken = (): void => {
    if (current.length === 0) return
    if (expectingRedirect) {
      outputRedirects.push(current)
      expectingRedirect = false
    } else {
      tokens.push(current)
    }
    current = ''
  }

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment.charAt(i)
    const next = segment[i + 1]
    const role = advanceShellQuoting(quoting, ch)
    if (role !== 'plain') {
      if (role === 'escaped') current += ch
      continue
    }
    if (!quoting.inSingle && !quoting.inDouble) {
      if (/\s/u.test(ch)) {
        pushToken()
        continue
      }
      // Handle output redirections (`>`, `>>`, `>|`, `1>`, `2>`, `&>`), skipping fd duplications like `2>&1`.
      if (ch === '>') {
        if (current === '1' || current === '2' || current === '&') current = ''
        else pushToken()
        if (next === '&') {
          i += 1
          // Skip fd number token (for example `2>&1`) without recording it as a file write.
          while (i + 1 < segment.length && /[0-9-]/u.test(segment.charAt(i + 1))) i += 1
          continue
        }
        if (next === '>' || next === '|') i += 1
        expectingRedirect = true
        continue
      }
    }
    current += ch
  }
  pushToken()
  return { tokens, outputRedirects }
}

/** Strip leading `KEY=VALUE` assignments and benign command wrappers to locate the active command and args. */
function unwrapCommandTokens(tokens: readonly string[]): {
  readonly command: string
  readonly args: readonly string[]
  readonly privilegeEscalation?: string
} {
  let idx = 0
  while (idx < tokens.length) {
    const tok = tokens[idx]
    if (tok === undefined) break
    if (/^[A-Za-z_][A-Za-z0-9_]*=.*/u.test(tok)) {
      idx += 1
      continue
    }
    const lower = basename(tok).toLowerCase()
    if (PRIVILEGE_COMMANDS.has(lower)) {
      return { command: lower, args: tokens.slice(idx + 1), privilegeEscalation: lower }
    }
    if (lower === 'timeout') {
      idx += 1
      while (idx < tokens.length && tokens[idx]?.startsWith('-') === true) idx += 1
      if (idx < tokens.length) idx += 1 // duration argument
      continue
    }
    if (TRANSPARENT_WRAPPERS.has(lower)) {
      idx += 1
      while (idx < tokens.length) {
        const wtok = tokens[idx]
        if (wtok === undefined || (!wtok.startsWith('-') && !/^[A-Za-z_][A-Za-z0-9_]*=.*/u.test(wtok))) break
        idx += 1
      }
      continue
    }
    return { command: lower, args: tokens.slice(idx + 1) }
  }
  return { command: '', args: [] }
}

/** Extract the first HTTP(S) hostname appearing in a shell segment's arguments, if any. */
function firstHostInArgs(args: readonly string[]): string | undefined {
  for (const arg of args) {
    const match = arg.match(/https?:\/\/[^\s'"]+/iu)
    if (match === null) continue
    const classified = classifyUrl(match[0])
    if (classified.host !== undefined) return classified.host
  }
  return undefined
}

/** Whether a string looks like a file path token that should be checked against path guardrails. */
function looksLikePathToken(token: string): boolean {
  if (token.length === 0 || token.startsWith('-')) return false
  if (/^https?:\/\//iu.test(token)) return false
  return token.includes('/') || token.includes('\\') || token.startsWith('.') || token.startsWith('~') || token.startsWith('$HOME') || token.startsWith('${HOME}')
    || CREDENTIAL_BASENAMES.has(token.toLowerCase())
    || CREDENTIAL_EXTENSIONS.some(ext => token.toLowerCase().endsWith(ext))
    || MODERATE_CONFIG_BASENAMES.has(token.toLowerCase())
}

/** Extract path-like targets from tokens (including `@file` curl upload syntax and `--file=path` flags). */
function pathCandidatesOf(args: readonly string[]): string[] {
  const out: string[] = []
  for (const arg of args) {
    if (arg.startsWith('@') && arg.length > 1) {
      out.push(arg.slice(1))
      continue
    }
    const eqIndex = arg.indexOf('=')
    if (arg.startsWith('-') && eqIndex > 0) {
      const rhs = arg.slice(eqIndex + 1)
      if (looksLikePathToken(rhs)) out.push(rhs)
      continue
    }
    if (looksLikePathToken(arg)) out.push(arg)
  }
  return out
}

/** Whether a flag list contains a short flag char (for example `-rf` contains `r` and `f`) or a long flag. */
function hasFlag(args: readonly string[], shortChars: readonly string[], longFlags: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break
    if (longFlags.includes(arg)) return true
    if (arg.startsWith('-') && !arg.startsWith('--')) {
      for (const ch of shortChars) {
        if (arg.slice(1).includes(ch)) return true
      }
    }
  }
  return false
}

/** The assessment of a read that a path guardrail rates. */
function guardedRead(guard: PathGuardVerdict): RiskAssessment {
  const { zhReason, ...verdict } = guard
  return {
    ...verdict,
    riskLevel: riskLevelForTier(guard.tier),
    displayReason: localizedReason(guard.reason, zhReason),
    usesInternet: false,
  }
}

/** The tier 3 assessment of a command that writes where a path guardrail forbids it. */
function guardedWrite(raw: string, command: string, guard: PathGuardVerdict): ShellSegmentAssessment {
  const { zhReason: _zhReason, ...verdict } = guard
  return { ...verdict, raw, command, tier: 3, usesInternet: false }
}

/** Classify one parsed shell segment (excluding cross-segment pipe patterns). */
function classifyShellSegment(
  raw: string,
  writeRoots: readonly string[],
  depth = 0,
): ShellSegmentAssessment {
  // Obfuscated ANSI-C hex escape payloads (`$'\x...'`).
  if (/\$'(?:[^']*\\x[0-9a-fA-F]{2}){3,}/u.test(raw)) {
    return {
      raw,
      command: 'obfuscated',
      tier: 3,
      impactScope: 'destructive-shell',
      rule: 'tier3:obfuscated-shell',
      reason: 'Obfuscated shell payload detected; requires human confirmation.',
      usesInternet: false,
    }
  }

  const { tokens, outputRedirects } = tokenizeShellSegment(raw)
  const unwrapped = unwrapCommandTokens(tokens)
  const cmd = unwrapped.command
  const args = unwrapped.args

  if (unwrapped.privilegeEscalation !== undefined) {
    return {
      raw,
      command: unwrapped.privilegeEscalation,
      tier: 3,
      impactScope: 'privilege-escalation',
      rule: `tier3:privilege:${unwrapped.privilegeEscalation}`,
      reason: `Privilege escalation command '${unwrapped.privilegeEscalation}' requires human confirmation.`,
      usesInternet: false,
    }
  }

  if (cmd === '') {
    return {
      raw,
      command: '',
      tier: 0,
      impactScope: 'read-only',
      rule: 'tier0:shell-empty',
      reason: 'Empty shell statement.',
      usesInternet: false,
    }
  }

  // `eval` always escalates at Tier 3.
  if (cmd === 'eval') {
    return {
      raw,
      command: 'eval',
      tier: 3,
      impactScope: 'destructive-shell',
      rule: 'tier3:shell-eval',
      reason: 'Dynamic shell `eval` execution requires human confirmation.',
      usesInternet: false,
    }
  }

  // Inline shell invocation (`sh -c "..."`, `bash -c "..."`, `zsh -c "..."`) — recursively analyze payload!
  if ((cmd === 'sh' || cmd === 'bash' || cmd === 'zsh' || cmd === 'dash') && depth < 3) {
    const cIndex = args.findIndex(arg => arg === '-c' || arg === '-lc' || arg === '-ec')
    if (cIndex >= 0) {
      const payload = args[cIndex + 1]
      if (payload !== undefined && payload.trim().length > 0) {
        const inner = analyzeShellCommand(payload, writeRoots, depth + 1)
        const escalatedTier: RiskTier = inner.tier >= 2 ? inner.tier : 2
        return {
          raw,
          command: `${cmd} -c`,
          tier: escalatedTier,
          impactScope: inner.tier >= 2 ? inner.impactScope : 'unknown-command',
          rule: inner.tier >= 2 ? inner.rule : 'tier2:inline-shell',
          reason: inner.tier >= 2 ? inner.reason : `Inline shell invocation '${cmd} -c' requires review.`,
          usesInternet: inner.usesInternet,
          ...(inner.protectedPath === undefined ? {} : { protectedPath: inner.protectedPath }),
          patternKey: `bash:${cmd}-c`,
        }
      }
    }
  }

  // Check output redirections (`>`, `>>`, `>|`) against protected and external path guardrails.
  let hasWorkspaceRedirect = false
  for (const redirectTarget of outputRedirects) {
    if (redirectTarget === '/dev/null' || redirectTarget === 'NUL') continue
    const guard = inspectPathGuardrail(redirectTarget, writeRoots, 'write')
    if (guard !== undefined && guard.tier >= 3) {
      return guardedWrite(raw, cmd, guard)
    }
    hasWorkspaceRedirect = true
  }

  // Check credential path access across ALL commands (even read-only commands like `cat ~/.ssh/id_rsa`).
  const candidates = pathCandidatesOf(args)
  for (const candidate of candidates) {
    const readGuard = inspectPathGuardrail(candidate, writeRoots, 'read')
    if (readGuard !== undefined && readGuard.tier >= 3) {
      return {
        raw,
        command: cmd,
        tier: 3,
        impactScope: readGuard.impactScope,
        rule: readGuard.rule,
        reason: readGuard.reason,
        usesInternet: NETWORK_CLI_COMMANDS.has(cmd),
        ...(readGuard.protectedPath === undefined ? {} : { protectedPath: readGuard.protectedPath }),
      }
    }
  }

  // Check `rm` (recursive or forced deletion is always Tier 3; single non-protected workspace file is Tier 1).
  if (cmd === 'rm' || cmd === 'remove-item') {
    const recursiveOrForce = hasFlag(args, ['r', 'R', 'f'], ['--recursive', '--force', '-Recurse', '-Force'])
    if (recursiveOrForce) {
      return {
        raw,
        command: cmd,
        tier: 3,
        impactScope: 'destructive-shell',
        rule: 'tier3:recursive-or-force-delete',
        reason: `Destructive deletion command '${raw}' requires human confirmation.`,
        usesInternet: false,
      }
    }
    const targets = args.filter(arg => !arg.startsWith('-'))
    for (const target of targets) {
      const guard = inspectPathGuardrail(target, writeRoots, 'write')
      if (guard !== undefined && guard.tier >= 3) {
        return guardedWrite(raw, cmd, guard)
      }
    }
    return {
      raw,
      command: cmd,
      tier: 1,
      impactScope: 'workspace',
      rule: 'tier1:workspace-file-remove',
      reason: 'Single non-recursive workspace file removal.',
      usesInternet: false,
    }
  }

  // System / disk / process destructive commands.
  if (SYSTEM_DESTRUCTIVE_COMMANDS.has(cmd) || cmd.startsWith('mkfs.')) {
    return {
      raw,
      command: cmd,
      tier: 3,
      impactScope: 'destructive-shell',
      rule: `tier3:system-destructive:${cmd}`,
      reason: `High-risk system command '${cmd}' requires human confirmation.`,
      usesInternet: false,
    }
  }

  if (cmd === 'diskutil' && args.some(arg => /^(?:erasedisk|erasevolume|reformat|apfs)$/iu.test(arg))
    && args.some(arg => /^(?:erasedisk|erasevolume|reformat)$/iu.test(arg))) {
    return {
      raw,
      command: 'diskutil',
      tier: 3,
      impactScope: 'destructive-shell',
      rule: 'tier3:disk-erase',
      reason: 'Disk erasure command requires human confirmation.',
      usesInternet: false,
    }
  }

  // `chmod` / `chown`: recursive, 777, or setuid -> Tier 3; otherwise Tier 2.
  if (cmd === 'chmod' || cmd === 'chown') {
    const dangerous = cmd === 'chown'
      || hasFlag(args, ['R'], ['--recursive'])
      || args.some(arg => /(?:^|,)0?777$|[ugo]*\+s/u.test(arg))
    if (dangerous) {
      return {
        raw,
        command: cmd,
        tier: 3,
        impactScope: 'privilege-escalation',
        rule: `tier3:permission-change:${cmd}`,
        reason: `Broad permission or ownership change ('${cmd}') requires human confirmation.`,
        usesInternet: false,
      }
    }
    return {
      raw,
      command: cmd,
      tier: 2,
      impactScope: 'config-mutation',
      rule: 'tier2:chmod',
      reason: `Changing file permissions ('${cmd}') requires review.`,
      usesInternet: false,
      patternKey: `bash:${cmd}`,
    }
  }

  // `git` subcommand analyzer (handles `-C <dir>`, `-c k=v`, `--no-pager`, etc.).
  if (cmd === 'git') {
    return classifyGitSegment(raw, args, writeRoots, hasWorkspaceRedirect)
  }

  // Package managers (`pnpm`, `npm`, `yarn`, `bun`, `npx`, `pnpx`, `bunx`).
  if (PACKAGE_MANAGERS.has(cmd)) {
    return classifyPackageManagerSegment(raw, cmd, args, writeRoots, depth)
  }

  // `cargo`, `go`, `python`/`python3`, `pip`/`uv`/`poetry`/`brew`, `docker`, `kubectl`, `terraform`, `gh`, `make`.
  if (cmd === 'cargo') {
    const sub = args.find(arg => !arg.startsWith('-'))?.toLowerCase() ?? ''
    if (sub === 'publish') {
      return { raw, command: 'cargo publish', tier: 3, impactScope: 'merge-deploy', rule: 'tier3:cargo-publish', reason: 'Publishing a crate to a registry requires human confirmation.', usesInternet: true }
    }
    if (['test', 'check', 'build', 'clippy', 'fmt', 'doc', 'bench', 'metadata', 'tree'].includes(sub)) {
      return { raw, command: `cargo ${sub}`, tier: 1, impactScope: 'dev-command', rule: 'tier1:dev-command', reason: `Routine Cargo development command ('cargo ${sub}').`, usesInternet: false }
    }
    if (['add', 'install', 'update'].includes(sub)) {
      return { raw, command: `cargo ${sub}`, tier: 2, impactScope: 'package-install', rule: 'tier2:package-install', reason: `Installing or updating Rust dependencies ('cargo ${sub}') requires review.`, usesInternet: true, patternKey: `bash:cargo ${sub}` }
    }
  }

  if (cmd === 'go') {
    const sub = args.find(arg => !arg.startsWith('-'))?.toLowerCase() ?? ''
    if (['test', 'vet', 'build', 'fmt', 'doc', 'list', 'env', 'version'].includes(sub)) {
      return { raw, command: `go ${sub}`, tier: 1, impactScope: 'dev-command', rule: 'tier1:dev-command', reason: `Routine Go development command ('go ${sub}').`, usesInternet: false }
    }
    if (['get', 'install', 'mod'].includes(sub)) {
      return { raw, command: `go ${sub}`, tier: 2, impactScope: 'package-install', rule: 'tier2:package-install', reason: `Modifying Go module dependencies ('go ${sub}') requires review.`, usesInternet: true, patternKey: `bash:go ${sub}` }
    }
  }

  if (cmd === 'pip' || cmd === 'pip3' || cmd === 'uv' || cmd === 'poetry' || cmd === 'brew' || cmd === 'gem' || cmd === 'apt' || cmd === 'apt-get') {
    const sub = args.find(arg => !arg.startsWith('-'))?.toLowerCase() ?? ''
    if (['list', 'show', 'freeze', 'info', 'search', 'version'].includes(sub) || hasFlag(args, ['V'], ['--version'])) {
      return { raw, command: `${cmd} ${sub}`, tier: 0, impactScope: 'read-only', rule: 'tier0:package-inspect', reason: `Read-only package inspection ('${cmd}').`, usesInternet: false }
    }
    return {
      raw,
      command: `${cmd} ${sub}`.trim(),
      tier: 2,
      impactScope: 'package-install',
      rule: 'tier2:package-install',
      reason: `Package management command '${cmd} ${sub}' modifies dependencies and requires review.`,
      usesInternet: true,
      patternKey: `bash:${cmd} ${sub}`.trim(),
    }
  }

  if (cmd === 'python' || cmd === 'python3') {
    const mIndex = args.indexOf('-m')
    const mod = mIndex >= 0 ? args[mIndex + 1]?.toLowerCase() : undefined
    if (mod !== undefined && ['pytest', 'unittest', 'mypy', 'ruff', 'black', 'flake8', 'isort', 'py_compile'].includes(mod)) {
      return { raw, command: `${cmd} -m ${mod}`, tier: 1, impactScope: 'dev-command', rule: 'tier1:dev-command', reason: `Routine Python test/lint command ('${cmd} -m ${mod}').`, usesInternet: false }
    }
    if (mod === 'pip') {
      return { raw, command: `${cmd} -m pip`, tier: 2, impactScope: 'package-install', rule: 'tier2:package-install', reason: 'Python pip invocation requires review.', usesInternet: true, patternKey: 'bash:pip' }
    }
    if (hasFlag(args, ['V'], ['--version']) && args.length === 1) {
      return { raw, command: cmd, tier: 0, impactScope: 'read-only', rule: 'tier0:version-check', reason: 'Read-only version check.', usesInternet: false }
    }
  }

  if (cmd === 'twine' && args[0]?.toLowerCase() === 'upload') {
    return { raw, command: 'twine upload', tier: 3, impactScope: 'merge-deploy', rule: 'tier3:twine-upload', reason: 'Uploading a Python package requires human confirmation.', usesInternet: true }
  }

  if (cmd === 'gh') {
    const sub = args.slice(0, 2).join(' ').toLowerCase()
    if (/^(?:pr merge|release\b|repo delete|workflow run)/u.test(sub)) {
      return { raw, command: `gh ${sub}`, tier: 3, impactScope: 'merge-deploy', rule: 'tier3:gh-release-or-merge', reason: `GitHub merge/release command ('gh ${sub}') requires human confirmation.`, usesInternet: true }
    }
    return { raw, command: `gh ${args[0] ?? ''}`.trim(), tier: 2, impactScope: 'network-write', rule: 'tier2:gh-cli', reason: `GitHub CLI command ('gh ${args[0] ?? ''}') accesses external repositories and requires review.`, usesInternet: true, patternKey: `bash:gh ${args[0] ?? ''}`.trim() }
  }

  if (cmd === 'kubectl' || cmd === 'helm' || cmd === 'terraform') {
    const sub = args.find(arg => !arg.startsWith('-'))?.toLowerCase() ?? ''
    if (['apply', 'delete', 'destroy', 'patch', 'replace', 'rollout', 'upgrade', 'uninstall', 'scale'].includes(sub)) {
      return { raw, command: `${cmd} ${sub}`, tier: 3, impactScope: 'merge-deploy', rule: `tier3:infra:${cmd}`, reason: `Infrastructure mutation ('${cmd} ${sub}') requires human confirmation.`, usesInternet: true }
    }
    return { raw, command: `${cmd} ${sub}`.trim(), tier: 2, impactScope: 'network-write', rule: `tier2:infra:${cmd}`, reason: `Infrastructure command ('${cmd} ${sub}') requires review.`, usesInternet: true, patternKey: `bash:${cmd} ${sub}`.trim() }
  }

  if (cmd === 'docker') {
    const sub = args.find(arg => !arg.startsWith('-'))?.toLowerCase() ?? ''
    const rest = args.join(' ').toLowerCase()
    if (sub === 'push' || sub === 'rm' || sub === 'rmi' || /system\s+prune|volume\s+(?:rm|prune)|compose\s+down\b[^\n]*-v\b/u.test(rest)) {
      return { raw, command: `docker ${sub}`, tier: 3, impactScope: 'destructive-shell', rule: 'tier3:docker-destructive', reason: `Destructive or remote Docker command ('docker ${sub}') requires human confirmation.`, usesInternet: sub === 'push' }
    }
    if (['ps', 'images', 'logs', 'inspect', 'version', 'info'].includes(sub)) {
      return { raw, command: `docker ${sub}`, tier: 0, impactScope: 'read-only', rule: 'tier0:docker-inspect', reason: `Read-only Docker inspection ('docker ${sub}').`, usesInternet: false }
    }
    return { raw, command: `docker ${sub}`.trim(), tier: 2, impactScope: 'unknown-command', rule: 'tier2:docker', reason: `Docker command ('docker ${sub}') requires review.`, usesInternet: false, patternKey: `bash:docker ${sub}`.trim() }
  }

  if (cmd === 'make') {
    const targets = args.filter(arg => !arg.startsWith('-') && !arg.includes('='))
    if (targets.some(target => HIGH_RISK_SCRIPT_KEYWORDS.test(target))) {
      return { raw, command: 'make', tier: 3, impactScope: 'merge-deploy', rule: 'tier3:make-deploy', reason: `High-impact make target ('${targets.join(' ')}') requires human confirmation.`, usesInternet: false }
    }
    return { raw, command: 'make', tier: 1, impactScope: 'dev-command', rule: 'tier1:dev-command', reason: 'Routine build command (`make`).', usesInternet: false }
  }

  // Direct dev/test/lint/build/format tools.
  if (TIER1_DEV_RUNNERS.has(cmd)) {
    return {
      raw,
      command: cmd,
      tier: 1,
      impactScope: 'dev-command',
      rule: 'tier1:dev-command',
      reason: `Routine development, build, test, or lint command ('${cmd}').`,
      usesInternet: false,
    }
  }

  // `find`: read-only without `-delete` / `-exec` / `-execdir`.
  if (cmd === 'find') {
    if (args.includes('-delete')) {
      return { raw, command: 'find', tier: 3, impactScope: 'destructive-shell', rule: 'tier3:find-delete', reason: 'Recursive `find -delete` requires human confirmation.', usesInternet: false }
    }
    if (args.includes('-exec') || args.includes('-execdir') || args.includes('-ok')) {
      return { raw, command: 'find', tier: 2, impactScope: 'unknown-command', rule: 'tier2:find-exec', reason: '`find -exec` executes arbitrary commands and requires review.', usesInternet: false, patternKey: 'bash:find -exec' }
    }
    return {
      raw,
      command: 'find',
      tier: hasWorkspaceRedirect ? 1 : 0,
      impactScope: hasWorkspaceRedirect ? 'workspace' : 'read-only',
      rule: hasWorkspaceRedirect ? 'tier1:workspace-redirect' : 'tier0:read-only-shell',
      reason: hasWorkspaceRedirect ? 'Writes find output to a workspace file.' : 'Read-only directory listing (`find`).',
      usesInternet: false,
    }
  }

  // `sed`: read-only without `-i` / `--in-place`; in-place edit checks path guardrails!
  if (cmd === 'sed') {
    const inPlace = hasFlag(args, ['i'], ['--in-place'])
    if (!inPlace) {
      return {
        raw,
        command: 'sed',
        tier: hasWorkspaceRedirect ? 1 : 0,
        impactScope: hasWorkspaceRedirect ? 'workspace' : 'read-only',
        rule: hasWorkspaceRedirect ? 'tier1:workspace-redirect' : 'tier0:read-only-shell',
        reason: hasWorkspaceRedirect ? 'Writes transformed output to a workspace file.' : 'Read-only text inspection (`sed`).',
        usesInternet: false,
      }
    }
    for (const candidate of candidates) {
      const guard = inspectPathGuardrail(candidate, writeRoots, 'write')
      if (guard !== undefined) {
        return {
          raw,
          command: 'sed',
          tier: guard.tier,
          impactScope: guard.impactScope,
          rule: guard.rule,
          reason: guard.reason,
          usesInternet: false,
          ...(guard.protectedPath === undefined ? {} : { protectedPath: guard.protectedPath }),
        }
      }
    }
    return { raw, command: 'sed', tier: 1, impactScope: 'workspace', rule: 'tier1:sed-in-place', reason: 'In-place workspace file edit (`sed -i`).', usesInternet: false }
  }

  // `awk`: read-only when no `system(...)` call.
  if (cmd === 'awk' || cmd === 'gawk') {
    if (/\bsystem\s*\(/u.test(raw)) {
      return { raw, command: cmd, tier: 2, impactScope: 'unknown-command', rule: 'tier2:awk-system', reason: '`awk` invoking `system()` requires review.', usesInternet: false, patternKey: 'bash:awk-system' }
    }
    return {
      raw,
      command: cmd,
      tier: hasWorkspaceRedirect ? 1 : 0,
      impactScope: hasWorkspaceRedirect ? 'workspace' : 'read-only',
      rule: hasWorkspaceRedirect ? 'tier1:workspace-redirect' : 'tier0:read-only-shell',
      reason: 'Read-only text processing (`awk`).',
      usesInternet: false,
    }
  }

  // Safe workspace file operations (`mkdir`, `touch`, `cp`, `mv`, `rmdir`) after checking protected/external paths!
  if (TIER1_WORKSPACE_FILE_OPS.has(cmd)) {
    const fileArgs = args.filter(arg => !arg.startsWith('-'))
    for (const target of fileArgs) {
      const guard = inspectPathGuardrail(target, writeRoots, 'write')
      if (guard !== undefined && guard.tier >= 3) {
        return guardedWrite(raw, cmd, guard)
      }
    }
    return {
      raw,
      command: cmd,
      tier: 1,
      impactScope: 'workspace',
      rule: `tier1:workspace-op:${cmd}`,
      reason: `Reversible workspace file operation ('${cmd}').`,
      usesInternet: false,
    }
  }

  // Read-only shell inspection tools (`ls`, `pwd`, `echo`, `cat`, `head`, `tail`, `wc`, `rg`, `fd`, etc.).
  if (TIER0_SHELL_COMMANDS.has(cmd)) {
    return {
      raw,
      command: cmd,
      tier: hasWorkspaceRedirect ? 1 : 0,
      impactScope: hasWorkspaceRedirect ? 'workspace' : 'read-only',
      rule: hasWorkspaceRedirect ? 'tier1:workspace-redirect' : 'tier0:read-only-shell',
      reason: hasWorkspaceRedirect ? `Redirects output of '${cmd}' into a workspace file.` : `Read-only inspection command ('${cmd}').`,
      usesInternet: false,
    }
  }

  // Network CLI tools (`curl`, `wget`, `ssh`, `scp`, `rsync`, etc.).
  if (NETWORK_CLI_COMMANDS.has(cmd)) {
    const host = firstHostInArgs(args)
    const patternKey = host === undefined ? `bash:${cmd}` : `bash:${cmd}:${host}`
    return {
      raw,
      command: cmd,
      tier: 2,
      impactScope: 'network-write',
      rule: `tier2:network-cli:${cmd}`,
      reason: `Network command '${cmd}'${host === undefined ? '' : ` targeting ${host}`} requires review.`,
      usesInternet: true,
      patternKey,
    }
  }

  // Fallback check against broad risky shell regexes (for example custom `./deploy.sh` scripts).
  if (isRiskyShellCommand(raw)) {
    return {
      raw,
      command: cmd,
      tier: 3,
      impactScope: 'merge-deploy',
      rule: 'tier3:risky-shell-pattern',
      reason: `High-impact command '${cmd}' requires human confirmation.`,
      usesInternet: false,
    }
  }

  // Unknown shell commands / custom scripts -> Tier 2 (ambiguous / moderate)!
  return {
    raw,
    command: cmd,
    tier: 2,
    impactScope: 'unknown-command',
    rule: 'tier2:unknown-shell-command',
    reason: `Unrecognized shell command '${cmd}' requires review before automatic execution.`,
    usesInternet: false,
    patternKey: `bash:${cmd}`,
  }
}

/** Classify a `git` shell segment after stripping global git flags. */
function classifyGitSegment(
  raw: string,
  args: readonly string[],
  writeRoots: readonly string[],
  hasWorkspaceRedirect: boolean,
): ShellSegmentAssessment {
  let idx = 0
  while (idx < args.length) {
    const arg = args[idx]
    if (arg === undefined) break
    if (arg === '-C' || arg === '-c' || arg === '--git-dir' || arg === '--work-tree' || arg === '--namespace') {
      const gitDirArg = args[idx + 1]
      if (arg === '-C' && gitDirArg !== undefined && !isWithinRoots(writeRoots, gitDirArg)) {
        return {
          raw,
          command: 'git',
          tier: 3,
          impactScope: 'external-file',
          rule: 'tier3:git-outside-workspace',
          reason: `Running git against external directory '${gitDirArg}' requires human confirmation.`,
          usesInternet: false,
          protectedPath: gitDirArg,
        }
      }
      idx += 2
      continue
    }
    if (arg.startsWith('-')) {
      idx += 1
      continue
    }
    break
  }
  const sub = args[idx]?.toLowerCase() ?? ''
  const subArgs = args.slice(idx + 1)

  if (sub === 'push') {
    const force = hasFlag(subArgs, ['f'], ['--force', '--force-with-lease'])
    return {
      raw,
      command: 'git push',
      tier: 3,
      impactScope: force ? 'git-history' : 'merge-deploy',
      rule: force ? 'tier3:git-force-push' : 'tier3:git-push',
      reason: force ? 'Force-pushing git history requires human confirmation.' : 'Pushing commits to a remote repository requires human confirmation.',
      usesInternet: true,
    }
  }
  if (sub === 'reset' && subArgs.includes('--hard')) {
    return { raw, command: 'git reset --hard', tier: 3, impactScope: 'git-history', rule: 'tier3:git-reset-hard', reason: 'Destructive `git reset --hard` discards uncommitted work and requires human confirmation.', usesInternet: false }
  }
  if (sub === 'clean' && hasFlag(subArgs, ['f'], ['--force'])) {
    return { raw, command: 'git clean -f', tier: 3, impactScope: 'destructive-shell', rule: 'tier3:git-clean-force', reason: 'Destructive `git clean -f` permanently removes untracked files and requires human confirmation.', usesInternet: false }
  }
  if (sub === 'branch' && (subArgs.includes('-D') || subArgs.includes('--delete') && subArgs.includes('--force'))) {
    return { raw, command: 'git branch -D', tier: 3, impactScope: 'git-history', rule: 'tier3:git-branch-force-delete', reason: 'Force-deleting a git branch requires human confirmation.', usesInternet: false }
  }
  if (sub === 'checkout' && subArgs.includes('--') && subArgs.includes('.')) {
    return { raw, command: 'git checkout -- .', tier: 3, impactScope: 'git-history', rule: 'tier3:git-discard-all', reason: 'Discarding all working-tree changes (`git checkout -- .`) requires human confirmation.', usesInternet: false }
  }
  if (sub === 'filter-branch' || sub === 'filter-repo') {
    return { raw, command: `git ${sub}`, tier: 3, impactScope: 'git-history', rule: 'tier3:git-history-rewrite', reason: `Rewriting git history ('git ${sub}') requires human confirmation.`, usesInternet: false }
  }
  if (GIT_READ_ONLY_SUBCOMMANDS.has(sub)) {
    return {
      raw,
      command: `git ${sub}`,
      tier: hasWorkspaceRedirect ? 1 : 0,
      impactScope: hasWorkspaceRedirect ? 'workspace' : 'read-only',
      rule: hasWorkspaceRedirect ? 'tier1:workspace-redirect' : 'tier0:git-read',
      reason: `Read-only git inspection ('git ${sub}').`,
      usesInternet: false,
    }
  }
  if (sub === 'branch' && !hasFlag(subArgs, ['d', 'D', 'm', 'M', 'c', 'C'], ['--delete', '--move', '--copy'])) {
    return { raw, command: 'git branch', tier: hasWorkspaceRedirect ? 1 : 0, impactScope: hasWorkspaceRedirect ? 'workspace' : 'read-only', rule: 'tier0:git-read', reason: 'Read-only git branch listing.', usesInternet: false }
  }
  if (sub === 'tag' && !hasFlag(subArgs, ['d', 'f'], ['--delete', '--force']) && (subArgs.length === 0 || hasFlag(subArgs, ['l'], ['--list']))) {
    return { raw, command: 'git tag', tier: hasWorkspaceRedirect ? 1 : 0, impactScope: hasWorkspaceRedirect ? 'workspace' : 'read-only', rule: 'tier0:git-read', reason: 'Read-only git tag listing.', usesInternet: false }
  }
  if (sub === 'remote' && (subArgs.length === 0 || subArgs.every(a => a === '-v' || a === '--verbose' || a === 'show'))) {
    return { raw, command: 'git remote', tier: hasWorkspaceRedirect ? 1 : 0, impactScope: hasWorkspaceRedirect ? 'workspace' : 'read-only', rule: 'tier0:git-read', reason: 'Read-only git remote listing.', usesInternet: false }
  }
  if (sub === 'config' && hasFlag(subArgs, ['l'], ['--list', '--get', '--get-all', '--get-regexp'])) {
    return { raw, command: 'git config', tier: 0, impactScope: 'read-only', rule: 'tier0:git-read', reason: 'Read-only git config lookup.', usesInternet: false }
  }
  if (sub === 'config') {
    return { raw, command: 'git config', tier: 3, impactScope: 'protected-path', rule: 'tier3:git-config-write', reason: 'Modifying git configuration requires human confirmation.', usesInternet: false, protectedPath: '.git/config' }
  }
  if (GIT_SAFE_LOCAL_SUBCOMMANDS.has(sub) || (sub === 'checkout' && !subArgs.includes('--'))) {
    return { raw, command: `git ${sub}`, tier: 1, impactScope: 'dev-command', rule: 'tier1:git-local', reason: `Reversible local git operation ('git ${sub}').`, usesInternet: false }
  }
  if (sub === 'stash' && !subArgs.some(a => a === 'drop' || a === 'clear')) {
    return { raw, command: 'git stash', tier: 1, impactScope: 'dev-command', rule: 'tier1:git-local', reason: 'Reversible local git stash operation.', usesInternet: false }
  }
  if (sub === 'fetch' || sub === 'pull' || sub === 'clone' || sub === 'ls-remote') {
    return {
      raw,
      command: `git ${sub}`,
      tier: 2,
      impactScope: 'network-write',
      rule: `tier2:git-network:${sub}`,
      reason: `Network git command ('git ${sub}') requires review.`,
      usesInternet: true,
      patternKey: `bash:git ${sub}`,
    }
  }
  return {
    raw,
    command: `git ${sub}`.trim(),
    tier: 2,
    impactScope: 'git-history',
    rule: `tier2:git:${sub || 'unknown'}`,
    reason: `Git operation ('git ${sub}') requires review.`,
    usesInternet: false,
    patternKey: `bash:git ${sub}`.trim(),
  }
}

/** Classify a JS/TS package-manager command (`pnpm`, `npm`, `yarn`, `bun`, `npx`, `pnpx`, `bunx`). */
function classifyPackageManagerSegment(
  raw: string,
  cmd: string,
  args: readonly string[],
  writeRoots: readonly string[],
  depth: number,
): ShellSegmentAssessment {
  // Skip global flags like `--filter <pkg>` or `--dir <dir>`.
  let idx = 0
  while (idx < args.length) {
    const flag = args[idx]
    if (flag === undefined || !flag.startsWith('-')) break
    idx += (flag === '--filter' || flag === '-F' || flag === '--dir' || flag === '-C' || flag === '--prefix') ? 2 : 1
  }
  const sub = args[idx]?.toLowerCase() ?? ''
  const rest = args.slice(idx + 1)

  if (sub === 'publish') {
    return { raw, command: `${cmd} publish`, tier: 3, impactScope: 'merge-deploy', rule: 'tier3:package-publish', reason: `Publishing a package ('${cmd} publish') requires human confirmation.`, usesInternet: true }
  }
  if ((cmd === 'npx' || cmd === 'pnpx' || cmd === 'bunx') && sub.length > 0) {
    if (TIER1_DEV_RUNNERS.has(sub)) {
      return { raw, command: `${cmd} ${sub}`, tier: 1, impactScope: 'dev-command', rule: 'tier1:dev-command', reason: `Routine dev tool execution ('${cmd} ${sub}').`, usesInternet: false }
    }
    return { raw, command: `${cmd} ${sub}`, tier: 2, impactScope: 'package-install', rule: 'tier2:npx-exec', reason: `Running external package binary ('${cmd} ${sub}') requires review.`, usesInternet: true, patternKey: `bash:${cmd} ${sub}` }
  }
  if (sub === 'exec' && rest.length > 0 && depth < 3) {
    return classifyShellSegment(rest.join(' '), writeRoots, depth + 1)
  }
  if (sub === 'run' || sub === 'run-script') {
    const scriptName = rest.find(arg => !arg.startsWith('-')) ?? ''
    if (HIGH_RISK_SCRIPT_KEYWORDS.test(scriptName)) {
      return { raw, command: `${cmd} run ${scriptName}`, tier: 3, impactScope: 'merge-deploy', rule: 'tier3:package-script-deploy', reason: `High-impact package script ('${cmd} run ${scriptName}') requires human confirmation.`, usesInternet: false }
    }
    return { raw, command: `${cmd} run ${scriptName}`.trim(), tier: 1, impactScope: 'dev-command', rule: 'tier1:dev-command', reason: `Routine workspace package script ('${cmd} run ${scriptName}').`, usesInternet: false }
  }
  if (SAFE_PM_SUBCOMMANDS.has(sub)) {
    return { raw, command: `${cmd} ${sub}`, tier: 1, impactScope: 'dev-command', rule: 'tier1:dev-command', reason: `Routine package manager dev command ('${cmd} ${sub}').`, usesInternet: false }
  }
  if (INSTALL_PM_SUBCOMMANDS.has(sub) || sub === '') {
    return {
      raw,
      command: `${cmd} ${sub || 'install'}`,
      tier: 2,
      impactScope: 'package-install',
      rule: 'tier2:package-install',
      reason: `Installing or modifying dependencies ('${cmd} ${sub || 'install'}') requires review.`,
      usesInternet: true,
      patternKey: `bash:${cmd} ${sub || 'install'}`,
    }
  }
  // Treat custom workspace script shorthand (for example `pnpm typecheck` or `yarn lint`) as Tier 1 unless high-risk.
  if (HIGH_RISK_SCRIPT_KEYWORDS.test(sub)) {
    return { raw, command: `${cmd} ${sub}`, tier: 3, impactScope: 'merge-deploy', rule: 'tier3:package-script-deploy', reason: `High-impact package script ('${cmd} ${sub}') requires human confirmation.`, usesInternet: false }
  }
  return { raw, command: `${cmd} ${sub}`, tier: 1, impactScope: 'dev-command', rule: 'tier1:dev-command', reason: `Workspace script ('${cmd} ${sub}').`, usesInternet: false }
}

/**
 * Analyze a full compound shell command (splitting `&&`, `||`, `;`, `|`, subshells `$()`, backticks,
 * and process substitutions) and return the highest-risk verdict across all segments.
 * @param command - raw shell command string.
 * @param writeRoots - permitted workspace roots.
 * @param depth - recursion guard depth.
 * @returns aggregated shell risk assessment with every analyzed segment.
 */
export function analyzeShellCommand(
  command: string,
  writeRoots: readonly string[],
  depth = 0,
): {
  readonly tier: RiskTier
  readonly impactScope: RiskImpactScope
  readonly rule: string
  readonly reason: string
  readonly usesInternet: boolean
  readonly patternKey?: string
  readonly protectedPath?: string
  readonly segments: readonly ShellSegmentAssessment[]
} {
  const { segments, subshells } = splitShellCommand(command)
  const assessments: ShellSegmentAssessment[] = []

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    if (seg === undefined) continue
    const segAssessment = classifyShellSegment(seg.raw, writeRoots, depth)
    assessments.push(segAssessment)

    // Detect piped remote execution (`curl ... | sh`, `wget ... | bash`, `base64 -d | sh`, `curl ... | xargs sh`).
    const nextSeg = seg.pipedToNext ? segments[i + 1] : undefined
    if (nextSeg !== undefined) {
      const prevTokens = unwrapCommandTokens(tokenizeShellSegment(seg.raw).tokens)
      const nextTokens = unwrapCommandTokens(tokenizeShellSegment(nextSeg.raw).tokens)
      const nextExecsShell = SHELL_INTERPRETER_COMMANDS.has(nextTokens.command)
        || (nextTokens.command === 'xargs' && nextTokens.args.some(a => SHELL_INTERPRETER_COMMANDS.has(basename(a).toLowerCase())))
      if (DOWNLOADER_COMMANDS.has(prevTokens.command) && nextExecsShell) {
        assessments.push({
          raw: `${seg.raw} | ${nextSeg.raw}`,
          command: `${prevTokens.command} | ${nextTokens.command}`,
          tier: 3,
          impactScope: 'remote-exec',
          rule: 'tier3:piped-remote-exec',
          reason: `Piped remote script execution ('${prevTokens.command} | ${nextTokens.command}') requires human confirmation.`,
          usesInternet: true,
        })
      }
      if (prevTokens.command === 'base64' && hasFlag(prevTokens.args, ['d', 'D'], ['--decode']) && nextExecsShell) {
        assessments.push({
          raw: `${seg.raw} | ${nextSeg.raw}`,
          command: `base64 -d | ${nextTokens.command}`,
          tier: 3,
          impactScope: 'remote-exec',
          rule: 'tier3:obfuscated-pipe-exec',
          reason: 'Executing decoded base64 payload in a shell requires human confirmation.',
          usesInternet: false,
        })
      }
    }
  }

  // Recursively evaluate subshells (`$(...)`, backticks, `<(...)`, `>(...)`).
  if (depth < 3) {
    for (const sub of subshells) {
      const subResult = analyzeShellCommand(sub, writeRoots, depth + 1)
      assessments.push(...subResult.segments)
      // Detect `bash <(curl ...)` or `sh -c "$(curl ...)"` remote execution patterns.
      const subHasDownloader = subResult.segments.some(s => DOWNLOADER_COMMANDS.has(s.command))
      const outerHasShell = assessments.some(s => SHELL_INTERPRETER_COMMANDS.has(s.command) || s.command.endsWith(' -c'))
      if (subHasDownloader && outerHasShell) {
        assessments.push({
          raw: sub,
          command: 'subshell-remote-exec',
          tier: 3,
          impactScope: 'remote-exec',
          rule: 'tier3:subshell-remote-exec',
          reason: 'Executing downloaded remote payload via command or process substitution requires human confirmation.',
          usesInternet: true,
        })
      }
    }
  }

  const [firstAssessment, ...restAssessments] = assessments
  if (firstAssessment === undefined) {
    return {
      tier: 0,
      impactScope: 'read-only',
      rule: 'tier0:shell-empty',
      reason: 'Empty shell command.',
      usesInternet: false,
      segments: [],
    }
  }

  // Highest tier wins across all segments; ties keep the first highest-tier finding.
  let highest = firstAssessment
  for (const item of restAssessments) {
    if (item.tier > highest.tier) highest = item
  }
  const anyInternet = assessments.some(item => item.usesInternet)
  return {
    tier: highest.tier,
    impactScope: highest.impactScope,
    rule: highest.rule,
    reason: highest.reason,
    usesInternet: anyInternet,
    ...(highest.patternKey === undefined ? {} : { patternKey: highest.patternKey }),
    ...(highest.protectedPath === undefined ? {} : { protectedPath: highest.protectedPath }),
    segments: assessments,
  }
}

/**
 * Match a value against a glob (`*` / `?`) or prefix pattern without regular-expression backtracking.
 * @param pattern - glob or prefix pattern.
 * @param value - candidate string (tool name, command, path, or host).
 * @returns true when `value` matches `pattern`.
 */
export function matchesPolicyPattern(pattern: string, value: string): boolean {
  const cleanPattern = pattern.trim()
  if (cleanPattern === '' || cleanPattern === '*') return true
  const lowerPattern = cleanPattern.toLowerCase()
  const lowerValue = value.trim().toLowerCase()
  if (!lowerPattern.includes('*') && !lowerPattern.includes('?')) {
    return lowerValue === lowerPattern
      || lowerValue.startsWith(`${lowerPattern} `)
      || lowerValue.startsWith(`${lowerPattern}/`)
      || lowerValue.startsWith(`${lowerPattern}:`)
  }
  // Iterative two-pointer glob matcher (`*` matches any sequence, `?` matches one char).
  let p = 0
  let v = 0
  let starIdx = -1
  let matchIdx = 0
  while (v < lowerValue.length) {
    if (p < lowerPattern.length && (lowerPattern[p] === '?' || lowerPattern[p] === lowerValue[v])) {
      p += 1
      v += 1
    } else if (p < lowerPattern.length && lowerPattern[p] === '*') {
      starIdx = p
      matchIdx = v
      p += 1
    } else if (starIdx !== -1) {
      p = starIdx + 1
      matchIdx += 1
      v = matchIdx
    } else {
      return false
    }
  }
  while (p < lowerPattern.length && lowerPattern[p] === '*') p += 1
  return p === lowerPattern.length
}

/** Extract searchable target strings (command, path, URL, host, patternKey) for rule matching. */
function targetStringsOf(input: RiskAssessmentInput, assessment: RiskAssessment): readonly string[] {
  const targets = new Set<string>()
  const cmd = shellCommandOf(input.toolName, input.arguments)
  if (cmd !== undefined) targets.add(cmd)
  for (const key of ['file_path', 'path', 'workdir', 'url', 'targetUrl', 'href', 'action']) {
    const value = stringArg(input.arguments, key)
    if (value !== undefined && value.trim().length > 0) {
      targets.add(value)
      const parsed = classifyUrl(value)
      if (parsed.host !== undefined) targets.add(parsed.host)
    }
  }
  if (assessment.patternKey !== undefined) targets.add(assessment.patternKey)
  return [...targets]
}

/** Build localized Chinese summary matching an assessment's impact scope. */
function zhSummaryForScope(scope: RiskImpactScope, toolName: string, detail?: string): string {
  const suffix = detail === undefined ? '' : `（${detail}）`
  switch (scope) {
    case 'read-only': return `只读操作「${toolName}」${suffix}。`
    case 'workspace': return `工作区文件修改「${toolName}」${suffix}需要确认。`
    case 'dev-command': return `开发/测试命令「${toolName}」${suffix}需要确认。`
    case 'web-read': return `联网读取「${toolName}」${suffix}需要确认。`
    case 'external-file': return `检测到工作区外部文件写入（${toolName}）${suffix}，需要人工确认。`
    case 'protected-path': return `检测到受保护目录修改（${toolName}）${suffix}，需要人工确认。`
    case 'credentials': return `检测到凭据或敏感密钥访问（${toolName}）${suffix}，需要人工确认。`
    case 'network-write': return `检测到网络请求或远程写入（${toolName}）${suffix}，需要人工确认。`
    case 'package-install': return `检测到依赖包安装或变更（${toolName}）${suffix}，需要人工确认。`
    case 'config-mutation': return `检测到 CI、锁文件或关键配置修改（${toolName}）${suffix}，需要人工确认。`
    case 'external-mcp': return `检测到外部 MCP 工具写入（${toolName}）${suffix}，需要人工确认。`
    case 'browser-mutation': return `检测到外部网站浏览器交互操作（${toolName}）${suffix}，需要人工确认。`
    case 'destructive-shell': return `检测到破坏性或递归删除命令（${toolName}）${suffix}，需要人工确认。`
    case 'privilege-escalation': return `检测到提权或危险权限修改命令（${toolName}）${suffix}，需要人工确认。`
    case 'remote-exec': return `检测到远程脚本管道执行或混淆载荷（${toolName}）${suffix}，需要人工确认。`
    case 'git-history': return `检测到不可逆 Git 历史或工作树重写（${toolName}）${suffix}，需要人工确认。`
    case 'external-send': return `检测到对外发送操作（${toolName}）${suffix}，需要人工确认。`
    case 'merge-deploy': return `检测到合并、推送、发布或部署操作（${toolName}）${suffix}，需要人工确认。`
    case 'spend': return `检测到费用支出相关操作（${toolName}）${suffix}，需要人工确认。`
    case 'workforce': return `检测到组织或智能体编制变更（${toolName}）${suffix}，需要人工确认。`
    case 'unknown-command': return `检测到未识别的命令或脚本（${toolName}）${suffix}，需要人工确认。`
  }
}

/**
 * Deterministic 4-tier risk classifier and smart auto-approval engine.
 * Holds static custom rules, session-scoped remembered Tier 2 patterns, and per-session audit logs.
 */
export class RiskPolicyEvaluator {
  private readonly staticRules: RiskRule[]
  private readonly remembered = new Map<string, Set<string>>()
  private readonly audits = new Map<string, RiskAuditEntry[]>()
  private readonly globalAudits: RiskAuditEntry[] = []
  private readonly maxAuditEntries: number
  private readonly maxGlobalAuditEntries: number
  private readonly retainAuditsOnDispose: boolean
  private readonly now: () => number
  private readonly onAudit?: ((entry: RiskAuditEntry) => void) | undefined

  /** @param options - static rules, audit retention ceiling, clock, durable hydration, and optional audit observer. */
  constructor(options: RiskPolicyEvaluatorOptions = {}) {
    this.staticRules = [...(options.rules ?? [])]
    this.maxAuditEntries = options.maxAuditEntriesPerSession ?? DEFAULT_MAX_AUDIT_ENTRIES
    this.maxGlobalAuditEntries = options.maxGlobalAuditEntries ?? DEFAULT_MAX_GLOBAL_AUDIT_ENTRIES
    this.retainAuditsOnDispose = options.retainAuditsOnDispose === true
    this.now = options.now ?? (() => Date.now())
    this.onAudit = options.onAudit
    if (options.initialAuditEntries !== undefined) {
      for (const entry of options.initialAuditEntries) {
        this.appendAuditToMemory(entry)
      }
    }
  }

  /**
   * Add a static rule dynamically at runtime.
   * @param rule - rule to register.
   * @returns an idempotent disposer that removes this rule.
   */
  addRule(rule: RiskRule): () => void {
    this.staticRules.push(rule)
    return () => {
      const idx = this.staticRules.indexOf(rule)
      if (idx >= 0) this.staticRules.splice(idx, 1)
    }
  }

  /**
   * Remember an approved Tier 2 pattern for one session so repeated safe calls do not re-prompt.
   * Tier 3 actions are never bypassed by remembered patterns.
   * @param sessionId - owning Session id.
   * @param pattern - canonical pattern key or glob pattern (for example `bash:npm install` or `web_fetch:api.example.com`).
   */
  rememberPattern(sessionId: string, pattern: string): void {
    const trimmed = pattern.trim()
    if (trimmed.length === 0) return
    const bucket = this.remembered.get(sessionId) ?? new Set<string>()
    bucket.add(trimmed)
    this.remembered.set(sessionId, bucket)
  }

  /**
   * Drop the patterns remembered for one session.
   * @param sessionId - owning Session id.
   */
  forgetPatterns(sessionId: string): void {
    this.remembered.delete(sessionId)
  }

  /**
   * List remembered patterns for one session.
   * @param sessionId - owning Session id.
   * @returns remembered pattern strings.
   */
  rememberedPatterns(sessionId: string): readonly string[] {
    return [...(this.remembered.get(sessionId) ?? [])]
  }

  /**
   * Check whether a Tier 2 assessment matches a remembered pattern for `sessionId`.
   * @param sessionId - owning Session id.
   * @param input - tool call details.
   * @param assessment - computed risk assessment.
   * @returns the matched pattern string, or undefined when none matches.
   */
  matchRemembered(sessionId: string, input: RiskAssessmentInput, assessment: RiskAssessment): string | undefined {
    if (assessment.tier >= 3) return undefined
    const bucket = this.remembered.get(sessionId)
    if (bucket === undefined || bucket.size === 0) return undefined
    const targets = targetStringsOf(input, assessment)
    for (const pattern of bucket) {
      if (assessment.patternKey !== undefined && matchesPolicyPattern(pattern, assessment.patternKey)) return pattern
      if (matchesPolicyPattern(pattern, `tool:${input.toolName}`)) return pattern
      if (targets.some(target => matchesPolicyPattern(pattern, target))) return pattern
    }
    return undefined
  }

  /**
   * Read the structured risk audit trail recorded for one session.
   * @param sessionId - Session id.
   * @returns audit entries in chronological order.
   */
  auditLog(sessionId: string): readonly RiskAuditEntry[] {
    return [...(this.audits.get(sessionId) ?? [])]
  }

  /**
   * Read the bounded global risk audit trail across sessions (including entries hydrated from durable storage).
   * @param filter - optional sessionId, residentId, or tail limit filter.
   * @returns matching audit entries in chronological order.
   */
  allAuditLog(filter?: {
    readonly sessionId?: SessionId | undefined
    readonly residentId?: ResidentId | undefined
    readonly limit?: number | undefined
  }): readonly RiskAuditEntry[] {
    let items = this.globalAudits
    if (filter?.sessionId !== undefined || filter?.residentId !== undefined) {
      items = items.filter(entry =>
        (filter.sessionId === undefined || entry.sessionId === filter.sessionId)
        && (filter.residentId === undefined || entry.residentId === filter.residentId))
    }
    if (filter?.limit !== undefined && filter.limit >= 0 && items.length > filter.limit) {
      return items.slice(items.length - filter.limit)
    }
    return [...items]
  }

  /**
   * Release per-session remembered patterns (and in-memory audit records unless durably retained) when a session disposes.
   * @param sessionId - disposed Session id.
   */
  disposeSession(sessionId: string): void {
    this.remembered.delete(sessionId)
    if (!this.retainAuditsOnDispose) {
      this.audits.delete(sessionId)
    }
  }

  /**
   * Classify a tool call onto the 4-tier risk ladder (Tier 0–3) deterministically.
   * An undisclosed shell command or fetch URL is a reviewable risk when no higher tier applies.
   * @param input - tool name, arguments, workspace roots, optional definition, and action class.
   * @returns structured {@link RiskAssessment}.
   */
  assess(input: RiskAssessmentInput): RiskAssessment {
    const { toolName, writeRoots, actionClass, stage2PolicyKind } = input

    // 1. Explicit safety floor on shell commands (Tier 3 critical).
    const shellCommand = shellCommandOf(toolName, input.arguments)
    const safetyHit = safetyFloorVerdict(shellCommand)
    if (safetyHit !== undefined) {
      const reason = `Catastrophic command blocked by safety floor (${safetyHit.label}).`
      return {
        tier: 3,
        riskLevel: 'critical',
        impactScope: 'destructive-shell',
        rule: `safety-floor:${safetyHit.rule}`,
        reason,
        displayReason: localizedReason(reason, `安全底线阻止了灾难性命令（${safetyHit.label}）。`),
        usesInternet: false,
      }
    }

    // 2. Explicit `never` or `sensitive` Stage 2 classes, and hard-escalated charter classes.
    if (stage2PolicyKind === 'never') {
      const reason = `Action class '${actionClass ?? toolName}' is never executed automatically by an agent.`
      return {
        tier: 3,
        riskLevel: 'critical',
        impactScope: 'spend',
        rule: `never-class:${actionClass ?? toolName}`,
        reason,
        displayReason: localizedReason(reason, `操作类别「${actionClass ?? toolName}」禁止智能体自动执行。`),
        usesInternet: false,
      }
    }

    // 3. Scope violation already established by caller.
    if (input.scopeViolationReason !== undefined) {
      const reason = input.scopeViolationReason
      return {
        tier: 3,
        riskLevel: 'high',
        impactScope: 'external-file',
        rule: 'tier3:scope-violation',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('external-file', toolName)),
        usesInternet: false,
      }
    }

    // 4. Shell commands (`bash`, `pwsh`, `terminal_send`).
    if (SHELL_TOOLS.has(toolName)) {
      const workdir = stringArg(input.arguments, 'workdir')
      if (workdir !== undefined) {
        const wdGuard = inspectPathGuardrail(workdir, writeRoots, 'write')
        if (wdGuard !== undefined && wdGuard.tier >= 3) {
          return {
            tier: 3,
            riskLevel: 'high',
            impactScope: wdGuard.impactScope,
            rule: wdGuard.rule,
            reason: wdGuard.reason,
            displayReason: localizedReason(wdGuard.reason, wdGuard.zhReason),
            usesInternet: false,
            ...(wdGuard.protectedPath === undefined ? {} : { protectedPath: wdGuard.protectedPath }),
          }
        }
      }
      if (shellCommand === undefined) {
        const reason = `Command text is unavailable for '${toolName}'.`
        return {
          tier: 2,
          riskLevel: 'medium',
          impactScope: 'unknown-command',
          rule: 'tier2:missing-shell-command',
          reason,
          displayReason: localizedReason(reason, zhSummaryForScope('unknown-command', toolName)),
          usesInternet: false,
        }
      }
      const analyzed = analyzeShellCommand(shellCommand, writeRoots)
      return {
        tier: analyzed.tier,
        riskLevel: riskLevelForTier(analyzed.tier),
        impactScope: analyzed.impactScope,
        rule: analyzed.rule,
        reason: analyzed.reason,
        displayReason: localizedReason(analyzed.reason, zhSummaryForScope(analyzed.impactScope, toolName, analyzed.protectedPath)),
        usesInternet: analyzed.usesInternet,
        ...(analyzed.patternKey === undefined ? {} : { patternKey: analyzed.patternKey }),
        ...(analyzed.protectedPath === undefined ? {} : { protectedPath: analyzed.protectedPath }),
        shellSegments: analyzed.segments,
      }
    }

    // 5. File write/edit tools (`write`, `edit`, `str_replace_editor`).
    if (FILE_WRITE_TOOLS.has(toolName) || toolName === 'str_replace_editor') {
      const editorCommand = toolName === 'str_replace_editor' ? stringArg(input.arguments, 'command') : undefined
      const pathKey = toolName === 'str_replace_editor' ? 'path' : 'file_path'
      const targetPath = stringArg(input.arguments, pathKey)
      if (toolName === 'str_replace_editor' && editorCommand === 'view') {
        if (targetPath !== undefined) {
          const readGuard = inspectPathGuardrail(targetPath, writeRoots, 'read')
          if (readGuard !== undefined) {
            return guardedRead(readGuard)
          }
        }
        const reason = `Read-only file view (${toolName}).`
        return {
          tier: 0,
          riskLevel: 'low',
          impactScope: 'read-only',
          rule: 'tier0:read-only-tool',
          reason,
          displayReason: localizedReason(reason, zhSummaryForScope('read-only', toolName)),
          usesInternet: false,
        }
      }
      if (targetPath === undefined) {
        const reason = `Write target path is missing for '${toolName}'.`
        return {
          tier: 3,
          riskLevel: 'high',
          impactScope: 'external-file',
          rule: 'tier3:missing-write-path',
          reason,
          displayReason: localizedReason(reason, zhSummaryForScope('external-file', toolName)),
          usesInternet: false,
        }
      }
      const guard = inspectPathGuardrail(targetPath, writeRoots, 'write')
      if (guard !== undefined) {
        return {
          tier: guard.tier,
          riskLevel: riskLevelForTier(guard.tier),
          impactScope: guard.impactScope,
          rule: guard.rule,
          reason: guard.reason,
          displayReason: localizedReason(guard.reason, guard.zhReason),
          usesInternet: false,
          ...(guard.tier === 2 ? { patternKey: `${toolName}:${targetPath}` } : {}),
          ...(guard.protectedPath === undefined ? {} : { protectedPath: guard.protectedPath }),
        }
      }
      const reason = `Reversible edit inside workspace ('${targetPath}').`
      return {
        tier: 1,
        riskLevel: 'low',
        impactScope: 'workspace',
        rule: 'tier1:workspace-edit',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('workspace', toolName, targetPath)),
        usesInternet: false,
      }
    }

    // 6. Local read tools (`read`, `read_image`, `grep`, `glob`, `look`, `workspace_list/get/schema/activity`).
    if (TIER0_LOCAL_READ_TOOLS.has(toolName)) {
      const readPath = stringArg(input.arguments, 'file_path') ?? stringArg(input.arguments, 'path')
      if (readPath !== undefined) {
        const readGuard = inspectPathGuardrail(readPath, writeRoots, 'read')
        if (readGuard !== undefined) {
          return guardedRead(readGuard)
        }
      }
      const reason = `Read-only workspace inspection ('${toolName}').`
      return {
        tier: 0,
        riskLevel: 'low',
        impactScope: 'read-only',
        rule: 'tier0:read-only-tool',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('read-only', toolName)),
        usesInternet: false,
      }
    }

    // 7. Read-only search / feed / scholar tools (Tier 0, usesInternet = true).
    if (TIER0_INTERNET_READ_TOOLS.has(toolName) || toolName.startsWith('scholar_')) {
      const reason = `Read-only internet search or feed lookup ('${toolName}').`
      return {
        tier: 0,
        riskLevel: 'low',
        impactScope: 'web-read',
        rule: 'tier0:web-search-read',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('web-read', toolName)),
        usesInternet: true,
      }
    }

    // 8. `web_fetch`: GET on public non-internal URL -> Tier 1; non-GET -> Tier 2; internal/metadata SSRF -> Tier 3!
    if (toolName === 'web_fetch') {
      const url = stringArg(input.arguments, 'url')
      if (url === undefined) {
        const reason = `URL is unavailable for '${toolName}'.`
        return {
          tier: 2,
          riskLevel: 'medium',
          impactScope: 'web-read',
          rule: 'tier2:missing-fetch-url',
          reason,
          displayReason: localizedReason(reason, '未提供网址，无法评估该网络请求。'),
          usesInternet: true,
        }
      }
      const method = (stringArg(input.arguments, 'method') ?? 'GET').toUpperCase()
      const urlInfo = classifyUrl(url)
      if (urlInfo.kind === 'metadata-or-private') {
        const reason = `Fetching internal or cloud metadata URL '${url}' requires human confirmation.`
        return {
          tier: 3,
          riskLevel: 'high',
          impactScope: 'credentials',
          rule: 'tier3:internal-url-fetch',
          reason,
          displayReason: localizedReason(reason, zhSummaryForScope('credentials', toolName, urlInfo.host)),
          usesInternet: true,
        }
      }
      if (method !== 'GET' && method !== 'HEAD') {
        const reason = `HTTP ${method} request via '${toolName}'${urlInfo.host === undefined ? '' : ` to ${urlInfo.host}`} performs a network write and requires review.`
        return {
          tier: 2,
          riskLevel: 'medium',
          impactScope: 'network-write',
          rule: 'tier2:web-fetch-write',
          reason,
          displayReason: localizedReason(reason, zhSummaryForScope('network-write', toolName, urlInfo.host)),
          usesInternet: true,
          patternKey: urlInfo.host === undefined ? 'web_fetch:write' : `web_fetch:${urlInfo.host}`,
        }
      }
      const reason = `Read-only HTTP GET fetch${urlInfo.host === undefined ? '' : ` from ${urlInfo.host}`}.`
      return {
        tier: 1,
        riskLevel: 'low',
        impactScope: 'web-read',
        rule: 'tier1:web-fetch-get',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('web-read', toolName, urlInfo.host)),
        usesInternet: urlInfo.kind !== 'local',
      }
    }

    // 9. Browser tools: navigate/snapshot/read -> Tier 1; click/type/submit/evaluate on external sites -> Tier 2.
    if (BROWSER_READ_TOOLS.has(toolName)) {
      const url = stringArg(input.arguments, 'url') ?? stringArg(input.arguments, 'targetUrl')
      const urlInfo = url === undefined ? undefined : classifyUrl(url)
      const external = urlInfo === undefined ? isInternetToolCall(toolName, input.arguments, input.tool) : urlInfo.kind !== 'local'
      const reason = `Read-only browser inspection or navigation ('${toolName}').`
      return {
        tier: 1,
        riskLevel: 'low',
        impactScope: 'web-read',
        rule: 'tier1:browser-read',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('web-read', toolName)),
        usesInternet: external,
      }
    }

    if (BROWSER_MUTATION_TOOLS.has(toolName)) {
      const url = stringArg(input.arguments, 'url') ?? stringArg(input.arguments, 'targetUrl')
      const urlInfo = url === undefined ? undefined : classifyUrl(url)
      if (urlInfo?.kind === 'local') {
        const reason = `Localhost browser interaction ('${toolName}').`
        return {
          tier: 1,
          riskLevel: 'low',
          impactScope: 'dev-command',
          rule: 'tier1:browser-local-interaction',
          reason,
          displayReason: localizedReason(reason, zhSummaryForScope('dev-command', toolName)),
          usesInternet: false,
        }
      }
      const reason = `Interactive browser action ('${toolName}') on an external site requires review.`
      return {
        tier: 2,
        riskLevel: 'medium',
        impactScope: 'browser-mutation',
        rule: 'tier2:browser-mutation',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('browser-mutation', toolName, urlInfo?.host)),
        usesInternet: true,
        patternKey: urlInfo?.host === undefined ? `browser:${toolName}` : `browser:${urlInfo.host}`,
      }
    }

    // 10. Explicit high-risk action classes (`external-send`, `merge-deploy`, `spend`, sensitive Stage 2 classes).
    if (actionClass === 'spend' || actionClass === 'merge-deploy' || stage2PolicyKind === 'sensitive') {
      const scope: RiskImpactScope = actionClass === 'spend'
        ? 'spend'
        : actionClass === 'merge-deploy' || actionClass === 'publish' || actionClass === 'deploy' || actionClass === 'hardware-flash'
          ? 'merge-deploy'
          : actionClass === 'workforce' || actionClass === 'environment-widen' || actionClass === 'environment-destroy' || actionClass === 'capability-install'
            ? 'workforce'
            : 'external-send'
      const reason = `High-impact '${actionClass ?? toolName}' action ('${toolName}') requires human confirmation.`
      return {
        tier: 3,
        riskLevel: 'high',
        impactScope: scope,
        rule: `tier3:action-class:${actionClass ?? toolName}`,
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope(scope, toolName)),
        usesInternet: isInternetToolCall(toolName, input.arguments, input.tool),
      }
    }

    if (actionClass === 'external-send' && input.actionClassFallback !== true && input.isReadOnlyUnattested !== true) {
      const reason = `External send action ('${toolName}') requires human confirmation.`
      return {
        tier: 3,
        riskLevel: 'high',
        impactScope: 'external-send',
        rule: 'tier3:external-send',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('external-send', toolName)),
        usesInternet: true,
      }
    }

    // 11. External MCP/connector tools and unattested tools.
    const isMcp = input.tool?.mcpServer !== undefined || toolName.startsWith('mcp__') || toolName.startsWith('connector_')
    if (input.unattested === true || isMcp) {
      if (input.effect === 'read') {
        const reason = `Read-only external or MCP tool ('${toolName}').`
        return {
          tier: 1,
          riskLevel: 'low',
          impactScope: 'web-read',
          rule: 'tier1:mcp-read',
          reason,
          displayReason: localizedReason(reason, zhSummaryForScope('web-read', toolName)),
          usesInternet: isMcp || isInternetToolCall(toolName, input.arguments, input.tool),
        }
      }
      const reason = `Unattested or external MCP mutation ('${toolName}') requires review.`
      return {
        tier: 2,
        riskLevel: 'medium',
        impactScope: 'external-mcp',
        rule: 'tier2:external-mcp-write',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('external-mcp', toolName)),
        usesInternet: isMcp || isInternetToolCall(toolName, input.arguments, input.tool),
        patternKey: `tool:${toolName}`,
      }
    }

    // 12. Attested read effect or read action class -> Tier 0.
    if (input.effect !== 'write' && (input.effect === 'read' || actionClass === 'read')) {
      const internet = isInternetToolCall(toolName, input.arguments, input.tool)
      const reason = `Read-only tool ('${toolName}').`
      return {
        tier: 0,
        riskLevel: 'low',
        impactScope: internet ? 'web-read' : 'read-only',
        rule: internet ? 'tier0:web-read' : 'tier0:read-only-tool',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope(internet ? 'web-read' : 'read-only', toolName)),
        usesInternet: internet,
      }
    }

    // 13. Routine workspace/task/messaging tools (`todo_write`, `workspace_act`, attested `write-domain`, or attested fallback) -> Tier 1.
    if (
      toolName === 'todo_write'
      || toolName === 'workspace_act'
      || toolName === 'workspace_batch'
      || actionClass === 'write-domain'
      || actionClass === 'task'
      || actionClass === 'message-agent'
      || actionClass === 'message-human'
      || (input.actionClassFallback === true && input.unattested === false)
    ) {
      const reason = `Reversible workspace or task operation ('${toolName}').`
      return {
        tier: 1,
        riskLevel: 'low',
        impactScope: 'workspace',
        rule: 'tier1:workspace-tool',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('workspace', toolName)),
        usesInternet: false,
      }
    }

    if (actionClass === 'workforce') {
      const reason = `Workforce change ('${toolName}') requires human confirmation.`
      return {
        tier: 3,
        riskLevel: 'high',
        impactScope: 'workforce',
        rule: 'tier3:workforce',
        reason,
        displayReason: localizedReason(reason, zhSummaryForScope('workforce', toolName)),
        usesInternet: false,
      }
    }

    // Default conservative classification: Tier 2 moderate/ambiguous.
    const internet = isInternetToolCall(toolName, input.arguments, input.tool)
    const reason = `Tool '${toolName}' has unclassified side effects and requires review.`
    return {
      tier: 2,
      riskLevel: 'medium',
      impactScope: internet ? 'network-write' : 'unknown-command',
      rule: 'tier2:unclassified-tool',
      reason,
      displayReason: localizedReason(reason, zhSummaryForScope(internet ? 'network-write' : 'unknown-command', toolName)),
      usesInternet: internet,
      patternKey: `tool:${toolName}`,
    }
  }

  /**
   * Evaluate a tool invocation under the active permission mode (`ask` / `auto` / `full`),
   * applying static rules, session remembered patterns, and optional contextual review, and
   * recording a structured {@link RiskAuditEntry}.
   * @param params - session/agent identity, mode, assessment input, optional actor label, and contextual reviewer.
   * @returns full {@link RiskPolicyDecision}.
   */
  async evaluate(params: {
    readonly sessionId: SessionId
    readonly residentId?: ResidentId | undefined
    readonly callId?: ToolCallId | undefined
    readonly mode: PermissionMode
    readonly input: RiskAssessmentInput
    readonly actorName?: string | undefined
    readonly agent?: Agent | undefined
    readonly exec?: ToolExecution | undefined
    readonly reviewer?: ContextualRiskReviewer | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<RiskPolicyDecision> {
    const assessment = this.assess(params.input)
    const decorate = (en: string, zh: string): LocalizedRiskReason => localizedReason(en, zh, params.actorName)

    const finalize = (result: Omit<RiskPolicyDecision, 'audit'>): RiskPolicyDecision => {
      const audit: RiskAuditEntry = {
        timestamp: this.now(),
        sessionId: params.sessionId,
        ...(params.residentId === undefined ? {} : { residentId: params.residentId }),
        toolName: params.input.toolName,
        ...(params.callId === undefined ? {} : { callId: params.callId }),
        mode: params.mode,
        tier: assessment.tier,
        riskLevel: result.riskLevel,
        impactScope: result.impactScope,
        decision: result.decision,
        rule: result.rule,
        reason: result.reason,
        ...(result.reviewerOutcome === undefined ? {} : { reviewerOutcome: result.reviewerOutcome }),
      }
      this.recordAudit(audit)
      return { ...result, audit }
    }

    // 1. Safety floor and `never` classes are hard denials in every mode.
    if (assessment.rule.startsWith('safety-floor:') || assessment.rule.startsWith('never-class:')) {
      return finalize({
        action: 'deny',
        decision: 'denied',
        rule: assessment.rule,
        assessment,
        reason: assessment.reason,
        displayReason: decorate(assessment.displayReason.en, assessment.displayReason.zh),
        riskLevel: assessment.riskLevel,
        impactScope: assessment.impactScope,
        source: 'policy',
      })
    }

    // 2. Match static custom rules (`deny` > `ask` > `allow`).
    const matchedStatic = this.matchStaticRule(params.input, assessment)
    if (matchedStatic?.effect === 'deny') {
      const reason = matchedStatic.reason ?? `Blocked by policy deny rule '${matchedStatic.id ?? matchedStatic.tool}'.`
      return finalize({
        action: 'deny',
        decision: 'denied',
        rule: `static-deny:${matchedStatic.id ?? matchedStatic.tool}`,
        assessment,
        reason,
        displayReason: decorate(reason, `策略拒绝规则禁止执行「${params.input.toolName}」：${reason}`),
        riskLevel: 'high',
        impactScope: assessment.impactScope,
        source: 'policy',
      })
    }

    // 3. Mandatory human confirmation classes and static `ask` rules apply in every mode, including `full`.
    if (params.input.stage2PolicyKind === 'sensitive') {
      const cls = params.input.actionClass ?? 'sensitive'
      const reason = `Mandatory human confirmation required for '${params.input.toolName}' (${cls}) in mode '${params.mode}'.`
      return finalize({
        action: 'ask',
        decision: 'escalated',
        rule: `mandatory-human:${cls}`,
        assessment,
        reason,
        displayReason: decorate(reason, `操作「${params.input.toolName}」（${cls}）在任何模式下都必须由人工确认。`),
        riskLevel: 'high',
        impactScope: assessment.impactScope,
        source: 'policy',
      })
    }
    if (matchedStatic?.effect === 'ask') {
      const reason = matchedStatic.reason ?? `Policy rule '${matchedStatic.id ?? matchedStatic.tool}' requires human approval.`
      return finalize({
        action: 'ask',
        decision: 'escalated',
        rule: `static-ask:${matchedStatic.id ?? matchedStatic.tool}`,
        assessment,
        reason,
        displayReason: decorate(reason, `策略规则要求人工确认「${params.input.toolName}」：${reason}`),
        riskLevel: assessment.tier >= 3 ? 'high' : 'medium',
        impactScope: assessment.impactScope,
        source: 'auto-policy',
      })
    }

    // 4. Full access mode runs remaining non-mandatory actions past safety floor / `never` / static `deny`.
    if (params.mode === 'full') {
      return finalize({
        action: 'allow',
        decision: 'auto-approved',
        rule: 'mode:full',
        assessment,
        reason: `Allowed under Full access mode (${assessment.rule}).`,
        displayReason: assessment.displayReason,
        riskLevel: assessment.riskLevel,
        impactScope: assessment.impactScope,
        source: 'policy',
      })
    }

    // 5. Tier 3 always hard-escalates in `ask` and `auto` modes (cannot be silently bypassed by `allow` rules or session memory).
    if (assessment.tier >= 3) {
      return finalize({
        action: 'ask',
        decision: 'escalated',
        rule: `mode:${params.mode}:hard-escalate:${assessment.rule}`,
        assessment,
        reason: assessment.reason,
        displayReason: decorate(assessment.displayReason.en, assessment.displayReason.zh),
        riskLevel: assessment.riskLevel,
        impactScope: assessment.impactScope,
        source: 'auto-policy',
      })
    }

    // 6. Static `allow` rule approves Tier 0–2 without prompting.
    if (matchedStatic?.effect === 'allow') {
      const reason = matchedStatic.reason ?? `Auto-approved by policy rule '${matchedStatic.id ?? matchedStatic.tool}'.`
      return finalize({
        action: 'allow',
        decision: 'auto-approved',
        rule: `static-allow:${matchedStatic.id ?? matchedStatic.tool}`,
        assessment,
        reason,
        displayReason: assessment.displayReason,
        riskLevel: assessment.riskLevel,
        impactScope: assessment.impactScope,
        source: 'auto-policy',
      })
    }

    // 7. `ask` mode ("Ask for approval"): only local Tier 0 reads pass without asking; Tier 0 internet, Tier 1, and Tier 2 prompt.
    if (params.mode === 'ask') {
      if (assessment.tier === 0 && !assessment.usesInternet) {
        return finalize({
          action: 'allow',
          decision: 'auto-approved',
          rule: `mode:ask:${assessment.rule}`,
          assessment,
          reason: assessment.reason,
          displayReason: assessment.displayReason,
          riskLevel: 'low',
          impactScope: assessment.impactScope,
          source: 'auto-policy',
        })
      }
      return finalize({
        action: 'ask',
        decision: 'escalated',
        rule: `mode:ask:${assessment.rule}`,
        assessment,
        reason: assessment.reason,
        displayReason: decorate(assessment.displayReason.en, assessment.displayReason.zh),
        riskLevel: assessment.riskLevel,
        impactScope: assessment.impactScope,
        source: 'auto-policy',
      })
    }

    // 8. `auto` mode ("Approve for me"): Tier 0 & Tier 1 auto-approve silently with structured audit.
    if (assessment.tier <= 1) {
      return finalize({
        action: 'allow',
        decision: 'auto-approved',
        rule: `mode:auto:${assessment.rule}`,
        assessment,
        reason: assessment.reason,
        displayReason: assessment.displayReason,
        riskLevel: 'low',
        impactScope: assessment.impactScope,
        source: 'auto-policy',
      })
    }

    // 9. `auto` mode + Tier 2: check session-remembered patterns first.
    const remembered = this.matchRemembered(params.sessionId, params.input, assessment)
    if (remembered !== undefined) {
      return finalize({
        action: 'allow',
        decision: 'auto-approved',
        rule: `session-remembered:${remembered}`,
        assessment,
        reason: `Auto-approved by session remembered pattern '${remembered}'.`,
        displayReason: assessment.displayReason,
        riskLevel: 'low',
        impactScope: assessment.impactScope,
        source: 'auto-policy',
      })
    }

    // 10. `auto` mode + Tier 2: delegate to contextual reviewer when mounted; fail safe to prompt on deny/uncertain/error!
    if (params.reviewer !== undefined && params.agent !== undefined && params.exec !== undefined) {
      let verdict: ContextualReviewVerdict
      try {
        verdict = await params.reviewer.review({
          agent: params.agent,
          exec: params.exec,
          assessment,
          signal: params.signal ?? params.exec.signal,
        })
      } catch (error: unknown) {
        verdict = {
          decision: 'uncertain',
          risk: 'medium',
          reason: `Contextual reviewer failed: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
      if (verdict.decision === 'allow') {
        return finalize({
          action: 'allow',
          decision: 'auto-approved',
          rule: `auto-review:allow:${verdict.risk}`,
          assessment,
          reason: verdict.reason ?? `Contextual auto-review approved '${params.input.toolName}' (${verdict.risk} risk).`,
          displayReason: assessment.displayReason,
          riskLevel: verdict.risk === 'medium' ? 'medium' : 'low',
          impactScope: assessment.impactScope,
          source: 'auto-review',
          reviewerOutcome: 'allow',
        })
      }
      const escalatedLevel: ApprovalRiskLevel = verdict.risk === 'high' ? 'high' : 'medium'
      const combinedReason = `${assessment.reason} (${verdict.reason})`
      return finalize({
        action: 'ask',
        decision: 'escalated',
        rule: `auto-review:${verdict.decision}`,
        assessment,
        reason: combinedReason,
        displayReason: decorate(
          combinedReason,
          `${zhSummaryForScope(assessment.impactScope, params.input.toolName)} 智能审核说明：${verdict.reason}`,
        ),
        riskLevel: escalatedLevel,
        impactScope: assessment.impactScope,
        source: 'auto-review',
        reviewerOutcome: verdict.decision,
      })
    }

    // 11. Fail-safe Tier 2 escalation when no contextual reviewer is configured.
    return finalize({
      action: 'ask',
      decision: 'escalated',
      rule: `mode:auto:tier2-escalate:${assessment.rule}`,
      assessment,
      reason: assessment.reason,
      displayReason: decorate(assessment.displayReason.en, assessment.displayReason.zh),
      riskLevel: assessment.riskLevel,
      impactScope: assessment.impactScope,
      source: 'auto-policy',
      reviewerOutcome: 'skipped',
    })
  }

  private matchStaticRule(input: RiskAssessmentInput, assessment: RiskAssessment): RiskRule | undefined {
    if (this.staticRules.length === 0) return undefined
    const targets = targetStringsOf(input, assessment)
    let matchedAsk: RiskRule | undefined
    let matchedAllow: RiskRule | undefined
    for (const rule of this.staticRules) {
      if (!matchesPolicyPattern(rule.tool, input.toolName)) continue
      const rulePattern = rule.pattern
      if (rulePattern !== undefined && !targets.some(target => matchesPolicyPattern(rulePattern, target))) continue
      if (rule.effect === 'deny') return rule
      if (rule.effect === 'ask') matchedAsk ??= rule
      else matchedAllow ??= rule
    }
    return matchedAsk ?? matchedAllow
  }

  private appendAuditToMemory(entry: RiskAuditEntry): void {
    const list = this.audits.get(entry.sessionId) ?? []
    list.push(entry)
    if (list.length > this.maxAuditEntries) {
      list.splice(0, list.length - this.maxAuditEntries)
    }
    this.audits.set(entry.sessionId, list)
    this.globalAudits.push(entry)
    if (this.globalAudits.length > this.maxGlobalAuditEntries) {
      this.globalAudits.splice(0, this.globalAudits.length - this.maxGlobalAuditEntries)
    }
  }

  private recordAudit(entry: RiskAuditEntry): void {
    this.appendAuditToMemory(entry)
    try {
      this.onAudit?.(entry)
    } catch (_error: unknown) {
      // Audit observer failures must never interrupt tool authorization.
    }
  }
}
