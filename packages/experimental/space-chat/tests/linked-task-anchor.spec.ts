/** Tests for P1-11: structured Comms message anchor (`originChannelId`, `originMessageId`) on linked tasks. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { Config as BusConfig, createAgentBusPlugin } from '@moonweaveai/orsus-experimental-agent-bus'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import SpaceRegistry from '@moonweaveai/orsus-space'
import { Config as ChatConfig, createSpaceChatPlugin } from '../src/index.ts'
import { setup, view, type ChatHarness } from './harness.ts'

const hosts: ChatHarness[] = []
const extraCtxs: Context[] = []
afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose()))
  await Promise.all(extraCtxs.splice(0).map(ctx => ctx.fiber.dispose()))
})

describe('P1-11: structured originChannelId & originMessageId on convertToTask', () => {
  it('passes structured originChannelId and originMessageId to the task store and returns them on the linked task', async () => {
    const h = await setup({ taskStore: true })
    hosts.push(h)
    const channel = await h.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [h.human, h.agentA, h.agentB],
    })
    const { message } = await h.chat.postMessage(h.human, {
      channelId: channel.id,
      content: 'Investigate latency spike in checkout service',
    })

    const created = await h.chat.convertToTask(
      message.id,
      h.human,
      'space-1',
      'Investigate latency spike',
    )
    expect(created.task).toMatchObject({
      originChannelId: channel.id,
      originMessageId: message.id,
    })
    expect(h.tasks[0]).toMatchObject({ id: created.task.id, title: 'Investigate latency spike' })
  })

  it('forwards originChannelId and originMessageId through workspaceDomain.act(createTask) when workspaceDomain is mounted', async () => {
    const ctx = new Context()
    extraCtxs.push(ctx)
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SpaceRegistry)
    const space = await ctx.spaceRegistry.createSpace('Org')
    const ownerId = (await ctx.spaceRegistry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
    const human = { kind: 'human' as const, principal: ownerId }
    const agentA = { kind: 'agent' as const, resident: ResidentId('resident-a') }
    const agentB = { kind: 'agent' as const, resident: ResidentId('resident-b') }
    const residents = new Map([
      [agentA.resident, { ...view(agentA.resident, 'Ada', []), charter: { ...view(agentA.resident, 'Ada', []).charter, personaPage: { spaceId: space.id, pageId: 'p1' } } }],
      [agentB.resident, { ...view(agentB.resident, 'Bea', []), charter: { ...view(agentB.resident, 'Bea', []).charter, personaPage: { spaceId: space.id, pageId: 'p2' } } }],
    ])
    ctx.provide('residents', {
      get: (id: ResidentId) => residents.get(id),
      list: () => [...residents.values()],
      onChange: () => () => undefined,
      threads: () => [],
      openThread: () => Promise.resolve({ id: 'ses-1', status: 'idle', cancel: () => undefined, steer: () => undefined, followup: () => undefined }),
    } as never)
    ctx.provide('humanInbox', { post: () => Promise.resolve({ id: 'i-1' }), onChange: () => () => undefined } as never)

    const actSpy = vi.fn().mockResolvedValue({ ok: true, value: 'task-wd-1' })
    ctx.provide('workspaceDomain' as never, { act: actSpy } as never)

    await ctx.plugin(createAgentBusPlugin({ clock }), BusConfig({}))
    await ctx.plugin(createSpaceChatPlugin({ clock }), ChatConfig({}))

    const channel = await ctx.spaceChat.createChannel({
      scope: { kind: 'space', ref: space.id },
      members: [human, agentA, agentB],
    })
    const { message } = await ctx.spaceChat.postMessage(human, {
      channelId: channel.id,
      content: 'Cut release tag v2.4',
    })

    const result = await ctx.spaceChat.convertToTask(
      message.id,
      human,
      space.id,
      'Cut release tag v2.4',
    )

    expect(actSpy).toHaveBeenCalledWith(
      'createTask',
      expect.objectContaining({
        title: 'Cut release tag v2.4',
        originChannelId: channel.id,
        originMessageId: message.id,
      }),
      expect.objectContaining({ kind: 'human', id: ownerId, spaceId: space.id }),
    )
    expect(result.task).toMatchObject({
      id: 'task-wd-1',
      originChannelId: channel.id,
      originMessageId: message.id,
    })
  })
})
