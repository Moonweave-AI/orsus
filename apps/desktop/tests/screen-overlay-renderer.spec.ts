import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
  SCREEN_OVERLAY_IPC,
  SCREEN_OVERLAY_URL,
  type ScreenOverlayUpdatePayload,
} from '../src/screen-ipc.ts'
import { createScreenOverlayPreloadApi } from '../src/screen-overlay-preload.ts'
import {
  cubicEaseOut,
  resolveAgentCursorAccent,
  resolveOverlayEdgeGlowColor,
  ScreenOverlayCanvasRenderer,
  serveScreenOverlayDocument,
  type ScreenOverlayAnimationHost,
  type ScreenOverlayCanvas2DContext,
  type ScreenOverlayCanvasGradientLike,
} from '../src/screen-overlay-window.ts'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcMain: {},
  ipcRenderer: {},
  screen: {},
}))

interface RecordedDrawCall {
  readonly op: string
  readonly args: readonly unknown[]
  readonly fillStyle: string | ScreenOverlayCanvasGradientLike
  readonly strokeStyle: string | ScreenOverlayCanvasGradientLike
  readonly lineWidth: number
  readonly globalAlpha: number
}

function createRecordingCanvasContext(): {
  readonly ctx: ScreenOverlayCanvas2DContext
  readonly calls: RecordedDrawCall[]
  readonly gradientCount: () => number
} {
  const calls: RecordedDrawCall[] = []
  let gradients = 0
  const ctx: ScreenOverlayCanvas2DContext = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    globalAlpha: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    clearRect: (...args) => {
      calls.push({ op: 'clearRect', args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, globalAlpha: ctx.globalAlpha })
    },
    save: () => {},
    restore: () => {
      ctx.globalAlpha = 1
    },
    setTransform: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: (...args) => {
      calls.push({ op: 'moveTo', args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, globalAlpha: ctx.globalAlpha })
    },
    lineTo: (...args) => {
      calls.push({ op: 'lineTo', args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, globalAlpha: ctx.globalAlpha })
    },
    quadraticCurveTo: () => {},
    arc: (...args) => {
      calls.push({ op: 'arc', args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, globalAlpha: ctx.globalAlpha })
    },
    fill: () => {
      calls.push({ op: 'fill', args: [], fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, globalAlpha: ctx.globalAlpha })
    },
    stroke: () => {
      calls.push({ op: 'stroke', args: [], fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, globalAlpha: ctx.globalAlpha })
    },
    fillRect: (...args) => {
      calls.push({ op: 'fillRect', args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, globalAlpha: ctx.globalAlpha })
    },
    strokeRect: (...args) => {
      calls.push({ op: 'strokeRect', args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, globalAlpha: ctx.globalAlpha })
    },
    fillText: (...args) => {
      calls.push({ op: 'fillText', args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, globalAlpha: ctx.globalAlpha })
    },
    measureText: (text: string) => ({ width: text.length * 7 }),
    createLinearGradient: () => {
      gradients += 1
      return { addColorStop: () => {} }
    },
  }
  return { ctx, calls, gradientCount: () => gradients }
}

function createFakeRafHost(options?: { readonly reducedMotion?: boolean; readonly width?: number; readonly height?: number }) {
  let nowMs = 0
  let reduced = options?.reducedMotion ?? false
  let hidden = false
  let nextId = 1
  const scheduled = new Map<number, (ts: number) => void>()

  const host: ScreenOverlayAnimationHost = {
    requestAnimationFrame: (callback) => {
      const id = nextId++
      scheduled.set(id, callback)
      return id
    },
    cancelAnimationFrame: (handle) => {
      scheduled.delete(handle)
    },
    now: () => nowMs,
    reducedMotion: () => reduced,
    viewport: () => ({ width: options?.width ?? 1440, height: options?.height ?? 900, scaleFactor: 2 }),
    hidden: () => hidden,
  }

  return {
    host,
    pendingCount: () => scheduled.size,
    setNow: (ms: number) => { nowMs = ms },
    setReduced: (value: boolean) => { reduced = value },
    setHidden: (value: boolean) => { hidden = value },
    flushFrame: (advanceMs = 16) => {
      nowMs += advanceMs
      const batch = [...scheduled.entries()]
      scheduled.clear()
      for (const [, cb] of batch) cb(nowMs)
    },
  }
}

