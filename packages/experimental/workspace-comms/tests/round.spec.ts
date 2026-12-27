/** The round of a conversation: what sending, stopping, handing over, and restarting do to the Agents asked. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ChannelId } from '@moonweaveai/orsus-experimental-space-chat'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { SessionId } from '@moonweaveai/orsus-session/types'
import type { GroupFloorQueue } from '../src/types.ts'
import { setup } from './harness.ts'

afterEach(() => { vi.useRealTimers() })

/** A group of three Agents whose live turns record what reaches them. */
async function room(options: Parameters<typeof setup>[0] = {}) {
  const host = await setup(options)
  for (const id of ['role-a', 'role-b', 'role-c', 'role-d']) host.resident(id, `test ${id}`)
  const delivered: { readonly resident: string; readonly text: string }[] = []
  const cancelled: { readonly resident: string; readonly cause: unknown }[] = []
  const threads: { resident: string; topicKey: string; sessionId: string }[] = []
  /** Residents whose thread does not open until released, as when memory or a model is slow. */
  const held = new Map<string, PromiseWithResolvers<undefined>>()
  const live = (resident: string) => {
    const session = `sess-${resident}`
    host.liveAgents.set(session, {
      id: session,
      status: 'running',
      cancel: (cause: unknown) => { cancelled.push({ resident, cause }) },
    })
    return session
  }
  host.ctx.residents.openThread = (async (id: ResidentId) => {
    await held.get(id)?.promise
    const record = (message: unknown): void => {
      const content = (message as { readonly content: readonly { readonly text?: string }[] }).content
      delivered.push({ resident: id, text: content.map(part => part.text ?? '').join('\n') })
    }
    const session = live(id)
    if (!threads.some(thread => thread.sessionId === session)) threads.push({ resident: id, topicKey: `chat:${conv}`, sessionId: session })
    return { id: SessionId(session), status: 'idle', cancel: () => {}, steer: record, followup: record }
  }) as never
  host.ctx.residents.threads = ((id: ResidentId) => threads.filter(thread => thread.resident === id)) as never
  const actor = host.human(host.owner)
  const made = await host.act(actor, 'createGroup', {
    name: 'Room', members: [host.member, 'role-a', 'role-b', 'role-c', 'role-d'], lead: 'role-a',
  })
  if (!made.ok) throw new Error('createGroup failed')
  const conv = made.value as string
  const group = () => {
    const entity = host.domain.get('group', EntityId(conv), actor) as { readonly rev: number; readonly floorQueue?: GroupFloorQueue }
    return entity
  }
  const phases = () => Object.fromEntries((group().floorQueue?.agents ?? []).map(agent => [agent.resident, agent.phase]))
  const send = async (text: string, requestId?: string) => {
    const sent = await host.act(actor, 'sendMessage', { conv, text, ...(requestId === undefined ? {} : { requestId }) })
    await host.settle()
    return sent
  }
  const emit = async (resident: string, type: string, data: unknown) => {
    host.ctx.emit('session/event', { id: SessionId(`sess-${resident}`) } as never, { seq: 1, type, data } as never)
    await host.settle()
  }
  const reply = async (resident: string, text: string) => {
    await emit(resident, 'assistant/message', { message: { id: `m-${text}`, content: [{ type: 'text', text }] } })
    await emit(resident, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  }
  const names = () => delivered.map(item => item.resident)
  return { host, actor, conv, delivered, cancelled, held, group, phases, send, emit, reply, names }
}

const ALL_THREE = '@test role-a @test role-b @test role-c look at it'

describe('sending', () => {
  it('answers while a delivery is still under way, and a retry with the same request id stores nothing twice', async () => {
    const r = await room()
    const gate = Promise.withResolvers<undefined>()
    r.held.set('role-a', gate)
    await expect(r.send('@test role-a go', 'req-1')).resolves.toMatchObject({ ok: true })
    expect(r.phases()).toEqual({ 'role-a': 'starting' })
    await expect(r.send('@test role-a go', 'req-1')).resolves.toMatchObject({ ok: true })
    gate.resolve(undefined)
    await r.host.settle()
    expect(r.names()).toEqual(['role-a'])
    expect(r.host.domain.query('message', { where: { conv: r.conv } }, r.actor).items).toHaveLength(1)
    expect(r.phases()).toEqual({ 'role-a': 'running' })
  })

  it('keeps running and queued Agents when a person writes again', async () => {
    const r = await room({ config: { agentsAtOnce: 1 } })
    await r.send('@test role-a @test role-b start')
    await r.send('@test role-c join')
    expect(r.phases()).toEqual({ 'role-a': 'running', 'role-b': 'queued', 'role-c': 'queued' })
    await r.reply('role-a', 'done a')
    await r.reply('role-b', 'done b')
    expect(r.names()).toEqual(['role-a', 'role-b', 'role-c'])
  })

  it('works on several named Agents at once, up to the configured number', async () => {
    const r = await room({ config: { agentsAtOnce: 2 } })
    await r.send(ALL_THREE)
    expect(r.names()).toEqual(['role-a', 'role-b'])
    expect(r.delivered[1]?.text).toContain('Working at the same time as you: test role-a.')
    expect(r.phases()).toEqual({ 'role-a': 'running', 'role-b': 'running', 'role-c': 'queued' })
    await r.reply('role-b', 'done b')
    expect(r.names()).toEqual(['role-a', 'role-b', 'role-c'])
  })
})

describe('stopping', () => {
  it('has emptied the queue and signalled every turn, with its cause, when it answers', async () => {
    const r = await room({ config: { agentsAtOnce: 2 } })
    await r.send(ALL_THREE)
    const before = r.group().rev
    await expect(r.host.act(r.actor, 'stopChannelAgents', { conv: r.conv })).resolves.toMatchObject({
      ok: true, value: { stopped: ['role-a', 'role-b', 'role-c'] },
    })
    expect(r.cancelled).toEqual([
      { resident: 'role-a', cause: { kind: 'user' } },
      { resident: 'role-b', cause: { kind: 'user' } },
    ])
    expect(r.phases()).toEqual({ 'role-a': 'stopped', 'role-b': 'stopped', 'role-c': 'stopped' })
    expect(r.group().floorQueue?.waiting).toEqual([])
    expect(r.group().rev).toBeGreaterThan(before)
    expect(r.names()).toEqual(['role-a', 'role-b'])
  })

  it('reaches a delivery that is still starting, so no turn runs afterwards', async () => {
    const r = await room()
    const gate = Promise.withResolvers<undefined>()
    r.held.set('role-a', gate)
    await r.send('@test role-a go')
    await r.send('停止')
    expect(r.phases()).toEqual({ 'role-a': 'stopped' })
    gate.resolve(undefined)
    await r.host.settle()
    expect(r.phases()).toEqual({ 'role-a': 'stopped' })
    // The delivery that could not be stopped on its way in is cancelled once its turn exists.
    expect(r.names().length === 0 || r.cancelled.some(item => item.resident === 'role-a')).toBe(true)
  })

  it('stops the other Agents when one cannot be cancelled', async () => {
    const r = await room()
    await r.send(ALL_THREE)
    r.host.liveAgents.set('sess-role-a', { id: 'sess-role-a', status: 'running', cancel: () => { throw new Error('gone') } })
    await expect(r.host.act(r.actor, 'stopChannelAgents', { conv: r.conv })).resolves.toMatchObject({ ok: true })
    expect(r.cancelled.map(item => item.resident)).toEqual(['role-b', 'role-c'])
    expect(r.phases()).toEqual({ 'role-a': 'stopped', 'role-b': 'stopped', 'role-c': 'stopped' })
  })

  it('stops one Agent and leaves the rest of the round', async () => {
    const r = await room({ config: { agentsAtOnce: 2 } })
    await r.send(ALL_THREE)
    await r.host.act(r.actor, 'stopChannelAgents', { conv: r.conv, resident: 'role-a' })
    await r.host.settle()
    expect(r.phases()).toEqual({ 'role-a': 'stopped', 'role-b': 'running', 'role-c': 'running' })
    expect(r.cancelled.map(item => item.resident)).toEqual(['role-a'])
  })
})

describe('the next recipient', () => {
  it('is on the conversation and is who gets the next message that names nobody', async () => {
    const r = await room()
    const next = () => (r.group() as { readonly nextRecipients?: readonly string[] }).nextRecipients
    expect(next()).toEqual(['role-a'])
    await r.send('@test role-b start')
    await r.reply('role-b', 'on it')
    expect(next()).toEqual(['role-b'])
    await r.send('and the rest?')
    expect(r.names()).toEqual(['role-b', 'role-b'])
  })

  it('follows the reply rule of the group', async () => {
    const r = await room({ config: { agentsAtOnce: 4 } })
    const rule = async (replyMode: string) => {
      await r.host.act(r.actor, 'updateGroup', { id: r.conv, replyMode })
      return (r.group() as { readonly nextRecipients?: readonly string[] }).nextRecipients
    }
    expect(await rule('mention')).toEqual([])
    await r.send('just a note')
    expect(r.names()).toEqual([])
    await r.send('test role-c, one question')
    expect(r.names()).toEqual(['role-c'])
    await r.reply('role-c', 'answered')
    expect(await rule('all')).toEqual(['role-a', 'role-b', 'role-c', 'role-d'])
    await r.send('status, please')
    expect(r.names().slice(1)).toEqual(['role-a', 'role-b', 'role-c', 'role-d'])
  })

  it('is the author of the message a reply answers', async () => {
    const r = await room()
    await r.send('@test role-b start')
    await r.reply('role-b', 'on it')
    const answered = r.host.ctx.spaceChat.messages(ChannelId(r.conv), r.host.ref(r.host.owner))
      .find(message => message.author.kind === 'agent')?.id
    await r.send('@test role-c look too')
    await r.reply('role-c', 'looking')
    await r.host.act(r.actor, 'sendMessage', { conv: r.conv, text: 'how far?', replyTo: answered })
    await r.host.settle()
    expect(r.names()).toEqual(['role-b', 'role-c', 'role-b'])
  })
})

describe('continuing right after a stop', () => {
  it('keeps the new turn when the end of the cancelled one is settled late', async () => {
    const r = await room()
    await r.send('@test role-a go')
    await r.emit('role-a', 'turn/start', { turn: 1 })
    await r.host.act(r.actor, 'stopChannelAgents', { conv: r.conv })
    const round = r.group().floorQueue?.round
    await r.host.act(r.actor, 'continueRound', { conv: r.conv, round })
    await r.host.settle()
    const session = { id: SessionId('sess-role-a') } as never
    // The notice of the stopped turn is still being posted when the new turn begins.
    r.host.ctx.emit('session/event', session, { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } } as never)
    r.host.ctx.emit('session/event', session, { seq: 3, type: 'turn/start', data: { turn: 2 } } as never)
    await r.host.settle()
    expect(r.phases()).toEqual({ 'role-a': 'running' })
    await r.reply('role-a', 'done now')
    expect(r.phases()).toEqual({ 'role-a': 'done' })
  })
})

