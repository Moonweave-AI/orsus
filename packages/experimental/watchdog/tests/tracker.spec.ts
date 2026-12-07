import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SessionStore from '@moonweaveai/cantilune-session'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { TurnTracker } from '../src/tracker.ts'

describe('TurnTracker', () => {
  it('tracks the running turn, hashes tool arguments, and counts external sends in the last minute', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const tracker = new TurnTracker(new Set(['send_email']))
    ctx.on('session/event', (session, event) => { tracker.observe(session, event) })
    const session = ctx.sessions.create()

    session.append('step/start', { turn: 1, step: 1 })
    expect(tracker.snapshot(0)).toEqual([])
    session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('c0'), name: 'bash', arguments: '{}' })
    expect(tracker.snapshot(0)).toEqual([])

    session.append('turn/start', { turn: 1 })
    session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('c1'), name: 'send_email', arguments: '{"to":"a"}' })
    session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('c2'), name: 'bash', arguments: '{"cmd":"ls"}' })
    session.append('step/end', { turn: 1, step: 1 })
    const [turn] = tracker.snapshot(Date.now())
    expect(turn).toMatchObject({ sessionId: session.id, turn: 1, externalSendCount: 1 })
    expect(turn?.recentToolCalls?.map(call => call.name)).toEqual(['send_email', 'bash'])
    expect(turn?.recentToolCalls?.[1]?.argumentsDigest).toBe(createHash('sha256').update('{"cmd":"ls"}').digest('hex'))
    expect(JSON.stringify(turn?.recentToolCalls)).not.toContain('"cmd"')
    expect(tracker.snapshot(Date.now() + 61_000)[0]?.externalSendCount).toBe(0)

    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(tracker.snapshot(Date.now())).toEqual([])
  })

  it('keeps the newest 256 tool calls of a turn and forgets disposed sessions', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const tracker = new TurnTracker(new Set())
    ctx.on('session/event', (session, event) => { tracker.observe(session, event) })
    const session = ctx.sessions.create()
    session.append('turn/start', { turn: 2 })
    for (let index = 0; index < 260; index += 1) {
      session.append('tool/call', { turn: 2, step: 1, callId: ToolCallId(`c${String(index)}`), name: 'read', arguments: String(index) })
    }
    const calls = tracker.snapshot(0)[0]?.recentToolCalls ?? []
    expect(calls).toHaveLength(256)
    expect(calls[0]?.argumentsDigest).toBe(createHash('sha256').update('4').digest('hex'))
    tracker.forget(session)
    tracker.forget(session)
    expect(tracker.snapshot(0)).toEqual([])
  })
})
