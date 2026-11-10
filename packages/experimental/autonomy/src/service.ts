/**
 * `ctx.autonomy`: classification, per-Session turn context, and effective levels.
 * @module @moonweaveai/dsh-experimental-autonomy/service
 */

import type { Agent } from '@moonweaveai/dsh-agent'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { Charter } from '@moonweaveai/dsh-experimental-resident/types'
import { ActionClassifier } from './classifier.ts'
import { AutonomyInboxConflict } from './errors.ts'
import type {
  ActionClass, ActionClassification, AutonomyEvaluation, AutonomyInboxPort, AutonomyLevel, AutonomyService,
  InputTrust, ToolClassifier, TurnAutonomy, WriteScopeResolver,
} from './types.ts'

/** Highest effective level while the turn carries untrusted input. */
export const UNTRUSTED_LEVEL_CAP: AutonomyLevel = 1

/**
 * Lowest of the defined levels, capped while untrusted.
 * @param charterLevel - `charter.autonomy[class]`.
 * @param limits - duty and task levels that apply; undefined entries are ignored.
 * @param untrusted - whether untrusted input is active.
 * @returns the effective level.
 */
export function effectiveLevel(
  charterLevel: AutonomyLevel,
  limits: readonly (AutonomyLevel | undefined)[],
  untrusted: boolean,
): AutonomyLevel {
  let level = charterLevel
  for (const limit of limits) if (limit !== undefined && limit < level) level = limit
  return untrusted && level > UNTRUSTED_LEVEL_CAP ? UNTRUSTED_LEVEL_CAP : level
}

/** Implementation of {@link AutonomyService}. */
export class AutonomyServiceImpl implements AutonomyService {
  private readonly classifier: ActionClassifier
  private readonly scopes: { readonly resolve: WriteScopeResolver }[] = []
  private readonly turns = new Map<SessionId, TurnAutonomy>()
  private readonly tainted = new Set<SessionId>()
  private inboxProvider: { readonly port: AutonomyInboxPort } | undefined

  /** @param mergeDeployPatterns - validated shell merge/deploy pattern sources. */
  constructor(mergeDeployPatterns: readonly string[]) {
    this.classifier = new ActionClassifier(mergeDeployPatterns)
  }

  /** @inheritdoc */
  declare(toolName: string, actionClass: ActionClass): () => void {
    return this.classifier.declare(toolName, actionClass)
  }

  /** @inheritdoc */
  registerClassifier(classifier: ToolClassifier): () => void {
    return this.classifier.register(classifier)
  }

  /** @inheritdoc */
  registerWriteScope(resolver: WriteScopeResolver): () => void {
    const entry = { resolve: resolver }
    this.scopes.push(entry)
    return () => {
      const index = this.scopes.indexOf(entry)
      if (index >= 0) this.scopes.splice(index, 1)
    }
  }

  /** @inheritdoc */
  registerInbox(port: AutonomyInboxPort): () => void {
    if (this.inboxProvider !== undefined) throw new AutonomyInboxConflict()
    const entry = { port }
    this.inboxProvider = entry
    return () => {
      if (this.inboxProvider === entry) this.inboxProvider = undefined
    }
  }

  /** @inheritdoc */
  inbox(): AutonomyInboxPort | undefined {
    return this.inboxProvider?.port
  }

  /** @inheritdoc */
  classify(agent: Agent, toolName: string, input: unknown, charter: Charter): ActionClassification {
    const writeRoots = this.scopes.flatMap(({ resolve }) => resolve(agent, charter))
    return this.classifier.classify({ toolName, input, writeRoots })
  }

  /** @inheritdoc */
  bindTurn(session: SessionId, turn: TurnAutonomy | undefined): void {
    if (turn === undefined) this.turns.delete(session)
    else this.turns.set(session, turn)
  }

  /** @inheritdoc */
  noteInput(session: SessionId, trust: InputTrust): void {
    if (trust === 'untrusted') this.tainted.add(session)
    else if (trust === 'verified') this.tainted.delete(session)
  }

  /** @inheritdoc */
  evaluate(agent: Agent, toolName: string, input: unknown, charter: Charter): AutonomyEvaluation {
    const classification = this.classify(agent, toolName, input, charter)
    const turn = this.turns.get(agent.id)
    const untrusted = this.tainted.has(agent.id)
    const charterLevel = charter.autonomy[classification.actionClass]
    return {
      residentId: charter.residentId,
      dutyId: turn?.duty?.id,
      classification,
      charterLevel,
      dutyLevel: turn?.duty?.autonomy,
      taskLevel: turn?.taskOverride,
      untrusted,
      effectiveLevel: effectiveLevel(charterLevel, [turn?.duty?.autonomy, turn?.taskOverride], untrusted),
    }
  }
}
