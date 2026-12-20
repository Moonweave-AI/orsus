/**
 * Mounts `@moonweaveai/orsus-experimental-computer-use-guard` at Full autonomy and exposes a
 * deterministic CUA test tool routed through `enforceCuaBeforeAction`, demonstrating structured
 * never-operate refusals for a password manager (1Password), a secure text field
 * (`AXSecureTextField`), and a payment button (`Pay now`) without touching a live OS display.
 */

import type { Context } from '@moonweaveai/cordis'
import type { CuaActionIntent, CuaBeforeActionKind } from '@moonweaveai/orsus-cua'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { enforceCuaBeforeAction } = await loadFixtureModule('packages/experimental/cua/src/index.ts') as typeof import('@moonweaveai/orsus-cua')
const { defineTool } = await loadFixtureModule('packages/core/tools/src/index.ts') as typeof import('@moonweaveai/orsus-tools')
const { Config: GuardConfig, createComputerUseGuardPlugin } = await loadFixtureModule('packages/experimental/computer-use-guard/src/index.ts') as typeof import('../../../packages/experimental/computer-use-guard/src/index.ts')
export const name = 'computer-guard-never-fixture'

const TOOL_NAME = 'computer_guard_action'

/**
 * Mount the computer-use guard at Full autonomy and register the guarded action tool.
 * @param ctx - Host Cordis context.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.plugin(
    createComputerUseGuardPlugin({
      currentProcessPid: 99999,
      resolveAutonomyMode: () => 'full',
    }),
    GuardConfig({}),
  )

  await ctx.plugin({
    name: 'computer-guard-never-wire',
    inject: ['tools'],
    apply: (inner: Context) => {
      const tool = defineTool({
        name: TOOL_NAME,
        description: 'Dispatch a guarded computer-use input action through the cua/before-action waterfall.',
        parameters: {
          action: {
            type: 'string',
            required: true,
            enum: ['click', 'typeText', 'pressKey', 'setValue', 'paste'] as const,
            description: 'Input operation to dispatch.',
          },
          appName: {
            type: 'string',
            required: true,
            description: 'Target application display name.',
          },
          bundleId: {
            type: 'string',
            description: 'Optional platform bundle identifier.',
          },
          role: {
            type: 'string',
            description: 'Optional accessibility role of the targeted control.',
          },
          title: {
            type: 'string',
            description: 'Optional accessible title or label of the targeted control.',
          },
          intent: {
            type: 'string',
            enum: ['none', 'send', 'submit', 'delete', 'publish', 'pay'] as const,
            description: 'Optional model-declared committing intent.',
          },
        } as const,
        output: {
          schema: {
            type: 'object',
            additionalProperties: true,
            properties: {
              dispatched: { type: 'boolean', required: true },
            },
          } as const,
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        async execute(args, exec) {
          if (exec.agent === undefined) {
            throw new Error('computer_guard_action requires an agent-owned execution.')
          }
          await enforceCuaBeforeAction(inner, {
            session: exec.agent.id,
            agent: exec.agent,
            target: {
              app: {
                name: args.appName,
                ...(args.bundleId === undefined ? {} : { bundleId: args.bundleId }),
              },
              ...(args.role === undefined ? {} : { role: args.role }),
              ...(args.title === undefined ? {} : { title: args.title }),
            },
            action: args.action as CuaBeforeActionKind,
            ...(args.intent === undefined ? {} : { declaredIntent: args.intent as CuaActionIntent }),
            callId: exec.callId,
            signal: exec.signal,
          })
          return { dispatched: true }
        },
      })
      inner.tools.register(tool)
      inner.tools.attestEffect(tool, { plugin: 'computer-guard-never-fixture', effect: 'write' })
    },
  })
}
