import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SCREEN_BAR_DOCK_CONFIG,
  ScreenBarDock,
  resolveScreenBarDockConfig,
  type ScreenBarDockTimers,
} from '../src/screen-bar-dock.ts'

const BAR = { x: 100, y: 10, width: 56, height: 56 }
const INSIDE = { x: 120, y: 30 }
const OUTSIDE = { x: 600, y: 600 }

interface Harness {
  readonly dock: ScreenBarDock
  readonly changes: () => number
  readonly timers: { readonly running: () => boolean; readonly cleared: () => number }
  point(next: { readonly x: number; readonly y: number }): void
  advance(ms: number): void
}

function harness(options: { readonly withCursor?: boolean; readonly cursorError?: Error } = {}): Harness {
  let now = 1_000
  let pointer: { readonly x: number; readonly y: number } = OUTSIDE
  let changeCount = 0
  let interval: (() => void) | undefined
  let cleared = 0
  const timers: ScreenBarDockTimers = {
    setInterval: (callback) => {
      interval = callback
      return 'handle'
    },
    clearInterval: (handle) => {
      expect(handle).toBe('handle')
      interval = undefined
      cleared += 1
    },
  }
  const dock = new ScreenBarDock({
    config: resolveScreenBarDockConfig({ pollMs: 100, expandDelayMs: 150, collapseDelayMs: 900, agentQuietMs: 1200 }),
    ...(options.withCursor === false ? {} : {
      cursorPoint: () => {
        if (options.cursorError !== undefined) throw options.cursorError
        return pointer
      },
    }),
    bounds: () => BAR,
    now: () => now,
    timers,
    onChange: () => { changeCount += 1 },
  })
  return {
    dock,
    changes: () => changeCount,
    timers: { running: () => interval !== undefined, cleared: () => cleared },
    point: (next) => { pointer = next },
    advance: (ms) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 100) {
        now += 100
        interval?.()
      }
    },
  }
}

describe('resolveScreenBarDockConfig', () => {
  it('fills defaults, rounds values, and rejects out-of-range timing', () => {
    expect(resolveScreenBarDockConfig()).toEqual(DEFAULT_SCREEN_BAR_DOCK_CONFIG)
    expect(resolveScreenBarDockConfig({ pollMs: 33.4, collapseDelayMs: 0 })).toMatchObject({ pollMs: 33, collapseDelayMs: 0 })
    expect(() => resolveScreenBarDockConfig({ pollMs: 15 })).toThrow(/pollMs must be a finite number from 16 to 10000 ms/)
    expect(() => resolveScreenBarDockConfig({ expandDelayMs: -1 })).toThrow(/expandDelayMs/)
    expect(() => resolveScreenBarDockConfig({ agentQuietMs: Number.NaN })).toThrow(/agentQuietMs/)
    expect(() => resolveScreenBarDockConfig({ collapseDelayMs: 10_001 })).toThrow(/collapseDelayMs/)
  })
})

