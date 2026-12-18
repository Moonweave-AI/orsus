/**
 * Global pinned "How you like things done" computer-use preferences backed strictly by
 * `ctx.memoryEngine`, plus logged model-visible recall into `screen-session:preferences`
 * runtime context on full-screen session open.
 * @module @moonweaveai/orsus-experimental-screen-session/preferences
 */

import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type {
  EngineBitemporalFactVersion,
  EngineDeletionClosureReceipt,
  FactId,
  MemoryScope,
  MemoryWrite,
  OrsusMemoryEngineService,
} from '@moonweaveai/orsus-experimental-memory/types'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-system-prompt'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { Config } from './config.ts'
import { ScreenSessionError } from './errors.ts'
import type {
  AddScreenPreferenceOptions,
  RemoveScreenPreferenceOptions,
  ScreenPreference,
  ScreenPreferenceScopeOptions,
  ScreenPreferenceUpdateResult,
  ScreenPreferencesClearResult,
  UpdateScreenPreferenceOptions,
} from './types.ts'

/** Logged runtime-context section name carrying recalled global computer-use preferences. */
export const SCREEN_PREFERENCES_CONTEXT_NAME = 'screen-session:preferences'

/** Stable memory subject grouping global pinned "How you like things done" preference facts. */
export const SCREEN_PREFERENCE_SUBJECT = 'screen-session:how-you-like-things-done'

/** Predicate prefix isolating each preference slot inside the global memory scope. */
export const SCREEN_PREFERENCE_PREDICATE_PREFIX = 'screen_preference:'

/** Tag attached to retained computer-use preference facts. */
export const SCREEN_PREFERENCE_TAG = 'screen-session-preference'

/** Recall result assembled when a full-screen session opens. */
export interface RecalledScreenPreferences {
  /** Active pinned global preference facts recalled from `ctx.memoryEngine`. */
  readonly preferences: readonly ScreenPreference[]
  /** Optional global profile Mental Model summary when available and enabled. */
  readonly profileSummary?: string
  /** Rendered runtime-context text logged into `screen-session:preferences` (empty when nothing recalled). */
  readonly contextText: string
  /** True only when `ctx.memoryEngine` was mounted and threw during recall. */
  readonly degraded: boolean
}

function brandFactId(id: string): FactId {
  return brandString<FactId>(id)
}

function validateNonBlank(value: string, label: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new ScreenSessionError(`${label} must be a non-blank string.`, 'SCREEN_SESSION_INPUT_INVALID')
  }
  return trimmed
}

function memoryEngineOf(ctx: Context): OrsusMemoryEngineService | undefined {
  const candidate: unknown = ctx.get('memoryEngine' as string)
  if (typeof candidate !== 'object' || candidate === null) return undefined
  if (
    !('queryFactsAsOf' in candidate) || typeof candidate.queryFactsAsOf !== 'function'
    || !('resolveConflict' in candidate) || typeof candidate.resolveConflict !== 'function'
    || !('forgetWithClosure' in candidate) || typeof candidate.forgetWithClosure !== 'function'
  ) {
    return undefined
  }
  return candidate as OrsusMemoryEngineService
}

function requireMemoryEngine(ctx: Context): OrsusMemoryEngineService {
  const engine = memoryEngineOf(ctx)
  if (engine === undefined) {
    throw new ScreenSessionError(
      'Orsus memory engine (ctx.memoryEngine) is unavailable; mount memory-pipeline to manage computer-use preferences.',
      'SCREEN_MEMORY_UNAVAILABLE',
    )
  }
  return engine
}

function isActivePreferenceFact(
  version: EngineBitemporalFactVersion,
  expectedScope: MemoryScope,
): boolean {
  if (version.scope.layer !== expectedScope.layer || version.scope.id !== expectedScope.id) return false
  if (version.subjectId !== SCREEN_PREFERENCE_SUBJECT) return false
  if (!version.predicate.startsWith(SCREEN_PREFERENCE_PREDICATE_PREFIX)) return false
  if (version.retentionStatus !== 'active') return false
  if (version.epistemicStatus !== 'supported' || version.trust !== 'verified') return false
  if (version.validTo !== null || version.recordedTo !== null) return false
  if (version.paused === true) return false
  return version.pinned ?? version.mandatoryConstraint
}

