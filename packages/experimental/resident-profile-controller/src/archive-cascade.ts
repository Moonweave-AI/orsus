/**
 * The steps of an archive that hand over or pause what the agent owned in other packages. Each step calls the owning
 * service's public API when that service is mounted, and reports `unavailable` when it is not. Every step can be
 * repeated: records it already handled are no longer the agent's, so a resumed archive reports only new work.
 * @module @moonweaveai/cantilune-experimental-resident-profile-controller/src/archive-cascade
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-automations'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-objectives'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-experimental-space-chat'
import type {} from '@moonweaveai/cantilune-schedule'
import type { RevokedItem } from './types.ts'

/** Who receives the agent's objectives and acts for the archive. */
export interface CascadeActor {
  /** Human principal that decided the archive. */
  readonly principal: string
}

const unavailable = (kind: RevokedItem['kind'], detail: string): RevokedItem =>
  ({ kind, outcome: 'unavailable', count: 0, detail })

/**
 * Hand the agent's objectives to the deciding human.
 * @param ctx - Host context with an optional objectives service.
 * @param residentId - archived agent.
 * @param actor - the deciding human, who becomes the owner.
 * @returns the step report.
 */
async function reassignObjectives(ctx: Context, residentId: ResidentId, actor: CascadeActor): Promise<RevokedItem> {
  const objectives = ctx.get('objectives')
  if (objectives === undefined) return unavailable('objectives', 'objectives is not mounted')
  const owned = objectives.objectives().filter(objective =>
    objective.archived !== true && objective.owner !== null && objective.owner.kind === 'agent' && objective.owner.resident === residentId)
  for (const objective of owned) {
    await objectives.updateObjective(objective.id, { owner: { kind: 'human', principal: actor.principal } })
  }
  return { kind: 'objectives', outcome: 'reassigned', count: owned.length, detail: actor.principal }
}

/**
 * Pause the follow-ups scheduled in the agent's threads.
 * @param ctx - Host context with an optional schedule service.
 * @param residentId - archived agent.
 * @returns the step report.
 */
async function pauseSchedules(ctx: Context, residentId: ResidentId): Promise<RevokedItem> {
  const schedule = ctx.get('schedule')
  if (schedule === undefined) return unavailable('schedules', 'schedule is not mounted')
  const sessions = new Set<string>(ctx.residents.threads(residentId).map(thread => thread.sessionId))
  let paused = 0
  for (const entry of await schedule.catalog()) {
    if (!sessions.has(entry.sessionId) || entry.status !== 'active' || entry.paused === true) continue
    const result = await schedule.setPaused({ id: entry.id, sessionId: entry.sessionId, paused: true })
    if (result.changed) paused++
  }
  return { kind: 'schedules', outcome: 'paused', count: paused }
}

/**
 * Disable the automation rules the agent authorizes.
 * @param ctx - Host context with an optional automations service.
 * @param residentId - archived agent, whose id is its Space principal.
 * @returns the step report.
 */
async function pauseAutomations(ctx: Context, residentId: ResidentId): Promise<RevokedItem> {
  const automations = ctx.get('automations')
  if (automations === undefined) return unavailable('automations', 'automations is not mounted')
  const rules = automations.list().filter(rule => rule.authorizer === residentId && rule.enabled && rule.origin.kind === 'native')
  for (const rule of rules) await automations.update(rule.id, { enabled: false }, { principal: residentId }, rule.revision)
  return { kind: 'automations', outcome: 'paused', count: rules.length }
}

/**
 * Stop the agent's running work in the chats it belongs to. The bus revocation that follows denies its sends, so its
 * membership stays and the history remains readable, but the agent can no longer post.
 * @param ctx - Host context with an optional chat service.
 * @param residentId - archived agent.
 * @param actor - the deciding human, whose channels are searched.
 * @returns the step report.
 */
async function silenceChats(ctx: Context, residentId: ResidentId, actor: CascadeActor): Promise<RevokedItem> {
  const chat = ctx.get('spaceChat')
  if (chat === undefined) return unavailable('chat', 'space-chat is not mounted')
  const human = { kind: 'human' as const, principal: actor.principal }
  const channels = chat.channels(human).filter(channel =>
    channel.members.some(member => member.kind === 'agent' && member.resident === residentId))
  for (const channel of channels) await chat.stopAgents(channel.id, human, residentId)
  return { kind: 'chat', outcome: 'read-only', count: channels.length }
}

/**
 * End the allowances that still cover the agent's calls, so an archived agent keeps no earlier approval.
 * @param ctx - Host context with an optional autonomy allowance store.
 * @param residentId - archived agent.
 * @returns the step report.
 */
async function revokeAllowances(ctx: Context, residentId: ResidentId): Promise<RevokedItem> {
  const allowances = ctx.get('autonomyAllowances')
  if (allowances === undefined) return unavailable('allowances', 'autonomy allowances are not mounted')
  const revoked = await allowances.revokeResident(residentId)
  return { kind: 'allowances', outcome: 'revoked', count: revoked.length }
}

/**
 * Run every cascade step in order.
 * @param ctx - Host context.
 * @param residentId - agent being archived, already drained and with its duties paused.
 * @param actor - the deciding human.
 * @returns one report per step, in step order. A step whose owning service is not mounted reports `unavailable`.
 */
export async function runArchiveCascade(ctx: Context, residentId: ResidentId, actor: CascadeActor): Promise<RevokedItem[]> {
  return [
    await reassignObjectives(ctx, residentId, actor),
    await pauseSchedules(ctx, residentId),
    await pauseAutomations(ctx, residentId),
    await silenceChats(ctx, residentId, actor),
    await revokeAllowances(ctx, residentId),
  ]
}
