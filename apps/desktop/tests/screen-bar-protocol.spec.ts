/** Wire validation and preload round-trip tests for screen-bar speech readiness, review cards, and commands. */
import { describe, expect, it, vi } from 'vitest'
import {
  parseDesktopToHostScreenMessage,
  parseHostToDesktopScreenMessage,
  parseScreenBarCommand,
  type ScreenReviewItemCard,
  type ScreenVoiceReadinessEventWire,
} from '../src/host-protocol.ts'
import { createScreenBarPreloadApi, SCREEN_BAR_EXTENDED_IPC, type ScreenBarIpcRenderer } from '../src/screen-bar-preload.ts'
import { SCREEN_BAR_IPC } from '../src/screen-ipc.ts'

describe('screen bar protocol additions', () => {
  it('validates speech readiness voice events and rejects malformed phases or byte counts', () => {
    const validPhases: readonly ScreenVoiceReadinessEventWire[] = [
      { kind: 'readiness', phase: 'unavailable' },
      { kind: 'readiness', phase: 'unprepared', totalBytes: 245_000_000 },
      { kind: 'readiness', phase: 'preparing', completedBytes: 84_000_000, totalBytes: 245_000_000, message: 'Downloading' },
      { kind: 'readiness', phase: 'standby' },
      { kind: 'readiness', phase: 'ready' },
      { kind: 'readiness', phase: 'failed', message: 'Network offline' },
    ]
    for (const event of validPhases) {
      const msg = { type: 'screen.voice', event } as const
      expect(parseHostToDesktopScreenMessage(msg)).toEqual(msg)
    }

    for (const invalid of [
      { kind: 'readiness', phase: 'absent' },
      { kind: 'readiness', phase: 'preparing', completedBytes: -1 },
      { kind: 'readiness', phase: 'preparing', totalBytes: 1.5 },
      { kind: 'readiness', phase: 'failed', message: 42 },
    ]) {
      expect(parseHostToDesktopScreenMessage({ type: 'screen.voice', event: invalid })).toBeUndefined()
    }
  })

  it('validates localized approval and question review cards and rejects mismatched ids or invalid queue bounds', () => {
    const approvalCard: ScreenReviewItemCard = {
      id: 'appr-1',
      kind: 'approval',
      title: 'Click “Send” in Mail',
      app: 'Mail',
      object: 'Send',
      command: 'mail --send',
      recipients: ['yuki@example.invalid'],
      fileName: 'q4.pdf',
      warning: 'Recipient came from an untrusted page',
      details: 'Sends the quarterly report',
      scopes: ['once', 'session'],
      queue: { index: 1, total: 3 },
      cropImageUrl: 'data:image/png;base64,AAAA',
      targetCenterRatioX: 0.4,
    }
    const approvalMsg = {
      type: 'screen.state',
      sessionId: 'sess-1',
      speechReadiness: { kind: 'readiness', phase: 'ready' },
      state: { kind: 'review', approval: 'appr-1', review: approvalCard },
    } as const
    expect(parseHostToDesktopScreenMessage(approvalMsg)).toEqual(approvalMsg)

    const questionCard: ScreenReviewItemCard = {
      id: 'q-1',
      kind: 'question',
      title: 'Let Orsus control Safari?',
      app: 'Safari',
      scopes: [],
      queue: { index: 2, total: 3 },
      questionItemId: 'cua-app-access',
      options: [
        { value: 'Allow for this task', label: 'Allow once', placement: 'primary' },
        { value: 'Deny', label: 'Decline', placement: 'decline' },
        { value: 'Always allow', label: 'Always allow Safari', placement: 'more' },
      ],
    }
    const questionMsg = {
      type: 'screen.state',
      state: { kind: 'review', approval: 'q-1', review: questionCard },
    } as const
    expect(parseHostToDesktopScreenMessage(questionMsg)).toEqual(questionMsg)

    for (const badReview of [
      { ...approvalCard, id: 'other-id' },
      { ...approvalCard, title: '' },
      { ...approvalCard, scopes: ['forever'] },
      { ...approvalCard, queue: { index: 0, total: 1 } },
      { ...approvalCard, queue: { index: 3, total: 2 } },
      { ...approvalCard, cropImageUrl: 'https://example.invalid/crop.png' },
      { ...questionCard, options: [{ value: '', label: 'Allow' }] },
    ]) {
      expect(parseHostToDesktopScreenMessage({
        type: 'screen.state',
        state: { kind: 'review', approval: 'appr-1', review: badReview },
      })).toBeUndefined()
    }
  })

  it('validates new bar commands and forwards them through createScreenBarPreloadApi', async () => {
    const invoked: Array<{ readonly channel: string; readonly args: readonly unknown[] }> = []
    const listeners = new Map<string, Set<(event: unknown, ...args: unknown[]) => void>>()
    const ipc: ScreenBarIpcRenderer = {
      invoke: vi.fn(async (channel: string, ...args: unknown[]) => {
        invoked.push({ channel, args })
      }),
      send: vi.fn(),
      on: (channel, listener) => {
        let bucket = listeners.get(channel)
        if (bucket === undefined) {
          bucket = new Set()
          listeners.set(channel, bucket)
        }
        bucket.add(listener)
      },
      off: (channel, listener) => {
        listeners.get(channel)?.delete(listener)
      },
    }

    const api = createScreenBarPreloadApi(ipc)
    await api.screen.command.prepareSpeech()
    await api.screen.command.cancelSpeechPreparation()
    await api.screen.command.approve('appr-1')
    await api.screen.command.approve('appr-1', 'session')
    await api.screen.command.answerQuestion('q-1', [{ id: 'item-1', selected: ['Yes'], custom: 'note' }])
    await api.screen.command.continueNow()
    await api.screen.command.askAgain()

    const forwarded = invoked
      .filter(entry => entry.channel === SCREEN_BAR_IPC.command)
      .map(entry => entry.args[0])

    expect(forwarded).toEqual([
      { action: 'prepareSpeech' },
      { action: 'cancelSpeechPreparation' },
      { action: 'approve', approvalId: 'appr-1' },
      { action: 'approve', approvalId: 'appr-1', scope: 'session' },
      { action: 'answerQuestion', questionId: 'q-1', answers: [{ id: 'item-1', selected: ['Yes'], custom: 'note' }] },
      { action: 'continueNow' },
      { action: 'askAgain' },
    ])

    for (const cmd of forwarded) {
      expect(parseScreenBarCommand(cmd)).toEqual(cmd)
      const wrapped = { type: 'screen.command', command: cmd, timestamp: 123 }
      expect(parseDesktopToHostScreenMessage(wrapped)).toEqual(wrapped)
    }

    expect(parseScreenBarCommand({ action: 'approve', approvalId: 'appr-1', scope: 'hour' })).toBeUndefined()
    expect(parseScreenBarCommand({ action: 'answerQuestion', questionId: '', answers: [] })).toBeUndefined()
    expect(parseScreenBarCommand({ action: 'answerQuestion', questionId: 'q-1', answers: [{ id: 'x', selected: [1] }] })).toBeUndefined()

    const voiceEvents: unknown[] = []
    const unsubscribe = api.screen.state.subscribeVoice(event => voiceEvents.push(event))
    for (const fn of listeners.get(SCREEN_BAR_EXTENDED_IPC.voiceEvent) ?? []) {
      fn({}, { kind: 'readiness', phase: 'preparing', completedBytes: 10, totalBytes: 100 })
    }
    expect(voiceEvents).toEqual([{ kind: 'readiness', phase: 'preparing', completedBytes: 10, totalBytes: 100 }])
    unsubscribe()
  })

  it('validates screen.reply and finished failure fields, rejects malformed replies, drops malformed failures, and wires preload reply/copy/openLink', async () => {
    for (const validReply of [
      { type: 'screen.reply', sessionId: 'sess-1', reply: { text: 'Streaming **markdown**', streaming: true } },
      { type: 'screen.reply', sessionId: 'sess-1', reply: { text: 'Clipped answer', streaming: false, truncated: true } },
      { type: 'screen.reply', sessionId: 'sess-1', reply: { text: '', streaming: false } },
    ] as const) {
      expect(parseHostToDesktopScreenMessage(validReply)).toEqual(validReply)
    }

    expect(parseHostToDesktopScreenMessage({
      type: 'screen.reply',
      sessionId: 'sess-1',
      reply: { text: 'Not truncated', streaming: false, truncated: false },
    })).toEqual({
      type: 'screen.reply',
      sessionId: 'sess-1',
      reply: { text: 'Not truncated', streaming: false },
    })

    for (const badReply of [
      { type: 'screen.reply', reply: { text: 'Missing session', streaming: false } },
      { type: 'screen.reply', sessionId: 42, reply: { text: 'Numeric session', streaming: false } },
      { type: 'screen.reply', sessionId: 'sess-1', reply: null },
      { type: 'screen.reply', sessionId: 'sess-1', reply: 'plain-string' },
      { type: 'screen.reply', sessionId: 'sess-1', reply: { text: 123, streaming: true } },
      { type: 'screen.reply', sessionId: 'sess-1', reply: { text: 'Missing boolean', streaming: 'true' } },
    ]) {
      expect(parseHostToDesktopScreenMessage(badReply)).toBeUndefined()
    }

    for (const kind of ['error', 'step-cap', 'max-tokens', 'blocked', 'interrupted'] as const) {
      const withDetail = {
        type: 'screen.state',
        sessionId: 'sess-1',
        state: { kind: 'finished', outcome: 'failed', failure: { kind, detail: 'Upstream HTTP 503' } },
      } as const
      expect(parseHostToDesktopScreenMessage(withDetail)).toEqual(withDetail)
    }

    // Malformed failure payloads are dropped without invalidating the finished state itself.
    for (const malformedFailure of [
      'boom',
      42,
      {},
      { kind: 'unknown-reason', detail: 'bad' },
    ]) {
      expect(parseHostToDesktopScreenMessage({
        type: 'screen.state',
        state: { kind: 'finished', outcome: 'failed', failure: malformedFailure },
      })).toEqual({
        type: 'screen.state',
        state: { kind: 'finished', outcome: 'failed' },
      })
    }
    expect(parseHostToDesktopScreenMessage({
      type: 'screen.state',
      state: { kind: 'finished', outcome: 'failed', failure: { kind: 'error', detail: 999 } },
    })).toEqual({
      type: 'screen.state',
      state: { kind: 'finished', outcome: 'failed', failure: { kind: 'error' } },
    })

    const invoked: Array<{ readonly channel: string; readonly args: readonly unknown[] }> = []
    const listeners = new Map<string, Set<(event: unknown, ...args: unknown[]) => void>>()
    const ipc: ScreenBarIpcRenderer = {
      invoke: vi.fn(async (channel: string, ...args: unknown[]) => {
        invoked.push({ channel, args })
      }),
      send: vi.fn(),
      on: (channel, listener) => {
        let bucket = listeners.get(channel)
        if (bucket === undefined) {
          bucket = new Set()
          listeners.set(channel, bucket)
        }
        bucket.add(listener)
      },
      off: (channel, listener) => {
        listeners.get(channel)?.delete(listener)
      },
    }

    const api = createScreenBarPreloadApi(ipc)
    const receivedReplies: unknown[] = []
    const unsubscribeReply = api.screen.state.subscribeReply(reply => receivedReplies.push(reply))
    for (const fn of listeners.get(SCREEN_BAR_EXTENDED_IPC.reply) ?? []) {
      fn({}, { text: 'Hello', streaming: true })
      fn({}, undefined)
      fn({}, null)
    }
    expect(receivedReplies).toEqual([{ text: 'Hello', streaming: true }, undefined, undefined])
    unsubscribeReply()
    for (const fn of listeners.get(SCREEN_BAR_EXTENDED_IPC.reply) ?? []) {
      fn({}, { text: 'After unsubscribe', streaming: false })
    }
    expect(receivedReplies).toHaveLength(3)

    await api.screen.command.copyText('Copied markdown')
    await api.screen.command.openLink('https://example.com/docs')
    expect(invoked).toEqual([
      { channel: SCREEN_BAR_EXTENDED_IPC.answerAction, args: [{ action: 'copy', text: 'Copied markdown' }] },
      { channel: SCREEN_BAR_EXTENDED_IPC.answerAction, args: [{ action: 'open', url: 'https://example.com/docs' }] },
    ])
  })
})
