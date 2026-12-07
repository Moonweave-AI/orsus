/**
 * Read or change the calling Session's working directory.
 * @module @moonweaveai/cantilune-tool-working-directory
 */

import type { Context } from '@moonweaveai/cordis'
import { defineTool } from '@moonweaveai/cantilune-tools'
import type {} from '@moonweaveai/cantilune-working-directory'

/** Cordis plugin name. */
export const name = 'tool-working-directory'
/** Services used by the tool. */
export const inject = ['tools', 'workingDirectory']

/**
 * Register the working-directory tool for this composition.
 * @param ctx - context providing the tool registry and directory owner.
 */
export function apply(ctx: Context): void {
  const workingDirectoryTool = defineTool({
    name: 'working_directory',
    description: 'Read the current working directory, or change it with cd. Relative paths use the current directory. Existing shells and running processes keep their own directories.',
    parameters: {
      cd: { type: 'string', description: 'Existing directory to enter. Omit to read the current directory.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { cwd: { type: 'string', required: true, description: 'Current absolute working directory.' } },
      },
      render: (_args, value) => [{ type: 'text', text: value.cwd }],
    },
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error('working_directory requires an agent Session')
      const cwd = args.cd === undefined
        ? await ctx.workingDirectory.ensure(exec.agent, exec.signal)
        : await ctx.workingDirectory.set(exec.agent, args.cd, exec.signal)
      return { cwd }
    },
  })
  ctx.tools.register(workingDirectoryTool)
  ctx.tools.attestEffect(workingDirectoryTool, {
    plugin: '@moonweaveai/cantilune-tool-working-directory',
    effect: (args: unknown) => (
      typeof args === 'object' && args !== null && !Array.isArray(args)
      && (args as { cd?: unknown }).cd === undefined
        ? 'read'
        : 'write'
    ),
  })
}