describe('screen-overlay preload boundary', () => {
  it('validates overlay payloads at the IPC boundary and makes unsubscribe idempotent', () => {
    const listeners = new Map<string, Set<(event: unknown, ...args: unknown[]) => void>>()
    const on = vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      let set = listeners.get(channel)
      if (set === undefined) { set = new Set(); listeners.set(channel, set) }
      set.add(listener)
    })
    const off = vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      listeners.get(channel)?.delete(listener)
    })

    const api = createScreenOverlayPreloadApi({ on, off })
    const received: ScreenOverlayUpdatePayload[] = []
    const unsubscribe = api.subscribe((payload) => { received.push(payload) })

    const emit = (payload: unknown) => {
      for (const listener of listeners.get(SCREEN_OVERLAY_IPC.update) ?? []) {
        listener({}, payload)
      }
    }

    // Malformed payloads are dropped safely without invoking renderer callbacks.
    emit(null)
    emit('not-an-object')
    emit({ displayId: Number.NaN, scaleFactor: 2, state: { kind: 'working' }, activity: { kind: 'idle' } })
    emit({ displayId: 1, scaleFactor: 0, state: { kind: 'working' }, activity: { kind: 'idle' } })
    emit({ displayId: 1, scaleFactor: 2, state: { kind: 'bogus' }, activity: { kind: 'idle' } })
    emit({ displayId: 1, scaleFactor: 2, state: { kind: 'working' }, activity: { kind: 'bogus' } })
    expect(received).toHaveLength(0)

    const valid: ScreenOverlayUpdatePayload = {
      displayId: 1,
      scaleFactor: 2,
      state: { kind: 'working' },
      activity: { kind: 'click', point: { x: 100, y: 200 }, label: 'Export PDF' },
    }
    emit(valid)
    expect(received).toEqual([valid])

    // Unsubscribe is idempotent.
    unsubscribe()
    unsubscribe()
    expect(off).toHaveBeenCalledTimes(1)
    emit(valid)
    expect(received).toHaveLength(1)
  })
})

