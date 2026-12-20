/**
 * Mounts the real `EnvironmentTakeover` (`target: 'tab', reason: 'signin'`) and `createAgentBrowserTabsPlugin`
 * over a deterministic `FakeElectronTabBridge`, exercising BT-2 password detection, dock reparenting, CDP lockout,
 * human hand-back (`computer/takeover` started -> returned), and model-visible takeover notice without credentials
 * or a live Electron window.
 */

import type { Context } from '@moonweaveai/cordis'
import { loadFixtureModule } from '../load-fixture-module.mjs'
import type { SessionId } from '@moonweaveai/orsus-session'

const { default: BrowserUseRegistry } = await loadFixtureModule('packages/browser-use/browser-use/src/index.ts') as typeof import('@moonweaveai/orsus-browser-use')
const { defineTool } = await loadFixtureModule('packages/core/tools/src/index.ts') as typeof import('@moonweaveai/orsus-tools')
const { systemClock } = await loadFixtureModule('packages/util/time/src/index.ts') as typeof import('@moonweaveai/orsus-util-time')
const environment = await loadFixtureModule('packages/experimental/environment/src/index.ts') as typeof import('../../../packages/experimental/environment/src/index.ts')
const { EnvironmentBindings } = await loadFixtureModule('packages/experimental/environment/src/binding.ts') as typeof import('../../../packages/experimental/environment/src/binding.ts')
const { FakeElectronTabBridge } = await loadFixtureModule('packages/experimental/browser-use-electron-tab/src/bridge.ts') as typeof import('../../../packages/experimental/browser-use-electron-tab/src/bridge.ts')
const { Config: ElectronTabConfig } = await loadFixtureModule('packages/experimental/browser-use-electron-tab/src/config.ts') as typeof import('../../../packages/experimental/browser-use-electron-tab/src/config.ts')
const { createAgentBrowserTabsPlugin } = await loadFixtureModule('packages/experimental/browser-use-electron-tab/src/index.ts') as typeof import('../../../packages/experimental/browser-use-electron-tab/src/index.ts')
const { EnvironmentTakeover } = await loadFixtureModule('packages/experimental/client-ui-environment-view/src/takeover.ts') as typeof import('../../../packages/experimental/client-ui-environment-view/src/takeover.ts')
const { Config: ViewConfig } = await loadFixtureModule('packages/experimental/client-ui-environment-view/src/config.ts') as typeof import('../../../packages/experimental/client-ui-environment-view/src/config.ts')
export const name = 'browser-tab-signin-fixture'

const FIXED_TIME = Date.UTC(2026, 11, 5)

/**
 * Install the in-memory agent browser tab plugin, takeover service, and deterministic sign-in tool.
 * @param ctx - Host Cordis context.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.plugin(environment, environment.Config({ providers: ['host'] }))
  await ctx.plugin(EnvironmentBindings, { mode: 'none' })
  await ctx.plugin(BrowserUseRegistry)

  let signedIn = false
  const bridge = new FakeElectronTabBridge({
    onCommand: (_tab, method) => {
      if (method === 'Runtime.evaluate') {
        return {
          result: {
            value: signedIn
              ? {
                origin: 'https://app.example.com',
                pathname: '/dashboard',
                activeTag: 'main',
                hasVisiblePasswordInput: false,
              }
              : {
                origin: 'https://accounts.example.com',
                pathname: '/signin',
                activeTag: 'input',
                activeType: 'password',
                activeAutocomplete: 'current-password',
                hasVisiblePasswordInput: true,
              },
          },
        }
      }
      return {}
    },
  })

  await ctx.plugin(createAgentBrowserTabsPlugin({
    bridge,
    now: () => FIXED_TIME,
    resolvePlacement: agent => ({
      partitionKey: `signin-${agent.id}`,
      workspaceDir: '/tmp/ws-signin',
      initialUrl: 'https://accounts.example.com/signin',
    }),
  }), ElectronTabConfig({ requireBearerAuth: true }))

  await ctx.plugin({
    name: 'browser-tab-signin-human',
    inject: ['environments', 'environmentBindings', 'systemPrompt', 'sessionProjections', 'agentBrowserTabs', 'tools'],
    apply: (inner: Context) => {
      const pending = new Set<SessionId>()
      const takeover = new EnvironmentTakeover(inner, ViewConfig({}), {
        ...systemClock,
        now: () => new Date(FIXED_TIME),
      })

      const probeTool = defineTool({
        name: 'browser_tab_signin_probe',
        description: 'Inspect the agent browser tab for password/sign-in surfaces and trigger or inspect human sign-in handoff.',
        parameters: {
          action: {
            type: 'string',
            required: true,
            enum: ['attempt_login', 'check_status'] as const,
            description: 'Inspect sign-in surface and start handoff, or verify status after hand-back.',
          },
        } as const,
        output: {
          schema: {
            type: 'object',
            additionalProperties: true,
            properties: { status: { type: 'string', required: true } },
          } as const,
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        async execute(args, execution) {
          const agent = execution.agent
          if (agent === undefined) throw new Error('browser_tab_signin_probe requires an agent')
          const tab = await inner.agentBrowserTabs.open(agent, execution.signal)
          if (args.action === 'attempt_login') {
            const detection = await tab.inspectAuthSurface(execution.signal)
            if (detection.detected) {
              const handoff = await tab.beginSignInHandoff({
                detection,
                bounds: { x: 420, y: 56, width: 520, height: 640 },
                signal: execution.signal,
              })
              return {
                status: 'signin-required',
                kind: handoff.kind ?? 'password',
                siteOrigin: handoff.siteOrigin ?? 'https://accounts.example.com',
                inputLocked: tab.inputLocked,
                reparentedToDock: handoff.reparentedToDock,
                parentMode: bridge.tabs.get(tab.tabId)?.parentMode ?? 'hidden',
              }
            }
            return { status: 'no-auth-surface' }
          }
          const detection = await tab.inspectAuthSurface(execution.signal)
          return {
            status: 'ready',
            authDetected: detection.detected,
            siteOrigin: detection.siteOrigin ?? 'https://app.example.com',
            inputLocked: tab.inputLocked,
            reparentedToDock: tab.signInState.reparentedToDock,
            parentMode: bridge.tabs.get(tab.tabId)?.parentMode ?? 'hidden',
            takeoverActive: takeover.view(agent.id) !== null,
          }
        },
      })

      inner.effect(() => [
        inner.tools.register(probeTool),
        inner.tools.attestEffect(probeTool, { plugin: 'browser-tab-signin-fixture', effect: 'write' }),
        inner.on('computer/takeover', (sessionId, data) => {
          if (data.phase === 'started' && data.target === 'tab' && data.reason === 'signin') {
            pending.add(sessionId)
          }
        }),
        // Human completes sign-in in the reparented dock tab and clicks "Hand back" before the next step.
        inner.on('agent/request', async ({ agent }, next) => {
          if (pending.delete(agent.session.id)) {
            signedIn = true
            await inner.agentBrowserTabs.completeSignInHandoff(agent, { returnReason: 'human' })
          }
          return next()
        }),
      ])
    },
  })
}