function mapVersionToPreference(version: EngineBitemporalFactVersion): ScreenPreference {
  const key = version.predicate.startsWith(SCREEN_PREFERENCE_PREDICATE_PREFIX)
    ? version.predicate.slice(SCREEN_PREFERENCE_PREDICATE_PREFIX.length)
    : version.predicate
  return {
    factId: brandFactId(version.factId),
    revision: version.revision,
    statement: version.statement,
    key,
    scope: { layer: version.scope.layer, id: version.scope.id },
    pinned: version.pinned ?? version.mandatoryConstraint,
    validFrom: version.validFrom,
    recordedFrom: version.recordedFrom,
    supersedesFactId: version.supersedesFactId,
  }
}

function comparePreferences(a: ScreenPreference, b: ScreenPreference): number {
  const byRecorded = a.recordedFrom.localeCompare(b.recordedFrom)
  if (byRecorded !== 0) return byRecorded
  return String(a.factId).localeCompare(String(b.factId))
}

/**
 * Format active global pinned computer-use preferences and an optional profile summary into the
 * deterministic logged runtime-context text for `screen-session:preferences`.
 * @param preferences - active global pinned preference facts.
 * @param profileSummary - optional global profile Mental Model summary text.
 * @returns rendered context text, or `''` when neither preferences nor profile summary are present.
 */
export function formatScreenPreferencesContext(
  preferences: readonly ScreenPreference[],
  profileSummary?: string,
): string {
  const trimmedProfile = profileSummary?.trim()
  const parts: string[] = []
  if (preferences.length > 0) {
    const lines = preferences.map(item => `- ${item.statement}`)
    parts.push(`How the person likes things done on this computer (pinned global preferences):\n${lines.join('\n')}`)
  }
  if (trimmedProfile !== undefined && trimmedProfile.length > 0) {
    parts.push(`Person profile summary:\n${trimmedProfile}`)
  }
  return parts.join('\n\n')
}

/**
 * Engine-backed manager for global pinned "How you like things done" preferences.
 * Never bypasses `ctx.memoryEngine`: writes use `retainFact` (`scope: global`, `pinned: true`),
 * edits supersede via `resolveConflict('supersede_with_statement')`, and removals/clears purge
 * through `forgetWithClosure`.
 */
export class ScreenPreferencesStore {
  private readonly sourceSession = SessionId(`screen-session:preferences:${randomUUID()}`)
  private writeSeq = 0

  /**
   * @param ctx - Host Cordis context providing optional `memoryEngine`.
   * @param config - validated screen-session configuration.
   * @param clock - injectable clock for `validFrom` timestamps.
   */
  constructor(
    private readonly ctx: Context,
    private readonly config: Config,
    private readonly clock: Clock,
  ) {}

  /**
   * List active global pinned computer-use preferences from `ctx.memoryEngine`.
   * @param options - optional slot key, resident anchor and global scope id override.
   * @returns deterministically ordered active preference facts.
   */
  async list(options?: ScreenPreferenceScopeOptions): Promise<readonly ScreenPreference[]> {
    const engine = requireMemoryEngine(this.ctx)
    const { resident, scope } = this.resolveScope(options)
    const validAt = this.queryValidAtIso()
    const predicate = options?.key === undefined
      ? undefined
      : `${SCREEN_PREFERENCE_PREDICATE_PREFIX}${validateNonBlank(options.key, 'preference key')}`
    const result = await engine.queryFactsAsOf(resident, {
      validAt,
      scopes: [scope],
      subjectId: SCREEN_PREFERENCE_SUBJECT,
      ...(predicate === undefined ? {} : { predicate }),
      limit: this.config.preferences.maxFacts,
    })
    return result.facts
      .filter(version => isActivePreferenceFact(version, scope) && (predicate === undefined || predicate === version.predicate))
      .map(mapVersionToPreference)
      .sort(comparePreferences)
  }

