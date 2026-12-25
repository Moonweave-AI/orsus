/** Turn Space ledger events into duty trigger events. */

import { randomUUID } from 'node:crypto'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { TriggerEventId, type TriggerSource } from '../types.ts'

/**
 * Reasons the Space ledger passes to `space/changed`, listed in `packages/workspace/space/src/index.ts`.
 * Configuring a reason outside this list fails at construction.
 */
export const SPACE_CHANGE_REASONS = [
  'acceptance-association-restored', 'acceptance-baseline', 'access-decided', 'access-requested', 'access-withdrawn',
  'agent-deleted', 'agent-directory', 'agent-saved', 'agent-session',
  'agent-status-changed', 'audience', 'comment-added', 'comment-answered', 'comment-deleted',
  'comment-edited', 'comment-reply-state', 'comment-resolved', 'cursor', 'formal-plan', 'grant',
  'grant-revoked', 'member', 'member-responsibility', 'member-role', 'mount-attached', 'mount-changed',
  'mount-detached', 'navigation-exclusion', 'notice-resolved', 'page-created', 'page-deleted', 'page-purged', 'page-restored', 'page-trashed',
  'page-updated', 'page-visited', 'preview-rejected', 'project', 'property', 'property-button',
  'property-copy', 'property-definition', 'property-option', 'property-trigger', 'public-comment', 'record-execution-prepared', 'reference-added',
  'reference-removed', 'revision-appended', 'run-accepted', 'run-artifacts', 'run-phase', 'run-session',
  'run-stage', 'run-submitted', 'run-work-set-created', 'settings', 'space-archived', 'space-created',
  'space-deleted', 'space-home', 'space-renamed',
  'space-restored', 'task-agreement', 'task-attempt-stopped', 'task-bulk', 'task-evidence-adopted', 'task-evidence-selected', 'task-reopened',
  'task-rework', 'task-transition', 'task-key-prefix', 'task-keys-backfilled', 'task-relations', 'team-activity', 'team-dispatch', 'verification-case',
  'verification-classified', 'view-deleted', 'work-set',
] as const

/** A reason the Space ledger can emit with `space/changed`. */
export type SpaceChangeReason = typeof SPACE_CHANGE_REASONS[number]

/** Payload of the Host `space/changed` event. The event carries no actor. */
export interface SpaceChangedPayload {
  readonly spaceId: string
  readonly reason: string
}

/** Payload of the Host `space/comment-mentioned` event, reduced to the fields the adapter reads. */
export interface SpaceMentionPayload {
  readonly comment: { readonly id: string }
  readonly agent: { readonly id: string }
  readonly page: { readonly id: string }
}

/** Event subscription surface of the Host context; each method returns its disposer. */
export interface SpaceEventHost {
  on(name: 'space/changed', listener: (payload: SpaceChangedPayload) => void): () => void
  on(name: 'space/comment-mentioned', listener: (payload: SpaceMentionPayload) => void): () => void
}

/** Options for {@link createDutySpaceEventSource}. */
export interface DutySpaceEventOptions {
  /** Clock that stamps `occurredAt`. */
  readonly clock: Clock
  /** `space/changed` reasons that produce an untargeted `space-event`; other reasons are ignored. */
  readonly reasons: readonly SpaceChangeReason[]
  /**
   * Map a mentioned Space agent to its resident.
   * @param agentId - Space agent id from the mention.
   * @returns the resident id, or undefined when the agent is not a resident (the mention is ignored).
   */
  residentFor(agentId: string): ResidentId | undefined
}

function textPayload(value: unknown) {
  return [{ type: 'text' as const, text: JSON.stringify(value) }]
}

/**
 * Create the Space event source for registration with `ctx.duties.registerSource`.
 * Changes are untargeted events routed by duty subscriptions; a mention is targeted at the mentioned resident.
 * Both carry `internal` trust because the Space ledger wrote them after its own authorization.
 * `space/changed` names no actor, so a resident's own writes re-enter this source. Duty cooldown and daily caps
 * are the only limit on that loop; a duty that subscribes to a reason its resident causes must configure them.
 * Each change gets a distinct `dedupeKey` (a per-source sequence), so admission never collapses two changes of
 * the same page into one; a mention keeps one key per comment and agent.
 * @param host - Host context event subscription surface.
 * @param options - clock, accepted change reasons, and agent-to-resident lookup.
 * @returns a trigger source of kind `space-event`.
 * @throws TypeError when `reasons` contains a value outside {@link SPACE_CHANGE_REASONS}.
 */
export function createDutySpaceEventSource(host: SpaceEventHost, options: DutySpaceEventOptions): TriggerSource {
  const unknown = options.reasons.filter(reason => !(SPACE_CHANGE_REASONS as readonly string[]).includes(reason))
  if (unknown.length > 0) throw new TypeError(`unknown space change reasons: ${unknown.join(', ')}`)
  const reasons = new Set<string>(options.reasons)
  let sequence = 0
  return {
    kind: 'space-event',
    describe: () => `Space events: ${options.reasons.join(', ')} and resident mentions`,
    start(emit) {
      const stopChanged = host.on('space/changed', ({ spaceId, reason }) => {
        if (!reasons.has(reason)) return
        emit({
          id: TriggerEventId(randomUUID()),
          kind: 'space-event',
          origin: { source: 'space', ref: spaceId },
          trust: 'internal',
          dedupeKey: JSON.stringify(['changed', spaceId, reason, sequence++]),
          occurredAt: options.clock.now(),
          payload: textPayload({ spaceId, reason }),
          topicHint: reason,
        })
      })
      const stopMentioned = host.on('space/comment-mentioned', ({ comment, agent, page }) => {
        const resident = options.residentFor(agent.id)
        if (resident === undefined) return
        emit({
          id: TriggerEventId(randomUUID()),
          kind: 'space-event',
          origin: { source: 'space', ref: page.id },
          trust: 'internal',
          dedupeKey: JSON.stringify(['mention', comment.id, agent.id]),
          occurredAt: options.clock.now(),
          payload: textPayload({ reason: 'comment-mentioned', commentId: comment.id, pageId: page.id }),
          targets: [resident],
          topicHint: 'comment-mentioned',
        })
      })
      return () => {
        stopChanged()
        stopMentioned()
      }
    },
  }
}
