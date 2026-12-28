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

import type { Agent } from '@moonweaveai/orsus-agent'
import type { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { ToolDefinition, ToolEffect, ToolExecution } from '@moonweaveai/orsus-tools'
import type { ApprovalRiskLevel } from '@moonweaveai/orsus-user-approval'
import type { PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { ActionClassKind, AutonomyActionClass } from './action-classes.ts'
import { isInternetToolCall } from './classifier.ts'
import { classifyUrl, inspectPathGuardrail, type PathGuardVerdict } from './path-guard.ts'
import { safetyFloorVerdict, shellCommandOf } from './safety-floor.ts'
import { analyzeShellCommand } from './shell-risk.ts'
import { inTemporaryDirectory, isAnswerKey, similarKeysCover, similarScopeOf, type SimilarScope } from './similar.ts'

export { inspectPathGuardrail, type PathGuardVerdict } from './path-guard.ts'
export { analyzeShellCommand, type ShellRisk } from './shell-risk.ts'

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
  /** Every path that a segment changing files writes, as the command spells it. */
  readonly writePaths?: readonly string[]
  /** True for a project command that runs outside the working directories. */
  readonly elsewhere?: boolean
  /** At tier 2 or 3: whether it runs when the reviewer gives no clear answer. */
  readonly everyday?: boolean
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

/** An action of an external agent that has no {@link ToolExecution} of its own. */
export interface ExternalReviewAction {
  /** Name of the action, for example `bash`. */
  readonly name: string
  /** Who asks and what the action does. */
  readonly description: string
  /** Arguments as plain JSON data. */
  readonly arguments: unknown
  /** Directory the external agent works in. */
  readonly cwd?: string | undefined
}

/** Text from outside reached the model since the last human message, and this call could act on it. */
export interface OutsideInfluence {
  /** Sink class the taint gate names for the call. */
  readonly sink: string
}

/** Sinks that no lasting answer covers and that never run without a clear review, with the fact that the reviewer gets. */
const GUARDED_SINKS: ReadonlyMap<string, string> = new Map([
  ['credential-use', 'Uses a stored password or key.'],
  ['environment-widen', 'Asks for wider access than this Session has.'],
  ['egress-widen', 'Asks to reach more of the network.'],
  ['capability-install', 'Adds a capability to the agent.'],
])

/** A lasting answer of a person that covers a call. */
export interface StandingAnswer {
  /** Id of the stored answer, or the remembered key. */
  readonly id: string
  /** Person who gave it, when known. */
  readonly grantedBy?: PrincipalId | undefined
}

/** Input passed to a {@link ContextualRiskReviewer} when a call is reviewed under `auto`. */
export interface ContextualReviewRequest {
  readonly agent: Agent
  /** The pending call; absent for an {@link ExternalReviewAction}. */
  readonly exec?: ToolExecution | undefined
  readonly externalAction?: ExternalReviewAction | undefined
  readonly assessment: RiskAssessment
  /** Whether text from outside reached the model since the last human message. */
  readonly outsideContentRead?: boolean | undefined
  readonly signal: AbortSignal
  /** What the rules read from the action, one sentence each; empty when they found nothing above everyday work. */
  readonly facts?: readonly string[] | undefined
}

/** Outcome returned by a {@link ContextualRiskReviewer}; non-`allow` verdicts fail safe to prompting. */
export type ContextualReviewVerdict =
  | { readonly decision: 'allow'; readonly risk: 'low' | 'medium'; readonly reason?: string }
  | { readonly decision: 'ask' | 'deny' | 'uncertain'; readonly risk: 'low' | 'medium' | 'high'; readonly reason: string }

/** Contextual reviewer seam (for example `ctx.autoReview`) that decides in `auto` mode every call that is not plainly harmless. */
export interface ContextualRiskReviewer {
  /**
   * Review one action in context of the session conversation.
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
  /** What a lasting answer to this call would cover; absent when the call may only be allowed one time. */
  readonly similar?: SimilarScope | undefined
  /** The lasting answer that allowed the call. */
  readonly standing?: StandingAnswer | undefined
  /** True for a call that was allowed without a clear review; it then stays inside the sandbox of the Session. */
  readonly confined?: boolean | undefined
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

/**
 * Whether `ask` mode runs a call without a question: a read, a search, a plain page read, or an edit inside the working
 * directory. Where nobody can be asked the Session is read-only, so only reads and searches run.
 */
function runsWithoutAsking(
  assessment: RiskAssessment, input: RiskAssessmentInput, outside: OutsideInfluence | undefined, readOnly: boolean,
): boolean {
  if (assessment.tier > 1) return false
  if (assessment.impactScope === 'web-read') {
    return !SHELL_TOOLS.has(input.toolName) && (outside === undefined || readsPlainAddress(input))
  }
  const reads = assessment.impactScope === 'read-only'
  if (!reads && (assessment.impactScope !== 'workspace' || readOnly)) return false
  return !assessment.usesInternet && (outside === undefined || staysLocal(assessment, outside))
}

/** Longest list of facts that the reviewer gets about one call. */
const MAX_FACTS = 8

/** What the rules read from a call, for the reviewer: one sentence for each part above tier 1. */
function factsOf(assessment: RiskAssessment, outside: OutsideInfluence | undefined): readonly string[] {
  const parts = assessment.shellSegments ?? [assessment]
  const sink = outside === undefined ? undefined : GUARDED_SINKS.get(outside.sink)
  // The highest parts first, so that the limit never hides one behind many small ones.
  const found = parts.filter(part => part.tier >= 2 && !/^tier2:not-(?:understood|instant)$/u.test(part.rule))
  const read = found.toSorted((a, b) => b.tier - a.tier).map(part => part.reason)
  return [...new Set(sink === undefined ? read : [sink, ...read])].slice(0, MAX_FACTS)
}

/**
 * Whether a call that text from outside may have caused still needs no second look: every part of it only reads or changes
 * files inside the working directory. Running project code, using the network, or changing shared data does.
 */
function staysLocal(assessment: RiskAssessment, outside: OutsideInfluence): boolean {
  if (assessment.tier > 1 || assessment.usesInternet) return false
  if (outside.sink === 'unclassified-tool') return true
  return outside.sink === 'external-write' && assessment.shellSegments !== undefined
    && assessment.shellSegments.every(({ impactScope }) => impactScope === 'read-only' || impactScope === 'workspace')
}

/** Everyday effects of tools other than the shell that may run when no reviewer gave a clear answer. */
const EVERYDAY_SCOPES: ReadonlySet<RiskImpactScope> = new Set(['config-mutation', 'dev-command', 'package-install', 'workspace'])

/** Longest web address, in characters, that counts as an ordinary page address and not as a carrier of data. */
const MAX_PLAIN_ADDRESS_LENGTH = 200

/** Whether a read from the internet only names a page or a search, so its address does not carry project data out. */
function readsPlainAddress(input: RiskAssessmentInput): boolean {
  if (input.toolName === 'web_search') return true
  const url = stringArg(input.arguments, 'url')
  return url !== undefined && url.length <= MAX_PLAIN_ADDRESS_LENGTH && URL.canParse(url)
    && new URL(url).search === '' && new URL(url).username === ''
}

/**
 * Whether `auto` mode runs a call without a clear review instead of asking a person. Everyday work does; an action at the
 * highest tier and one that sends data out do not. After text from outside was read, only local commands and plain page reads do.
 */
function runsWithoutReview(assessment: RiskAssessment, input: RiskAssessmentInput, outside: OutsideInfluence | undefined): boolean {
  if (outside !== undefined) {
    return !GUARDED_SINKS.has(outside.sink) && assessment.tier <= 1
      && (assessment.usesInternet ? readsPlainAddress(input) : assessment.shellSegments !== undefined)
  }
  if (assessment.tier <= 1) return true
  // Each command states for itself whether it is everyday work.
  if (assessment.shellSegments !== undefined) {
    return assessment.shellSegments.every(segment => segment.tier <= 1 || segment.everyday === true)
  }
  if (assessment.rule === 'tier3:outside-workspace') return assessment.protectedPath !== undefined && inTemporaryDirectory(assessment.protectedPath)
  return assessment.tier === 2 && EVERYDAY_SCOPES.has(assessment.impactScope)
    && (!assessment.usesInternet || assessment.impactScope === 'package-install')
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
   * Check whether what a person allowed for `sessionId` covers a call.
   * @param sessionId - owning Session id.
   * @param input - tool call details.
   * @param assessment - computed risk assessment.
   * @param outsideContentRead - whether text from outside reached the model since the last human message.
   * @param similar - keys of the call, computed from it by default.
   * @returns the matched pattern string, or undefined when none matches.
   */
  matchRemembered(
    sessionId: string, input: RiskAssessmentInput, assessment: RiskAssessment, outsideContentRead = false,
    similar = similarScopeOf(input.toolName, input.arguments, assessment, input.writeRoots, outsideContentRead),
  ): string | undefined {
    const bucket = this.remembered.get(sessionId)
    if (bucket === undefined || bucket.size === 0) return undefined
    if (similar !== undefined && similarKeysCover([...bucket], similar.keys)) {
      return [...bucket].find(entry => similar.keys.some(key => similarKeysCover([entry], [key])))
    }
    // A pattern matches one command. It never answers for a second command joined to it, nor after outside text was read.
    if (assessment.tier >= 3 || outsideContentRead || (similar?.keys.length ?? 0) > 1) return undefined
    const targets = targetStringsOf(input, assessment)
    for (const pattern of bucket) {
      // An answer to one command names that command in full, so it is no beginning of another one.
      if (similar !== undefined && isAnswerKey(pattern)) continue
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
      const reason = safetyHit.rule === 'unreadable-command'
        ? `This is ${safetyHit.label}. It runs only if you allow it.`
        : `This command can destroy the computer or a whole disk (${safetyHit.label}). It runs only if you allow it.`
      return {
        tier: 3,
        riskLevel: 'critical',
        impactScope: 'destructive-shell',
        rule: `safety-floor:${safetyHit.rule}`,
        reason,
        displayReason: localizedReason(reason, `这条命令可能毁掉整台电脑或整块磁盘（${safetyHit.label}），只有你允许才会执行。`),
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
      // The path rules name credentials and protected directories, which the caller's scope check does not tell apart.
      const underlying = this.assess({ ...input, scopeViolationReason: undefined })
      if (underlying.tier >= 3) return underlying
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
      const shell = { directory: workdir ?? writeRoots[0], windows: toolName === 'pwsh', windowsHost: process.platform === 'win32' }
      const wdGuard = workdir === undefined || inTemporaryDirectory(workdir) ? undefined : inspectPathGuardrail(workdir, writeRoots, 'write')
      if (workdir !== undefined && wdGuard !== undefined && wdGuard.tier >= 3) {
        const { zhReason, ...guard } = wdGuard
        const place: ShellSegmentAssessment = {
          ...guard, raw: workdir, command: 'cd', usesInternet: false, elsewhere: true,
        }
        return {
          ...guard,
          tier: 3,
          riskLevel: 'high',
          displayReason: localizedReason(guard.reason, zhReason),
          usesInternet: false,
          ...(shellCommand === undefined
            ? {}
            : { shellSegments: [place, ...analyzeShellCommand(shellCommand, writeRoots, shell).segments] }),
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
      const analyzed = analyzeShellCommand(shellCommand, writeRoots, shell)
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
        const reason = `Opens the internal or cloud metadata address '${url}', which can hold keys.`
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
      if (urlInfo?.kind === 'metadata-or-private') {
        const reason = `Opens the internal or cloud metadata address '${url ?? ''}', which can hold keys.`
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
        ...urlInfo?.host === undefined ? {} : { patternKey: `browser:${urlInfo.host}` },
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
      const reason = `High-impact action of the class '${actionClass ?? toolName}' ('${toolName}').`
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
      const reason = `Sends something to others ('${toolName}').`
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
      const reason = `Changes the people and agents of the workspace ('${toolName}').`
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
    /** Rating of an action that no single tool call describes, in place of the rating of `input`. */
    readonly rated?: { readonly assessment: RiskAssessment; readonly similar: SimilarScope | undefined } | undefined
    readonly actorName?: string | undefined
    readonly agent?: Agent | undefined
    readonly exec?: ToolExecution | undefined
    readonly externalAction?: ExternalReviewAction | undefined
    readonly reviewer?: ContextualRiskReviewer | undefined
    /** Set when text from outside reached the model and the call is one a reviewer or a lasting answer may settle. */
    readonly outside?: OutsideInfluence | undefined
    /**
     * The class of a call that only the reviewer may let run, such as a publication: no shortcut, stored answer, or
     * everyday fallback allows it, and a question about it is asked anew, also where the policy asks nobody.
     */
    readonly reviewed?: string | undefined
    /** True when no person can be asked, which makes `ask` mode read-only. */
    readonly nobodyToAsk?: boolean | undefined
    /** Finds a stored answer of a person that covers every key. */
    readonly standing?: ((similar: SimilarScope) => Promise<StandingAnswer | undefined>) | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<RiskPolicyDecision> {
    const { outside, rated } = params
    const assessment = rated?.assessment ?? this.assess(params.input)
    const guardedSink = outside !== undefined && GUARDED_SINKS.has(outside.sink)
    const similar = guardedSink || params.reviewed !== undefined ? undefined : rated === undefined
      ? similarScopeOf(params.input.toolName, params.input.arguments, assessment, params.input.writeRoots, outside !== undefined)
      : rated.similar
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
      return { similar, ...result, audit }
    }

    // 1. `never` classes are hard denials in every mode.
    if (assessment.rule.startsWith('never-class:')) {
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

    // 3. The safety floor, mandatory human confirmation classes, and static `ask` rules apply in every mode, including `full`.
    if (assessment.rule.startsWith('safety-floor:')) {
      return finalize({
        action: 'ask',
        decision: 'escalated',
        rule: `mandatory-human:${assessment.rule}`,
        assessment,
        reason: assessment.reason,
        displayReason: decorate(assessment.displayReason.en, assessment.displayReason.zh),
        riskLevel: assessment.riskLevel,
        impactScope: assessment.impactScope,
        source: 'policy',
        similar: undefined,
      })
    }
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

    // 5. A person's lasting answer covers a call in both modes, before a model or the person is asked again.
    const oneOff = guardedSink || params.reviewed !== undefined
    const remembered = similar === undefined && (oneOff || rated !== undefined || assessment.tier >= 3)
      ? undefined
      : this.matchRemembered(params.sessionId, params.input, assessment, outside !== undefined, similar)
    const standing: StandingAnswer | undefined = remembered !== undefined
      ? { id: remembered }
      : similar === undefined ? undefined : await params.standing?.(similar)
    if (standing !== undefined) {
      return finalize({
        action: 'allow',
        decision: 'auto-approved',
        rule: remembered === undefined ? `standing-answer:${standing.id}` : `session-remembered:${remembered}`,
        assessment,
        reason: remembered === undefined
          ? `Allowed by the stored answer '${standing.id}'.`
          : `Auto-approved by session remembered pattern '${remembered}'.`,
        displayReason: assessment.displayReason,
        riskLevel: 'low',
        impactScope: assessment.impactScope,
        source: 'auto-policy',
        standing,
      })
    }

    // 6. Tier 3 asks a person in `ask` mode. In `auto` mode the reviewer decides it, like every call that is not plainly harmless.
    const reviewer = params.mode === 'auto' && params.agent !== undefined && (params.exec !== undefined || params.externalAction !== undefined)
      ? params.reviewer
      : undefined
    if (assessment.tier >= 3 && params.mode === 'ask') {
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

    // 7. Static `allow` rule approves Tier 0–2 without prompting, except for a call that outside text may have caused.
    if (matchedStatic?.effect === 'allow' && assessment.tier < 3 && outside === undefined && params.reviewed === undefined) {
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

    // 8. `ask` mode ("Ask for approval"): reads, searches, and work inside the working directory run; the rest asks.
    if (params.mode === 'ask') {
      if (runsWithoutAsking(assessment, params.input, outside, params.nobodyToAsk === true)) {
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

    // 9. `auto` mode ("Approve for me"): Tier 0 & Tier 1 auto-approve silently with structured audit.
    if (params.reviewed === undefined && assessment.tier <= 1 && (outside === undefined || staysLocal(assessment, outside))) {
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

    const withoutReview = (outcome: 'uncertain' | 'skipped', why: string): RiskPolicyDecision => finalize({
      action: 'allow',
      decision: 'auto-approved',
      rule: `mode:auto:everyday:${assessment.rule}`,
      assessment,
      reason: `Everyday action, allowed without a review: ${why}`,
      displayReason: assessment.displayReason,
      riskLevel: assessment.riskLevel,
      impactScope: assessment.impactScope,
      source: 'auto-policy',
      reviewerOutcome: outcome,
      confined: true,
    })

    // 10. `auto` mode: the contextual reviewer decides everything else. A person is asked when it denies the call, or when it
    // gives no clear answer for a call that is not everyday work.
    if (reviewer !== undefined && params.agent !== undefined) {
      let verdict: ContextualReviewVerdict
      try {
        verdict = await reviewer.review({
          agent: params.agent,
          exec: params.exec,
          externalAction: params.externalAction,
          assessment,
          facts: factsOf(assessment, outside),
          ...outside === undefined ? {} : { outsideContentRead: true },
          signal: params.signal ?? params.exec?.signal ?? new AbortController().signal,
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
      if (verdict.decision === 'uncertain' && params.reviewed === undefined && runsWithoutReview(assessment, params.input, outside)) {
        return withoutReview('uncertain', verdict.reason)
      }
      const escalatedLevel: ApprovalRiskLevel = verdict.risk === 'high' || assessment.tier >= 3 ? 'high' : 'medium'
      const combinedReason = `${assessment.reason} (${verdict.reason})`
      return finalize({
        action: 'ask',
        decision: 'escalated',
        rule: params.reviewed === undefined ? `auto-review:${verdict.decision}` : `mandatory-human:${params.reviewed}:auto-review`,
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

    // 11. No reviewer is mounted.
    if (params.reviewed === undefined && runsWithoutReview(assessment, params.input, outside)) return withoutReview('skipped', 'no reviewer is available.')
    return finalize({
      action: 'ask',
      decision: 'escalated',
      rule: params.reviewed === undefined
        ? `mode:auto:${assessment.tier >= 3 ? 'hard' : 'tier2'}-escalate:${assessment.rule}`
        : `mandatory-human:${params.reviewed}`,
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
