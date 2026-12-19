/** Pixel mappings follow the delivered screenshot and invalidate independently of AX indices. */
import { expect, it } from 'vitest'
import { CuaCoordinates } from '../src/coordinates.ts'
import { Request } from '../src/protocol.ts'
import type { CuaAppHandle, CuaWindowInfo } from '../src/types.ts'

const handle = 'app' as CuaAppHandle
const window = (width = 640, height = 480, x = 100): CuaWindowInfo => ({
  windowId: 7, pid: 17, appName: 'Fixture', title: 'Window', bounds: { x, y: 200, width, height }, isOnScreen: true, onCurrentSpace: true,
})
const call = (method: string, params: object) => Request.parse({ method, params: { appHandle: handle, windowId: 7, ...params } })

it('maps Retina and downscaled screenshot pixels to the same native point', () => {
  const coordinates = new CuaCoordinates()
  for (const pixels of [{ width: 1280, height: 960 }, { width: 320, height: 240 }]) {
    coordinates.screenshot(handle, 7, window().bounds, pixels)
    for (const method of ['click', 'hover', 'scroll']) {
      const request = call(method, { x: pixels.width / 2, y: pixels.height / 4,
        ...method === 'scroll' ? { deltaLinesX: 0, deltaLinesY: -1 } : {} })
      expect(coordinates.parameters(request)).toMatchObject({ x: 320, y: 120 })
    }
  }
})

it('maps integer ratios after AX observation and keeps endpoint 1000 inside the window', () => {
  const coordinates = new CuaCoordinates()
  coordinates.observe(handle, [window()])
  expect(coordinates.parameters(call('hover', { x: 500, y: 250, relative: true }))).toEqual({ appHandle: handle, windowId: 7, x: 320, y: 120 })
  expect(coordinates.parameters(call('click', { x: 1000, y: 1000, relative: true }))).toMatchObject({ x: 639, y: 479 })
  coordinates.screenshot(handle, 7, window().bounds, { width: 1280, height: 960 })
  expect(coordinates.parameters(call('click', { x: 1000, y: 1000, relative: true }))).toMatchObject({ x: 639, y: 479 })
  expect(coordinates.parameters(call('click', { x: 0, y: 0, relative: true }))).toMatchObject({ x: 0, y: 0 })
})

it('maps both drag endpoints and preserves button, modifiers and snapshot identity', () => {
  const coordinates = new CuaCoordinates()
  coordinates.screenshot(handle, 7, window().bounds, { width: 1280, height: 960 })
  const options = { fromX: 320, fromY: 240, toX: 640, toY: 480, relative: false, snapshotId: 'snapshot', mouseButton: 'right', modifiers: ['shift'] }
  expect(coordinates.parameters(call('drag', options))).toEqual({ appHandle: handle, windowId: 7,
    fromX: 160, fromY: 120, toX: 320, toY: 240, snapshotId: 'snapshot', mouseButton: 'right', modifiers: ['shift'] })
})

it('preserves pixels after movement but requires a new image after resize or close', () => {
  const coordinates = new CuaCoordinates()
  coordinates.screenshot(handle, 7, window().bounds, { width: 1280, height: 960 })
  const request = call('click', { x: 640, y: 480 })
  coordinates.observe(handle, [window(640, 480, -900)])
  expect(coordinates.parameters(request)).toMatchObject({ x: 320, y: 240 })
  coordinates.observe(handle, [window(800, 600)])
  expect(() => coordinates.parameters(request)).toThrow('SCREENSHOT_REQUIRED')
  expect(coordinates.parameters(call('click', { x: 500, y: 500, relative: true }))).toMatchObject({ x: 400, y: 300 })
  coordinates.observe(handle, [])
  expect(() => coordinates.parameters(request)).toThrow('STALE_SNAPSHOT')
})

it('rejects unobserved, empty and out-of-image targets without native dispatch', () => {
  const coordinates = new CuaCoordinates()
  expect(() => coordinates.parameters(call('hover', { x: 1, y: 1 }))).toThrow('STALE_SNAPSHOT')
  coordinates.observe(handle, [window(0, 480)])
  expect(() => coordinates.parameters(call('hover', { x: 0, y: 0, relative: true }))).toThrow('STALE_SNAPSHOT')
  coordinates.observe(handle, [window(640, 0)])
  expect(() => coordinates.parameters(call('hover', { x: 0, y: 0, relative: true }))).toThrow('STALE_SNAPSHOT')
  coordinates.screenshot(handle, 7, window().bounds, { width: 320, height: 240 })
  for (const [x, y] of [[320, 0], [0, 240]]) expect(() => coordinates.parameters(call('click', { x, y }))).toThrow('INVALID_ARGUMENT')
})