  /**
   * Persist a new global pinned preference fact in `ctx.memoryEngine`.
   * @param statement - non-blank preference text.
   * @param options - optional slot key, resident anchor, and global scope id override.
   * @returns newly committed pinned global preference fact.
   */
  async add(statement: string, options?: AddScreenPreferenceOptions): Promise<ScreenPreference> {
    const trimmed = validateNonBlank(statement, 'preference statement')
    const engine = requireMemoryEngine(this.ctx)
    if (engine.retainFact === undefined) {
      throw new ScreenSessionError(
        'Orsus memory engine (ctx.memoryEngine) does not expose retainFact() required to persist preferences.',
        'SCREEN_MEMORY_UNAVAILABLE',
      )
    }
    const { resident, scope } = this.resolveScope(options)
    const key = options?.key === undefined
      ? randomUUID()
      : validateNonBlank(options.key, 'preference key')
    const validFrom = this.clock.now()
    this.writeSeq += 1
    const write: MemoryWrite = {
      resident,
      scope,
      kind: 'preference',
      statement: trimmed,
      entities: [SCREEN_PREFERENCE_SUBJECT],
      entity: SCREEN_PREFERENCE_SUBJECT,
      predicate: `${SCREEN_PREFERENCE_PREDICATE_PREFIX}${key}`,
      validFrom,
      source: {
        session: this.sourceSession,
        seq: this.writeSeq,
      },
      trust: 'verified',
      pinned: true,
      tags: [SCREEN_PREFERENCE_TAG],
    }
    const receipt = await engine.retainFact(write)
    return {
      factId: receipt.factId,
      revision: receipt.revision,
      statement: trimmed,
      key,
      scope: { layer: receipt.scope.layer, id: receipt.scope.id },
      pinned: true,
      validFrom: validFrom.toISOString(),
      recordedFrom: receipt.recordedAt,
      supersedesFactId: null,
    }
  }

  /**
   * Edit an active preference by superseding the prior fact in `ctx.memoryEngine`
   * (preserving full bitemporal history without mutating the prior fact in place).
   * @param factId - active preference fact id to supersede.
   * @param statement - replacement non-blank preference statement.
   * @param options - optional audit reason, resident anchor, and global scope id override.
   * @returns update result containing both the superseded id and the newly active preference.
   */
  async update(
    factId: FactId,
    statement: string,
    options?: UpdateScreenPreferenceOptions,
  ): Promise<ScreenPreferenceUpdateResult> {
    const targetId = validateNonBlank(String(factId), 'preference factId')
    const trimmed = validateNonBlank(statement, 'preference statement')
    const engine = requireMemoryEngine(this.ctx)
    const { resident, scope } = this.resolveScope(options)

    const current = await this.list(options)
    const existing = current.find(item => String(item.factId) === targetId)
    if (existing === undefined) {
      throw new ScreenSessionError(
        `Computer-use preference "${targetId}" does not exist or is no longer active in global scope "${scope.id}".`,
        'SCREEN_PREFERENCE_NOT_FOUND',
        { factId: targetId },
      )
    }

    const resolution = await engine.resolveConflict(resident, {
      targetFactId: targetId,
      resolution: 'supersede_with_statement',
      statement: trimmed,
      scope,
      reason: options?.reason ?? 'Updated computer-use preference',
    })
    const nextFactId = brandFactId(resolution.factId ?? targetId)
    const refreshed = await this.list(options)
    const matched = refreshed.find(item => String(item.factId) === String(nextFactId))
    if (matched === undefined || matched.key !== existing.key || matched.statement !== trimmed) {
      throw new ScreenSessionError('Could not verify the edited computer-use preference. Reload it before retrying.', 'SCREEN_MEMORY_UNAVAILABLE')
    }
    return {
      previousFactId: existing.factId,
      preference: { ...matched, supersedesFactId: matched.supersedesFactId ?? targetId },
      superseded: true,
    }
  }

  /**
   * Remove one active computer-use preference fact through `ctx.memoryEngine.forgetWithClosure`.
   * @param factId - active preference fact id to purge.
   * @param options - optional deletion reason, resident anchor, and global scope id override.
   * @returns `D_closure` deletion receipt from `ctx.memoryEngine`.
   */
  async remove(
    factId: FactId,
    options?: RemoveScreenPreferenceOptions,
  ): Promise<EngineDeletionClosureReceipt> {
    const targetId = validateNonBlank(String(factId), 'preference factId')
    const engine = requireMemoryEngine(this.ctx)
    const { resident, scope } = this.resolveScope(options)

    const current = await this.list(options)
    const existing = current.find(item => String(item.factId) === targetId)
    if (existing === undefined) {
      throw new ScreenSessionError(
        `Computer-use preference "${targetId}" does not exist or is no longer active in global scope "${scope.id}".`,
        'SCREEN_PREFERENCE_NOT_FOUND',
        { factId: targetId },
      )
    }

    return await engine.forgetWithClosure(resident, {
      scope,
      factIds: [targetId],
      reason: options?.reason ?? 'Removed computer-use preference',
    })
  }

