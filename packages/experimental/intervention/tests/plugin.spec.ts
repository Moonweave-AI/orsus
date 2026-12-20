/** Real composition: resident host, the intervention plugin, a stub inbox, and the `notify` tool through `ctx.tools`. */
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ChannelService } from '@moonweaveai/orsus-experimental-channels'
import type { HumanInboxService } from '@moonweaveai/orsus-experimental-human-inbox'
import { InboxItemId, type NewInboxItem } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { AutonomyService, ToolClassifier } from '@moonweaveai/orsus-experimental-autonomy'
import { TopicKey } from '@moonweaveai/orsus-experimental-resident'
import { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import { charterDraft, approval, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk, stopHost } from '../../resident/tests/threads-fixtures.ts'
import * as moduleExports from '../src/index.ts'
import { Config, createInterventionPlugin } from '../src/index.ts'

const HOUR = 3_600_000

async function boot(config: Partial<Config> = {}, options: { escalation?: boolean } = {}) {
  const host = await bootHost(await makeDisk(), { start: new Date('2026-12-07T12:00:00.000Z') })
  const posted: NewInboxItem[] = []
  const inbox = {
    post: (item: NewInboxItem) => {
      posted.push(item)
      return Promise.resolve({
        ...item, id: InboxItemId(`in-${posted.length}`), state: 'open' as const,
        createdAt: host.clock.now().getTime(), basis: item.basis ?? {},
      })
    },
  } as HumanInboxService
  host.ctx.provide('humanInbox', inbox)
  const plugin = await host.ctx.plugin(createInterventionPlugin({ clock: host.clock }), Config(config))
  const draft = charterDraft({ quietHours: [] })
  const resident = await host.ctx.residents.provision(provisionRequest('Scout', {
    charter: { ...draft, escalation: options.escalation === false ? [] : draft.escalation },
  }), approval)
  const agent = await host.ctx.residents.openThread(resident.id, TopicKey('notify'))
  return { ...host, plugin, posted, resident, agent }
}

function call(ctx: Context, args: unknown, agent: Agent) {
  return ctx.tools.execute({ name: 'notify', arguments: args, callId: ToolCallId('notify-call'), signal: new AbortController().signal, agent })
}

function text(result: Awaited<ReturnType<typeof call>>): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('')
}

const strong = { title: 'Invoice due', body: 'The invoice is due tomorrow.', value: 0.9, urgency: 0.9, confidence: 0.9, audience: 'owner' }

