/** Unit tests for the Electron Main <-> Host DesktopScreenHostBridge (`CU-8`, `CU-15`). */

import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { DesktopScreenHostBridge, type HostScreenIpcChannel } from '../src/host-ipc-bridge.ts'
import { encodeOaf1Frame } from '../src/oaf1.ts'
import type { ScreenBarSpeechServiceFacade } from '../src/voice-bridge.ts'

function emitRoot(ctx: Context, name: string, payload: unknown): void {
  const bus: { emit(eventName: string, data: unknown): void } = ctx.root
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
  it('cancels pending display preparation when the bar closes and permits another open', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    const open = vi.fn(async () => ({ id: 'active' }))
    let pending: AbortSignal | undefined
    ctx.provide('sessionController' as never, { create: async () => ({ sessionId: 'temporary' }) } as never)
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}),
      list: () => [],
      resolveWithModelCheck: async (_request: object, signal: AbortSignal) => {
        if (pending === undefined) {
          pending = signal
          await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
        }
        return { session: 'temporary' }
      },
      open,
    } as never)
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel })
    const command = (action: string) => { ipc.dispatchIncoming({ type: 'screen.command', command: { action } }) }
    command('open')
    await vi.waitFor(() => { expect(pending).toBeDefined() })
    command('hide')
    expect(pending?.aborted).toBe(true)
    command('open')
    await vi.waitFor(() => { expect(open).toHaveBeenCalledOnce() })
    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  it('says that the agent for this computer did not get ready in time', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    ctx.provide('sessionController' as never, { create: vi.fn(), forWork: () => new Promise<never>(() => {}) } as never)
    ctx.provide('screenSession' as never, { displayProvider: () => ({}), list: () => [], open: vi.fn(), resolveWithModelCheck: vi.fn() } as never)
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, agentReadyWaitMs: 100 })
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'open' } })
    await vi.waitFor(() => {
      expect(ipc.sent).toContainEqual(expect.objectContaining({
        type: 'screen.voice', event: expect.objectContaining({ kind: 'error', code: 'agent-slow' }) as object,
      }))
    })
    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  it('tells a second opening for another Session which one has the screen', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    const release = Promise.withResolvers<undefined>()
    let active: { id: string; spec: { session: string }; state: { kind: string }; hidden: boolean } | undefined
    ctx.provide('sessionController' as never, { create: vi.fn() } as never)
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}),
      list: () => active === undefined ? [] : [active],
      resolveWithModelCheck: async (request: { session: string }) => { await release.promise; return request },
      open: async (spec: { session: string }) => {
        active = { id: 'screen-1', spec, state: { kind: 'ready' }, hidden: false }
        return { id: 'screen-1' }
      },
      setHidden: () => {},
    } as never)
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel })
    for (const sessionId of ['first', 'second']) ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'open', sessionId } })
    await new Promise(resolve => setImmediate(resolve))
    release.resolve(undefined)
    await vi.waitFor(() => {
      expect(ipc.sent).toContainEqual(expect.objectContaining({
        type: 'screen.voice', event: expect.objectContaining({ code: 'busy', sessionId: 'first' }) as object,
      }))
    })
    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  it('hands an instruction that did not reach the agent back to the bar with its text', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, screenReadyWaitMs: 0 })
    const send = (text: string) => { ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'send', text } }) }
    const failure = (code: string, text: string) => ({ type: 'screen.voice', event: { kind: 'error', code, message: code, text } })

    send('No screen')
    await vi.waitFor(() => { expect(ipc.sent).toContainEqual(failure('not-started', 'No screen')) })

    // Closing a bar while screen control is not there says nothing.
    const reported = ipc.sent.length
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'hide' } })
    await new Promise(resolve => setImmediate(resolve))
    expect(ipc.sent).toHaveLength(reported)

    let active: { id: string; spec: { session: string }; state: { kind: string }; hidden: boolean } | undefined
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}),
      list: () => active === undefined ? [] : [active],
      resolveWithModelCheck: async (request: { session: string }) => request,
      open: async (spec: { session: string }) => {
        active = { id: 'screen-1', spec, state: { kind: 'ready' }, hidden: false }
        return { id: 'screen-1' }
      },
      startWorking: () => { if (active !== undefined) active = { ...active, state: { kind: 'working' } } },
      finish: () => { if (active !== undefined) active = { ...active, state: { kind: 'finished' } } },
      close: async () => { active = undefined },
    } as never)
    send('No controller')
    await vi.waitFor(() => { expect(ipc.sent).toContainEqual(failure('prompt-failed', 'No controller')) })

    let refuseCreate = true
    ctx.provide('sessionController' as never, {
      create: async () => {
        if (refuseCreate) throw new Error('refused')
        return { sessionId: 'sess-1' }
      },
      prompt: async () => { throw new Error('refused') },
      cancel: () => {},
    } as never)
    send('No session')
    await vi.waitFor(() => { expect(ipc.sent).toContainEqual(failure('prompt-failed', 'No session')) })

    refuseCreate = false
    send('  Prompt refused  ')
    await vi.waitFor(() => { expect(ipc.sent).toContainEqual(failure('prompt-failed', 'Prompt refused')) })

    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  it('opens screen session on toggle-bar, dispatches prompts, pins, stops, resolves approvals, and cleans up on dispose', async () => {
    const ctx = new Context()

    const prompts: Array<{ readonly parts: unknown; readonly mode: string | undefined }> = []
    const aborted = vi.fn()
    const decisions: Array<{ readonly id: string; readonly decision: string }> = []
    let activeSession: {
      id: string
      spec: { session: string }
      state: Record<string, unknown>
      hidden: boolean
    } | undefined
    const act = { app: { name: 'Calendar' }, action: 'click', targetLabel: 'Save', whatGoesOut: { summary: 'Save event' } }
    const create = vi.fn(async () => ({ sessionId: 'sess-1' }))
    ctx.provide('sessionController' as never, {
      create,
      prompt: async (request: { sessionId: string; content: unknown; mode: string }) => {
        expect(request.sessionId).toBe('sess-1')
        prompts.push({ parts: request.content, mode: request.mode })
        return { accepted: true }
      },
      cancel: aborted,
    } as never)
    const pending = [{ sessionId: 'sess-1', toolName: 'cua', requestId: 'appr-1', computerAct: act }]
    ctx.provide('approval' as never, {
      listPending: () => pending,
      resolvePending: (id: string, decision: string) => {
        decisions.push({ id, decision })
        return true
      },
    } as never)

    const resolveReview = vi.fn()
    const finish = vi.fn()
    const stop = vi.fn(async () => {
      if (activeSession !== undefined) {
        activeSession = { ...activeSession, state: { kind: 'finished', outcome: 'stopped' } }
      }
    })
    const close = vi.fn(async () => {
      activeSession = undefined
    })

    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}),
      resolveWithModelCheck: async (request: Record<string, unknown>) => ({ session: request.session ?? 'sess-1' }),
      open: async (spec: { readonly session: string }) => {
        activeSession = { id: 'screen-1', spec, state: { kind: 'ready' }, hidden: false }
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
      findBySession: (sessionId: string) => activeSession?.spec.session === sessionId ? activeSession : undefined,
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
      finish,
      resolveReview,
      stop,
      close,
    } as never)

    const ipc = createFakeChannel()
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, defaultAgentName: 'Orsus' })
    expect(bridge.connected).toBe(true)
    expect(ipc.listenerCount()).toBe(1)

    // The shortcut opens the screen against a controller-owned work Session.
    ipc.dispatchIncoming({ type: 'screen.shortcut', id: 'toggle-bar', accelerator: 'Control+Alt+Space', timestamp: 1 })
    await vi.waitFor(() => {
      expect(ipc.sent.some(m => (m as Record<string, unknown>).type === 'screen.state')).toBe(true)
    })
    expect(create).toHaveBeenCalledOnce()

    // 2. Sending prompt starts working and dispatches prompt to the bound work Session.
    ipc.dispatchIncoming({
      type: 'screen.command',
      command: { action: 'send', text: 'Export deck to PDF' },
      timestamp: 2,
    })
    await vi.waitFor(() => { expect(prompts).toHaveLength(1) })
    expect(prompts[0]).toEqual({ parts: [{ type: 'text', text: 'Export deck to PDF' }], mode: 'queue' })

    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'send', text: 'Only the first page' } })
    await vi.waitFor(() => { expect(prompts[1]?.mode).toBe('steer') })
    // A delivered instruction reports nothing back to the bar.
    expect(ipc.sent).not.toContainEqual(expect.objectContaining({ type: 'screen.voice' }))
    const bus: { emit(event: string, session: { id: string }, data: object): void } = ctx.root
    const ended = { type: 'turn/end', data: { reason: { kind: 'completed' } } }
    bus.emit('session/event', { id: 'another' }, ended)
    await Promise.resolve()
    expect(finish).not.toHaveBeenCalled()
    bus.emit('session/event', { id: 'sess-1' }, ended)
    expect(finish).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(finish).toHaveBeenCalledWith('screen-1', 'done')
    const working = activeSession
    if (!working) throw new Error('Missing active screen session')
    bus.emit('session/event', { id: 'sess-1' }, ended)
    activeSession = { ...working, id: 'screen-2' }
    await Promise.resolve()
    expect(finish).toHaveBeenCalledOnce()
    activeSession = working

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
        agentName: 'Atlas',
        agentColor: '#0ea5e9',
      },
    })

    // Setting a value types, a secondary action clicks, and the display's origin travels with the position.
    for (const [method, kind] of [['setValue', 'type'], ['performSecondaryAction', 'click']] as const) {
      emitRoot(ctx, 'cua/activity', { method, x: 1, y: 2, displayOrigin: { x: 1920, y: 0 } })
      expect(ipc.sent).toContainEqual({
        type: 'screen.overlay', activity: { kind, point: { x: 1, y: 2 }, displayOrigin: { x: 1920, y: 0 } },
      })
    }

    // Looking at the screen shows reading; a tool result does not emit a thinking overlay spinner.
    emitRoot(ctx, 'cua/activity', { method: 'getState' })
    expect(ipc.sent).toContainEqual({ type: 'screen.overlay', activity: { kind: 'read' } })
    bus.emit('session/event', { id: 'sess-1' }, { type: 'tool/result', data: { message: {} } })
    expect(ipc.sent).not.toContainEqual({ type: 'screen.overlay', activity: { kind: 'think' } })

    // The guard owns the state transition after the shared decision settles.
    activeSession = { id: 'screen-1', spec: { session: 'sess-1' }, state: { kind: 'review', approval: 'appr-1' }, hidden: false }
    const approve = (approvalId: string) => {
      ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'approve', approvalId } })
    }
    approve('appr-1')
    expect(decisions).toEqual([])
    const request = {
      agent: { id: 'sess-1' }, requestId: 'appr-1', toolName: 'cua', computerAct: act,
    }
    await ctx.waterfall('approval/request', request as never, async () => 'unavailable' as const)
    expect(ipc.sent.at(-1)).toMatchObject({
      state: {
        review: {
          id: 'appr-1',
          kind: 'approval',
          title: 'Click “Save” in Calendar',
          app: 'Calendar',
          object: 'Save',
          details: 'Save event',
          queue: { index: 1, total: 1 },
        },
      },
    })
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'show' } })
    await vi.waitFor(() => {
      expect(ipc.sent.at(-1)).toMatchObject({
        state: { review: { id: 'appr-1', kind: 'approval', title: 'Click “Save” in Calendar' } },
      })
    })
    approve('expired')
    expect(decisions).toEqual([])
    ipc.dispatchIncoming({
      type: 'screen.command',
      command: { action: 'approve', approvalId: 'appr-1' },
      timestamp: 3,
    })
    await vi.waitFor(() => { expect(decisions).toHaveLength(1) })
    approve('appr-1')
    expect(decisions).toEqual([{ id: 'appr-1', decision: 'allowed-once' }])
    const replay = () => ctx.waterfall('approval/request', request as never, async () => 'unavailable' as const)
    await replay()
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'deny', approvalId: 'appr-1' } })
    expect(decisions.at(-1)?.decision).toBe('rejected')
    await replay()
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'pin', pinned: true } })
    expect(decisions.at(-1)?.decision).toBe('cancelled')
    await replay()
    pending.length = 0
    approve('appr-1')
    expect(decisions).toHaveLength(3)
    // DesktopScreenHostBridge is sole owner of review state transitions so a session never stays in review without an open item.
    expect(resolveReview).toHaveBeenCalled()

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
    emitRoot(ctx, 'screen/shortcut-configure', { accelerator: 'Control+Alt+K', enabled: false })
    expect(ipc.sent.at(-1)).toEqual({ type: 'screen.shortcut.configure', accelerator: 'Control+Alt+K', enabled: false })

    // Dispose releases the IPC listener.
    await bridge.dispose()
    expect(ipc.listenerCount()).toBe(0)
    expect(aborted).toHaveBeenCalledWith({ sessionId: 'sess-1' })
  })

  it('intercepts non-CUA and resident approvals on sidebar-opened sessions, enters/resolves review, and permits deciding', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    let activeSession: {
      id: string
      spec: { session: string }
      state: { readonly kind: string; readonly [key: string]: unknown }
      hidden: boolean
    } = {
      id: 'screen-resident',
      spec: { session: 'resident-sess-1' },
      state: { kind: 'working' },
      hidden: true,
    }
    const enterReview = vi.fn((id: string, approval: string) => {
      if (activeSession.id === id) activeSession = { ...activeSession, state: { kind: 'review', approval } }
    })
    const resolveReview = vi.fn((id: string) => {
      if (activeSession.id === id) activeSession = { ...activeSession, state: { kind: 'working' } }
    })
    const setHidden = vi.fn((id: string, hidden: boolean) => {
      if (activeSession.id === id) activeSession = { ...activeSession, hidden }
    })
    const decisions: Array<{ readonly id: string; readonly outcome: string }> = []
    const pending = [{ sessionId: 'resident-sess-1', toolName: 'shell', requestId: 'appr-shell-1', agentId: 'boqi' }]
    ctx.provide('approval' as never, {
      listPending: () => pending,
      resolvePending: (id: string, outcome: string) => {
        decisions.push({ id, outcome })
        return true
      },
    } as never)
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}),
      resolveWithModelCheck: async (req: Record<string, unknown>) => req,
      open: async () => ({ id: activeSession.id, session: activeSession.spec.session }),
      list: () => [activeSession],
      findBySession: (sessionId: string) => activeSession.spec.session === sessionId ? activeSession : undefined,
      startWorking: vi.fn(),
      pin: vi.fn(),
      setHidden,
      enterReview,
      resolveReview,
      escPress: async () => 'none',
      finish: vi.fn(),
      stop: vi.fn(),
      close: vi.fn(),
    } as never)

    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, defaultAgentName: 'Orsus' })
    const settle = Promise.withResolvers<'allowed-once'>()
    const approvalPromise = ctx.waterfall('approval/request', {
      agent: { id: 'resident-sess-1' },
      requestId: 'appr-shell-1',
      toolName: 'shell',
      agentId: 'boqi',
      actorName: '波奇酱',
      reason: 'Run git status',
      capability: 'shell.exec',
    } as never, async () => settle.promise)

    expect(enterReview).toHaveBeenCalledWith('screen-resident', 'appr-shell-1')
    expect(setHidden).toHaveBeenCalledWith('screen-resident', false)
    expect(ipc.sent.at(-1)).toMatchObject({
      type: 'screen.state',
      sessionId: 'resident-sess-1',
      barVisible: true,
      orbMode: false,
      agentName: '波奇酱',
      state: {
        kind: 'review',
        approval: 'appr-shell-1',
        review: {
          id: 'appr-shell-1',
          kind: 'approval',
          title: 'Run a command',
          details: 'Run git status',
          queue: { index: 1, total: 1 },
        },
      },
    })

    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'approve', approvalId: 'appr-shell-1' } })
    await vi.waitFor(() => { expect(decisions).toEqual([{ id: 'appr-shell-1', outcome: 'allowed-once' }]) })

    settle.resolve('allowed-once')
    expect(await approvalPromise).toBe('allowed-once')
    expect(resolveReview).toHaveBeenCalledWith('screen-resident', 'appr-shell-1', 'allowed-once', undefined)

    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  it('adds the stored picture of the target to the approval card', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    let active = { id: 'screen-1', spec: { session: 's1' }, state: { kind: 'working' }, hidden: false }
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}), resolveWithModelCheck: async () => ({}), open: async () => ({ id: 'screen-1' }),
      list: () => [active], findBySession: () => active, setHidden: vi.fn(),
      enterReview: (_id: string, approval: string) => { active = { ...active, state: { kind: 'review', approval } as never } },
      resolveReview: () => { active = { ...active, state: { kind: 'working' } } },
    } as never)
    ctx.provide('approval' as never, { listPending: () => [{ sessionId: 's1', toolName: 'computer-use-host-screen', requestId: 'approval-1' }], resolvePending: () => true } as never)
    const readImageRequest = vi.fn(async () => ({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' }))
    ctx.provide('attachments' as never, {
      findImage: async (attachmentId: string) => ({ ref: { attachmentId, width: 720 } }),
      readImageRequest,
    } as never)
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel })
    const settle = Promise.withResolvers<'allowed-once'>()
    const answer = ctx.waterfall('approval/request', {
      agent: { id: 's1' },
      requestId: 'approval-1',
      toolName: 'computer-use-host-screen',
      computerAct: {
        app: { name: 'Mail' }, targetLabel: 'Send', action: 'click', cropAttachmentId: 'picture-1', whatGoesOut: { summary: 'Weekly report' },
      },
    } as never, async () => settle.promise)
    await vi.waitFor(() => {
      expect(ipc.sent.at(-1)).toMatchObject({ state: { review: { cropImageUrl: 'data:image/jpeg;base64,AQID' } } })
    })
    expect(readImageRequest).toHaveBeenCalledWith({ attachmentId: 'picture-1', width: 720 }, expect.objectContaining({ width: 640 }))
    settle.resolve('allowed-once')
    await answer
    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  it('streams OAF1 screen.audio packets into ctx.speechToText.openStream and returns screen.voice events', async () => {
    const ctx = new Context()
    const resolvedRequests: Array<{ readonly providerId?: string }> = []

    const fakeSpeech: ScreenBarSpeechServiceFacade = {
      resolveStream: (request) => {
        resolvedRequests.push(request)
        if (request.providerId !== 'sherpa-streaming-local') {
          throw new Error(`Speech provider ${request.providerId ?? 'sensevoice-local'} does not support streaming`)
        }
        return {
          provider: {
            info: { id: 'sherpa-streaming-local' as never, name: 'Sherpa Streaming', location: 'host-local', streaming: true },
          } as never,
          sampleRate: 16000,
          language: 'en',
          endpointingMs: 400,
        } as never
      },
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
        }
      },
    }
    ctx.provide('speechToText' as never, fakeSpeech as never)

    const ipc = createFakeChannel()
    const bridge = new DesktopScreenHostBridge(ctx, {
      channel: ipc.channel,
      speechProviderId: 'sherpa-streaming-local',
    })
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
    expect(resolvedRequests).toEqual([expect.objectContaining({ providerId: 'sherpa-streaming-local' })])
    expect(ipc.sent).toContainEqual({
      type: 'screen.voice',
      event: { kind: 'partial', text: 'export deck' },
    })

    await bridge.dispose()
  })

  it('requires a real display provider, handles object escPress hints, suppresses close-induced finished flashes, and recovers after stop', async () => {
    const ctx = new Context()

    const prompts: string[] = []
    let nextId = 1
    let activeSession: {
      id: string
      spec: { session: string }
      state: { readonly kind: string; readonly [key: string]: unknown }
      hidden: boolean
    } | undefined
    const provider: { current?: { displayUnderPointer(): unknown } } = {}

    const work = {}
    ctx.provide('sessions' as never, { get: () => work } as never)
    const create = vi.fn(async () => ({ sessionId: 'sess-1' }))
    ctx.provide('sessionController' as never, {
      create,
      prompt: async (request: { content: readonly { text: string }[] }) => {
        prompts.push(request.content[0]?.text ?? '')
        return { accepted: true }
      },
      cancel: vi.fn(),
    } as never)

    ctx.provide('screenSession' as never, {
      displayProvider: () => provider.current,
      resolveWithModelCheck: async (request: Record<string, unknown>) => {
        if (typeof provider.current?.displayUnderPointer !== 'function') {
          throw new TypeError('provider.displayUnderPointer is not a function')
        }
        return { session: request.session ?? 'sess-1', display: provider.current.displayUnderPointer() }
      },
      open: async (spec: { readonly session: string }) => {
        const id = `screen-${nextId++}`
        activeSession = { id, spec, state: { kind: 'ready' }, hidden: false }
        emitRoot(ctx, 'screen/state', { id, session: spec.session, state: { kind: 'ready' }, hidden: false })
        return { id, session: spec.session }
      },
      list: () => activeSession === undefined ? [] : [activeSession],
      findBySession: (sessionId: string) => activeSession?.spec.session === sessionId ? activeSession : undefined,
      startWorking: (id: string, step?: { readonly label: string }) => {
        if (activeSession === undefined || activeSession.id !== id) throw new Error('missing session')
        if (activeSession.state.kind === 'finished') throw new Error('Cannot enter "working" from state "finished"')
        activeSession = { ...activeSession, state: { kind: 'working', step } }
        emitRoot(ctx, 'screen/state', { id, session: activeSession.spec.session, state: activeSession.state, hidden: activeSession.hidden })
      },
      pin: vi.fn(),
      setHidden: (_id: string, hidden: boolean) => {
        if (activeSession !== undefined) activeSession = { ...activeSession, hidden }
      },
      escPress: async () => ({ kind: 'hint' }),
      stop: async (id: string) => {
        if (activeSession !== undefined && activeSession.id === id) {
          activeSession = { ...activeSession, state: { kind: 'finished', outcome: 'stopped' } }
          emitRoot(ctx, 'screen/state', { id, session: activeSession.spec.session, state: activeSession.state, hidden: false })
        }
      },
      close: async (id: string) => {
        if (activeSession !== undefined && activeSession.id === id) {
          // Real ScreenSessionService emits a transient finished state before removing the entry.
          emitRoot(ctx, 'screen/state', {
            id,
            session: activeSession.spec.session,
            state: { kind: 'finished', outcome: 'stopped' },
            hidden: false,
          })
          activeSession = undefined
        }
      },
    } as never)

    const ipc = createFakeChannel()
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, defaultAgentName: 'Orsus' })

    // The provider mounts late: the bar says it is getting ready and then opens by itself.
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'open' } })
    await vi.waitFor(() => { expect(ipc.sent).toContainEqual({
      type: 'screen.voice', event: { kind: 'error', code: 'preparing', message: 'preparing' },
    }) })
    expect(activeSession).toBeUndefined()
    provider.current = { displayUnderPointer: () => ({ id: 'display-primary' }) }
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('ready') })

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
    expect(create).toHaveBeenCalledOnce()
    expect(activeSession?.spec.session).toBe('sess-1')
    expect(activeSession?.id).toBe('screen-2')
    expect(activeSession?.state.kind).toBe('working')

    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'hide' }, timestamp: 5 })
    await vi.waitFor(() => {
      expect(ipc.sent.at(-1)).toMatchObject({ type: 'screen.state', barVisible: true, orbMode: true })
    })
    emitRoot(ctx, 'screen/state', { id: 'screen-2', session: 'sess-1', state: activeSession?.state, hidden: true })
    expect(ipc.sent.at(-1)).toMatchObject({ type: 'screen.state', barVisible: true, orbMode: true })
    ipc.dispatchIncoming({ type: 'screen.shortcut', id: 'toggle-bar', accelerator: 'Control+Alt+Space', timestamp: 5 })
    await vi.waitFor(() => {
      expect(ipc.sent.at(-1)).toMatchObject({ type: 'screen.state', barVisible: true, orbMode: false })
    })
    expect(activeSession?.id).toBe('screen-2')

    // 4. openConversation while working keeps the bar on screen and only asks for the conversation.
    const beforeOpenConv = ipc.sent.length
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'openConversation' }, timestamp: 6 })
    await vi.waitFor(() => {
      expect(ipc.sent.slice(beforeOpenConv)).toContainEqual({ type: 'screen.open-conversation', sessionId: 'sess-1' })
    })
    expect(ipc.sent.slice(beforeOpenConv)).not.toContainEqual(expect.objectContaining({
      type: 'screen.state',
      barVisible: false,
    }))
    expect(activeSession?.hidden).toBe(false)

    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'stop' }, timestamp: 7 })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('finished') })
    // 5. openConversation keeps the bar open; explicit hide closes quietly WITHOUT flashing barVisible: true finished.
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'newTask' }, timestamp: 7 })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('ready') })
    expect(create).toHaveBeenCalledOnce()
    const beforeReadyOpenConv = ipc.sent.length
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'openConversation' }, timestamp: 8 })
    await vi.waitFor(() => {
      expect(ipc.sent.slice(beforeReadyOpenConv)).toContainEqual({ type: 'screen.open-conversation', sessionId: 'sess-1' })
    })
    const beforeClose = ipc.sent.length
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'hide' }, timestamp: 8 })
    await vi.waitFor(() => {
      expect(ipc.sent.slice(beforeClose)).toContainEqual(expect.objectContaining({
        type: 'screen.state',
        state: { kind: 'idle' },
        barVisible: false,
      }))
    })
    const emittedAfterClose = ipc.sent.slice(beforeClose) as Array<{
      readonly type?: string
      readonly state?: { readonly kind?: string }
      readonly barVisible?: boolean
    }>
    expect(emittedAfterClose.some(m => m.type === 'screen.state' && m.state?.kind === 'finished' && m.barVisible === true)).toBe(false)

    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'open' }, timestamp: 9 })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('ready') })
    expect(create).toHaveBeenCalledOnce()
    await bridge.dispose()
  })

  it('publishes the task, latest thought, and latest operation of a running screen session with its state', async () => {
    const ctx = new Context()
    let activeSession: {
      id: string
      spec: { session: string }
      state: { readonly kind: string; readonly [key: string]: unknown }
      hidden: boolean
    } | undefined
    const emitScreen = (): void => {
      if (activeSession === undefined) return
      emitRoot(ctx, 'screen/state', {
        id: activeSession.id, session: activeSession.spec.session, state: activeSession.state, hidden: activeSession.hidden,
      })
    }
    const emitSessionEvent = (type: string, data: unknown): void => {
      const bus: { emit(eventName: string, session: unknown, event: unknown): void } = ctx.root
      bus.emit('session/event', { id: 'sess-1' }, { type, data })
    }
    ctx.provide('sessionController' as never, {
      create: async () => ({ sessionId: 'sess-1' }),
      prompt: async () => ({ accepted: true }),
      cancel: vi.fn(),
    } as never)
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({ displayUnderPointer: () => ({ id: 'display-primary' }) }),
      resolveWithModelCheck: async () => ({ session: 'sess-1', display: { id: 'display-primary' } }),
      open: async (spec: { readonly session: string }) => {
        activeSession = { id: 'screen-1', spec, state: { kind: 'ready' }, hidden: false }
        emitScreen()
        return { id: 'screen-1', session: spec.session }
      },
      list: () => activeSession === undefined ? [] : [activeSession],
      findBySession: (sessionId: string) => activeSession?.spec.session === sessionId ? activeSession : undefined,
      startWorking: (_id: string, step?: { readonly label: string }) => {
        if (activeSession === undefined) return
        activeSession = { ...activeSession, state: { kind: 'working', step } }
        emitScreen()
      },
      updateStep: (_id: string, step: { readonly label: string }) => {
        if (activeSession === undefined) return
        activeSession = { ...activeSession, state: { kind: 'working', step } }
        emitScreen()
      },
      pin: vi.fn(),
      setHidden: (_id: string, hidden: boolean) => {
        if (activeSession !== undefined) activeSession = { ...activeSession, hidden }
      },
      escPress: async () => ({ kind: 'none' }),
      stop: async () => {},
      finish: (_id: string, outcome: string) => {
        if (activeSession === undefined) return
        activeSession = { ...activeSession, state: { kind: 'finished', outcome } }
        emitScreen()
      },
      close: async () => { activeSession = undefined },
    } as never)

    const ipc = createFakeChannel()
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, defaultAgentName: 'Orsus', liveTextMaxChars: 40 })
    const lastState = () => ipc.sent.filter(m => (m as { readonly type?: string }).type === 'screen.state').at(-1)

    // Activity and Session events before a screen session exists change nothing.
    emitRoot(ctx, 'cua/activity', { sessionId: 'sess-1', method: 'click', targetLabel: 'Send' })
    emitSessionEvent('turn/start', {})
    emitSessionEvent('assistant/message', { message: { role: 'assistant', content: 'Early.' } })
    expect(ipc.sent.filter(m => (m as { readonly type?: string }).type === 'screen.state')).toEqual([])

    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'open' } })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('ready') })
    expect(lastState()).not.toHaveProperty('live')

    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'send', text: '  Email   Yuki the deck  ' }, timestamp: 2 })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('working') })
    expect(lastState()).toMatchObject({ sessionId: 'sess-1', live: { task: 'Email Yuki the deck' } })

    // Only visible text appears in the floating panel.
    emitSessionEvent('assistant/message', {
      message: { role: 'assistant', content: [
        { type: 'reasoning', text: 'I opened Mail first. The Send button sits at the top right of the draft window.' },
        { type: 'text', text: 'Sending now.' },
      ] },
    })
    expect(lastState()).toMatchObject({
      live: { task: 'Email Yuki the deck', thought: 'Sending now.' },
    })
    emitSessionEvent('assistant/message', { message: { role: 'assistant', content: 'Checking the recipients.' } })
    expect(lastState()).toMatchObject({ live: { thought: 'Checking the recipients.' } })
    // Messages without readable text keep the previous thought.
    const beforeUnreadable = ipc.sent.length
    emitSessionEvent('assistant/message', { message: { content: [{ type: 'reasoning', text: 'Internal' }] } })
    emitSessionEvent('assistant/message', { message: 'not a message' })
    emitSessionEvent('assistant/message', { message: { role: 'assistant', content: 7 } })
    emitSessionEvent('assistant/message', 'not data')
    expect(ipc.sent).toHaveLength(beforeUnreadable)

    // An operation updates the step and publishes once with it; annotations are not operations.
    const before = ipc.sent.length
    emitRoot(ctx, 'cua/activity', { sessionId: 'sess-1', method: 'click', targetLabel: ' Send ', x: 4, y: 5, agentName: 'Orsus' })
    const states = ipc.sent.slice(before).filter(m => (m as { readonly type?: string }).type === 'screen.state')
    expect(states).toHaveLength(1)
    expect(states[0]).toMatchObject({
      state: { kind: 'working', step: { label: 'Send' } },
      live: { task: 'Email Yuki the deck', thought: 'Checking the recipients.', operation: { kind: 'click', target: 'Send' } },
    })
    emitRoot(ctx, 'cua/activity', { sessionId: 'sess-1', method: 'annotate', targetLabel: 'Note' })
    expect(lastState()).toMatchObject({ live: { operation: { kind: 'click', target: 'Send' } } })
    const beforeForeign = ipc.sent.length
    emitRoot(ctx, 'cua/activity', { sessionId: 'other', method: 'screenshot' })
    expect(ipc.sent).toHaveLength(beforeForeign)
    emitRoot(ctx, 'cua/activity', { sessionId: 'sess-1', method: 'screenshot' })
    expect(lastState()).toMatchObject({ live: { operation: { kind: 'capture' } } })
    expect((lastState() as { readonly live: { readonly operation: object } }).live.operation).not.toHaveProperty('target')

    // A new turn keeps the task and drops the previous thought and operation.
    emitSessionEvent('turn/start', {})
    expect((lastState() as { readonly live: object }).live).toEqual({ task: 'Email Yuki the deck' })
    emitSessionEvent('assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } })
    expect(lastState()).toMatchObject({ live: { task: 'Email Yuki the deck', thought: 'Done.' } })
    expect((lastState() as { readonly live: object }).live).not.toHaveProperty('operation')

    // Hidden running sessions collapse to the orb instead of leaving the screen.
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'hide' }, timestamp: 3 })
    await vi.waitFor(() => { expect(lastState()).toMatchObject({ barVisible: true, orbMode: true }) })

    // A paused session publishes an operation directly, without a step update.
    activeSession = { ...activeSession!, state: { kind: 'paused', by: 'mouse', pinned: true, since: 1 } }
    emitScreen()
    emitRoot(ctx, 'cua/activity', { sessionId: 'sess-1', method: 'typeText', targetLabel: 'To' })
    expect(lastState()).toMatchObject({
      state: { kind: 'paused' }, barVisible: true, orbMode: true, live: { operation: { kind: 'type', target: 'To' } },
    })
    activeSession = { ...activeSession, state: { kind: 'working' } }
    emitScreen()

    // Finishing drops the live progress; the answer travels on screen.reply so markdown streams and persists without bloating screen.state.
    emitSessionEvent('turn/end', { reason: { kind: 'completed' } })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('finished') })
    expect(lastState()).toMatchObject({ state: { kind: 'finished', outcome: 'done' }, barVisible: true })
    expect(lastState()).not.toHaveProperty('state.summary')
    expect(lastState()).not.toHaveProperty('live')
    const sess1Replies = ipc.sent.filter(
      m => (m as { readonly type?: string; readonly sessionId?: string }).type === 'screen.reply'
        && (m as { readonly sessionId?: string }).sessionId === 'sess-1',
    )
    expect(sess1Replies.at(-1)).toEqual({
      type: 'screen.reply',
      sessionId: 'sess-1',
      reply: { text: 'Done.', streaming: false },
    })
    emitSessionEvent('assistant/message', { message: { role: 'assistant', content: 'Late text.' } })
    expect(lastState()).not.toHaveProperty('live')

    // A session that becomes running again starts with empty progress.
    activeSession = { ...activeSession, state: { kind: 'teaching', marks: [] } }
    emitScreen()
    emitSessionEvent('assistant/message', { message: { role: 'assistant', content: 'Here is the menu.' } })
    expect(lastState()).toMatchObject({ state: { kind: 'teaching' }, live: { thought: 'Here is the menu.' } })
    expect((lastState() as { readonly live: object }).live).toEqual({ thought: 'Here is the menu.' })
    emitSessionEvent('turn/start', {})
    emitRoot(ctx, 'cua/activity', { sessionId: 'sess-1', method: 'getState' })
    expect((lastState() as { readonly live: object }).live).toEqual({ operation: { kind: 'look' } })

    await bridge.dispose()
    const afterDispose = ipc.sent.length
    emitSessionEvent('assistant/message', { message: { role: 'assistant', content: 'After dispose.' } })
    expect(ipc.sent).toHaveLength(afterDispose)
  })

  it('streams assistant frames to the bound bar with streaming: true, settles them, and ignores Sessions without a bar', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    let activeSession: {
      id: string
      spec: { session: string }
      state: { readonly kind: string }
      hidden: boolean
    } = {
      id: 'screen-1',
      spec: { session: 'sess-1' },
      state: { kind: 'working' },
      hidden: false,
    }
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}),
      resolveWithModelCheck: async () => ({ session: 'sess-1' }),
      open: async () => ({ id: 'screen-1', session: 'sess-1' }),
      list: () => [activeSession],
      findBySession: (sessionId: string) => activeSession.spec.session === sessionId ? activeSession : undefined,
      finish: vi.fn(),
    } as never)

    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, replyIntervalMs: 15 })
    const bus: { emit(eventName: string, session: { id: string }, event: unknown): void } = ctx.root
    const replies = () => ipc.sent.filter(m => (m as { readonly type?: string }).type === 'screen.reply')

    // Sessions without an open bar emit no screen.reply traffic.
    emitRoot(ctx, 'agent/assistant-stream', {
      agent: { session: { id: 'no-bar-sess' } },
      frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'Hidden stream' } },
    })
    bus.emit('session/event', { id: 'no-bar-sess' }, {
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: 'Hidden message' } },
    })
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(replies()).toEqual([])

    // Streamed frames for the bound work Session reach the bar with streaming: true and settle on end.
    emitRoot(ctx, 'agent/assistant-stream', { agent: { session: { id: 'sess-1' } }, frame: { type: 'start' } })
    emitRoot(ctx, 'agent/assistant-stream', {
      agent: { session: { id: 'sess-1' } },
      frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'Exporting ' } },
    })
    emitRoot(ctx, 'agent/assistant-stream', {
      agent: { session: { id: 'sess-1' } },
      frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'slides…' } },
    })
    await vi.waitFor(() => {
      expect(replies()).toContainEqual({
        type: 'screen.reply',
        sessionId: 'sess-1',
        reply: { text: 'Exporting slides…', streaming: true },
      })
    })

    emitRoot(ctx, 'agent/assistant-stream', { agent: { session: { id: 'sess-1' } }, frame: { type: 'end' } })
    expect(replies().at(-1)).toEqual({
      type: 'screen.reply',
      sessionId: 'sess-1',
      reply: { text: 'Exporting slides…', streaming: false },
    })

    // A second message streams and then settles authoritatively on assistant/message.
    emitRoot(ctx, 'agent/assistant-stream', { agent: { session: { id: 'sess-1' } }, frame: { type: 'start' } })
    emitRoot(ctx, 'agent/assistant-stream', {
      agent: { session: { id: 'sess-1' } },
      frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'All slides ' } },
    })
    await vi.waitFor(() => {
      expect(replies().at(-1)).toEqual({
        type: 'screen.reply',
        sessionId: 'sess-1',
        reply: { text: 'All slides', streaming: true },
      })
    })
    bus.emit('session/event', { id: 'sess-1' }, {
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: 'All slides exported.' } },
    })
    expect(replies().at(-1)).toEqual({
      type: 'screen.reply',
      sessionId: 'sess-1',
      reply: { text: 'All slides exported.', streaming: false },
    })

    // Idle bars do not forward replies.
    activeSession = { ...activeSession, state: { kind: 'idle' } }
    emitRoot(ctx, 'screen/state', { id: 'screen-1', session: 'sess-1', state: { kind: 'idle' }, hidden: true })
    const beforeIdleMsg = replies().length
    bus.emit('session/event', { id: 'sess-1' }, {
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: 'After idle' } },
    })
    expect(replies()).toHaveLength(beforeIdleMsg)

    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  it('maps error, max-tokens, step-cap, and aborted turn/end reasons to finished failure or stopped outcome', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    let activeSession = {
      id: 'screen-1',
      spec: { session: 'sess-1' },
      state: { kind: 'working' } as { readonly kind: string; readonly [key: string]: unknown },
      hidden: false,
    }
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}),
      resolveWithModelCheck: async () => ({ session: 'sess-1' }),
      open: async () => ({ id: 'screen-1', session: 'sess-1' }),
      list: () => [activeSession],
      findBySession: (sessionId: string) => activeSession.spec.session === sessionId ? activeSession : undefined,
      finish: (_id: string, outcome: 'done' | 'failed') => {
        activeSession = { ...activeSession, state: { kind: 'finished', outcome } }
        emitRoot(ctx, 'screen/state', {
          id: activeSession.id,
          session: activeSession.spec.session,
          state: activeSession.state,
          hidden: false,
        })
      },
    } as never)

    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, liveTextMaxChars: 80 })
    const bus: { emit(eventName: string, session: { id: string }, event: unknown): void } = ctx.root
    const lastState = () => ipc.sent.filter(m => (m as { readonly type?: string }).type === 'screen.state').at(-1)

    const finishWithReason = async (reason: Record<string, unknown>) => {
      activeSession = { ...activeSession, state: { kind: 'working' } }
      bus.emit('session/event', { id: 'sess-1' }, { type: 'turn/end', data: { reason } })
      await vi.waitFor(() => { expect(activeSession.state.kind).toBe('finished') })
      return lastState()
    }

    expect(await finishWithReason({
      kind: 'error',
      error: { message: 'Upstream gateway timeout', code: 'ETIMEDOUT' },
    })).toMatchObject({
      state: {
        kind: 'finished',
        outcome: 'failed',
        failure: { kind: 'error', detail: 'Upstream gateway timeout' },
      },
    })

    expect(await finishWithReason({ kind: 'max-tokens' })).toMatchObject({
      state: {
        kind: 'finished',
        outcome: 'failed',
        failure: { kind: 'max-tokens' },
      },
    })
    expect(lastState()).not.toHaveProperty('state.failure.detail')

    expect(await finishWithReason({ kind: 'step-cap' })).toMatchObject({
      state: {
        kind: 'finished',
        outcome: 'failed',
        failure: { kind: 'step-cap' },
      },
    })

    const stopped = await finishWithReason({ kind: 'aborted' })
    expect(stopped).toMatchObject({
      state: {
        kind: 'finished',
        outcome: 'stopped',
      },
    })
    expect(stopped).not.toHaveProperty('state.failure')

    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  it('forwards the asking Session answer to the helper Session bar after the helper finished', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    let activeSession = {
      id: 'screen-helper',
      spec: { session: 'helper-sess' },
      state: { kind: 'working' } as { readonly kind: string; readonly [key: string]: unknown },
      hidden: false,
    }
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}),
      resolveWithModelCheck: async () => ({ session: 'helper-sess' }),
      open: async () => ({ id: 'screen-helper', session: 'helper-sess' }),
      list: () => [activeSession],
      findBySession: (sessionId: string) => activeSession.spec.session === sessionId ? activeSession : undefined,
      finish: (_id: string, outcome: 'done' | 'failed') => {
        activeSession = { ...activeSession, state: { kind: 'finished', outcome } }
        emitRoot(ctx, 'screen/state', {
          id: activeSession.id,
          session: activeSession.spec.session,
          state: activeSession.state,
          hidden: false,
        })
      },
    } as never)

    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, replyIntervalMs: 15 })
    const bus: {
      emit(eventName: string, session: { id: string; header?: { parentSession?: string } }, event: unknown): void
    } = ctx.root
    const replies = () => ipc.sent.filter(m => (m as { readonly type?: string }).type === 'screen.reply')

    // Helper finishes its screen turn and records parentSession -> helper-sess.
    bus.emit(
      'session/event',
      { id: 'helper-sess', header: { parentSession: 'asking-sess' } },
      { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    )
    await vi.waitFor(() => { expect(activeSession.state.kind).toBe('finished') })

    // The asking Session now writes the final answer; its stream and final message go to helper-sess's bar.
    emitRoot(ctx, 'agent/assistant-stream', { agent: { session: { id: 'asking-sess' } }, frame: { type: 'start' } })
    emitRoot(ctx, 'agent/assistant-stream', {
      agent: { session: { id: 'asking-sess' } },
      frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: 'Sent the report ' } },
    })
    await vi.waitFor(() => {
      expect(replies()).toContainEqual({
        type: 'screen.reply',
        sessionId: 'helper-sess',
        reply: { text: 'Sent the report', streaming: true },
      })
    })

    bus.emit('session/event', { id: 'asking-sess' }, {
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: 'Sent the report to Yuki.' } },
    })
    expect(replies().at(-1)).toEqual({
      type: 'screen.reply',
      sessionId: 'helper-sess',
      reply: { text: 'Sent the report to Yuki.', streaming: false },
    })

    // Closing the helper bar back to idle clears the parent -> helper routing.
    activeSession = { ...activeSession, state: { kind: 'idle' } }
    emitRoot(ctx, 'screen/state', { id: 'screen-helper', session: 'helper-sess', state: { kind: 'idle' }, hidden: true })
    const afterCloseCount = replies().length
    bus.emit('session/event', { id: 'asking-sess' }, {
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: 'Later unrelated turn.' } },
    })
    expect(replies()).toHaveLength(afterCloseCount)

    await bridge.dispose()
    await ctx.fiber.dispose()
  })
})