  /**
   * Clear all active computer-use preferences through `ctx.memoryEngine.forgetWithClosure`,
   * preserving unrelated global memory facts in the same scope.
   * @param options - optional deletion reason, resident anchor, and global scope id override.
   * @returns clear count, purged fact ids, and deletion receipt when non-empty.
   */
  async clear(options?: RemoveScreenPreferenceOptions): Promise<ScreenPreferencesClearResult> {
    const engine = requireMemoryEngine(this.ctx)
    const { resident, scope } = this.resolveScope(options)
    const current = await this.list(options)
    if (current.length === 0) {
      return { clearedCount: 0, clearedFactIds: [] }
    }
    const clearedFactIds = current.map(item => item.factId)
    const receipt = await engine.forgetWithClosure(resident, {
      scope,
      factIds: clearedFactIds.map(id => String(id)),
      reason: options?.reason ?? 'Cleared computer-use preferences',
    })
    return {
      clearedCount: clearedFactIds.length,
      clearedFactIds,
      receipt,
    }
  }

  /**
   * Recall active global pinned preferences (and optional profile Mental Model summary) when a
   * full-screen session opens. Returns empty context cleanly when `ctx.memoryEngine` is not mounted.
   * @param resident - resident bound to the opening screen session.
   * @returns recalled preferences, optional profile summary, rendered context text, and degraded flag.
   */
  async recallForSessionOpen(resident: ResidentId): Promise<RecalledScreenPreferences> {
    const engine = memoryEngineOf(this.ctx)
    if (engine === undefined) {
      return { preferences: [], contextText: '', degraded: false }
    }
    const [preferences, profile] = await Promise.allSettled([this.list({ resident }), this.profileSummary(engine, resident)])
    if (preferences.status === 'rejected') {
      this.ctx.logger.warn('screen-session: failed recalling global preferences from ctx.memoryEngine.', preferences.reason)
      return { preferences: [], contextText: '', degraded: true }
    }
    if (profile.status === 'rejected') {
      this.ctx.logger.warn('screen-session: failed reading the profile summary.', profile.reason)
    }
    const profileSummary = profile.status === 'fulfilled' ? profile.value : undefined
    return {
      preferences: preferences.value,
      ...(profileSummary === undefined ? {} : { profileSummary }),
      contextText: formatScreenPreferencesContext(preferences.value, profileSummary),
      degraded: profile.status === 'rejected',
    }
  }

  private async profileSummary(engine: OrsusMemoryEngineService, resident: ResidentId): Promise<string | undefined> {
    if (!this.config.preferences.includeProfileSummary || engine.listMentalModels === undefined) return undefined
    const models = await engine.listMentalModels(resident, {
      scopes: [{ layer: 'global', id: this.config.preferences.scopeId }],
      kind: 'profile',
      limit: 1,
    })
    return models[0]?.content.trim() || undefined
  }

  private resolveScope(options?: ScreenPreferenceScopeOptions): {
    readonly resident: ResidentId
    readonly scope: MemoryScope
  } {
    const resident = options?.resident === undefined
      ? ResidentId(this.config.defaultAgent)
      : ResidentId(validateNonBlank(String(options.resident), 'preference resident'))
    const scopeId = options?.scopeId === undefined
      ? this.config.preferences.scopeId
      : validateNonBlank(options.scopeId, 'preference scopeId')
    return {
      resident,
      scope: { layer: 'global', id: scopeId },
    }
  }

  private queryValidAtIso(): string {
    // Use the later of injectable clock and wall clock so facts retained or superseded by
    // memory-pipeline's internal timestamp are always visible on immediate read-after-write.
    return new Date(Math.max(Date.now(), this.clock.now().getTime())).toISOString()
  }
}

/**
 * Mount the `screen-session:preferences` runtime-context section whenever `ctx.systemPrompt` is
 * present. Every non-empty snapshot is logged by the agent loop inside a durable `user/message`
 * (`source.kind === 'runtime-context'`), keeping model-visible bytes reconstructable from the log.
 * @param ctx - Host Cordis context.
 * @param contextTextForSession - returns the recalled preference context text for `sessionId`, or `''`.
 */
export function registerScreenPreferencesContext(
  ctx: Context,
  contextTextForSession: (sessionId: SessionId) => string,
): void {
  ctx.inject(['systemPrompt'], (scope) => {
    scope.effect(() => scope.systemPrompt.context({
      name: SCREEN_PREFERENCES_CONTEXT_NAME,
      order: scope.systemPrompt.getContextOrder('RESIDENT_IDENTITY') + 2,
      required: true,
      interpolate: false,
      text: ({ agent }) => {
        if (agent === undefined) return ''
        return contextTextForSession(agent.session.id)
      },
    }), 'screen-session.preferences-context')
  })
}