it('keeps different application/window mappings independent and leaves element actions unchanged', () => {
  const coordinates = new CuaCoordinates()
  coordinates.observe(handle, [window()])
  coordinates.screenshot(handle, 7, window().bounds, { width: 1280, height: 960 })
  coordinates.screenshot('other' as CuaAppHandle, 7, window(100, 100).bounds, { width: 100, height: 100 })
  expect(coordinates.parameters(call('click', { x: 640, y: 480 }))).toMatchObject({ x: 320, y: 240 })
  const request = Request.parse({ method: 'hover', params: { appHandle: handle, snapshotId: 's', elementIndex: 2 } })
  expect(coordinates.parameters(request)).toEqual(request.params)
})

it('keeps other windows mapped during scoped observations and only removes the scoped closed window', () => {
  const coordinates = new CuaCoordinates()
  coordinates.screenshot(handle, 7, window().bounds, { width: 1280, height: 960 })
  coordinates.observe(handle, [{ ...window(), windowId: 8 }], 8)
  expect(coordinates.parameters(call('click', { x: 640, y: 480 }))).toMatchObject({ x: 320, y: 240 })
  coordinates.observe(handle, [], 8)
  expect(coordinates.parameters(call('click', { x: 640, y: 480 }))).toMatchObject({ x: 320, y: 240 })
  coordinates.observe(handle, [], 7)
  expect(() => coordinates.parameters(call('click', { x: 0, y: 0 }))).toThrow('STALE_SNAPSHOT')
})

it('maps fullDisplay coordinates in absolute pixels and relative thousandths and strips intent', () => {
  const coordinates = new CuaCoordinates()
  expect(() => coordinates.parameters(Request.parse({ method: 'click', params: { x: 10, y: 20 } }))).toThrow('SCREENSHOT_REQUIRED')
  coordinates.screenshotDisplay(undefined, { width: 1440, height: 900 }, { width: 2880, height: 1800 })
  coordinates.screenshotDisplay('ext-2', { width: 1920, height: 1080 }, { width: 1920, height: 1080 })

  expect(coordinates.parameters(Request.parse({
    method: 'click',
    params: { x: 1440, y: 900, intent: 'send' },
  }))).toEqual({ x: 720, y: 450 })

  expect(coordinates.parameters(Request.parse({
    method: 'click',
    params: { displayId: 'ext-2', x: 500, y: 250, relative: true, intent: 'submit' },
  }))).toEqual({ displayId: 'ext-2', x: 960, y: 270 })

  expect(coordinates.parameters(Request.parse({
    method: 'drag',
    params: { fromX: 0, fromY: 0, toX: 1000, toY: 1000, relative: true, intent: 'none' },
  }))).toEqual({ fromX: 0, fromY: 0, toX: 1439, toY: 899 })

  expect(coordinates.parameters(Request.parse({
    method: 'typeText',
    params: { appHandle: handle, text: 'hello', intent: 'send' },
  }))).toEqual({ appHandle: handle, text: 'hello' })

  coordinates.observeDisplay(undefined, { width: 1280, height: 720 })
  expect(() => coordinates.parameters(Request.parse({ method: 'click', params: { x: 10, y: 10 } }))).toThrow('SCREENSHOT_REQUIRED')
  expect(coordinates.parameters(Request.parse({ method: 'click', params: { x: 500, y: 500, relative: true } }))).toEqual({ x: 640, y: 360 })
})

it('rejects pointer coordinates with STALE_SNAPSHOT on display, DPR (scaleFactor), or generation drift', () => {
  const coordinates = new CuaCoordinates()
  coordinates.screenshot(handle, 7, window().bounds, { width: 640, height: 480 }, {
    displayId: 'disp-1',
    scaleFactor: 1,
    generation: 3,
  })
  expect(coordinates.parameters(call('click', { x: 100, y: 100 }), {
    displayId: 'disp-1',
    scaleFactor: 1,
    generation: 3,
  })).toMatchObject({ x: 100, y: 100 })
  expect(() => coordinates.parameters(call('click', { x: 100, y: 100 }), { displayId: 'disp-2' })).toThrow('STALE_SNAPSHOT')
  expect(() => coordinates.parameters(call('click', { x: 100, y: 100 }), { scaleFactor: 2 })).toThrow('STALE_SNAPSHOT')
  expect(() => coordinates.parameters(call('click', { x: 100, y: 100 }), { generation: 4 })).toThrow('STALE_SNAPSHOT')

  coordinates.observe(handle, [window()], undefined, { displayId: 'disp-1', scaleFactor: 2, generation: 3 })
  expect(() => coordinates.parameters(call('click', { x: 100, y: 100 }))).toThrow('STALE_SNAPSHOT')

  coordinates.screenshotDisplay('ext-1', { width: 1440, height: 900 }, { width: 1440, height: 900 }, { scaleFactor: 1, generation: 5 })
  coordinates.observeDisplay('ext-1', { width: 1440, height: 900 }, { scaleFactor: 2, generation: 5 })
  expect(() => coordinates.parameters(Request.parse({ method: 'click', params: { displayId: 'ext-1', x: 10, y: 10 } })))
    .toThrow('STALE_SNAPSHOT')
})
