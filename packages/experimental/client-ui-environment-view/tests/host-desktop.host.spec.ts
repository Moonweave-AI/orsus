import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { describe, expect, it, vi } from 'vitest'
import { connectHostDesktop, probeHostDesktopAvailability, type HostScreenServiceLike } from '../src/host-desktop.ts'
import { macosGrantHolder } from '../src/computer-use-settings.ts'
import { FrameMailbox } from '../src/mailbox.ts'
import type { ViewFrame } from '../src/types.ts'

function createManualClock(nowMs: number): Clock {
  return {
    ...systemClock,
    now: () => new Date(nowMs),
  }
}

async function drainFrames(mailbox: FrameMailbox, count: number): Promise<ViewFrame[]> {
  const frames: ViewFrame[] = []
  const controller = new AbortController()
  for await (const frame of mailbox.drain(controller.signal)) {
    frames.push(frame)
    if (frames.length >= count) controller.abort()
  }
  return frames
}

describe('host-desktop cleanup and hostScreen delegation', () => {
  it('contains no shell-out fallbacks or hardcoded Chinese HUD strings', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/host-desktop.ts', import.meta.url)), 'utf8')
    expect(source).not.toMatch(/screencapture/u)
    expect(source).not.toMatch(/osascript/u)
    expect(source).not.toMatch(/node:child_process/u)
    expect(source).not.toMatch(/[\u4e00-\u9fff]/u)
  })

  it('reports HOST_SCREEN_UNAVAILABLE when ctx.hostScreen is absent and still forwards cua/preview-frame', async () => {
    const ctx = new Context()
    const clock = createManualClock(10_000)
    const mailbox = new FrameMailbox(8, () => {})
    const controller = new AbortController()
    const cleanups: Array<() => void | Promise<void>> = []
    const agent = { id: 'session-1' } as Agent

    await connectHostDesktop(ctx, agent, mailbox, controller.signal, cleanups, {
      captureIntervalMs: 2000,
      cuaGraceMs: 4000,
      quality: 70,
      clock,
    })

    const emitter = ctx.root as Context & { emit(name: string, payload: unknown): void }
    emitter.emit('cua/preview-frame', { sessionId: 'session-1', data: 'abc123', width: 640, height: 400 })
    const frames = await drainFrames(mailbox, 3)
    expect(frames[0]).toEqual({
      type: 'host-status',
      code: 'HOST_SCREEN_UNAVAILABLE',
      message: 'Host screen capture provider is unavailable on this runtime.',
    })
    expect(frames[1]).toEqual({
      type: 'host-status',
      code: 'HOST_SCREEN_READY',
      message: 'Host screen preview is active.',
    })
    expect(frames[2]).toEqual({
      type: 'frame',
      data: 'abc123',
      width: 640,
      height: 400,
    })

    controller.abort()
    for (const fn of cleanups) await fn()
    await ctx.fiber.dispose()
  })

  it('reports HOST_SCREEN_PERMISSION_REQUIRED when Screen Recording permission is denied', async () => {
    const ctx = new Context()
    const listDisplays = vi.fn().mockResolvedValue([])
    const hostScreen: HostScreenServiceLike = {
      checkPermissions: vi.fn().mockResolvedValue({
        screenRecording: false,
        accessibility: true,
        listenEvent: true,
        sessionLocked: false,
      }),
      listDisplays,
      cropLatestFrame: vi.fn(),
    }
    ctx.provide('hostScreen' as never, hostScreen as never)

    const result = await probeHostDesktopAvailability(ctx, 70, new AbortController().signal)
    expect(result).toEqual({
      code: 'HOST_SCREEN_PERMISSION_REQUIRED',
      message: 'Screen Recording permission is required to preview this computer.',
    })
    expect(listDisplays).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('delegates cached frame preview to ctx.hostScreen when permission is granted', async () => {
    const ctx = new Context()
    const hostScreen: HostScreenServiceLike = {
      checkPermissions: vi.fn().mockResolvedValue({
        screenRecording: true,
        accessibility: true,
        listenEvent: true,
        sessionLocked: false,
      }),
      listDisplays: vi.fn().mockResolvedValue([
        { id: 'disp-1', name: 'Built-in Retina', bounds: { x: 0, y: 0, width: 1440, height: 900 }, primary: true },
      ]),
      cropLatestFrame: vi.fn().mockResolvedValue({
        mimeType: 'image/jpeg',
        dataBase64: 'ZmFrZQ==',
        pixelWidth: 1440,
        pixelHeight: 900,
      }),
    }
    ctx.provide('hostScreen' as never, hostScreen as never)

    const result = await probeHostDesktopAvailability(ctx, 70, new AbortController().signal)
    expect(result).toEqual({
      code: 'HOST_SCREEN_READY',
      message: 'Host screen preview is active.',
      frame: { data: 'ZmFrZQ==', mimeType: 'image/jpeg', width: 1440, height: 900 },
    })
    await ctx.fiber.dispose()
  })

  it('contains NATIVE_CANCELLED, PERMISSION_DENIED, and NATIVE_BUSY without unhandled rejections during background polling', async () => {
    const ctx = new Context()
    const makeError = (code: string): Error & { code: string } => Object.assign(new Error(code), { code })

    let mode: 'cancelled' | 'denied' | 'busy' = 'cancelled'
    type PermissionsResult = Awaited<ReturnType<HostScreenServiceLike['checkPermissions']>>
    const checkPermissions = vi.fn<HostScreenServiceLike['checkPermissions']>((signal?: AbortSignal) => {
      if (mode === 'cancelled') {
        return new Promise<PermissionsResult>((_, reject) => {
          const onAbort = (): void => { reject(makeError('NATIVE_CANCELLED')) }
          if (signal?.aborted === true) onAbort()
          else signal?.addEventListener('abort', onAbort, { once: true })
        })
      }
      if (mode === 'denied') return Promise.reject(makeError('PERMISSION_DENIED'))
      return Promise.reject(makeError('NATIVE_BUSY'))
    })
    const hostScreen: HostScreenServiceLike = {
      checkPermissions,
      listDisplays: vi.fn().mockResolvedValue([]),
      cropLatestFrame: vi.fn(),
    }
    ctx.provide('hostScreen' as never, hostScreen as never)

    mode = 'denied'
    expect(await probeHostDesktopAvailability(ctx, 70, new AbortController().signal)).toEqual({
      code: 'HOST_SCREEN_PERMISSION_REQUIRED',
      message: 'Screen Recording permission is required to preview this computer.',
    })
    mode = 'busy'
    expect(await probeHostDesktopAvailability(ctx, 70, new AbortController().signal)).toEqual({
      code: 'HOST_SCREEN_READY',
      message: 'Host screen provider is ready and awaiting the next capture frame.',
    })

    // Simulate a background timer tick aborted mid-checkPermissions with NATIVE_CANCELLED.
    mode = 'cancelled'
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const controller = new AbortController()
      const mailbox = new FrameMailbox(8, () => {})
      const cleanups: Array<() => void | Promise<void>> = []
      const agent = { id: 'session-abort' } as Agent
      let firstCall = true
      checkPermissions.mockImplementation((signal?: AbortSignal) => {
        if (firstCall) {
          firstCall = false
          return Promise.resolve({ screenRecording: true, accessibility: true, listenEvent: true, sessionLocked: false })
        }
        return new Promise<PermissionsResult>((_, reject) => {
          const onAbort = (): void => { reject(makeError('NATIVE_CANCELLED')) }
          if (signal?.aborted === true) onAbort()
          else signal?.addEventListener('abort', onAbort, { once: true })
        })
      })

      await connectHostDesktop(ctx, agent, mailbox, controller.signal, cleanups, {
        captureIntervalMs: 10,
        cuaGraceMs: 0,
        quality: 70,
        clock: systemClock,
      })
      await new Promise(resolve => setTimeout(resolve, 25))
      controller.abort()
      await new Promise(resolve => setTimeout(resolve, 25))
      for (const fn of cleanups) await fn()
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      await ctx.fiber.dispose()
    }
  })
})

