import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { describe, expect, it, vi } from 'vitest'
import { connectHostDesktop, probeHostDesktopAvailability, type HostScreenServiceLike } from '../src/host-desktop.ts'
import { FrameMailbox } from '../src/mailbox.ts'
import type { ViewFrame } from '../src/types.ts'

function createManualClock(nowMs: number): Clock {
  return {
    now: () => new Date(nowMs),
    setTimeout: (cb, ms) => systemClock.setTimeout(cb, ms),
    clearTimeout: (handle) => { systemClock.clearTimeout(handle) },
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
})
