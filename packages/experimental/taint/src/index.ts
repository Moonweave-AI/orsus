/**
 * Per-Session taint state and sink gating, provided as `ctx.taint`: the lowest trust that influenced the model
 * since the last human-verified input, and a decision for sensitive operations while that trust is `untrusted`.
 * @module @moonweaveai/dsh-experimental-taint
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-session-projection'
import type {} from '@moonweaveai/dsh-tools'
import { resolveTaintSpec, type Config } from './config.ts'
import { taintProjection } from './projection.ts'
import { TaintServiceImpl } from './service.ts'

export { Config, resolveTaintSpec, type ConfigInput, type SinkToolRule, type SinkToolSpec, type TaintSpec } from './config.ts'
export { TAINT_DENIAL_NAME, TAINT_SINK_REFUSED, TaintConfigInvalid, TaintError } from './errors.ts'
export { CLEAN_STATE, isLower, messageTrust, taintProjection, UNREADABLE_RECORD } from './projection.ts'
export { TaintServiceImpl } from './service.ts'
export type * from './types.ts'
export { SINK_CLASSES, SINK_POLICIES, TAINT_LEVELS, TAINT_OBSERVED_TYPE, TAINT_REASONS } from './vocabulary.ts'

/** Cordis plugin name. */
export const name = 'taint'

/** Services required before `ctx.taint` mounts. */
export const inject = ['tools', 'sessionProjections']

/**
 * Validate the settings, register the taint projection and its listeners, and provide `ctx.taint`.
 * @param ctx - Host context with the tool runtime and the Session projection registry.
 * @param config - settings as loaded.
 * @throws TaintConfigInvalid when a setting is invalid; nothing is registered.
 */
export function apply(ctx: Context, config: Config): void {
  const service = new TaintServiceImpl(ctx, resolveTaintSpec(config))
  ctx.effect(function* () {
    // Cordis runs the yielded disposers in reverse: withdraw `ctx.taint`, then the listeners, then the egress marks.
    yield () => { service.dispose() }
    yield ctx.sessionProjections.register(taintProjection)
    yield ctx.on('tools/pre-execute', (exec, next) => service.gate(exec, next))
    yield ctx.on('tools/result', (exec, result) => { service.observeResult(exec, result) })
    yield ctx.on('session/event', (session, event) => { service.observeEvent(session, event) })
    yield ctx.on('session/disposed', (session) => { service.disposeSession(session) })
    yield ctx.provide('taint', service)
  }, 'taint.service')
}
