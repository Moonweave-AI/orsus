// @vitest-environment jsdom
/** Whether the person is active, typing, idle or in a full-screen app, as the Host is told. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/react'
import { startPresenceReporter } from '../src/home/presence-reporter.ts'

afterEach(() => { vi.useRealTimers() })

describe('browser and desktop OS presence telemetry reporter', () => {
  it('consumes getSystemIdleTime and getForegroundWindowState fullscreen sensing with clean disposal', async () => {
    vi.useFakeTimers()
    let nowMs = 10_000
    const reported: unknown[] = []
    let osIdle = 0
    let fullscreen = false
    const handle = startPresenceReporter({
      isEnabled: () => true,
      report: (sample) => { reported.push(sample) },
      now: () => nowMs,
      idleThresholdSeconds: 60,
      heartbeatMs: 10_000,
      typingHoldMs: 2_000,
      minEmitGapMs: 1_000,
      desktopBridge: {
        getSystemIdleTime: () => osIdle,
        getForegroundWindowState: () => ({ fullscreen, appName: fullscreen ? 'Keynote' : 'Orsus Desktop' }),
      },
    })

    await handle.flush()
    expect(reported.at(-1)).toMatchObject({
      state: 'active',
      fullscreen: false,
      source: 'electron-power-monitor',
      activeApp: 'Orsus Desktop',
      typing: false,
    })

    fullscreen = true
    nowMs += 2_000
    await handle.flush()
    expect(reported.at(-1)).toMatchObject({
      state: 'focus',
      fullscreen: true,
      activeApp: 'Keynote',
    })

    fullscreen = false
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'a' })
    await vi.waitFor(() => {
      expect(reported.at(-1)).toMatchObject({ state: 'active', typing: true })
    })

    nowMs += 3_000
    vi.advanceTimersByTime(2_100)
    await vi.waitFor(() => {
      expect(reported.at(-1)).toMatchObject({ typing: false })
    })

    osIdle = 120
    nowMs += 10_000
    vi.advanceTimersByTime(10_000)
    await vi.waitFor(() => {
      expect(reported.at(-1)).toMatchObject({ state: 'idle', idleSeconds: 120 })
    })

    const countBeforeDispose = reported.length
    handle.dispose()
    vi.advanceTimersByTime(30_000)
    expect(reported).toHaveLength(countBeforeDispose)
    input.remove()
  })
})
