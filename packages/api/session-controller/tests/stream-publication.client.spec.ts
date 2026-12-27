/** How a live Assistant stream reaches the page: once per frame, in order, without waking Session subscribers. */
import { describe, expect, vi } from 'vitest'
import { LlmAttemptId } from '@moonweaveai/orsus-llm/brand'
import { SessionSeq } from '@moonweaveai/orsus-session/types'
import type { SessionId } from '@moonweaveai/orsus-api-remotes/client'
import { createClientTest, type TestClient, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import type { RemoteMock } from '@moonweaveai/orsus-remote-mock'
import type { SessionOptions } from '../src/client/sessions/session.ts'
import { ev, plainTurn } from './event-script.client.ts'
import { sessionBench } from './remote/bench.client.ts'
import { FOLLOW, followScript, history, pushEvent } from './remote/session.client.ts'

const it = createClientTest({ roster: webApp.closure(['@moonweaveai/orsus-api-gateway']) })
const SID = 'stream-s1' as SessionId
const ATTEMPT = LlmAttemptId('stream-attempt')
const COLD_BOOT_TIMEOUT_MS = 60_000

async function opened(mock: RemoteMock, start: () => Promise<TestClient>, options: SessionOptions = {}) {
  const session = await sessionBench(mock, start, SID, options)
  mock.stream(FOLLOW, followScript(history(plainTurn(SessionSeq(0), 0, 'a', 'b'))))
  await session.open()
  await Promise.resolve()
  return session
}

/** Frame clock under test control; `run` delivers the requested frames. */
function stubFrames() {
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++next, callback)
    return next
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  return {
    get waiting() { return frames.size },
    run() {
      const due = [...frames.values()]
      frames.clear()
      for (const callback of due) callback(0)
    },
  }
}

async function stream(mock: RemoteMock, texts: readonly string[]): Promise<void> {
  mock.streams.push(FOLLOW, {
    type: 'assistant-stream',
    frame: { type: 'start', attemptId: ATTEMPT, revision: 1, startedAfterSeq: 5, turn: 1, step: 1 },
  })
  for (const [index, text] of texts.entries()) {
    mock.streams.push(FOLLOW, {
      type: 'assistant-stream',
      frame: { type: 'chunk', attemptId: ATTEMPT, revision: index + 2, index, time: 1, chunk: { type: 'text-delta', index: 0, text } },
    })
  }
  await mock.streams.drained(FOLLOW)
}

function liveTexts(session: Awaited<ReturnType<typeof opened>>): string[] {
  return session.eventSource.getSnapshot().entries.flatMap(entry =>
    entry.type === 'transient' && entry.event.data.chunk.type === 'text-delta' ? [entry.event.data.chunk.text] : [])
}

describe('live stream publication', () => {
  it('publishes the pieces of one frame together, in order, and keeps the Session snapshot', async ({ mock, start }) => {
    const session = await opened(mock, start)
    const frames = stubFrames()
    const changes: number[] = []
    session.eventSource.subscribe(() => {
      const { change } = session.eventSource.getSnapshot()
      changes.push(change.kind === 'append' ? change.entries.length : -1)
    })
    const woken = vi.fn()
    session.subscribe(woken)
    const before = session.getSnapshot()

    await stream(mock, ['one ', 'two ', 'three'])
    expect(changes).toEqual([])
    frames.run()

    expect(changes).toEqual([3])
    expect(liveTexts(session)).toEqual(['one ', 'two ', 'three'])
    await Promise.resolve()
    expect(woken).not.toHaveBeenCalled()
    expect(session.getSnapshot()).toBe(before)
  }, COLD_BOOT_TIMEOUT_MS)

  it('publishes waiting pieces before a durable event, without a frame', async ({ mock, start }) => {
    const session = await opened(mock, start)
    const frames = stubFrames()
    await stream(mock, ['one ', 'two'])

    await pushEvent(mock, ev.user(SessionSeq(6), 'next'))

    expect(session.eventSource.getSnapshot().entries.slice(-3).map(entry => entry.event.type))
      .toEqual(['assistant/live-chunk', 'assistant/live-chunk', 'user/message'])
    expect(frames.waiting).toBe(0)
  })

  it('publishes in a hidden window, where no frame arrives', async ({ mock, start }) => {
    const session = await opened(mock, start)
    stubFrames()
    await stream(mock, ['one'])

    await vi.waitFor(() => { expect(liveTexts(session)).toEqual(['one']) })
  })

  it('keeps the snapshot of a child Session until its state changes', async ({ mock, start }) => {
    const session = await opened(mock, start, {
      address: { parentSessionId: 'stream-parent' as SessionId, childSessionId: SID, mode: 'continuable' },
    })
    const before = session.getSnapshot()
    session.handleBlank(before.blank)
    await stream(mock, ['one'])
    mock.streams.push(FOLLOW, {
      type: 'assistant-stream',
      frame: { type: 'end', attemptId: ATTEMPT, revision: 3, index: 1, outcome: { kind: 'abandoned' } },
    })
    await mock.streams.drained(FOLLOW)
    await Promise.resolve()
    expect(session.getSnapshot()).toBe(before)

    session.handleSubagentParentAvailable(false)
    await Promise.resolve()
    expect(session.getSnapshot()).not.toBe(before)
    expect(session.getSnapshot().subagent?.parentAvailable).toBe(false)
  })
})
