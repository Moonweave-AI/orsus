/**
 * The `environment` model tool family: status, snapshot, approved restore and change requests, and port forwards
 * for the environment bound to the calling Agent.
 * @module @moonweaveai/cantilune-experimental-tool-environment
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-environment'
import type {} from '@moonweaveai/cantilune-experimental-environment-egress'
import type {} from '@moonweaveai/cantilune-mcp-client'
import type {} from '@moonweaveai/cantilune-user-approval'
import type { PreToolDecision } from '@moonweaveai/cantilune-tools'
import z from '@moonweaveai/schemastery'
import { ApprovalLedger } from './approver.ts'
import { ForwardRegistry } from './forward.ts'
import {
  approvalPrompt, createEnvironmentTool, ENVIRONMENT_TOOL_NAME, readArguments, restoreKey,
} from './tool.ts'
import { isWidening, resolveRequest } from './request.ts'

export * from './request.ts'
export { ENVIRONMENT_TOOL_NAME } from './tool.ts'

/** Cordis plugin name. */
export const name = 'tool-environment'

/** Services that own tool registration, environments, and Agent bindings. */
export const inject = ['tools', 'environments', 'environmentBindings']

const PLUGIN = '@moonweaveai/cantilune-experimental-tool-environment'

/** Deployment configuration of the forward_port action. */
export interface Config {
  /** Maximum simultaneous forwards of one Agent. */
  maxForwards: number
  /** Maximum simultaneously open connections of one forward. */
  maxForwardedConnections: number
  /** Executable inside the environment that runs the relay source. */
  relayCommand: string
  /** Milliseconds a relay process may take to exit before it is terminated. */
  relayGraceMs: number
}

/** Config fields a deployment may omit. */
export type ConfigInput = Partial<Config>

/** Validated configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxForwards: z.number().min(1).step(1).default(4),
  maxForwardedConnections: z.number().min(1).step(1).default(16),
  relayCommand: z.string().default('node'),
  relayGraceMs: z.number().min(1).default(2000),
})

function validate(config: Config): void {
  if (config.relayCommand.trim() === '') throw new Error('tool-environment: relayCommand must not be empty')
}

/** Keep an earlier listener's ask (for example taint) and append the environment change diff to its texts. */
function withDiff(ask: Extract<PreToolDecision, { kind: 'ask' }>, diff: string): PreToolDecision {
  const append = (text: string | undefined): string => text === undefined ? diff : `${text}\n\n${diff}`
  const localized = Object.fromEntries(Object.entries(ask.displayReason ?? {}).map(([locale, text]) => [locale, append(text)]))
  return { ...ask, reason: append(ask.reason), displayReason: { ...localized, en: append(ask.displayReason?.en ?? ask.reason) } }
}

/**
 * Register the tool, its approval gate, and the restore-approval answerer.
 * @param ctx - context with the tool registry, environments, and bindings.
 * @param config - forward tunables.
 */
export function apply(ctx: Context, config: Config): void {
  validate(config)
  const forwards = new ForwardRegistry(ctx, {
    maxForwards: config.maxForwards, maxConnections: config.maxForwardedConnections,
    relayCommand: config.relayCommand, relayGraceMs: config.relayGraceMs,
  })
  const approvedRestores = new Set<string>()
  const approvals = new ApprovalLedger(ENVIRONMENT_TOOL_NAME)
  const tool = createEnvironmentTool(ctx, { forwards, approvedRestores, approvals })
  ctx.tools.register(tool)
  ctx.tools.attestEffect(tool, { plugin: PLUGIN, effect: 'write' })
  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = await next()
    if (decision.kind === 'deny' || exec.name !== ENVIRONMENT_TOOL_NAME || exec.agent === undefined) return decision
    const args = readArguments(exec.arguments)
    if (args === undefined) return decision
    let prompt: string | undefined
    try {
      const request = resolveRequest(args)
      prompt = isWidening(request) ? approvalPrompt(ctx, exec.agent, request) : undefined
    } catch (_invalidArguments: unknown) {
      // Invalid arguments reach no effect: the tool body rejects them with the same message.
      ctx.logger.debug('An environment request failed approval preflight.')
      return decision
    }
    if (prompt === undefined) return decision
    return decision.kind === 'ask' ? withDiff(decision, prompt) : { kind: 'ask', reason: prompt, displayReason: { en: prompt } }
  })
  ctx.on('environment/restore-approval', async (request, next) => {
    return approvedRestores.delete(restoreKey(request.environmentId, request.snapshotId)) ? 'allowed-once' : next()
  })
  ctx.on('session/event', (session, event) => { approvals.observe(session, event) })
  ctx.on('agent/disposed', ({ agent }) => { void forwards.retire(agent) })
  ctx.effect(function* () { yield () => { approvals.clear() } }, 'tool-environment.approvals')
  ctx.effect(function* () { yield () => forwards.closeAll() }, 'tool-environment.forwards')
}