describe('handing over', () => {
  it('starts the named teammates after the author ends and returns their results to the author', async () => {
    const r = await room()
    await r.send('@test role-a split the work')
    await r.emit('role-a', 'assistant/message', {
      message: { id: 'ask', content: [{ type: 'text', text: '@test role-b and @test role-c, take one part each.' }] },
    })
    // The author still runs, so nobody starts beside it.
    expect(r.names()).toEqual(['role-a'])
    await r.emit('role-a', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(r.names()).toEqual(['role-a', 'role-b', 'role-c'])
    expect(r.delivered[1]?.text).toContain('the results go back to test role-a')
    await r.reply('role-b', 'part one')
    expect(r.names()).toHaveLength(3)
    await r.emit('role-c', 'turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'no model' } } })
    expect(r.names()).toEqual(['role-a', 'role-b', 'role-c', 'role-a'])
    expect(r.delivered[3]?.text).toContain('- test role-b: replied')
    expect(r.delivered[3]?.text).toContain('- test role-c: ended without a reply')
    expect(r.phases()).toEqual({ 'role-a': 'running', 'role-b': 'done', 'role-c': 'failed' })
  })
})

describe('continuing a teammate that failed a hand-over', () => {
  /** role-a asks role-b, whose turn cannot start, and gets that back. */
  async function failedHandOver() {
    const r = await room()
    const gate = Promise.withResolvers<undefined>()
    r.held.set('role-b', gate)
    await r.send('@test role-a split the work')
    await r.emit('role-a', 'assistant/message', {
      message: { id: 'ask', content: [{ type: 'text', text: '@test role-b take it.' }] },
    })
    await r.emit('role-a', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
    gate.reject(new Error('no thread'))
    await r.host.settle()
    r.held.delete('role-b')
    const round = r.group().floorQueue?.round
    const resume = async (resident?: string) => {
      await r.host.act(r.actor, 'continueRound', { conv: r.conv, round, ...(resident === undefined ? {} : { resident }) })
      await r.host.settle()
    }
    return { ...r, round, resume }
  }

  it('gives the author the result once, also when its first return is still running', async () => {
    const r = await failedHandOver()
    expect(r.names()).toEqual(['role-a', 'role-a'])
    await r.resume('role-b')
    await r.reply('role-b', 'the part')
    // The author is still working on "no reply"; the result follows that turn.
    expect(r.names()).toEqual(['role-a', 'role-a', 'role-b'])
    await r.emit('role-a', 'turn/end', { turn: 2, reason: { kind: 'completed' } })
    expect(r.names()).toEqual(['role-a', 'role-a', 'role-b', 'role-a'])
    expect(r.delivered[3]?.text).toContain('- test role-b: replied')
    await r.reply('role-a', 'all done')
    expect(r.names()).toHaveLength(4)
    expect(r.phases()).toEqual({ 'role-a': 'done', 'role-b': 'done' })
  })

  it('gives one result when the author and the teammate are continued together', async () => {
    const r = await failedHandOver()
    await r.emit('role-a', 'turn/end', { turn: 2, reason: { kind: 'error', error: { message: 'no model' } } })
    await r.resume()
    await r.reply('role-b', 'the part')
    expect(r.names()).toEqual(['role-a', 'role-a', 'role-b', 'role-a'])
    expect(r.delivered[3]?.text).toContain('- test role-b: replied')
    await r.reply('role-a', 'all done')
    expect(r.names()).toHaveLength(4)
  })

  it('gives nothing back after the round was stopped again', async () => {
    const r = await failedHandOver()
    await r.reply('role-a', 'noted')
    await r.resume('role-b')
    await r.host.act(r.actor, 'stopChannelAgents', { conv: r.conv })
    await r.host.settle()
    expect(r.names()).toEqual(['role-a', 'role-a', 'role-b'])
  })
})

describe('a hand-over to a teammate that is still working', () => {
  const ask = async (r: Awaited<ReturnType<typeof room>>, id: string, text: string) => {
    await r.emit('role-a', 'assistant/message', { message: { id, content: [{ type: 'text', text }] } })
    await r.emit('role-a', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  }

  it('reaches the running turn with the new work', async () => {
    const r = await room()
    await r.send('@test role-a split the work')
    await ask(r, 'first', '@test role-b collect the data.')
    await r.send('@test role-a one more thing')
    await ask(r, 'second', '@test role-b add the examples too.')
    expect(r.delivered.filter(item => item.resident === 'role-b').map(item => item.text.includes('add the examples')))
      .toEqual([false, true])
    expect(r.phases()['role-b']).toBe('running')
  })

  it('names the Session each asked Agent answers in', async () => {
    const r = await room()
    expect(r.host.domain.get('group', EntityId(r.conv), r.actor)).not.toHaveProperty('agentSessions')
    await r.send('@test role-b start')
    expect(r.host.domain.get('group', EntityId(r.conv), r.actor)).toMatchObject({ agentSessions: { 'role-b': 'sess-role-b' } })
  })

  it('posts the answer to a second message even when it has the same words as the first answer', async () => {
    const r = await room()
    const answer = async (id: string) => {
      await r.emit('role-a', 'turn/start', { turn: 1 })
      await r.emit('role-a', 'assistant/message', { message: { id, content: [{ type: 'text', text: 'Done.' }] } })
      await r.emit('role-a', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
    }
    await r.send('@test role-a check the build')
    await r.send('@test role-a check the docs')
    await answer('one')
    await answer('two')
    const posted = r.host.ctx.spaceChat.messages(ChannelId(r.conv), { kind: 'human', principal: r.host.owner } as never)
    expect(posted.filter(message => message.author.kind === 'agent').map(message => message.content)).toEqual(['Done.', 'Done.'])
  })

  it('leaves a remark between teammates working on the same message out of their turns', async () => {
    const r = await room()
    await r.send('@test role-b @test role-c look at it')
    await r.emit('role-b', 'assistant/message', {
      message: { id: 'remark', content: [{ type: 'text', text: '@test role-c I agree with the plan.' }] },
    })
    expect(r.names()).toEqual(['role-b', 'role-c'])
  })
})

describe('after a restart', () => {
  it('shows unfinished turns as interrupted and continues them when asked', async () => {
    const r = await room({ config: { agentsAtOnce: 1 } })
    await r.send('@test role-a @test role-b start')
    const before = r.group()
    await r.host.restart()
    expect(r.phases()).toEqual({ 'role-a': 'interrupted', 'role-b': 'interrupted' })
    expect(r.group().floorQueue?.agents[0]?.reason).toBe('restarted')
    expect(r.group().rev).toBeGreaterThan(before.rev)
    const round = r.group().floorQueue?.round
    expect(round).toBe(before.floorQueue?.round)
    await expect(r.host.act(r.actor, 'continueRound', { conv: r.conv, round: 'round-older' })).resolves.toMatchObject({
      ok: false, status: 'invalid', reason: { key: 'round.superseded' },
    })
    await expect(r.host.act(r.actor, 'continueRound', { conv: r.conv, round })).resolves.toMatchObject({
      ok: true, value: { continued: ['role-a', 'role-b'] },
    })
    await r.host.settle()
    expect(r.names()).toEqual(['role-a', 'role-a'])
    expect(r.phases()).toEqual({ 'role-a': 'running', 'role-b': 'queued' })
    await expect(r.host.act(r.actor, 'continueRound', { conv: r.conv, round })).resolves.toMatchObject({
      ok: false, reason: { key: 'round.nothing-to-continue' },
    })
  })
})

describe('a turn that stays silent', () => {
  it('is cancelled at the configured limit, marked, and gives its place to the next', async () => {
    vi.useFakeTimers()
    const r = await room({ config: { agentsAtOnce: 1, turnSilenceMs: 5_000 } })
    const act = r.host.act(r.actor, 'sendMessage', { conv: r.conv, text: '@test role-a @test role-b start' })
    await vi.advanceTimersByTimeAsync(10)
    await act
    await vi.advanceTimersByTimeAsync(5_000)
    expect(r.cancelled).toEqual([{ resident: 'role-a', cause: { kind: 'user' } }])
    expect(r.group().floorQueue?.agents[0]).toMatchObject({ phase: 'failed', reason: 'no-answer' })
    expect(r.names()).toEqual(['role-a', 'role-b'])
  })
})

describe('a collaboration wave', () => {
  /** A person and two Agents named together go to the wave coordinator. */
  const WAVE = '@Bo @test role-a @test role-b please check this'
  const waveOf = async (r: Awaited<ReturnType<typeof room>>) => {
    const { lookupCollabCoordinator } = await import('../src/mission-scheduler.ts')
    const wave = lookupCollabCoordinator(r.host.domain)!.listWaves()[0]!
    return wave.steps.filter(step => step.assignee.kind === 'agent').map(step => step.status)
  }

  it('is planned after the send answers, and stopping it cancels the turns of its running steps', async () => {
    const r = await room()
    const gate = Promise.withResolvers<undefined>()
    r.held.set('role-a', gate)
    r.held.set('role-b', gate)
    await expect(r.send(WAVE)).resolves.toMatchObject({ ok: true })
    gate.resolve(undefined)
    await vi.waitFor(() => { expect(r.names()).toEqual(['role-a', 'role-b']) })
    await r.host.settle()
    await r.host.act(r.actor, 'stopChannelAgents', { conv: r.conv })
    expect(new Set(r.cancelled.map(item => item.resident))).toEqual(new Set(['role-a', 'role-b']))
    expect(r.cancelled.every(item => (item.cause as { kind: string }).kind === 'user')).toBe(true)
    expect(new Set(await waveOf(r))).toEqual(new Set(['stopped']))
  })

  it('fails and cancels a step that stays silent', async () => {
    vi.useFakeTimers()
    const r = await room({ config: { turnSilenceMs: 5_000 } })
    const act = r.host.act(r.actor, 'sendMessage', { conv: r.conv, text: WAVE })
    await vi.advanceTimersByTimeAsync(10)
    await act
    await vi.advanceTimersByTimeAsync(5_100)
    expect(r.cancelled.map(item => item.resident)).toEqual(['role-a', 'role-b'])
    expect(new Set(await waveOf(r))).toEqual(new Set(['failed']))
  })
})