describe('ScreenBarDock', () => {
  it('opens after the pointer rests on the icon and docks after it stays away from the open bar', () => {
    const h = harness()
    h.dock.update(true, false)
    expect(h.dock.docked).toBe(false)
    expect(h.dock.isTracking).toBe(true)

    // Away from the open bar: docks only after the collapse delay.
    h.advance(800)
    expect(h.dock.docked).toBe(false)
    h.advance(200)
    expect(h.dock.docked).toBe(true)
    expect(h.changes()).toBe(1)

    // On the icon: opens only after the expand delay.
    h.point(INSIDE)
    h.advance(100)
    expect(h.dock.docked).toBe(true)
    h.advance(200)
    expect(h.dock.docked).toBe(false)
    expect(h.changes()).toBe(2)

    // Returning before the collapse delay keeps the bar open.
    h.point(OUTSIDE)
    h.advance(500)
    h.point(INSIDE)
    h.advance(100)
    h.point(OUTSIDE)
    h.advance(800)
    expect(h.dock.docked).toBe(false)
    h.advance(200)
    expect(h.dock.docked).toBe(true)
  })

  it('reopens an explicitly docked icon only after the pointer has left it', () => {
    const h = harness()
    h.point(INSIDE)
    h.dock.update(true, true)
    expect(h.dock.docked).toBe(true)
    h.advance(1_000)
    expect(h.dock.docked).toBe(true)
    h.point(OUTSIDE)
    h.advance(100)
    h.point(INSIDE)
    h.advance(300)
    expect(h.dock.docked).toBe(false)

    // The explicit flag is unchanged, so an update keeps the hover-opened bar; a direct dock disarms hover again.
    h.dock.update(true, true)
    expect(h.dock.docked).toBe(false)
    h.dock.dock()
    expect(h.dock.docked).toBe(true)
    h.advance(500)
    expect(h.dock.docked).toBe(true)
  })

  it('keeps an explicitly opened bar open until the pointer has entered and left it', () => {
    const h = harness()
    h.dock.update(true, true)
    h.dock.update(true, false)
    expect(h.dock.docked).toBe(false)
    h.advance(3_000)
    expect(h.dock.docked).toBe(false)
    h.point(INSIDE)
    h.advance(100)
    h.point(OUTSIDE)
    h.advance(1_000)
    expect(h.dock.docked).toBe(true)

    h.dock.expand()
    expect(h.dock.docked).toBe(false)
    h.advance(3_000)
    expect(h.dock.docked).toBe(false)
  })

  it('does not dock while held and resumes the collapse delay after release', () => {
    const h = harness()
    h.dock.update(true, false)
    h.dock.hold(true)
    h.advance(3_000)
    expect(h.dock.docked).toBe(false)
    h.dock.hold(false)
    h.advance(800)
    expect(h.dock.docked).toBe(false)
    h.advance(200)
    expect(h.dock.docked).toBe(true)
  })

  it('does not open from hover during the quiet period after an agent pointer action', () => {
    const h = harness()
    h.dock.update(true, true)
    h.advance(100)
    h.dock.noteAgentPointer()
    h.point(INSIDE)
    h.advance(1_000)
    expect(h.dock.docked).toBe(true)
    h.advance(500)
    expect(h.dock.docked).toBe(false)
  })

  it('stops tracking and reports the full bar while ineligible, and starts fresh when eligible again', () => {
    const h = harness()
    h.dock.update(true, true)
    expect(h.dock.docked).toBe(true)
    h.dock.update(false, true)
    expect(h.dock.docked).toBe(false)
    expect(h.dock.isTracking).toBe(false)
    expect(h.timers.cleared()).toBe(1)
    h.dock.update(false, true)
    expect(h.timers.cleared()).toBe(1)
    h.dock.expand()
    h.dock.dock()
    h.dock.tick()
    expect(h.dock.docked).toBe(false)

    h.dock.update(true, false)
    expect(h.dock.docked).toBe(false)
    expect(h.timers.running()).toBe(true)
    h.dock.dispose()
    expect(h.timers.running()).toBe(false)
    h.dock.update(true, true)
    expect(h.dock.docked).toBe(false)
  })

  it('docks only when collapsed explicitly without a pointer source', () => {
    const h = harness({ withCursor: false })
    h.dock.update(true, false)
    expect(h.dock.isTracking).toBe(false)
    h.dock.tick()
    expect(h.dock.docked).toBe(false)
    h.dock.update(true, true)
    expect(h.dock.docked).toBe(true)
    h.dock.update(true, false)
    expect(h.dock.docked).toBe(false)
  })

  it('keeps the current presentation when a pointer read fails', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const h = harness({ cursorError: new Error('display changed') })
      h.dock.update(true, false)
      h.advance(2_000)
      expect(h.dock.docked).toBe(false)
      expect(warn).toHaveBeenCalledWith('screen bar dock: pointer read failed', expect.any(Error))
    } finally {
      warn.mockRestore()
    }
  })

  it('contains a failing change listener', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      let now = 0
      let interval: (() => void) | undefined
      const dock = new ScreenBarDock({
        config: resolveScreenBarDockConfig({ collapseDelayMs: 0 }),
        cursorPoint: () => OUTSIDE,
        bounds: () => BAR,
        now: () => now,
        timers: { setInterval: (callback) => { interval = callback; return 1 }, clearInterval: () => undefined },
        onChange: () => { throw new Error('listener') },
      })
      dock.update(true, false)
      now += 100
      interval?.()
      expect(dock.docked).toBe(true)
      expect(error).toHaveBeenCalledWith('screen bar dock: change listener failed', expect.any(Error))
    } finally {
      error.mockRestore()
    }
  })

  it('uses the platform interval timers by default', () => {
    vi.useFakeTimers()
    try {
      let point = OUTSIDE
      const dock = new ScreenBarDock({
        config: resolveScreenBarDockConfig({ pollMs: 50, collapseDelayMs: 100 }),
        cursorPoint: () => point,
        bounds: () => BAR,
        now: () => Date.now(),
        onChange: () => undefined,
      })
      dock.update(true, false)
      vi.advanceTimersByTime(200)
      expect(dock.docked).toBe(true)
      point = INSIDE
      dock.dispose()
      vi.advanceTimersByTime(1_000)
      expect(dock.docked).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the Stop corner of the icon', () => {
  it('does not open the bar while the pointer rests on it, so one click reaches Stop', () => {
    const h = harness()
    h.dock.update(true, true)
    h.point(OUTSIDE)
    h.advance(100)
    h.point({ x: BAR.x + BAR.width - 6, y: BAR.y + 6 })
    h.advance(1_000)
    expect(h.dock.docked).toBe(true)
    h.point(INSIDE)
    h.advance(300)
    expect(h.dock.docked).toBe(false)
  })
})