describe('intervention plugin composition', () => {
  it('runs over the system clock as the module itself and classifies calls for the autonomy gate', async () => {
    const h = await boot()
    await h.plugin.dispose()
    const classifiers: ToolClassifier[] = []
    h.ctx.provide('autonomy', { registerClassifier: (classifier: ToolClassifier) => { classifiers.push(classifier); return () => {} } } as AutonomyService)
    const plugin = await h.ctx.plugin(moduleExports, Config({}))
    const [classify] = classifiers
    const classified = (toolName: string, input: unknown) => classify?.({ toolName, input, writeRoots: [], residentId: h.resident.id })
    expect(classified('notify', { audience: 'owner' })).toEqual({ kind: 'class', actionClass: 'message-human' })
    expect(classified('notify', { audience: 'principal-member' })).toEqual({ kind: 'class', actionClass: 'external-send' })
    expect(classified('notify', { audience: 7 })).toEqual({ kind: 'class', actionClass: 'external-send' })
    expect(classified('notify', 'text')).toEqual({ kind: 'class', actionClass: 'external-send' })
    expect(classified('notify', null)).toEqual({ kind: 'class', actionClass: 'external-send' })
    expect(classified('read', { audience: 'owner' })).toBeUndefined()
    await plugin.dispose()
    await stopHost(h.ctx)
  })

  it('registers the tool and service, delivers to the charter owner, and removes both at disposal', async () => {
    const h = await boot()
    expect(moduleExports.name).toBe('intervention')
    expect(h.ctx.get('intervention')).toBeDefined()
    const result = await call(h.ctx, { ...strong, evidence: ['https://example.test/invoice'] }, h.agent)
    expect(result.isError, text(result)).toBe(false)
    expect(JSON.parse(text(result))).toMatchObject({ outcome: 'delivered', reason: 'positive-score', routes: ['inbox'], threshold: 0 })
    expect(h.posted[0]).toMatchObject({ kind: 'alert', to: ['principal-owner'], from: { kind: 'agent', resident: h.resident.id } })
    const tool = h.ctx.tools.get('notify')
    expect(tool?.presentCall?.(strong)).toMatchObject({ title: 'Notify: Invoice due' })
    expect(tool?.presentResult?.(strong, result)).toMatchObject({ title: 'Notification decided' })
    await h.plugin.dispose()
    expect(h.ctx.get('intervention')).toBeUndefined()
    expect(h.ctx.tools.get('notify')).toBeUndefined()
    await stopHost(h.ctx)
  })

  it('reports the digest time of a held message as an ISO instant and notifies another member', async () => {
    const h = await boot()
    const deadline = new Date(h.clock.now().getTime() + 8 * HOUR).toISOString()
    const held = await call(h.ctx, { ...strong, value: 0.5, urgency: 0.5, confidence: 0.6, deadline }, h.agent)
    expect(JSON.parse(text(held))).toMatchObject({ outcome: 'digest', digestAt: '2026-12-07T18:00:00.000Z' })
    const member = await call(h.ctx, { ...strong, audience: 'principal-member' }, h.agent)
    expect(h.posted.at(-1)).toMatchObject({ to: ['principal-member'] })
    expect(member.isError).toBe(false)
    expect(h.ctx.intervention.notifications({ human: 'principal-member' })[0]?.audience).toBe('member')
    await stopHost(h.ctx)
  })

  it('tells the model why a call failed', async () => {
    const h = await boot()
    const refused = await call(h.ctx, { ...strong, value: 2 }, h.agent)
    expect(text(refused)).toContain('value must be a number in [0, 1]')
    expect(h.ctx.tools.get('notify')?.presentResult?.(strong, refused)).toBeUndefined()
    expect(text(await call(h.ctx, { ...strong, deadline: 'tomorrow-ish' }, h.agent))).toContain('not an ISO 8601 instant')
    expect(text(await ctxCallWithoutAgent(h.ctx))).toContain('requires a calling Agent')
    await stopHost(h.ctx)
  })

  it('refuses an owner notification when the charter names no human', async () => {
    const h = await boot({}, { escalation: false })
    expect(text(await call(h.ctx, strong, h.agent))).toContain('names no human to notify')
    await stopHost(h.ctx)
  })

  it('refuses to load with channel threads and no channels service, or with inconsistent settings', async () => {
    const h = await boot()
    await h.plugin.dispose()
    const plugin = createInterventionPlugin({ clock: h.clock })
    await expect(h.ctx.plugin(plugin, Config({ channelThreads: ['thread-1'] }))).rejects.toThrow(/channels/u)
    await expect(h.ctx.plugin(plugin, Config({ thresholdMin: 0.7 }))).rejects.toThrow(/thresholdMin/u)
    await stopHost(h.ctx)
  })

  it('sends urgent messages to a configured channel thread', async () => {
    const h = await boot()
    await h.plugin.dispose()
    const send = vi.fn<ChannelService['send']>(() => Promise.resolve({ status: 'sent', route: 'routine', messageId: 'm1' }))
    const channels: Partial<ChannelService> = { send }
    h.ctx.provide('channels', channels as ChannelService)
    await h.ctx.plugin(createInterventionPlugin({ clock: h.clock }), Config({ channelThreads: ['thread-1'] }))
    const result = await call(h.ctx, { ...strong, urgency: 1, value: 1, confidence: 1 }, h.agent)
    expect((JSON.parse(text(result)) as { routes: string[] }).routes).toEqual(['inbox', 'channel:thread-1'])
    expect(send).toHaveBeenCalledWith({ threadId: 'thread-1', text: 'Invoice due\n\nThe invoice is due tomorrow.' })
    send.mockRejectedValueOnce(new Error('network'))
    await call(h.ctx, { ...strong, urgency: 1, value: 1, confidence: 1 }, h.agent)
    expect(h.warn).toHaveBeenCalledWith(expect.stringContaining("channel thread 'thread-1' failed"), expect.any(Error))
    await stopHost(h.ctx)
  })

  it('excludes only the calling session from interactive-turn busy suppression while suppressing background and cross-session notifies', async () => {
    const h = await boot()
    const otherAgent = await h.ctx.residents.openThread(h.resident.id, TopicKey('notify-other'))
    let seq = 0
    const emitTurn = (event: { type: 'turn/start'; data: { turn: number } } | { type: 'turn/end'; data: { turn: number; reason: { kind: 'completed' } } }): void => {
      h.ctx.emit('session/event', h.agent.session, { ...event, seq: seq++ } as never)
    }
    emitTurn({ type: 'turn/start', data: { turn: 1 } })

    const selfResult = await call(h.ctx, strong, h.agent)
    expect(JSON.parse(text(selfResult))).toMatchObject({ outcome: 'delivered', reason: 'positive-score', routes: ['inbox'] })

    const background = await h.ctx.intervention.notify({
      resident: h.resident.id,
      human: 'principal-owner',
      audience: 'owner',
      title: 'Background alert',
      body: 'Duty tick observation.',
      value: 0.9,
      urgency: 0.9,
      confidence: 0.9,
    })
    expect(background).toMatchObject({ outcome: 'digest', reason: 'environment-busy' })

    const crossSession = await call(h.ctx, { ...strong, title: 'Other session alert' }, otherAgent)
    expect(JSON.parse(text(crossSession))).toMatchObject({ outcome: 'digest', reason: 'environment-busy' })

    emitTurn({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    const afterEnd = await h.ctx.intervention.notify({
      resident: h.resident.id,
      human: 'principal-owner',
      audience: 'owner',
      title: 'After turn',
      body: 'Now idle.',
      value: 0.9,
      urgency: 0.9,
      confidence: 0.9,
    })
    expect(afterEnd).toMatchObject({ outcome: 'delivered', reason: 'positive-score' })
    await stopHost(h.ctx)
  })
})

function ctxCallWithoutAgent(ctx: Context) {
  return ctx.tools.execute({ name: 'notify', arguments: strong, callId: ToolCallId('notify-none'), signal: new AbortController().signal })
}
