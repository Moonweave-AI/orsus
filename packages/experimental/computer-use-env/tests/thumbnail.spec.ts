import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { Config, resolveConfig } from '../src/config.ts'
import type { EnvironmentDesktop } from '../src/desktop.ts'
import { buildThumbnailArgv, captureDesktopThumbnail, resolveDesktopThumbnailRequest } from '../src/thumbnail.ts'

function fakePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

function fakeJpeg(width: number, height: number): Buffer {
  // SOI (FF D8) + SOF0 (FF C0) with precision + height + width + EOI (FF D9)
  const buf = Buffer.alloc(14)
  buf[0] = 0xff
  buf[1] = 0xd8
  buf[2] = 0xff
  buf[3] = 0xc0
  buf.writeUInt16BE(8, 4)
  buf[6] = 8
  buf.writeUInt16BE(height, 7)
  buf.writeUInt16BE(width, 9)
  buf[12] = 0xff
  buf[13] = 0xd9
  return buf
}

describe('computer-use-env on-demand framebuffer thumbnails', () => {
  it('resolves explicit 152x95 defaults and validates bounds', () => {
    const config = resolveConfig(Config({}))
    expect(resolveDesktopThumbnailRequest(undefined, config)).toEqual({
      width: 152,
      height: 95,
      format: 'jpeg',
      quality: 70,
    })
    expect(() => resolveDesktopThumbnailRequest({ width: 0 }, config)).toThrow('width')
    expect(() => resolveDesktopThumbnailRequest({ height: 2048 }, config)).toThrow('height')
    expect(() => resolveDesktopThumbnailRequest({ quality: 101 }, config)).toThrow('quality')
  })

  it('builds X11 and Wayland thumbnail capture commands', () => {
    const x11Config = resolveConfig(Config({ display: 'x11' }))
    const spec = resolveDesktopThumbnailRequest(undefined, x11Config)
    expect(buildThumbnailArgv(x11Config, spec)).toEqual([
      'import', '-window', 'root', '-resize', '152x95!', '-quality', '70', 'jpeg:-',
    ])
    expect(buildThumbnailArgv(x11Config, { ...spec, format: 'png' })).toEqual([
      'import', '-window', 'root', '-resize', '152x95!', 'png:-',
    ])

    const waylandConfig = resolveConfig(Config({ display: 'wayland', displayName: 'wayland-1', width: 1280, height: 800 }))
    expect(buildThumbnailArgv(waylandConfig, spec)).toEqual([
      'grim', '-t', 'jpeg', '-q', '70', '-s', '0.119', '-',
    ])
  })

  it('captures and validates JPEG and PNG thumbnails on demand without scheduling timers', async () => {
    const config = resolveConfig(Config({ display: 'x11' }))
    const clock: Clock = {
      now: () => new Date(1_700_000_000_000),
      setTimeout: (cb, ms) => systemClock.setTimeout(cb, ms),
      clearTimeout: (handle) => { systemClock.clearTimeout(handle) },
    }
    const execChecked = vi.fn<EnvironmentDesktop['execChecked']>()
      .mockResolvedValueOnce({ exitCode: 0, stdout: fakeJpeg(152, 95), stderr: '' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: fakePng(152, 95), stderr: '' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: Buffer.from('not-an-image'), stderr: '' })
    const desktop: Pick<EnvironmentDesktop, 'execChecked'> = { execChecked }
    const signal = new AbortController().signal

    const jpeg = await captureDesktopThumbnail(desktop, config, resolveDesktopThumbnailRequest(undefined, config), clock, signal)
    expect(jpeg).toMatchObject({ mimeType: 'image/jpeg', width: 152, height: 95, capturedAt: 1_700_000_000_000 })
    expect(Buffer.from(jpeg.data, 'base64')[0]).toBe(0xff)

    const png = await captureDesktopThumbnail(desktop, config, resolveDesktopThumbnailRequest({ format: 'png' }, config), clock, signal)
    expect(png).toMatchObject({ mimeType: 'image/png', width: 152, height: 95, capturedAt: 1_700_000_000_000 })

    await expect(
      captureDesktopThumbnail(desktop, config, resolveDesktopThumbnailRequest(undefined, config), clock, signal),
    ).rejects.toThrow('JPEG')
    expect(execChecked).toHaveBeenCalledTimes(3)
  })
})
