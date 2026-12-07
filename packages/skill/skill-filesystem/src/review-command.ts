/**
 * The `/skill-review` command: the human-facing way to approve or revoke a third-party skill.
 *
 * A review decision takes effect only when a person submits the exact line `/skill-review approve|revoke <name>
 * <digest>` through a command surface. The handler confirms that line to the skill registry for the one decision it
 * names; the record then points at the Session's `command/run` event that holds the line. No model tool reaches the
 * command registry, so the model cannot approve a skill it can read. The command exists only when third-party
 * roots are configured, so a default composition adds nothing to the command menu.
 *
 * @module @moonweaveai/cantilune-skill-filesystem/review-command
 */

import type { Context } from '@moonweaveai/cordis'
import { CommandDefinitionId } from '@moonweaveai/cantilune-commands/brand'
import type { CommandInvocation, CommandResult } from '@moonweaveai/cantilune-commands'
import type { SkillReviewDecision, SkillReviewer } from '@moonweaveai/cantilune-skill'

/** Name of the review command, without the leading slash. */
export const REVIEW_COMMAND = 'skill-review'

const USAGE = 'Usage: /skill-review (list skills awaiting review) | /skill-review approve|revoke <name> <digest>'

function keyOf(decision: SkillReviewDecision): string {
  return `${decision.action}\0${decision.name}\0${decision.digest}`
}

/**
 * Register the review command and the review authority that backs it, once a command registry is mounted.
 * @param ctx - plugin context supplying `skills` and the optional `commands` registry.
 */
export function registerReviewCommand(ctx: Context): void {
  ctx.inject(['commands'], (commandCtx) => {
    /** Decisions a person submitted whose registry call is still running. */
    const submitted = new Map<string, SkillReviewer>()
    commandCtx.skills.registerReviewAuthority({
      confirm(decision) {
        const key = keyOf(decision)
        const reviewer = submitted.get(key)
        submitted.delete(key)
        return reviewer
      },
    })
    commandCtx.commands.register({
      definitionId: CommandDefinitionId('@moonweaveai/cantilune-skill-filesystem'),
      name: REVIEW_COMMAND,
      description: 'Review third-party skills: list those awaiting review, or approve or revoke one by name and digest',
      input: { hint: '[approve|revoke <name> <digest>]' },
      handler: async (invocation: CommandInvocation): Promise<CommandResult> => {
        const { agent, commandId, signal } = invocation
        const words = invocation.rawInput.split(/\s+/u).filter(word => word !== '')
        const lookup = { signal, scope: agent }
        if (words.length === 0) {
          const pending = await ctx.skills.pendingReviews(lookup)
          if (pending.length === 0) return { kind: 'success', text: 'No third-party skills are awaiting review.' }
          return {
            kind: 'success',
            text: pending
              .map(entry => `${entry.name} (${entry.state}) publisher ${entry.publication.publisher}, version ${entry.publication.version}, digest ${entry.publication.digest}`)
              .join('\n'),
          }
        }
        const [action, name, digest, ...extra] = words
        if ((action !== 'approve' && action !== 'revoke') || name === undefined || digest === undefined || extra.length > 0) {
          return { kind: 'error', text: USAGE }
        }
        const decision: SkillReviewDecision = { action, name, digest }
        const key = keyOf(decision)
        submitted.set(key, { kind: 'human', via: 'command', sessionId: agent.id, commandId })
        try {
          const record = await ctx.skills.review(decision, lookup)
          return { kind: 'success', text: `${record.action === 'approve' ? 'Approved' : 'Revoked'} ${record.name} ${record.version} from ${record.publisher} at ${record.digest}.` }
        } catch (error) {
          signal.throwIfAborted()
          // The registry rejects with an Error for every refusal and provider failure.
          return { kind: 'error', text: (error as Error).message }
        } finally {
          submitted.delete(key)
        }
      },
    })
  })
}
