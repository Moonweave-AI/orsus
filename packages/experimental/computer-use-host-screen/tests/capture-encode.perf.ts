/**
 * Keyless latency diagnostic measuring full-display capture, WebP/JPEG/PNG encoding,
 * and zero-recapture zoom crop latency from the bounded in-memory frame cache.
 */

import { performance } from 'node:perf_hooks'
import { DisplayId } from '@moonweaveai/orsus-experimental-screen-session/types'
import { encodeImageBuffer, FakeHostScreenDriver, HostScreenFrameCache } from '../src/index.ts'

async function runDiagnostic(): Promise<void> {
  const displayId = DisplayId('perf-display')
  const driver = new FakeHostScreenDriver({
    displays: [{
      id: displayId,
      name: '1080p Fixture',
      bounds: { x: 0, y: 0, width: 960, height: 540 },
      scaleFactor: 2,
      primary: true,
    }],
    layers: [
      { windowId: 1, ownerPid: 100, displayId, rect: { x: 40, y: 40, width: 400, height: 300 }, color: { r: 64, g: 128, b: 192 } },
      { windowId: 2, ownerPid: 9999, displayId, rect: { x: 0, y: 0, width: 960, height: 48 }, color: { r: 255, g: 0, b: 255 } },
    ],
  })

  const captureStart = performance.now()
  const captured = await driver.captureDisplay({
    displayId,
    excludedPids: [9999],
    format: 'png',
  })
  const captureMs = Number((performance.now() - captureStart).toFixed(2))

  const webpStart = performance.now()
  const webp = await encodeImageBuffer(captured.bytes, 'webp', 82)
  const webpMs = Number((performance.now() - webpStart).toFixed(2))

  const jpegStart = performance.now()
  const jpeg = await encodeImageBuffer(captured.bytes, 'jpeg', 82)
  const jpegMs = Number((performance.now() - jpegStart).toFixed(2))

  const cache = new HostScreenFrameCache(2, 'webp', 82)
  cache.put({
    displayId: captured.displayId,
    bytes: captured.bytes,
    mimeType: captured.mimeType,
    pixelWidth: captured.pixelWidth,
    pixelHeight: captured.pixelHeight,
    scaleFactor: captured.scaleFactor,
    bounds: captured.bounds,
    capturedAt: captured.capturedAt,
  })

  const cropStart = performance.now()
  const crop = await cache.crop(String(displayId), {
    x: 80,
    y: 80,
    width: 320,
    height: 240,
    coordinateSpace: 'display-points',
  })
  const cropMs = Number((performance.now() - cropStart).toFixed(2))

  const report = {
    dimensions: `${captured.pixelWidth}x${captured.pixelHeight}`,
    excludedWindowCount: captured.excludedWindowCount,
    captureCount: driver.captureCount,
    timingsMs: {
      captureFixturePng: captureMs,
      encodeWebpQ82: webpMs,
      encodeJpegQ82: jpegMs,
      zeroRecaptureZoomCrop640x480Webp: cropMs,
    },
    sizesBytes: {
      png: captured.bytes.byteLength,
      webp: webp.bytes.byteLength,
      jpeg: jpeg.bytes.byteLength,
      cropWebp: crop.bytes.byteLength,
    },
  }
  console.log(JSON.stringify(report, null, 2))
}

await runDiagnostic()