describe('ScreenOverlayCanvasRenderer', () => {
  it('maps session states to accent (working), blue (person in control, teaching), amber (review), and null (idle/finished)', () => {
    expect(resolveOverlayEdgeGlowColor('working')?.tone).toBe('accent')
    expect(resolveOverlayEdgeGlowColor('paused')).toMatchObject({ tone: 'blue', pulse: false })
    expect(resolveOverlayEdgeGlowColor('review')?.tone).toBe('amber')
    expect(resolveOverlayEdgeGlowColor('teaching')?.tone).toBe('blue')
    expect(resolveOverlayEdgeGlowColor('ready')?.tone).toBe('blue')
    expect(resolveOverlayEdgeGlowColor('idle')).toBeNull()
    expect(resolveOverlayEdgeGlowColor('finished')).toBeNull()
  })

  it('glides cursor smoothly with cubic ease-out, draws click ripple, dark-outlined labels, and stops RAF completely when idle', () => {
    expect(cubicEaseOut(0)).toBe(0)
    expect(cubicEaseOut(0.5)).toBeCloseTo(0.875, 5)
    expect(cubicEaseOut(1)).toBe(1)

    const { ctx, calls } = createRecordingCanvasContext()
    const raf = createFakeRafHost()
    const renderer = new ScreenOverlayCanvasRenderer(ctx, raf.host, {
      glideDurationMs: 200,
      rippleDurationMs: 400,
    })

    // First point appears directly at (100, 100) without jumping from (0, 0).
    renderer.applyUpdate({
      displayId: 1,
      scaleFactor: 2,
      state: { kind: 'working' },
      activity: { kind: 'move', point: { x: 100, y: 100 }, label: 'Export To' },
    })
    expect(raf.pendingCount()).toBe(1)
    raf.flushFrame(0)
    expect(renderer.stats().cursor).toEqual({ x: 100, y: 100 })
    expect(renderer.stats().edgeGlowTone).toBe('accent')
    // Dark outline stroke + label text are both drawn.
    expect(calls.some(c => c.op === 'fillText' && c.args[0] === 'Export To')).toBe(true)
    expect(calls.some(c => c.op === 'stroke' && c.strokeStyle === 'rgba(2, 6, 23, 0.86)')).toBe(true)

    // Move to (300, 100) with a click triggers cubic ease-out glide + click ripple.
    renderer.applyUpdate({
      displayId: 1,
      scaleFactor: 2,
      state: { kind: 'working' },
      activity: { kind: 'click', point: { x: 300, y: 100 }, label: 'PDF…' },
    })
    // Batching keeps exactly one RAF scheduled.
    expect(raf.pendingCount()).toBe(1)

    // Halfway through 200 ms glide (t = 0.5 -> cubicEaseOut(0.5) = 0.875 -> x = 100 + 200 * 0.875 = 275).
    raf.flushFrame(100)
    expect(renderer.stats().cursor?.x).toBeCloseTo(275, 3)
    expect(renderer.stats().activeRipples).toBe(1)

    // Glide completes at 200 ms; ripple still active until 400 ms.
    raf.flushFrame(100)
    expect(renderer.stats().cursor).toEqual({ x: 300, y: 100 })
    expect(renderer.stats().activeRipples).toBe(1)

    // Ripple completes and prunes at 400 ms.
    raf.flushFrame(200)
    expect(renderer.stats().activeRipples).toBe(0)

    // Returning to idle clears the canvas once and stops RAF completely (0% CPU).
    renderer.applyUpdate({
      displayId: 1,
      scaleFactor: 2,
      state: { kind: 'idle' },
      activity: { kind: 'idle' },
    })
    raf.flushFrame(16)
    expect(raf.pendingCount()).toBe(0)
    expect(renderer.stats().hasScheduledFrame).toBe(false)
    expect(renderer.stats().isAnimating).toBe(false)
    expect(renderer.stats().cursor).toBeNull()

    renderer.dispose()
  })

  it('respects prefers-reduced-motion with instant cursor snap, zero ripples, static glow, and zero idle RAF loop', () => {
    const { ctx } = createRecordingCanvasContext()
    const raf = createFakeRafHost({ reducedMotion: true })
    const renderer = new ScreenOverlayCanvasRenderer(ctx, raf.host)

    renderer.applyUpdate({
      displayId: 1,
      scaleFactor: 2,
      state: { kind: 'working' },
      activity: { kind: 'click', point: { x: 100, y: 100 }, label: 'Open menu' },
    })
    raf.flushFrame(0)
    expect(renderer.stats().cursor).toEqual({ x: 100, y: 100 })
    expect(renderer.stats().activeRipples).toBe(0)
    // Static single frame under reduced motion: RAF stops immediately.
    expect(raf.pendingCount()).toBe(0)
    expect(renderer.stats().isAnimating).toBe(false)

    // Second click jumps immediately to (600, 400) with zero intermediate frames or ripples.
    renderer.applyUpdate({
      displayId: 1,
      scaleFactor: 2,
      state: { kind: 'working' },
      activity: { kind: 'click', point: { x: 600, y: 400 }, label: 'Confirm' },
    })
    expect(raf.pendingCount()).toBe(1)
    raf.flushFrame(16)
    expect(renderer.stats().cursor).toEqual({ x: 600, y: 400 })
    expect(renderer.stats().activeRipples).toBe(0)
    expect(raf.pendingCount()).toBe(0)

    renderer.dispose()
  })

  it('draws numbered teach marks with target rings, leader arrows, and clamped callout badges, and cancels RAF when hidden', () => {
    const { ctx, calls } = createRecordingCanvasContext()
    const raf = createFakeRafHost({ width: 800, height: 600 })
    const renderer = new ScreenOverlayCanvasRenderer(ctx, raf.host)

    renderer.applyUpdate({
      displayId: 1,
      scaleFactor: 2,
      state: {
        kind: 'teaching',
        marks: [
          { n: 1, x: 60, y: 40, width: 120, height: 32, label: 'Export To' },
          { n: 2, x: 740, y: 560, width: 50, height: 30, label: 'PDF…' },
        ],
      },
      activity: { kind: 'annotate' },
    })
    raf.flushFrame(0)

    expect(renderer.stats().edgeGlowTone).toBe('blue')
    const texts = calls.filter(c => c.op === 'fillText').map(c => c.args[0])
    expect(texts).toContain('1')
    expect(texts).toContain('2')
    expect(texts).toContain('Export To')
    expect(texts).toContain('PDF…')

    // All drawn callout labels remain clamped strictly inside the 800x600 display bounds.
    for (const textCall of calls.filter(c => c.op === 'fillText')) {
      const x = textCall.args[1] as number
      const y = textCall.args[2] as number
      expect(x).toBeGreaterThanOrEqual(10)
      expect(x).toBeLessThanOrEqual(790)
      expect(y).toBeGreaterThanOrEqual(10)
      expect(y).toBeLessThanOrEqual(590)
    }

    // Hiding the overlay cancels any scheduled RAF immediately (0% CPU).
    expect(raf.pendingCount()).toBe(1)
    renderer.setHidden(true)
    expect(raf.pendingCount()).toBe(0)
    expect(renderer.stats().hasScheduledFrame).toBe(false)

    renderer.dispose()
  })

  it('serves a self-contained single-canvas HTML script that executes cleanly and stops RAF when idle or hidden', async () => {
    const response = serveScreenOverlayDocument(new Request(SCREEN_OVERLAY_URL))
    expect(response.status).toBe(200)
    const html = await response.text()
    const match = /<script>([\s\S]*?)<\/script>/u.exec(html)
    expect(match).not.toBeNull()
    const scriptSource = match![1]!

    const { ctx, calls } = createRecordingCanvasContext()
    let subscriber: ((payload: ScreenOverlayUpdatePayload) => void) | undefined
    const scheduled = new Map<number, (ts: number) => void>()
    let nextId = 1
    let docHidden = false
    let reduced = false
    const motionListeners: Array<(event: { matches: boolean }) => void> = []
    const docListeners = new Map<string, Array<() => void>>()
    const winListeners = new Map<string, Array<() => void>>()
    let perfNow = 100

    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === '2d' ? ctx : null),
    }

    const sandboxWindow = {
      innerWidth: 1440,
      innerHeight: 900,
      devicePixelRatio: 2,
      orsusScreenOverlay: {
        subscribe: (cb: (payload: ScreenOverlayUpdatePayload) => void) => {
          subscriber = cb
          return () => { subscriber = undefined }
        },
      },
      matchMedia: () => ({
        get matches() { return reduced },
        addEventListener: (_event: string, cb: (event: { matches: boolean }) => void) => {
          motionListeners.push(cb)
        },
      }),
      requestAnimationFrame: (cb: (ts: number) => void) => {
        const id = nextId++
        scheduled.set(id, cb)
        return id
      },
      cancelAnimationFrame: (id: number) => {
        scheduled.delete(id)
      },
      addEventListener: (name: string, cb: () => void) => {
        const list = winListeners.get(name) ?? []
        list.push(cb)
        winListeners.set(name, list)
      },
    }

    const sandboxDocument = {
      get hidden() { return docHidden },
      getElementById: (id: string) => (id === 'overlay' ? fakeCanvas : null),
      addEventListener: (name: string, cb: () => void) => {
        const list = docListeners.get(name) ?? []
        list.push(cb)
        docListeners.set(name, list)
      },
    }

    vm.runInNewContext(scriptSource, {
      window: sandboxWindow,
      document: sandboxDocument,
      performance: { now: () => perfNow },
      Math,
      String,
      Boolean,
    })

    expect(subscriber).toBeTypeOf('function')
    expect(scheduled.size).toBe(0)

    const flush = (advanceMs = 16) => {
      perfNow += advanceMs
      const entries = [...scheduled.entries()]
      scheduled.clear()
      for (const [, cb] of entries) cb(perfNow)
    }

    // Deliver a teaching update with numbered marks.
    subscriber!({
      displayId: 1,
      scaleFactor: 2,
      state: {
        kind: 'teaching',
        marks: [{ n: 1, x: 120, y: 80, width: 100, height: 32, label: 'Export To' }],
      },
      activity: { kind: 'annotate' },
    })
    expect(scheduled.size).toBe(1)
    flush(16)
    expect(calls.some(c => c.op === 'fillText' && c.args[0] === '1')).toBe(true)
    expect(calls.some(c => c.op === 'fillText' && c.args[0] === 'Export To')).toBe(true)

    // Enabling reduced motion stops the pulsing loop after one static frame.
    reduced = true
    for (const listener of motionListeners) listener({ matches: true })
    flush(16)
    expect(scheduled.size).toBe(0)

    // Returning motion on and then hiding document cancels RAF immediately.
    reduced = false
    for (const listener of motionListeners) listener({ matches: false })
    flush(16)
    expect(scheduled.size).toBe(1)
    docHidden = true
    for (const listener of docListeners.get('visibilitychange') ?? []) listener()
    expect(scheduled.size).toBe(0)

    // Returning to idle when visible clears canvas and stops RAF.
    docHidden = false
    subscriber!({
      displayId: 1,
      scaleFactor: 2,
      state: { kind: 'idle' },
      activity: { kind: 'idle' },
    })
    flush(16)
    expect(scheduled.size).toBe(0)
  })

  it('draws a dedicated agent name badge beside the cursor in both the TS renderer and inline overlay canvas without overlapping action labels', async () => {
    expect(resolveAgentCursorAccent('Orsus')).toBe('#4f46e5')
    expect(resolveAgentCursorAccent('Atlas', '#10b981')).toBe('#10b981')
    expect(resolveAgentCursorAccent('Atlas')).toMatch(/^#[0-9a-fA-F]{6}$/u)

    const { ctx, calls } = createRecordingCanvasContext()
    const raf = createFakeRafHost({ width: 1440, height: 900 })
    const renderer = new ScreenOverlayCanvasRenderer(ctx, raf.host)

    renderer.applyUpdate({
      displayId: 1,
      scaleFactor: 2,
      state: { kind: 'working' },
      activity: {
        kind: 'click',
        point: { x: 300, y: 240 },
        label: 'Export PDF',
        agentName: 'Atlas',
        agentColor: '#0ea5e9',
      },
    })
    raf.flushFrame(0)

    const nameCall = calls.find(c => c.op === 'fillText' && c.args[0] === 'Atlas')
    const actionCall = calls.find(c => c.op === 'fillText' && c.args[0] === 'Export PDF')
    expect(nameCall).toBeDefined()
    expect(actionCall).toBeDefined()
    // Agent name badge sits below-right of the cursor tail while action label sits above-right of tip.
    expect((nameCall!.args[2] as number) - (actionCall!.args[2] as number)).toBeGreaterThanOrEqual(24)

    // Default agent name falls back cleanly to 'Orsus' when omitted.
    calls.length = 0
    renderer.applyUpdate({
      displayId: 1,
      scaleFactor: 2,
      state: { kind: 'working' },
      activity: { kind: 'move', point: { x: 320, y: 260 } },
    })
    raf.flushFrame(200)
    expect(calls.some(c => c.op === 'fillText' && c.args[0] === 'Orsus')).toBe(true)
    renderer.dispose()
  })
})

