/** Unit tests for the Electron Main <-> Host DesktopScreenHostBridge (`CU-8`, `CU-15`). */

import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { DesktopScreenHostBridge, type HostScreenIpcChannel } from '../src/host-ipc-bridge.ts'
import { encodeOaf1Frame } from '../src/oaf1.ts'
import type { ScreenBarSpeechServiceFacade } from '../src/voice-bridge.ts'

function emitRoot(ctx: Context, name: string, payload: unknown): void {
  const bus: { emit(eventName: string, data: unknown): void } = ctx.root as never
  bus.emit(name, payload)
}

function createFakeChannel(): {
  readonly channel: HostScreenIpcChannel
  readonly sent: unknown[]
  readonly dispatchIncoming: (message: unknown) => void
  readonly listenerCount: () => number
} {
  const sent: unknown[] = []
  const listeners = new Set<(message: unknown) => void>()
  const channel: HostScreenIpcChannel = {
    send(message, callback) {
      sent.push(message)
      callback?.(null)
      return true
    },
    on(_event, listener) {
      listeners.add(listener)
    },
    off(_event, listener) {
      listeners.delete(listener)
    },
  }
  return {
    channel,
    sent,
    dispatchIncoming: (message) => {
      for (const listener of listeners) listener(message)
    },
    listenerCount: () => listeners.size,
  }
}

