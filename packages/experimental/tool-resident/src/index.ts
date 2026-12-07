/** Model tool for reading the calling resident's applied charter. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-resident-profile-controller'
import { defineTool, type ToolRunContext } from '@moonweaveai/cantilune-tools'
import { classifyCantiluneCall } from '@moonweaveai/cantilune-cantilune-tools'
import { createLifecycleTools } from './lifecycle-tools.ts'
import { READ_OUTPUT } from './schemas.ts'

const PLUGIN = '@moonweaveai/cantilune-experimental-tool-resident'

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
 * Register the charter read tool, the autonomy classifier of the `canti_*` operation catalog, and the agent lifecycle
 * tools while the autonomy gate and the agent lifecycle
 * service are both mounted, so a lifecycle tool never runs ungated.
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
  ctx.tools.attestEffect(readCharter, { plugin: PLUGIN, intrinsic: true, effect: 'read' })
  ctx.inject(['autonomy'], (scope) => {
    scope.effect(() => scope.autonomy.registerClassifier(classifyCantiluneCall), 'tool-resident.cantilune-classifier')
  })
  ctx.inject(['autonomy', 'agentLifecycle'], (scope) => {
    for (const tool of createLifecycleTools(scope)) {
      scope.tools.register(tool)
      scope.tools.attestEffect(tool, { plugin: PLUGIN, effect: 'write' })
      scope.effect(() => scope.autonomy.declare(tool.name, 'workforce'), `tool-resident.${tool.name}`)
    }
  })
}