describe('DesktopScreenHostBridge without an injected channel', () => {
  it('talks to the process that started the Host', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'send')
    const send = vi.fn(() => true)
    Object.defineProperty(process, 'send', { value: send, configurable: true, writable: true })
    const before = process.listenerCount('message')
    const ctx = new Context()
    const bridge = new DesktopScreenHostBridge(ctx)
    try {
      expect(process.listenerCount('message')).toBe(before + 1)
    } finally {
      await bridge.dispose()
      await ctx.fiber.dispose()
      if (original === undefined) Reflect.deleteProperty(process, 'send')
      else Object.defineProperty(process, 'send', original)
    }
    expect(process.listenerCount('message')).toBe(before)
  })

  it('publishes commands, questions and screenshot steps, and keeps a stopped hidden task on screen', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    let active = { id: 'screen-1', spec: { session: 's1' }, state: { kind: 'working' }, hidden: true }
    const close = vi.fn(async () => {})
    const stop = vi.fn(async () => { active = { ...active, state: { kind: 'finished' } } })
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}), resolveWithModelCheck: async () => ({}), open: async () => ({ id: 'screen-1' }),
      list: () => [active], findBySession: () => active, close, stop,
    } as never)
    ctx.provide('attachments' as never, {
      readImageRequest: async () => ({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/png' }),
    } as never)
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel })
    const event = (type: string, data: unknown) => {
      const bus: { emit(name: string, session: unknown, value: unknown): void } = ctx.root
      bus.emit('session/event', { id: 's1' }, { type, data })
    }
    const live = () => (ipc.sent.at(-1) as { live?: { operation?: unknown; picture?: { url: string } } }).live

    event('tool/call', { name: 'bash', callId: 'c1', arguments: '{}' })
    expect(live()?.operation).toEqual({ kind: 'command' })
    event('tool/call', { name: 'ask_user_question', callId: 'c2', arguments: '{"questions":[{"question":"Which folder?"}]}' })
    expect(live()?.operation).toEqual({ kind: 'ask', target: 'Which folder?' })
    event('tool/result', { message: { toolCallId: 'c2', content: [] } })
    expect(live()?.operation).toBeUndefined()
    event('tool/result', { message: { toolCallId: 'c3', content: [{ type: 'image', attachment: { attachmentId: 'a1' } }] } })
    await vi.waitFor(() => { expect(live()?.picture?.url).toBe('data:image/png;base64,AQID') })

    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'stop' } })
    await vi.waitFor(() => { expect(stop).toHaveBeenCalledOnce() })
    expect(close).not.toHaveBeenCalled()
    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  async function reasonFor(provide: (ctx: Context) => void, command: Record<string, unknown> = { action: 'open' }) {
    const ctx = new Context()
    const ipc = createFakeChannel()
    provide(ctx)
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, screenReadyWaitMs: 0 })
    ipc.dispatchIncoming({ type: 'screen.command', command })
    await vi.waitFor(() => { expect(ipc.sent).not.toHaveLength(0) })
    await bridge.dispose()
    await ctx.fiber.dispose()
    return ipc.sent.at(-1)
  }

  it.each([
    ['SCREEN_SESSION_DISABLED', 'switched-off'],
    ['HELPER_UNAVAILABLE', 'component-blocked'],
    ['DISPLAY_UNAVAILABLE', 'no-display'],
    ['PERMISSION_DENIED', 'permission'],
    ['SOMETHING_ELSE', 'open-failed'],
  ])('names the reason when opening fails with %s', async (code, reason) => {
    const sent = await reasonFor((ctx) => {
      ctx.provide('sessionController' as never, { create: async () => ({ sessionId: 'work' }) } as never)
      ctx.provide('screenSession' as never, {
        displayProvider: () => ({}), list: () => [], open: async () => ({ id: 'screen-1' }),
        resolveWithModelCheck: async () => { throw Object.assign(new Error('the technical text'), { code }) },
      } as never)
    })
    expect(sent).toEqual({ type: 'screen.voice', event: { kind: 'error', code: reason, message: reason, detail: 'the technical text' } })
  })

  it('gives the reason of the screen driver at once when there is no screen to work on', async () => {
    const sent = await reasonFor((ctx) => {
      ctx.provide('hostScreen' as never, {
        checkPermissions: async () => ({ problem: { code: 'CAPTURE_UNSUPPORTED', message: 'old build', stopsCapture: true } }),
      } as never)
    }, { action: 'send', text: 'Do it' })
    expect(sent).toEqual({
      type: 'screen.voice', event: { kind: 'error', code: 'system-too-old', message: 'system-too-old', text: 'Do it', detail: 'old build' },
    })
  })

  it('says which work holds the screen when another job is on it', async () => {
    const sent = await reasonFor((ctx) => {
      ctx.provide('screenSession' as never, {
        displayProvider: () => ({}), resolveWithModelCheck: async () => ({}), open: async () => ({ id: 'screen-1' }),
        list: () => [{ id: 'screen-9', spec: { session: 'other-work' }, state: { kind: 'working' }, hidden: false }],
      } as never)
    }, { action: 'open', sessionId: 'mine' })
    expect(sent).toEqual({ type: 'screen.voice', event: { kind: 'error', code: 'busy', message: 'busy', sessionId: 'other-work' } })
  })

  it('asks the desktop to protect its windows when the screen driver says a picture would contain one', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel })
    emitRoot(ctx, 'screen/protect-windows', { stepAside: 'all' })
    expect(ipc.sent).toEqual([{ type: 'screen.protect-windows', stepAside: 'all' }])
    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  it('tracks speech readiness, auto-loads standby models on bar open without downloading unprepared models, and handles prepareSpeech/cancelSpeechPreparation', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    let phase: 'unprepared' | 'downloading' | 'standby' | 'ready' | 'failed' = 'unprepared'
    let completedBytes = 0
    let changed = true
    let wake = Promise.withResolvers<undefined>()
    const notify = (): void => {
      changed = true
      wake.resolve(undefined)
    }
    const prepare = vi.fn(() => {
      if (phase === 'standby') {
        phase = 'ready'
      } else {
        phase = 'downloading'
        completedBytes = 84_000_000
      }
      notify()
    })
    const cancelPreparation = vi.fn(async () => {
      phase = 'unprepared'
      completedBytes = 0
      notify()
    })

    const speech: ScreenBarSpeechServiceFacade = {
      resolveStream: vi.fn() as never,
      openStream: vi.fn() as never,
      snapshot: () => ({
        providers: [{
          id: 'sherpa-streaming-local',
          name: 'Sherpa Local',
          location: 'host-local',
          streaming: true,
          setupEstimate: { recommendedDiskBytes: 245_000_000 },
          preparation: phase === 'downloading'
            ? { phase: 'downloading', completedBytes, totalBytes: 245_000_000 }
            : { phase },
        }],
        selection: { providerId: 'sensevoice-batch', language: 'auto' },
      }),
      follow: async function* (signal: AbortSignal) {
        signal.addEventListener('abort', notify, { once: true })
        while (!signal.aborted) {
          if (!changed) await wake.promise
          if (signal.aborted) break
          wake = Promise.withResolvers<undefined>()
          changed = false
          yield speech.snapshot!()
        }
      },
      prepare,
      cancelPreparation,
    }
    ctx.provide('speechToText' as never, speech as never)

    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel })
    await vi.waitFor(() => {
      expect(ipc.sent).toContainEqual({
        type: 'screen.voice',
        event: { kind: 'readiness', phase: 'unprepared', totalBytes: 245_000_000 },
      })
    })
    // Opening when unprepared NEVER downloads without an explicit click.
    expect(prepare).not.toHaveBeenCalled()

    // User clicks Download speech model -> prepareSpeech works even without screenSession mounted.
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'prepareSpeech' } })
    await vi.waitFor(() => {
      expect(prepare).toHaveBeenCalledWith('sherpa-streaming-local')
      expect(ipc.sent).toContainEqual({
        type: 'screen.voice',
        event: { kind: 'readiness', phase: 'preparing', completedBytes: 84_000_000, totalBytes: 245_000_000 },
      })
    })

    // User cancels download -> cancelSpeechPreparation returns phase to unprepared.
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'cancelSpeechPreparation' } })
    await vi.waitFor(() => {
      expect(cancelPreparation).toHaveBeenCalledWith('sherpa-streaming-local')
    })

    // When model is already on disk in standby and bar opens, bridge auto-loads it into memory once.
    prepare.mockClear()
    phase = 'standby'
    notify()
    await vi.waitFor(() => {
      expect(ipc.sent).toContainEqual({
        type: 'screen.voice',
        event: { kind: 'readiness', phase: 'standby' },
      })
    })
    expect(prepare).not.toHaveBeenCalled()
    emitRoot(ctx, 'screen/state', { id: 's1', session: 'sess-1', state: { kind: 'ready' }, hidden: false })
    await vi.waitFor(() => {
      expect(prepare).toHaveBeenCalledExactlyOnceWith('sherpa-streaming-local')
      expect(ipc.sent).toContainEqual({
        type: 'screen.voice',
        event: { kind: 'readiness', phase: 'ready' },
      })
    })

    await bridge.dispose()
    await ctx.fiber.dispose()
  })

  it('queues concurrent parent/sub-agent approvals and questions in FIFO order, settles when next() hangs, holds timed-question wait claims, tracks composer turns, and surfaces post-approval recovery', async () => {
    const ctx = new Context()
    const ipc = createFakeChannel()
    let activeSession: {
      id: string
      spec: { session: string }
      state: { readonly kind: string; readonly [key: string]: unknown }
      hidden: boolean
    } | undefined = {
      id: 'screen-1',
      spec: { session: 'root-sess' },
      state: { kind: 'ready' },
      hidden: false,
    }
    const prompts: string[] = []
    ctx.provide('sessionController' as never, {
      create: async () => ({ sessionId: 'root-sess' }),
      prompt: async (req: { content: readonly { text: string }[] }) => {
        prompts.push(req.content[0]!.text)
        return { accepted: true }
      },
      cancel: vi.fn(),
    } as never)

    const pendingApprovals = new Map<string, { sessionId: string; requestId: string; toolName: string; abort: AbortController }>()
    const resolvedApprovals: Array<{ id: string; outcome: string; scope: string | undefined }> = []
    ctx.provide('approval' as never, {
      listPending: () => [...pendingApprovals.values()],
      resolvePending: (id: string, outcome: 'allowed-once' | 'rejected' | 'cancelled', _origin?: unknown, scope?: string) => {
        const entry = pendingApprovals.get(id)
        if (!entry) return false
        pendingApprovals.delete(id)
        resolvedApprovals.push({ id, outcome, scope })
        entry.abort.abort({ kind: 'approval-settled', requestId: id, outcome })
        return true
      },
    } as never)

    let activeWaitClaims = 0
    const pendingQuestions = new Map<string, { requestId: string; sessionId: string; rootSessionId: string; abort: AbortController }>()
    const resolvedQuestions: Array<{ id: string; answers: unknown }> = []
    ctx.provide('userQuestions' as never, {
      listPending: () => [...pendingQuestions.values()],
      resolvePending: (id: string, answer: { answers: unknown }) => {
        const entry = pendingQuestions.get(id)
        if (!entry) return false
        pendingQuestions.delete(id)
        resolvedQuestions.push({ id, answers: answer.answers })
        entry.abort.abort({ kind: 'user-question-settled', requestId: id, answer })
        return true
      },
      attachWait: async function* (_agent: unknown, _callId: string, signal: AbortSignal) {
        activeWaitClaims++
        try {
          yield { remainingMs: 30_000 }
          await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
        } finally {
          activeWaitClaims--
        }
      },
    } as never)

    let pausedAfterResolve = false
    ctx.provide('screenSession' as never, {
      displayProvider: () => ({}),
      resolveWithModelCheck: async (req: Record<string, unknown>) => ({ session: req.session ?? 'root-sess' }),
      open: async (spec: { session: string }) => {
        activeSession = { id: 'screen-2', spec, state: { kind: 'ready' }, hidden: false }
        return { id: 'screen-2', session: spec.session }
      },
      list: () => activeSession === undefined ? [] : [activeSession],
      findBySession: (sid: string) => activeSession?.spec.session === sid ? activeSession : undefined,
      startWorking: (id: string) => {
        if (activeSession?.id === id) activeSession = { ...activeSession, state: { kind: 'working' } }
      },
      pin: (id: string, pinned: boolean) => {
        if (activeSession?.id === id) {
          activeSession = {
            ...activeSession,
            state: pinned ? { kind: 'paused', by: 'manual', pinned: true, since: 1 } : { kind: 'working' },
          }
        }
      },
      setHidden: (id: string, hidden: boolean) => {
        if (activeSession?.id === id) activeSession = { ...activeSession, hidden }
      },
      enterReview: (id: string, approval: string) => {
        if (activeSession?.id === id) activeSession = { ...activeSession, state: { kind: 'review', approval } }
      },
      resolveReview: (id: string) => {
        if (activeSession?.id === id) {
          activeSession = {
            ...activeSession,
            state: pausedAfterResolve
              ? { kind: 'paused', by: 'manual', pinned: true, since: 1 }
              : { kind: 'working' },
          }
        }
      },
      escPress: async () => 'none',
      finish: (id: string, outcome: string) => {
        if (activeSession?.id === id) activeSession = { ...activeSession, state: { kind: 'finished', outcome } }
      },
      stop: async () => {},
      close: async () => { activeSession = undefined },
    } as never)

    const bridge = new DesktopScreenHostBridge(ctx, { channel: ipc.channel, locale: 'en' })
    const bus: { emit(name: string, session: { id: string }, value: unknown): void } = ctx.root
    const lastState = () => ipc.sent.filter(m => (m as { type?: string }).type === 'screen.state').at(-1) as Record<string, unknown>

    // 1. Composer turn/start transitions ready screen session to working!
    bus.emit('session/event', { id: 'root-sess' }, { type: 'turn/start', data: { turn: 1 } })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('working') })

    // Record observed tool/call arguments for sub-agent bash approval.
    bus.emit('session/event', { id: 'child-sess' }, {
      type: 'tool/call',
      data: { callId: 'call-bash-1', name: 'bash', arguments: JSON.stringify({ command: 'git status --short', cwd: '/repo' }) },
    })

    // 2. Enqueue three items: (a) a sub-agent's bash approval with a hanging next(), (b) a timed app-access question,
    // (c) a high-risk mail approval.
    const abort1 = new AbortController()
    pendingApprovals.set('appr-sub-1', { sessionId: 'child-sess', requestId: 'appr-sub-1', toolName: 'bash', abort: abort1 })
    const p1 = ctx.waterfall('approval/request', {
      agent: { id: 'root-sess' },
      sourceSessionId: 'child-sess',
      actorName: 'Researcher',
      requestId: 'appr-sub-1',
      callId: 'call-bash-1',
      toolName: 'bash',
      reason: '[RULE-42] Agent summary: Needs workspace-write sandbox access',
      signal: abort1.signal,
    } as never, () => new Promise(() => {}))

    const qAbort = new AbortController()
    pendingQuestions.set('q-safari-1', { requestId: 'q-safari-1', sessionId: 'root-sess', rootSessionId: 'root-sess', abort: qAbort })
    const qBus: {
      waterfall(name: string, req: unknown, next: () => Promise<unknown>): Promise<unknown>
    } = ctx as never
    const p2 = qBus.waterfall('user-questions/request', {
      requestId: 'q-safari-1',
      agent: { id: 'root-sess' },
      signal: qAbort.signal,
      wait: { callId: 'call-q-1', timed: true },
      questions: [{
        id: 'cua-app-access',
        question: 'Allow Orsus to control Safari?',
        intent: { kind: 'app-access', app: 'Safari', path: '/Applications/Safari.app', allApps: true },
        options: [
          { label: 'Allow for this task' },
          { label: 'Deny' },
          { label: 'Always allow' },
        ],
      }],
    }, () => Promise.reject(Object.assign(new Error('no window'), { code: 'NO_PROVIDER' })))

    const abort3 = new AbortController()
    pendingApprovals.set('appr-high-3', { sessionId: 'root-sess', requestId: 'appr-high-3', toolName: 'cua', abort: abort3 })
    const p3 = ctx.waterfall('approval/request', {
      agent: { id: 'root-sess' },
      requestId: 'appr-high-3',
      callId: 'call-cua-3',
      toolName: 'cua',
      freshApproval: true,
      computerAct: {
        app: { name: 'Mail' },
        action: 'click',
        targetLabel: 'Send',
        declaredIntent: 'send',
        whatGoesOut: { summary: 'Agent summary: Send Q4 deck', recipients: ['yuki@acme.co'] },
      },
      signal: abort3.signal,
    } as never, async () => 'unavailable' as const)

    await vi.waitFor(() => {
      expect(activeWaitClaims).toBe(1)
      expect(lastState()).toMatchObject({
        state: {
          kind: 'review',
          approval: 'appr-sub-1',
          review: {
            id: 'appr-sub-1',
            kind: 'approval',
            title: 'Run a command',
            app: 'Researcher',
            object: '/repo',
            command: 'git status --short',
            scopes: ['once', 'session', 'always'],
            queue: { index: 1, total: 3 },
          },
        },
      })
    })
    expect((lastState().state as { review: { details?: string } }).review.details).toBe('Needs project-folder write access')

    // Decide item 1 in bar with standing 'session' scope even though next() never settles -> advances immediately to item 2 ("1 of 2")!
    ipc.dispatchIncoming({
      type: 'screen.command',
      command: { action: 'approve', approvalId: 'appr-sub-1', scope: 'session' },
    })
    await vi.waitFor(() => {
      expect(resolvedApprovals).toEqual([{ id: 'appr-sub-1', outcome: 'allowed-once', scope: 'session' }])
      expect(lastState()).toMatchObject({
        state: {
          kind: 'review',
          approval: 'q-safari-1',
          review: {
            id: 'q-safari-1',
            kind: 'question',
            title: 'Let Orsus control Safari?',
            queue: { index: 1, total: 2 },
          },
        },
      })
    })

    // Answering item 2 in the bar releases its timed wait and advances to item 3 ("1 of 1", scopes: ['once']).
    ipc.dispatchIncoming({
      type: 'screen.command',
      command: {
        action: 'answerQuestion',
        questionId: 'q-safari-1',
        answers: [{ id: 'cua-app-access', selected: ['Allow for this task'] }],
      },
    })
    await expect(p2).resolves.toEqual({ answers: [{ id: 'cua-app-access', selected: ['Allow for this task'] }] })
    await vi.waitFor(() => {
      expect(activeWaitClaims).toBe(0)
      expect(lastState()).toMatchObject({
        state: {
          kind: 'review',
          approval: 'appr-high-3',
          review: {
            id: 'appr-high-3',
            title: 'Click “Send” in Mail',
            scopes: ['once'],
            queue: { index: 1, total: 1 },
          },
        },
      })
    })

    // The Orsus window settles item 3 while the session is paused: the bar leaves review and reports paused-after-approval.
    pausedAfterResolve = true
    pendingApprovals.delete('appr-high-3')
    bus.emit('session/event', { id: 'root-sess' }, {
      type: 'approval/decided',
      data: { id: 'appr-high-3', outcome: 'allowed-once' },
    })
    await expect(p3).resolves.toBe('allowed-once')
    expect(activeSession?.state.kind).toBe('paused')
    expect(ipc.sent).toContainEqual({
      type: 'screen.voice',
      event: { kind: 'error', code: 'paused-after-approval', message: 'paused-after-approval' },
    })

    // Continue now unpins paused session back to working!
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'continueNow' } })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('working') })

    // Post-approval tool/result with ACTION_TARGET_CHANGED emits target-changed notice, and askAgain steers the agent!
    bus.emit('session/event', { id: 'root-sess' }, {
      type: 'tool/result',
      data: {
        errorCode: 'ACTION_TARGET_CHANGED',
        message: { toolCallId: 'call-cua-3', isError: true, content: 'Target window changed after approval' },
      },
    })
    expect(ipc.sent).toContainEqual(expect.objectContaining({
      type: 'screen.voice',
      event: expect.objectContaining({ kind: 'error', code: 'target-changed' }) as object,
    }))
    ipc.dispatchIncoming({ type: 'screen.command', command: { action: 'askAgain' } })
    await vi.waitFor(() => {
      expect(prompts.at(-1)).toMatch(/target window changed/iu)
    })

    // turn/end finishes from paused/working, and subsequent composer turn/start on finished reopens into working!
    activeSession = { ...activeSession, state: { kind: 'paused', by: 'manual', pinned: true, since: 2 } }
    bus.emit('session/event', { id: 'root-sess' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    await vi.waitFor(() => { expect(activeSession?.state.kind).toBe('finished') })

    bus.emit('session/event', { id: 'root-sess' }, { type: 'turn/start', data: { turn: 2 } })
    await vi.waitFor(() => {
      expect(activeSession?.id).toBe('screen-2')
      expect(activeSession?.state.kind).toBe('working')
    })

    void p1
    await bridge.dispose()
    await ctx.fiber.dispose()
  })
})
