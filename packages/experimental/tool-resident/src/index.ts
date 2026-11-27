/** Model tool for reading the calling resident's applied charter. */

import type { Context } from '@moonweaveai/cordis'
import { defineTool, type ToolRunContext } from '@moonweaveai/dsh-tools'
import { READ_OUTPUT } from './schemas.ts'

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
 * Register the charter read tool.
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
  ctx.tools.attestEffect(readCharter, { plugin: '@moonweaveai/dsh-experimental-tool-resident', intrinsic: true, effect: 'read' })
}