describe('states that are not a missing permission', () => {
  function windowsService(permissions: Partial<Awaited<ReturnType<HostScreenServiceLike['checkPermissions']>>>): HostScreenServiceLike {
    return {
      driverCapabilities: { platform: 'windows' },
      checkPermissions: async () => ({
        screenRecording: false, accessibility: false, listenEvent: false, sessionLocked: false, ...permissions,
      }),
      listDisplays: async () => [],
      cropLatestFrame: vi.fn(),
    }
  }

  async function probe(service: HostScreenServiceLike): Promise<string> {
    const ctx = new Context()
    ctx.provide('hostScreen' as never, service as never)
    const result = await probeHostDesktopAvailability(ctx, 70, new AbortController().signal)
    await ctx.fiber.dispose()
    return result.code
  }

  it('gives each cause its own status on Windows and never asks for a permission', async () => {
    expect(await probe(windowsService({}))).toBe('HOST_SCREEN_UNAVAILABLE')
    expect(await probe(windowsService({ sessionLocked: true, problem: { code: 'SCREEN_LOCKED', stopsCapture: true } })))
      .toBe('HOST_SCREEN_LOCKED')
    expect(await probe(windowsService({ screenRecording: true, sessionLocked: null, problem: { code: 'LOCK_STATE_UNKNOWN', stopsCapture: true } })))
      .toBe('HOST_SCREEN_LOCK_UNKNOWN')
    expect(await probe(windowsService({ problem: { code: 'DISPLAY_UNAVAILABLE', stopsCapture: true } }))).toBe('HOST_SCREEN_NO_DISPLAY')
    for (const [code, status] of [
      ['HELPER_UNAVAILABLE', 'HOST_SCREEN_HELPER_UNAVAILABLE'],
      ['HELPER_RESTART_EXHAUSTED', 'HOST_SCREEN_HELPER_UNAVAILABLE'],
      ['NATIVE_TIMEOUT', 'HOST_SCREEN_HELPER_TIMEOUT'],
      ['PERMISSION_DENIED', 'HOST_SCREEN_UNAVAILABLE'],
    ] as const) {
      const service = windowsService({})
      service.checkPermissions = async () => { throw Object.assign(new Error('failed'), { code }) }
      expect(await probe(service)).toBe(status)
    }
  })

  it('names the application bundle or the starting program that macOS asks about', () => {
    expect(macosGrantHolder('/Applications/Orsus.app/Contents/Resources/app.asar.unpacked/node', 'Apple_Terminal'))
      .toEqual({ kind: 'app', path: '/Applications/Orsus.app' })
    expect(macosGrantHolder('/usr/local/bin/node', 'iTerm.app')).toEqual({ kind: 'terminal', name: 'iTerm' })
  })
})
