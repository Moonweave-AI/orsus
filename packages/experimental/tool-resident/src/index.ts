/** Model tools for reading an applied charter and proposing changes for human review. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-autonomy'
import { charterPatchSchema } from '@moonweaveai/dsh-experimental-resident'
import { defineTool, type ToolRunContext } from '@moonweaveai/dsh-tools'
import { PROPOSE_OUTPUT, PROPOSE_PARAMETERS, READ_OUTPUT } from './schemas.ts'

/** Cordis plugin name. */
export const name = 'tool-resident'

/** Services that own tool registration and durable charters. */
export const inject = ['tools', 'residentCharters']

function sessionOf(exec: ToolRunContext) {
  if (exec.agent === undefined) throw new Error('Charter tools require a calling Agent.')
  exec.signal.throwIfAborted()
  return exec.agent.session.id
}

/**
 * Register the charter tools without exposing the Host approval operation.
 * @param ctx - tool and resident registries.
 */
export function apply(ctx: Context): void {
  const readCharter = defineTool({
    name: 'resident_charter_read',
    description: 'Read your current applied charter, including your duties, autonomy, and permissions.',
    parameters: {},
    output: {
      schema: READ_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute(_args, exec) {
      return Promise.resolve(ctx.residentCharters.charterForSession(sessionOf(exec)))
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: 'Read charter' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Read charter' },
  })
  ctx.tools.register(readCharter)
  ctx.inject(['autonomy'], scope => scope.autonomy.registerReadTool(readCharter))

  ctx.tools.register(defineTool({
    name: 'resident_charter_propose',
    description: 'Store a proposed change to your charter for human review. Your active charter and permissions stay the same.',
    parameters: PROPOSE_PARAMETERS,
    output: {
      schema: PROPOSE_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const session = sessionOf(exec)
      const baseRevision = ctx.residentCharters.charterForSession(session).revision
      const patch = charterPatchSchema.parse(args.patch)
      const proposalId = await ctx.residentCharters.proposeCharter(session, { baseRevision, patch, reason: args.reason }, exec.signal)
      return { proposalId, baseRevision, state: 'draft' as const }
    },
    presentCall: args => ({ card: 'generic', kind: 'edit', title: 'Propose charter change', rawInput: args.reason }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Stored charter draft' },
  }))
}
