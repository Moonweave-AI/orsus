/**
 * Resident chat reply bridge: posts Resident assistant replies back into space-chat,
 * deduplicates repeated message events, surfaces turn errors, and publishes live typingAgents.
 */
import { describe, expect, it } from 'vitest'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { extractAssistantText } from '../src/chat-reply-bridge.ts'
import { setup } from './harness.ts'

function textOf(row: Readonly<Record<string, unknown>>): string {
  return typeof row['text'] === 'string' ? row['text'] : ''
}

describe('chat-reply-bridge', () => {
  it('extracts trimmed text blocks from assistant messages', () => {
    expect(extractAssistantText({ content: '  hello  ' })).toBe('hello')
    expect(extractAssistantText({
      content: [
        { type: 'thinking', text: 'internal' },
        { type: 'text', text: 'First line' },
        { type: 'text', text: '  Second line  ' },
      ],
    })).toBe('First line\nSecond line')
    expect(extractAssistantText({ content: [{ type: 'tool_use', name: 'read' }] })).toBe('')
    expect(extractAssistantText(null)).toBe('')
  })

  it('posts deduplicated Resident assistant replies and tracks live typingAgents', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'Bridge', members: [host.member, 'scout'] })
    if (!made.ok) throw new Error('createGroup failed')
    const conv = made.value as string

    // Sending a message to scout delivers to session 'sess' and records the route.
    const sent = await host.act(actor, 'sendMessage', { conv, text: 'Hi @Scout' })
    expect(sent.ok).toBe(true)

    const fakeSession = { id: SessionId('sess') }
    const fakeAgent = { id: SessionId('sess') }

    // Turn start / running status publishes typingAgents on the group entity.
    host.ctx.emit('session/event', fakeSession as never, { seq: 1, type: 'turn/start', data: { turn: 1 } } as never)
    expect(host.domain.get('group', conv as never, actor)?.['typingAgents']).toEqual(['scout'])

    host.ctx.emit('agent/status', { agent: fakeAgent, status: 'running' } as never)
    expect(host.domain.get('group', conv as never, actor)?.['typingAgents']).toEqual(['scout'])

    // Assistant message posts into space-chat; duplicate event id is ignored.
    const replyEvent = {
      seq: 2,
      type: 'assistant/message',
      data: { message: { id: 'msg-1', content: [{ type: 'text', text: 'Scout reporting in!' }] } },
    }
    host.ctx.emit('session/event', fakeSession as never, replyEvent as never)
    host.ctx.emit('session/event', fakeSession as never, replyEvent as never)
    await host.settle()

    const messages = host.domain.query('message', { where: { conv } }, actor).items
    const replies = messages.filter(item => item['from'] === 'scout')
    expect(replies).toHaveLength(1)
    expect(replies[0]?.['text']).toBe('Scout reporting in!')

    // Turn end clears typingAgents.
    host.ctx.emit('session/event', fakeSession as never, { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } as never)
    expect(host.domain.get('group', conv as never, actor)?.['typingAgents']).toBeUndefined()
  })

  it('surfaces turn/end error and turn/error notices into the thread and clears typingAgents', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'Errors', members: [host.member, 'scout'] })
    if (!made.ok) throw new Error('createGroup failed')
    const conv = made.value as string

    await host.act(actor, 'sendMessage', { conv, text: 'Ping @Scout' })
    const fakeSession = { id: SessionId('sess') }

    host.ctx.emit('session/event', fakeSession as never, { seq: 1, type: 'turn/start', data: { turn: 1 } } as never)
    expect(host.domain.get('group', conv as never, actor)?.['typingAgents']).toEqual(['scout'])

    host.ctx.emit('session/event', fakeSession as never, {
      seq: 2,
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'error', error: { message: 'Missing API key for provider' } } },
    } as never)
    await host.settle()

    expect(host.domain.get('group', conv as never, actor)?.['typingAgents']).toBeUndefined()
    const afterEnd = host.domain.query('message', { where: { conv } }, actor).items
    expect(afterEnd.some(item => item['from'] === 'scout' && textOf(item).includes('Missing API key for provider'))).toBe(true)

    // Also handles explicit turn/error events.
    host.ctx.emit('session/event', fakeSession as never, {
      seq: 3,
      type: 'turn/error',
      data: { turn: 2, error: new Error('Rate limited') },
    } as never)
    await host.settle()
    const afterTurnError = host.domain.query('message', { where: { conv } }, actor).items
    expect(afterTurnError.some(item => item['from'] === 'scout' && textOf(item).includes('Rate limited'))).toBe(true)

    // A failure of a known class is one sentence with its code; the provider's own text stays in the Session.
    host.ctx.emit('session/event', fakeSession as never, {
      seq: 4,
      type: 'turn/end',
      data: { turn: 3, reason: { kind: 'error', error: { code: 'TRANSPORT', message: '502 {"error":"upstream"}' } } },
    } as never)
    await host.settle()
    const afterKnown = host.domain.query('message', { where: { conv } }, actor).items.map(textOf)
    expect(afterKnown).toContain('Unable to reply: The model service cannot be reached. (TRANSPORT)')
    expect(afterKnown.some(text => text.includes('upstream'))).toBe(false)
  })

  it('posts present/deliverable or tool summary on silent completed turn and posts notices for max-steps, aborted, and interrupted turns', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'Outcomes', members: [host.member, 'scout'] })
    if (!made.ok) throw new Error('createGroup failed')
    const conv = made.value as string

    await host.act(actor, 'sendMessage', { conv, text: 'Build report @Scout' })
    const fakeSession = { id: SessionId('sess') }

    // Turn 1: silent completed turn with a present tool result posts a concise summary.
    host.ctx.emit('session/event', fakeSession as never, { seq: 1, type: 'turn/start', data: { turn: 1 } } as never)
    host.ctx.emit('session/event', fakeSession as never, {
      seq: 2,
      type: 'tool/call',
      data: { callId: 'c-present', name: 'present' },
    } as never)
    host.ctx.emit('session/event', fakeSession as never, {
      seq: 3,
      type: 'tool/result',
      data: {
        message: { toolCallId: 'c-present', content: [{ type: 'text', text: 'Presented Q4 report (q4.md)' }] },
      },
    } as never)
    host.ctx.emit('session/event', fakeSession as never, {
      seq: 4,
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await host.settle()

    // Turn 2: max-steps and Turn 3: aborted both surface explicit notices.
    host.ctx.emit('session/event', fakeSession as never, { seq: 5, type: 'turn/start', data: { turn: 2 } } as never)
    host.ctx.emit('session/event', fakeSession as never, {
      seq: 6,
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'max-steps' } },
    } as never)
    host.ctx.emit('session/event', fakeSession as never, { seq: 7, type: 'turn/start', data: { turn: 3 } } as never)
    host.ctx.emit('session/event', fakeSession as never, {
      seq: 8,
      type: 'turn/end',
      data: { turn: 3, reason: { kind: 'aborted' } },
    } as never)
    await host.settle()

    const replies = host.domain.query('message', { where: { conv } }, actor).items
      .filter(item => item['from'] === 'scout')
      .map(item => textOf(item))
    expect(replies).toContain('Presented Q4 report (q4.md)')
    expect(replies.some(text => text.includes('maximum number of steps'))).toBe(true)
    expect(replies.some(text => text.includes('cancelled before completion'))).toBe(true)
  })

  it('clears typingAgents on open approval without dead inbox spam and restores typingAgents when approved', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'Approvals', members: [host.member, 'scout'] })
    if (!made.ok) throw new Error('createGroup failed')
    const conv = made.value as string

    await host.act(actor, 'sendMessage', { conv, text: 'Deploy update @Scout' })
    const fakeSession = { id: SessionId('sess') }
    host.ctx.emit('session/event', fakeSession as never, { seq: 1, type: 'turn/start', data: { turn: 1 } } as never)
    expect(host.domain.get('group', conv as never, actor)?.['typingAgents']).toEqual(['scout'])

    const item = await host.inbox.post({
      kind: 'approval',
      from: { kind: 'agent', resident: 'scout' as never },
      to: [host.owner],
      title: 'Run deploy script',
      body: 'bash deploy.sh',
      toolCall: { sessionId: SessionId('sess'), callId: 'call-1' as never, toolName: 'bash', pluginId: '@moonweaveai/orsus-tool-bash', arguments: '{}' },
    })
    await host.settle()

    // Opening approval clears typingAgents and exposes channel/plugin metadata on the inbox entity without spamming chat.
    expect(host.domain.get('group', conv as never, actor)?.['typingAgents']).toBeUndefined()
    const replies = host.domain.query('message', { where: { conv } }, actor).items
      .filter(msg => msg['from'] === 'scout')
      .map(msg => textOf(msg))
    expect(replies.some(text => text.includes('Waiting for approval in Inbox'))).toBe(false)
    const inboxItem = host.domain.get('inbox', item.id as never, actor)
    expect(inboxItem?.['plugin']).toBe('@moonweaveai/orsus-tool-bash')

    // Approving restores typingAgents so the resumed tool call / turn continues cleanly.
    await host.inbox.decide(item.id, 'approved', { kind: 'human', principal: host.owner })
    await host.settle()
    expect(host.domain.get('group', conv as never, actor)?.['typingAgents']).toEqual(['scout'])
  })
})
