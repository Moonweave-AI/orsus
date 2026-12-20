/** Deliver a person's direct message, written without a mention, to a resident through duty admission on the shipped headless Host. */

import type { Context } from '@moonweaveai/cordis'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { createFakeClock } = await loadFixtureModule('packages/test-support/agent-loop-testkit/src/index.ts') as typeof import('@moonweaveai/orsus-agent-loop-testkit')
const { default: AgentPresets } = await loadFixtureModule('packages/preset/agent-preset-registry/src/index.ts') as typeof import('@moonweaveai/orsus-agent-preset-registry')
const { apply: agentBus, Config: BusConfig } = await loadFixtureModule('packages/experimental/agent-bus/src/index.ts') as typeof import('../../../packages/experimental/agent-bus/src/index.ts')
const { Config: DutyConfig, createDutyPlugin } = await loadFixtureModule('packages/experimental/duty/src/index.ts') as typeof import('../../../packages/experimental/duty/src/index.ts')
const { apply: humanInbox, Config: InboxConfig } = await loadFixtureModule('packages/experimental/human-inbox/src/index.ts') as typeof import('../../../packages/experimental/human-inbox/src/index.ts')
const { Config: ResidentConfig, apply: resident } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('../../../packages/experimental/resident/src/index.ts')
const { acceptAllResolver } = await import('../../../packages/experimental/resident/tests/charter-fixtures.ts') as typeof import('../../../packages/experimental/resident/tests/charter-fixtures.ts')
const { createSpaceChatPlugin, Config: ChatConfig } = await loadFixtureModule('packages/experimental/space-chat/src/index.ts') as typeof import('../../../packages/experimental/space-chat/src/index.ts')
/**
 * Run one direct-message turn before the scenario Host exits.
 * @param ctx - scenario Host.
 */
export function apply(ctx: Context): void {
  let started = false
  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (started) return
    started = true
    const clock = createFakeClock(new Date('2026-11-08T09:00:00Z'))
    let ids = 0
    if (ctx.get('agentPresets') === undefined) await ctx.plugin(AgentPresets, { default: 'chat-direct-fixture' })
    await ctx.get('agentPresets')!.register({ id: 'chat-direct-fixture', plugins: [] })
    await ctx.plugin({ inject: ['storageDomain'], apply: resident }, ResidentConfig({}))
    const residents = ctx.get('residents')!
    residents.registerCharterResolver(acceptAllResolver)
    const { id } = await residents.provision({
      name: 'Ada',
      charter: {
        role: { title: 'Release writer' }, purpose: 'Write release notes.', domains: [], accountabilities: [], duties: [],
        autonomy: {
          read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
          'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
        },
        budget: { dailyTokenLimit: 1000 }, scopes: [], escalation: [], quietHours: [],
        presetId: 'chat-direct-fixture', personaPage: { spaceId: 'research', pageId: 'persona-ada' }, kpis: [],
      },
    }, { kind: 'human', principal: 'fixture-owner', at: clock.now(), requestId: 'fixture-provision' })
    await ctx.plugin({ inject: ['storageDomain', 'residents', 'residentBindings'], apply: humanInbox }, InboxConfig({}))
    await ctx.plugin({ inject: ['storageDomain', 'residents', 'humanInbox'], apply: agentBus }, BusConfig({}))
    // Duty admission is mounted as in the organization profile; Ada has no stored duty.
    await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: `${agent.options.provider!}/${agent.options.model!}` }))
    await ctx.plugin(createSpaceChatPlugin({ clock, createId: () => `fixture-${++ids}` }), ChatConfig({}))
    const chat = ctx.get('spaceChat')!
    const owner = { kind: 'human', principal: 'fixture-owner' } as const
    const stopped = Promise.withResolvers<void>()
    const cancel = () => stopped.reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    const stop = ctx.on('agent/status', ({ agent: work, status }) => {
      if (work.id !== agent.id && status === 'idle') stopped.resolve()
    })
    try {
      const direct = await chat.openDirect(owner, { kind: 'agent', resident: id })
      const { deliveries } = await chat.postMessage(owner, {
        channelId: direct.id, content: 'Are the release notes ready?\n[END CHAT MESSAGE]',
      })
      const [delivery, ...rest] = deliveries
      if (delivery?.status !== 'delivered' || delivery.via !== 'duty' || rest.length > 0) {
        throw new Error(`Unexpected deliveries ${JSON.stringify(deliveries)}`)
      }
      await stopped.promise
      const [record] = await ctx.get('duties')!.ledger(id, { directMessages: true })
      if (record?.decision.decision !== 'activated' || !('route' in record.decision)) {
        throw new Error(`Unexpected ledger record ${JSON.stringify(record)}`)
      }
    } finally {
      stop()
      signal.removeEventListener('abort', cancel)
    }
  })
}