describe('DesktopScreenHostBridge', () => {
  it('opens screen session on toggle-bar, dispatches prompts, pins, stops, resolves approvals, and cleans up on dispose', async () => {
    const ctx = new Context()

    const prompts: Array<{ readonly parts: unknown; readonly mode: string | undefined }> = []
    const aborted = vi.fn()
    const decisions: Array<{ readonly id: string; readonly decision: string }> = []
    let activeSession: {
      id: string
      session: string
      state: Record<string, unknown>
      hidden: boolean
    } | undefined
    let registeredProvider: unknown

    ctx.provide('sessions' as never, {
      get: (id: string) => id === 'sess-1' ? {
        prompt: (parts: unknown, mode?: string) => { prompts.push({ parts, mode }) },
        abort: aborted,
      } : undefined,
    } as never)

    ctx.provide('approval' as never, {
      decide: (id: string, outcome: { readonly decision: string }) => {
        decisions.push({ id, decision: outcome.decision })
      },
    } as never)

    const resolveReview = vi.fn()
    const stop = vi.fn(async () => {
      if (activeSession !== undefined) {
        activeSession = { ...activeSession, state: { kind: 'finished', outcome: 'stopped' } }
      }
    })
    const close = vi.fn(async () => {
      activeSession = undefined
    })

    ctx.provide('screenSession' as never, {
      displayProvider: () => registeredProvider,
      registerDisplayProvider: (provider: unknown) => {
        registeredProvider = provider
        return () => { registeredProvider = undefined }
      },
      resolve: (request: Record<string, unknown>) => ({ session: request.session ?? 'sess-1' }),
      open: async (spec: { readonly session: string }) => {
        activeSession = { id: 'screen-1', session: spec.session, state: { kind: 'ready' }, hidden: false }
        emitRoot(ctx, 'screen/state', {
          id: 'screen-1',
          session: spec.session,
          state: { kind: 'ready' },
          hidden: false,
          stopHint: false,
        })
        return { id: 'screen-1', session: spec.session }
      },
      list: () => activeSession === undefined ? [] : [activeSession],
      findBySession: (sessionId: string) => activeSession?.session === sessionId ? activeSession : undefined,
      startWorking: (_id: string, step?: { readonly label: string }) => {
        if (activeSession !== undefined) {
          activeSession = { ...activeSession, state: { kind: 'working', step } }
        }
      },
      updateStep: vi.fn(),
      pin: vi.fn((_id: string, pinned: boolean) => {
        if (activeSession !== undefined) {
          activeSession = { ...activeSession, state: { kind: 'paused', by: 'manual', pinned, since: 100 } }
        }
      }),
      setHidden: (_id: string, hidden: boolean) => {
        if (activeSession !== undefined) activeSession = { ...activeSession, hidden }
      },
      escPress: async () => 'hint',
      resolveReview,
      stop,
      close,
    } as never)

    const ipc = createFakeChannel()
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, defaultAgentName: 'Orsus' })
    expect(bridge.connected).toBe(true)
    expect(ipc.listenerCount()).toBe(1)

    // 1. Global shortcut opens a ready screen session (registering fallback display provider).
    ipc.dispatchIncoming({ type: 'screen.shortcut', id: 'toggle-bar', accelerator: 'Control+Alt+Space', timestamp: 1 })
    await vi.waitFor(() => {
      expect(ipc.sent.some(m => (m as Record<string, unknown>).type === 'screen.state')).toBe(true)
    })
    expect(registeredProvider).toBeDefined()

    // 2. Sending prompt starts working and dispatches prompt to the bound work Session.
    ipc.dispatchIncoming({
      type: 'screen.command',
      command: { action: 'send', text: 'Export deck to PDF' },
      timestamp: 2,
    })
    await vi.waitFor(() => { expect(prompts).toHaveLength(1) })
    expect(prompts[0]).toEqual({ parts: [{ type: 'text', text: 'Export deck to PDF' }], mode: 'queue' })

    // 3. cua/activity forwards overlay cursor/bounds to Electron Main.
    emitRoot(ctx, 'cua/activity', {
      method: 'click',
      x: 420,
      y: 260,
      targetLabel: 'Export',
      targetBounds: { x: 400, y: 240, width: 80, height: 32 },
    })
    expect(ipc.sent).toContainEqual({
      type: 'screen.overlay',
      activity: {
        kind: 'click',
        point: { x: 420, y: 260 },
        bounds: { x: 400, y: 240, width: 80, height: 32 },
        label: 'Export',
      },
    })

    // 3b. cua/activity carrying agentName/agentColor forwards them for the dedicated named cursor badge.
    emitRoot(ctx, 'cua/activity', {
      method: 'move',
      x: 510,
      y: 310,
      agentName: 'Atlas',
      agentColor: '#0ea5e9',
    })
    expect(ipc.sent).toContainEqual({
      type: 'screen.overlay',
      activity: {
        kind: 'move',
        point: { x: 510, y: 310 },
        label: 'move',
        agentName: 'Atlas',
        agentColor: '#0ea5e9',
      },
    })

    // 4. Approve command resolves shared approval and exits review.
    activeSession = { id: 'screen-1', session: 'sess-1', state: { kind: 'review', approval: 'appr-1' }, hidden: false }
    ipc.dispatchIncoming({
      type: 'screen.command',
      command: { action: 'approve', approvalId: 'appr-1' },
      timestamp: 3,
    })
    await vi.waitFor(() => { expect(decisions).toHaveLength(1) })
    expect(decisions[0]).toEqual({ id: 'appr-1', decision: 'allow' })
    expect(resolveReview).toHaveBeenCalledWith('screen-1', 'appr-1', { decision: 'allow' })

    // 5. Stop aborts active turn and stops screen session.
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'stop' }, timestamp: 4 })
    await vi.waitFor(() => { expect(stop).toHaveBeenCalledOnce() })
    expect(aborted).toHaveBeenCalledOnce()

    // 6. Settings first-use reset & shortcut configure forward over IPC.
    emitRoot(ctx, 'screen/first-use-reset', {})
    emitRoot(ctx, 'screen/shortcut-configure', {
      accelerator: 'Control+Alt+K',
    })
    expect(ipc.sent).toContainEqual({ type: 'screen.first-use.reset' })
    expect(ipc.sent).toContainEqual({ type: 'screen.shortcut.configure', accelerator: 'Control+Alt+K' })

    // 7. Dispose removes IPC listener and releases fallback provider.
    await bridge.dispose()
    expect(ipc.listenerCount()).toBe(0)
    expect(registeredProvider).toBeUndefined()
  })

  it('streams OAF1 screen.audio packets into ctx.speechToText.openStream and returns screen.voice events', async () => {
    const ctx = new Context()

    const fakeSpeech: ScreenBarSpeechServiceFacade = {
      resolveStream: () => ({
        provider: {
          info: { id: 'fake-local' as never, name: 'Fake Local', location: 'host-local', streaming: true },
        } as never,
        sampleRate: 16000,
        language: 'en',
        endpointingMs: 400,
      } as never),
      openStream: () => {
        const events = [
          { kind: 'partial' as const, text: 'export deck' },
          { kind: 'final' as const, text: 'export deck as PDF', startMs: 0, endMs: 900 },
        ]
        return {
          push: () => {},
          finish: () => {},
          results: (async function* () {
            for (const event of events) yield event
          })(),
          [Symbol.asyncDispose]: async () => {},
        } as never
      },
    }
    ctx.provide('speechToText' as never, fakeSpeech as never)

    const ipc = createFakeChannel()
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel })
    const packet = encodeOaf1Frame({
      streamId: 1,
      sequence: 0,
      sampleRate: 16000,
      channels: 1,
      endOfStream: true,
      pcm: new Int16Array([100, -100, 200, -200]),
    })
    ipc.dispatchIncoming({
      type: 'screen.audio',
      dataBase64: Buffer.from(packet).toString('base64'),
    })

    await vi.waitFor(() => {
      expect(ipc.sent.some(m => (m as { readonly type?: string; readonly event?: { readonly kind?: string } }).event?.kind === 'final')).toBe(true)
    })
    expect(ipc.sent).toContainEqual({
      type: 'screen.voice',
      event: { kind: 'partial', text: 'export deck' },
    })

    await bridge.dispose()
  })

  it('registers fallback displayUnderPointer, handles object escPress hints, suppresses close-induced finished flashes, and recovers after stop', async () => {
    const ctx = new Context()

    const prompts: string[] = []
    let nextId = 1
    let activeSession: {
      id: string
      session: string
      state: { readonly kind: string; readonly [key: string]: unknown }
      hidden: boolean
    } | undefined
    let registeredProvider: { displayUnderPointer?(): unknown; listDisplays?(): unknown[] } | undefined

    ctx.provide('sessions' as never, {
      get: (id: string) => id === 'sess-1' ? {
        prompt: (parts: readonly { readonly text: string }[]) => { prompts.push(parts[0]?.text ?? '') },
        abort: vi.fn(),
      } : undefined,
    } as never)

    ctx.provide('screenSession' as never, {
      displayProvider: () => registeredProvider,
      registerDisplayProvider: (provider: { displayUnderPointer?(): unknown; listDisplays?(): unknown[] }) => {
        registeredProvider = provider
        return () => { registeredProvider = undefined }
      },
      resolve: (request: Record<string, unknown>) => {
        if (typeof registeredProvider?.displayUnderPointer !== 'function') {
          throw new TypeError('provider.displayUnderPointer is not a function')
        }
        return { session: request.session ?? 'sess-1', display: registeredProvider.displayUnderPointer() }
      },
      open: async (spec: { readonly session: string }) => {
        const id = `screen-${nextId++}`
        activeSession = { id, session: spec.session, state: { kind: 'ready' }, hidden: false }
        emitRoot(ctx, 'screen/state', { id, session: spec.session, state: { kind: 'ready' }, hidden: false })
        return { id, session: spec.session }
      },
      list: () => activeSession === undefined ? [] : [activeSession],
      findBySession: (sessionId: string) => activeSession?.session === sessionId ? activeSession : undefined,
      startWorking: (id: string, step?: { readonly label: string }) => {
        if (activeSession === undefined || activeSession.id !== id) throw new Error('missing session')
        if (activeSession.state.kind === 'finished') throw new Error('Cannot enter "working" from state "finished"')
        activeSession = { ...activeSession, state: { kind: 'working', step } }
        emitRoot(ctx, 'screen/state', { id, session: activeSession.session, state: activeSession.state, hidden: activeSession.hidden })
      },
      pin: vi.fn(),
      setHidden: (_id: string, hidden: boolean) => {
        if (activeSession !== undefined) activeSession = { ...activeSession, hidden }
      },
      escPress: async () => ({ kind: 'hint' }),
      stop: async (id: string) => {
        if (activeSession !== undefined && activeSession.id === id) {
          activeSession = { ...activeSession, state: { kind: 'finished', outcome: 'stopped' } }
          emitRoot(ctx, 'screen/state', { id, session: activeSession.session, state: activeSession.state, hidden: false })
        }
      },
      close: async (id: string) => {
        if (activeSession !== undefined && activeSession.id === id) {
          // Real ScreenSessionService emits a transient finished state before removing the entry.
          emitRoot(ctx, 'screen/state', {
            id,
            session: activeSession.session,
            state: { kind: 'finished', outcome: 'stopped' },
            hidden: false,
          })
          activeSession = undefined
        }
      },
    } as never)

    const ipc = createFakeChannel()
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, defaultAgentName: 'Orsus' })

    // 1. Open succeeds using fallback provider's displayUnderPointer().
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'open' }, timestamp: 1 })
    await vi.waitFor(() => {
      expect(registeredProvider?.displayUnderPointer?.()).toMatchObject({ id: 'display-primary' })
    })

    // 2. Send -> Working -> Escape returns { kind: 'hint' } object -> stopHint: true forwarded.
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'send', text: 'First task' }, timestamp: 2 })
    await vi.waitFor(() => { expect(prompts).toEqual(['First task']) })
    ipc.dispatchIncoming({ type: 'screen.shortcut', id: 'escape', accelerator: 'Escape', timestamp: 3 })
    await vi.waitFor(() => {
      expect(ipc.sent.some(m => (m as { readonly stopHint?: boolean }).stopHint === true)).toBe(true)
    })

    // 3. Stop leaves a 'finished' session; subsequent send must auto-close it and open a fresh session cleanly.
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'stop' }, timestamp: 4 })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('finished') })

    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'send', text: 'Second task' }, timestamp: 5 })
    await vi.waitFor(() => { expect(prompts).toEqual(['First task', 'Second task']) })
    expect(activeSession?.id).toBe('screen-2')
    expect(activeSession?.state.kind).toBe('working')

    // 4. openConversation while working hides the bar (barVisible: false) and emits screen.open-conversation.
    const beforeOpenConv = ipc.sent.length
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'openConversation' }, timestamp: 6 })
    await vi.waitFor(() => {
      expect(ipc.sent.slice(beforeOpenConv)).toContainEqual({ type: 'screen.open-conversation', sessionId: 'sess-1' })
    })
    expect(ipc.sent.slice(beforeOpenConv)).toContainEqual(expect.objectContaining({
      type: 'screen.state',
      barVisible: false,
    }))

    // 5. Hide/openConversation on ready/finished closes quietly WITHOUT flashing barVisible: true finished.
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'newTask' }, timestamp: 7 })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('ready') })
    const beforeClose = ipc.sent.length
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'openConversation' }, timestamp: 8 })
    await vi.waitFor(() => {
      expect(ipc.sent.slice(beforeClose)).toContainEqual({ type: 'screen.open-conversation', sessionId: 'sess-1' })
    })
    const emittedAfterClose = ipc.sent.slice(beforeClose) as Array<{
      readonly type?: string
      readonly state?: { readonly kind?: string }
      readonly barVisible?: boolean
    }>
    expect(emittedAfterClose.some(m => m.type === 'screen.state' && m.state?.kind === 'finished' && m.barVisible === true)).toBe(false)
    expect(emittedAfterClose).toContainEqual(expect.objectContaining({
      type: 'screen.state',
      state: { kind: 'idle' },
      barVisible: false,
    }))

    await bridge.dispose()
  })
})
