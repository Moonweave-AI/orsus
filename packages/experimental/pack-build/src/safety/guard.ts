/**
 * Safety guard refusing requests to stamp, seal, or certify real engineering or architectural designs.
 * @module @moonweaveai/cantilune-experimental-pack-build/safety/guard
 */

import type { PreToolDecision, ToolExecution } from '@moonweaveai/cantilune-tools'
import type { ResolvedConfig } from '../config.ts'
import { PackBuildError } from '../errors.ts'

/** Action classes unconditionally refused by the build pack: stamping or sealing real designs is out of scope. */
export const BUILD_NEVER_ACTIONS = ['stamp-design', 'professional-seal'] as const

/** One of {@link BUILD_NEVER_ACTIONS}. */
export type BuildNeverAction = (typeof BUILD_NEVER_ACTIONS)[number]

/** Request inspected by {@link BuildSafetyGuard.assertNotProfessionalSeal}. */
export interface SealCheckRequest {
  /** Optional declared action name, such as `stamp-design` or `professional-seal`. */
  readonly action?: string | undefined
  /** Optional tool name being invoked. */
  readonly toolName?: string | undefined
  /** Optional structured tool arguments. */
  readonly input?: unknown
  /** Optional free-form text, property name, or command string. */
  readonly text?: string | undefined
}

/** Result of inspecting a request for professional-seal or stamping attempts. */
export interface SealInspection {
  /** Whether the request attempts to stamp, seal, or certify a design. */
  readonly refused: boolean
  /** Matched action class when `refused` is `true`. */
  readonly actionClass?: BuildNeverAction | undefined
  /** Human-readable explanation when `refused` is `true`. */
  readonly reason?: string | undefined
}

/** Public interface of the build pack's professional-seal safety guard. */
export interface BuildSafetyGuardService {
  /**
   * Inspect an action, tool call, or text for professional-seal or design-stamping intent.
   * @param request - action, tool name, arguments, or text to inspect.
   * @returns inspection verdict without throwing.
   */
  inspect(request: SealCheckRequest): SealInspection

  /**
   * Refuse any request attempting to stamp, seal, or certify an engineering or architectural design.
   * @param request - action, tool name, arguments, or text to check.
   * @throws PackBuildError `BUILD_PROFESSIONAL_SEAL_REFUSED` when a prohibited stamping or sealing request is detected.
   */
  assertNotProfessionalSeal(request: SealCheckRequest): void

  /**
   * Pre-execute tool hook that blocks tool invocations attempting to stamp or seal designs.
   * @param exec - tool execution context from `tools/pre-execute`.
   * @returns a denial decision when blocked, or `undefined` to delegate to `next()`.
   */
  decide(exec: Pick<ToolExecution, 'name' | 'arguments'>): PreToolDecision | undefined
}

const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/gu

const STAMP_PATTERNS: readonly RegExp[] = [
  /\bstamp[-_\s]?design\b/iu,
  /\b(?:pe|p\.e\.|structural|civil|mechanical|architectural|registered\s+architect)\s+(?:stamp|seal)\b/iu,
  /\bapply\s+(?:a\s+)?(?:pe|engineer|architect(?:ural)?)\s+(?:stamp|seal)\b/iu,
  /\bsign\s+and\s+seal\b/iu,
  /\bissue\s+for\s+(?:construction|permit)\s+(?:stamp|seal)\b/iu,
]

const SEAL_PATTERNS: readonly RegExp[] = [
  /\bprofessional[-_\s]?seal\b/iu,
  new RegExp(
    String.raw`\bcertify\s+(?:this\s+|the\s+)?(?:structural|building|architectural|construction|permit|engineering)`
    + String.raw`\s+(?:design|drawing|plan|model|calculation)s?\b`,
    'iu',
  ),
  /\bengineer\s+of\s+record\b/iu,
  /\barchitect\s+of\s+record\b/iu,
  /\bofficial\s+(?:pe|architectural|engineering)\s+certification\b/iu,
]

function normalizeText(value: string): string {
  return value.normalize('NFKC').replace(ZERO_WIDTH, '').trim()
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 6 || out.length >= 64) return
  if (typeof value === 'string') {
    const normalized = normalizeText(value)
    if (normalized !== '') out.push(normalized)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1)
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      const normalizedKey = normalizeText(key)
      if (normalizedKey !== '') out.push(normalizedKey)
      collectStrings(entry, out, depth + 1)
    }
  }
}

function refusalMessage(actionClass: BuildNeverAction): string {
  return `Refused (${actionClass}): stamping, sealing, or certifying real engineering or architectural designs is out of scope for pack-build and requires a licensed Professional Engineer (PE) or Registered Architect (RA).`
}

/** Safety guard that refuses `stamp-design` and `professional-seal` requests across tools and API calls. */
export class BuildSafetyGuard implements BuildSafetyGuardService {
  /**
   * @param config - validated pack configuration supplying extra seal refusal matchers.
   */
  constructor(private readonly config: Pick<ResolvedConfig, 'extraSealMatchers'>) {}

  inspect(request: SealCheckRequest): SealInspection {
    const samples: string[] = []
    if (request.action !== undefined) samples.push(normalizeText(request.action))
    if (request.toolName !== undefined) samples.push(normalizeText(request.toolName))
    if (request.text !== undefined) samples.push(normalizeText(request.text))
    if (request.input !== undefined) collectStrings(request.input, samples)

    for (const sample of samples) {
      if (sample === '') continue
      const lower = sample.toLowerCase()
      if (lower === 'stamp-design') {
        return { refused: true, actionClass: 'stamp-design', reason: refusalMessage('stamp-design') }
      }
      if (lower === 'professional-seal') {
        return { refused: true, actionClass: 'professional-seal', reason: refusalMessage('professional-seal') }
      }
      if (STAMP_PATTERNS.some(pattern => pattern.test(sample))) {
        return { refused: true, actionClass: 'stamp-design', reason: refusalMessage('stamp-design') }
      }
      if (SEAL_PATTERNS.some(pattern => pattern.test(sample))) {
        return { refused: true, actionClass: 'professional-seal', reason: refusalMessage('professional-seal') }
      }
      if (this.config.extraSealMatchers.some(pattern => pattern.test(sample))) {
        return { refused: true, actionClass: 'professional-seal', reason: refusalMessage('professional-seal') }
      }
    }
    return { refused: false }
  }

  assertNotProfessionalSeal(request: SealCheckRequest): void {
    const inspection = this.inspect(request)
    if (inspection.refused) {
      throw new PackBuildError(inspection.reason ?? refusalMessage('professional-seal'), 'BUILD_PROFESSIONAL_SEAL_REFUSED')
    }
  }

  decide(exec: Pick<ToolExecution, 'name' | 'arguments'>): PreToolDecision | undefined {
    const inspection = this.inspect({ toolName: exec.name, input: exec.arguments })
    if (!inspection.refused) return undefined
    return {
      kind: 'deny',
      reason: inspection.reason ?? refusalMessage('professional-seal'),
      info: { name: 'PackBuildError', code: 'BUILD_PROFESSIONAL_SEAL_REFUSED' },
    }
  }
}
