/**
 * Per-Session taint state and sink gating, provided as `ctx.taint`: the lowest trust that influenced the model
 * since the last human-verified input, and a decision for sensitive operations while that trust is `untrusted`.
 * @module @moonweaveai/cantilune-experimental-taint
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-session-projection'
import type {} from '@moonweaveai/cantilune-tools'
import type {} from '@moonweaveai/cantilune-api-session-controller/types'
import type {} from '@moonweaveai/cantilune-experimental-agent-bus'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-human-inbox'
import type {} from '@moonweaveai/cantilune-storage-domain'
import { resolveTaintSpec, type Config } from './config.ts'
import { FileLabels, taintFileDomainSpec } from './files.ts'
import { taintProjection } from './projection.ts'
import { TaintServiceImpl } from './service.ts'

export { Config, type ConfigInput, type FileCommandRule, type ShellToolRule, type SinkToolRule } from './config.ts'
export { TAINT_DENIAL_NAME, TAINT_SINK_REFUSED, TaintConfigInvalid, TaintError, TaintSinkUngated } from './errors.ts'
export type * from './types.ts'
export { SINK_CLASSES, SINK_POLICIES, TAINT_LEVELS, TAINT_OBSERVED_TYPE, TAINT_REASONS } from './vocabulary.ts'

/** Cordis plugin name. */
export const name = 'taint'

/** Services required before `ctx.taint` mounts. */
export const inject = ['tools', 'sessionProjections', 'storageDomain']

/**
 * Validate the settings, open the durable file labels, register the taint projection and its listeners, and provide
 * `ctx.taint`. Egress marks of Sessions that are tainted when the plugin loads are set before it returns.
 * @param ctx - Host context with the tool runtime, the Session projection registry, and the storage domain facility.
 * @param config - settings as loaded.
 * @throws TaintConfigInvalid when a setting is invalid; nothing is registered.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const spec = resolveTaintSpec(config)
  const domain = await ctx.storageDomain.open(taintFileDomainSpec)
  let closing: Promise<void> | undefined
  const release = (): Promise<void> => closing ??= domain.close()
  try {
    const files = new FileLabels(spec.maxTrackedFiles, domain, (error) => {
      ctx.logger.warn(`taint: a file label was not stored; it holds until the Host stops: ${String(error)}`)
    })
    ctx.effect(() => release, 'taint.domain')
    ctx.effect(() => ctx.sessionProjections.register(taintProjection), 'taint.projection')
    const service = new TaintServiceImpl(ctx, spec, files)
    mount(ctx, service)
  } catch (error) {
    // The plugin may unload while the domain opens; its effect is then refused, and the open domain would otherwise stay reserved.
    await release()
    throw error
  }
}

function mount(ctx: Context, service: TaintServiceImpl): void {
  ctx.effect(function* () {
    // Cordis runs the yielded disposers in reverse: listeners first, then egress marks; `TaintServiceImpl` and `taint.domain` unwind after.
    yield () => { service.dispose() }
    yield ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      const decision = await next()
      if (decision.kind === 'reject') return decision
      const messages = await service.tagSkillMessages(agent, decision.messages, signal)
      return messages === decision.messages ? decision : { ...decision, messages }
    }, { prepend: true })
    // The gate runs first so no other listener answers a tainted sink call before it; the dispatch listener is the backstop.
    yield ctx.on('tools/pre-execute', (exec, next) => service.gate(exec, next), { prepend: true })
    yield ctx.on('tools/execute', (exec, next) => service.guardDispatch(exec, next), { prepend: true })
    yield ctx.on('tools/result', (exec, result) => { service.observeResult(exec, result) })
    yield ctx.on('session/event', (session, event) => { service.observeEvent(session, event) })
    yield ctx.on('session/disposed', (session) => { service.disposeSession(session) })
    // An owner prompt through the Session controller is a person's own input; only such a prompt can clear taint.
    yield ctx.on('api-session/records-owner-prompt', () => true)
    yield ctx.inject(['autonomy'], (scope) => {
      scope.effect(() => scope.autonomy.registerSinkGate(exec => service.sinkAsk(exec)), 'taint.autonomy-gate')
    }).dispose
    yield ctx.inject(['agentBus'], (scope) => {
      scope.effect(() => scope.agentBus.registerTrustSource((id) => {
        const session = ctx.get('sessions')?.get(id)
        return session === undefined ? undefined : service.envelopeTrust(session)
      }), 'taint.bus-trust')
    }).dispose
    service.reconcile()
  }, 'taint.service')
}
