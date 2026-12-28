/**
 * App definitions of the shipped product. The plugin adds them to `ctx.integrations`.
 * @module @moonweaveai/orsus-experimental-integration-apps
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-integrations'
import { createApps } from './apps.ts'
import { stopColabRuntimes } from './apps/colab.ts'
import { ColabTool, type ColabSubprocess } from './apps/colab-tool.ts'
import { resolveLocalMessageHost } from './apps/local-message-bridge.ts'
import { QqBotGatewaySupervisor, QqBotTokenCache } from './apps/qqbot-v2.ts'
import { WechatSendLimit } from './apps/send-limit.ts'

export { apps, createApps } from './apps.ts'
export { COLAB_ACCELERATORS, createColabApp } from './apps/colab.ts'
export { ColabTool } from './apps/colab-tool.ts'

/** Services the plugin needs. */
export const inject = ['integrations']

function isSubprocess(service: unknown): service is ColabSubprocess {
  return typeof service === 'object' && service !== null && 'spawn' in service && typeof service.spawn === 'function'
}

/** The connection changes the integrations service announces beside its public interface. */
interface ConnectionChanges {
  onConnectionChange(listener: (change: { readonly id: string; readonly op: 'put' | 'drop' }) => void): () => void
}

function announcesChanges(service: object): service is ConnectionChanges {
  return 'onConnectionChange' in service && typeof service.onConnectionChange === 'function'
}

/**
 * Add every app, binding local WeChat/QQ runtime bridges and the Colab tool lazily to the Host Cordis context, and
 * disposing effect-scoped gateway, rate-limit, and Colab state on unload.
 * @param ctx - Host context.
 */
export function apply(ctx: Context): void {
  const qqTokenCache = new QqBotTokenCache()
  const qqGateway = new QqBotGatewaySupervisor()
  const wechatSendLimit = new WechatSendLimit()
  const colab = new ColabTool({
    subprocess: () => {
      const service: unknown = ctx.get('subprocess')
      return isSubprocess(service) ? service : undefined
    },
  })
  ctx.effect(() => () => {
    qqGateway.disposeAll()
    qqTokenCache.clear()
    wechatSendLimit.reset()
    colab.dispose()
  }, 'integration-apps: automation and runtime supervisors')
  const integrations = ctx.integrations
  if (announcesChanges(integrations)) {
    // Removing a Colab account stops the runtimes Orsus started with it and deletes its sign-in files.
    ctx.effect(() => integrations.onConnectionChange(({ id, op }) => {
      if (op !== 'drop') return
      void colab.signedIn(id).then(async (stored) => {
        if (!stored) return
        try {
          await stopColabRuntimes(colab, id, AbortSignal.timeout(180_000))
        } catch (error: unknown) {
          ctx.logger.error('integration-apps: Colab runtimes of a removed account could not be stopped', error)
        }
        await colab.forget(id)
      }).catch((error: unknown) => {
        ctx.logger.error('integration-apps: the Colab sign-in of a removed account could not be deleted', error)
      })
    }), 'integration-apps: Colab sign-out')
  }
  const bound = createApps(() => resolveLocalMessageHost(ctx), { qqTokenCache, qqGateway, wechatSendLimit }, colab)
  for (const app of bound) {
    ctx.effect(() => ctx.integrations.registerApp(app), `integration app ${app.id}`)
  }
}