describe('inline overlay script', () => {
  it('draws the screenshot flash without other content and fades only the pointer while the person has control', async () => {
    const html = await serveScreenOverlayDocument(new Request(SCREEN_OVERLAY_URL)).text()
    expect(html).toContain('ripples.length === 0 && capturedAt === null')
    // The name badge is drawn in its own save block, after the faded pointer is restored.
    expect(html).toMatch(/ctx\.fillStyle = accent\s+ctx\.fill\(\)\s+ctx\.restore\(\)\s+ctx\.save\(\)\s+ctx\.font = FONT_BADGE/u)
  })
})

describe('thinking and reading', () => {
  const working = (kind: 'think' | 'read'): ScreenOverlayUpdatePayload =>
    ({ displayId: 1, scaleFactor: 2, state: { kind: 'working' }, activity: { kind } })

  it('does not draw rotating thinking dots or animate solely for think activity', async () => {
    const { ctx, calls } = createRecordingCanvasContext()
    const raf = createFakeRafHost({ reducedMotion: true })
    const renderer = new ScreenOverlayCanvasRenderer(ctx, raf.host)
    renderer.applyUpdate(working('think'))
    expect(renderer.renderFrame(0)).toBe(false)
    expect(calls.filter(call => call.op === 'arc' && call.args[2] === 2.6)).toHaveLength(0)

    const html = await serveScreenOverlayDocument(new Request(SCREEN_OVERLAY_URL)).text()
    expect(html).not.toContain("activity.kind === 'think'")
  })

  it('moves a line down the screen while it reads, and keeps animating', () => {
    const { ctx, calls } = createRecordingCanvasContext()
    const raf = createFakeRafHost()
    const renderer = new ScreenOverlayCanvasRenderer(ctx, raf.host)
    renderer.applyUpdate(working('read'))
    expect(renderer.renderFrame(900)).toBe(true)
    expect(calls).toContainEqual(expect.objectContaining({ op: 'moveTo', args: [0, 450] }))
  })

  it('lets the preload pass every drawn kind to the page', () => {
    for (const kind of ['capture', 'think', 'read']) {
      const listeners: ((event: unknown, payload: unknown) => void)[] = []
      const api = createScreenOverlayPreloadApi({
        on: (_channel: string, listener: (event: unknown, payload: unknown) => void) => { listeners.push(listener) },
        off: () => {},
      })
      const seen: unknown[] = []
      api.subscribe((payload) => { seen.push(payload) })
      listeners[0]?.({}, { displayId: 1, scaleFactor: 1, state: { kind: 'working' }, activity: { kind } })
      expect(seen).toHaveLength(1)
    }
  })
})
