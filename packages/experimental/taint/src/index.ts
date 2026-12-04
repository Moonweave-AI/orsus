/**
 * Per-Session taint state and sink gating, provided as `ctx.taint`: the lowest trust that influenced the model
 * since the last human-verified input, and a decision for sensitive operations while that trust is `untrusted`.
 * @module @moonweaveai/dsh-experimental-taint
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-session-projection'
import type {} from '@moonweaveai/dsh-tools'
import type {} from '@moonweaveai/dsh-api-session-controller/types'
import type {} from '@moonweaveai/dsh-experimental-agent-bus'
import type {} from '@moonweaveai/dsh-experimental-autonomy'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-storage-domain'
import { resolveTaintSpec, type Config } from './config.ts'
import { FileLabels, taintFileDomainSpec } from './files.ts'
import { taintProjection } from './projection.ts'
import { TaintServiceImpl } from './service.ts'

export {
  Config, resolveTaintSpec, type ConfigInput, type FileCommandRule, type ShellToolRule, type SinkToolRule, type SinkToolSpec,
  type TaintSpec,
} from './config.ts'
export { taintFileDomainSpec } from './files.ts'
export { TAINT_DENIAL_NAME, TAINT_SINK_REFUSED, TaintConfigInvalid, TaintError } from './errors.ts'
export { CLEAN_STATE, isLower, messageTrust, taintProjection, UNREADABLE_RECORD } from './projection.ts'
export { TaintServiceImpl } from './service.ts'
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
  const files = new FileLabels(spec.maxTrackedFiles, domain, (error) => {
    ctx.logger.warn(`taint: a file label was not stored; it holds until the Host stops: ${String(error)}`)
  })
  const service = new TaintServiceImpl(ctx, spec, files)
  ctx.effect(function* () {
    // Cordis runs the yielded disposers in reverse: withdraw `ctx.taint`, then the listeners, then the egress marks and labels.
    yield () => domain.close()
    yield () => { service.dispose() }
    yield ctx.sessionProjections.register(taintProjection)
    yield ctx.on('tools/pre-execute', (exec, next) => service.gate(exec, next))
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
    yield ctx.provide('taint', service)
    service.reconcile()
  }, 'taint.service')
}
