/**
 * App definitions of the shipped product. The plugin adds them to `ctx.integrations`.
 * @module @moonweaveai/orsus-experimental-integration-apps
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-integrations'
import { createApps } from './apps.ts'
import { ColabIdleMonitor, createColabApp } from './apps/colab.ts'
import { resolveLocalMessageHost } from './apps/local-message-bridge.ts'
import { QqBotGatewaySupervisor, QqBotTokenCache } from './apps/qqbot-v2.ts'
import { WechatSendPolicyGuard } from './apps/wechat-automation.ts'

export { apps, createApps } from './apps.ts'
export {
  COLAB_ACCELERATORS, COLAB_API_ORIGIN, COLAB_PUBLIC_OAUTH_CLIENT_ID, colabApp, ColabIdleMonitor, createColabApp,
} from './apps/colab.ts'
export { inspectDesktopWechat, type DesktopWechatDoctorReport } from './apps/wechat-automation.ts'

/** Services the plugin needs. */
export const inject = ['integrations']

/**
 * Add every app, binding local WeChat/QQ runtime bridges lazily from the Host Cordis context and disposing
 * effect-scoped gateway, idle runtime, and rate-limit state on unload.
 * @param ctx - Host context.
 */
export function apply(ctx: Context): void {
  const qqTokenCache = new QqBotTokenCache()
  const qqGateway = new QqBotGatewaySupervisor()
  const wechatGuard = new WechatSendPolicyGuard()
  const colabIdleMonitor = new ColabIdleMonitor()
  ctx.effect(() => () => {
    qqGateway.disposeAll()
    qqTokenCache.clear()
    wechatGuard.reset()
    colabIdleMonitor.disposeAll()
  }, 'integration-apps: automation and runtime supervisors')
  const bound = createApps(() => resolveLocalMessageHost(ctx), { qqTokenCache, qqGateway, wechatGuard })
  for (const app of [...bound, createColabApp(colabIdleMonitor)]) {
    ctx.effect(() => ctx.integrations.registerApp(app), `integration app ${app.id}`)
  }
}
