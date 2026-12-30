/**
 * App definitions of the shipped product. The plugin adds them to `ctx.integrations`.
 * @module @moonweaveai/orsus-experimental-integration-apps
 */

import type { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import type {} from '@moonweaveai/orsus-experimental-integrations'
import { createApps } from './apps.ts'
import { stopColabRuntimes } from './apps/colab.ts'
import { ColabTool, type ColabSubprocess } from './apps/colab-tool.ts'
import { createAutoLocalMessageBridge, resolveLocalMessageHost } from './apps/local-message-bridge.ts'
import { QqautoSupervisor, type QqautoClient } from './apps/qqauto-bridge.ts'
import { QqBotGatewaySupervisor, QqBotTokenCache } from './apps/qqbot-v2.ts'
import { WechatSendLimit } from './apps/send-limit.ts'
import { WechatautoSupervisor, type WechatautoClient } from './apps/wechatauto-bridge.ts'

export { apps, createApps } from './apps.ts'
export { COLAB_ACCELERATORS, createColabApp } from './apps/colab.ts'
export { ColabTool } from './apps/colab-tool.ts'
export { QqautoSupervisor, type QqautoClient } from './apps/qqauto-bridge.ts'
export { WechatautoSupervisor, type WechatautoClient } from './apps/wechatauto-bridge.ts'

/** Time in milliseconds to coalesce Windows message changes and reuse a recent conversation preview. */
export const Config = z.object({ desktopRefreshMs: z.number().int().min(250).max(60_000).default(1_500) }).prefault({})

/** Optional Windows chat refresh settings. */
export type Config = z.input<typeof Config>

/** Services the plugin needs. */
export const inject = ['integrations']

function isSubprocess(service: unknown): service is ColabSubprocess {
  return typeof service === 'object' && service !== null && 'spawn' in service && typeof service.spawn === 'function'
}

function isWechatautoClient(service: unknown): service is WechatautoClient {
  return typeof service === 'object' && service !== null
    && 'status' in service && typeof service.status === 'function'
    && 'listChats' in service && typeof service.listChats === 'function'
    && 'pollEvents' in service && typeof service.pollEvents === 'function'
}

function isQqautoClient(service: unknown): service is QqautoClient {
  return typeof service === 'object' && service !== null
    && 'isSupportedPlatform' in service && typeof service.isSupportedPlatform === 'function'
    && 'status' in service && typeof service.status === 'function'
    && 'listChats' in service && typeof service.listChats === 'function'
    && 'pollEvents' in service && typeof service.pollEvents === 'function'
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
 * @param config - local desktop chat refresh settings.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const qqTokenCache = new QqBotTokenCache()
  const qqGateway = new QqBotGatewaySupervisor()
  const wechatSendLimit = new WechatSendLimit()
  let disposed = false
  const localApps: { readonly app: ReturnType<typeof createApps>[number]; dispose: () => void }[] = []
  const refreshLocalApps = (): void => {
    if (disposed || localApps.length === 0) return
    for (const entry of [...localApps]) {
      entry.dispose()
      entry.dispose = ctx.integrations.registerApp(entry.app)
    }
  }
  const injectedWechatauto: unknown = typeof ctx.get === 'function' ? ctx.get('wechatautoClient') : undefined
  let ownedWechatauto: WechatautoSupervisor | undefined
  let wechatauto: WechatautoClient
  if (isWechatautoClient(injectedWechatauto)) {
    wechatauto = injectedWechatauto
  } else {
    ownedWechatauto = new WechatautoSupervisor({ onStateChange: refreshLocalApps })
    wechatauto = ownedWechatauto
  }
  const injectedQqauto: unknown = typeof ctx.get === 'function' ? ctx.get('qqautoClient') : undefined
  let ownedQqauto: QqautoSupervisor | undefined
  let qqauto: QqautoClient
  if (isQqautoClient(injectedQqauto)) {
    qqauto = injectedQqauto
  } else {
    ownedQqauto = new QqautoSupervisor({ onStateChange: refreshLocalApps })
    qqauto = ownedQqauto
  }
  const localBridge = createAutoLocalMessageBridge({
    onStateChange: refreshLocalApps,
    desktopRefreshMs: Config.parse(config).desktopRefreshMs,
    onObserverUnavailable: (app) => {
      ctx.logger.warn(`integration-apps: local ${app} changes are unavailable, keeping scheduled reads`)
    },
  })
  const colab = new ColabTool({
    subprocess: () => {
      const service: unknown = ctx.get('subprocess')
      return isSubprocess(service) ? service : undefined
    },
  })
  ctx.effect(() => () => {
    disposed = true
    qqGateway.disposeAll()
    qqTokenCache.clear()
    wechatSendLimit.reset()
    ownedWechatauto?.dispose()
    ownedQqauto?.dispose()
    localBridge.dispose()
    colab.dispose()
  }, 'integration-apps: automation and runtime supervisors')
  const integrations = ctx.integrations
  if (announcesChanges(integrations)) {
    // Removing a Colab account stops the runtimes Orsus started with it and deletes its sign-in files.
    ctx.effect(() => integrations.onConnectionChange(({ id, op }) => {
      if (op !== 'drop') return
      localBridge.windowsPreviews?.forget(id)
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
  const bound = createApps(
    () => resolveLocalMessageHost(ctx, localBridge),
    { qqTokenCache, qqGateway, wechatSendLimit, wechatauto, qqauto },
    colab,
  )
  for (const app of bound) {
    if (app.id === 'wechat' || app.id === 'qq') {
      ctx.effect(() => {
        const entry = { app, dispose: ctx.integrations.registerApp(app) }
        localApps.push(entry)
        return () => {
          const idx = localApps.indexOf(entry)
          if (idx >= 0) localApps.splice(idx, 1)
          entry.dispose()
        }
      }, `integration app ${app.id}`)
    } else {
      ctx.effect(() => ctx.integrations.registerApp(app), `integration app ${app.id}`)
    }
  }
  void localBridge.warmup().then(() => {
    if (disposed) return
    const { qqAccounts } = localBridge.discovered()
    if (qqAccounts.length === 0) return
    refreshLocalApps()
  })
  void wechatauto.warmup()
  void qqauto.warmup()
}
