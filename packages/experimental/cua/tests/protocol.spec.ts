/** Model-authored operation JSON cannot supply host configuration or bypass retained identities. */
import { expect, it } from 'vitest'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import {
  AnnotateResult,
  CapabilitiesResult,
  CUA_METHOD_EFFECTS,
  CUA_METHODS,
  cuaAttestedEffect,
  cuaEffectCarriesContent,
  validateCuaArguments,
  CuaResultMetaSchema,
  NativeOnlyOperations,
  NativeScreenshotResult,
  Request,
  ScreenshotResult,
} from '../src/protocol.ts'

it('allows native focused target inspection without exposing it as a model operation', () => {
  const request = { method: 'inspectDisplayTarget', params: {} }
  expect(NativeOnlyOperations.some(operation => operation.safeParse(request).success)).toBe(true)
  expect(Request.safeParse(request).success).toBe(false)
})

const rejectedRequests: Array<{ reason: string; request: JsonValue }> = [
  { reason: 'raw process ID instead of a selected app handle', request: { method: 'typeText', params: { pid: 17, text: 'hello' } } },
  { reason: 'unknown native method', request: { method: 'shutdown', params: {} } },
  { reason: 'host-owned traversal limit', request: { method: 'getState', params: { appHandle: 'app', maxElements: 1000000 } } },
  { reason: 'extra tool argument', request: { method: 'listApps', params: {}, helperPath: '/untrusted/helper' } },
  { reason: 'element click without an observed snapshot', request: { method: 'click', params: { appHandle: 'app', elementIndex: 0 } } },
  { reason: 'coordinate click without a window', request: { method: 'click', params: { appHandle: 'app', x: 1, y: 2 } } },
  { reason: 'mixed element and coordinate click', request: { method: 'click', params: { appHandle: 'app', snapshotId: 'snapshot', elementIndex: 0, windowId: 23, x: 1, y: 2 } } },
  { reason: 'unsupported modifier', request: { method: 'pressKey', params: { appHandle: 'app', key: 'a', modifiers: ['hyper'] } } },
]

it.each(rejectedRequests)('rejects $reason at operation admission', ({ request }) => {
  expect(Request.safeParse(request).success).toBe(false)
})

it.each([
  '', 'not base64!', 'AQ', 'AQ===', 'AQ==\n', 'A Q==', 'AQ-_', 'AB==', 'AAF=',
])('rejects noncanonical screenshot base64 %j', (data) => {
  expect(ScreenshotResult.safeParse({
    mimeType: 'image/png', data, pixelWidth: 1, pixelHeight: 1, windowId: 23,
    bounds: { x: 0, y: 0, width: 10, height: 10 }, coordinateSpace: 'screenshot-pixels',
  }).success).toBe(false)
})

it.each([
  { mimeType: 'application/octet-stream' }, { pixelWidth: 0 }, { pixelHeight: -1 }, { windowId: 0 },
  { bounds: { x: 0, y: 0, width: 0, height: 10 } }, { coordinateSpace: 'screen-pixels' },
])('retains screenshot metadata validation for %j', (invalid) => {
  expect(ScreenshotResult.safeParse({
    mimeType: 'image/png', data: 'AQ==', pixelWidth: 1, pixelHeight: 1, windowId: 23,
    bounds: { x: 0, y: 0, width: 10, height: 10 }, coordinateSpace: 'screenshot-pixels', ...invalid,
  }).success).toBe(false)
})

it('accepts disclosure options without accepting host traversal limits', () => {
  const params = { appHandle: 'app', includeMenus: true, details: false }
  expect(Request.parse({ method: 'getState', params })).toEqual({ method: 'getState', params })
  expect(Request.safeParse({ method: 'getState', params: { ...params, details: 'all' } }).success).toBe(false)
  expect(Request.safeParse({ method: 'getState', params: { ...params, maxDepth: 100 } }).success).toBe(false)
})

it.each([
  { appHandle: 'app', snapshotId: 'snapshot', elementIndex: 0 },
  { appHandle: 'app', windowId: 23, x: 1, y: 2 },
])('accepts a hover target %j without button input', (params) => {
  expect(Request.parse({ method: 'hover', params })).toEqual({ method: 'hover', params })
  for (const extra of [{ mouseButton: 'left' }, { clickCount: 1 }, { modifiers: ['shift'] }, { useSystemPointer: 'yes' }]) {
    expect(Request.safeParse({ method: 'hover', params: { ...params, ...extra } }).success).toBe(false)
  }
})

it.each([
  { appHandle: 'app', elementIndex: 0 },
  { appHandle: 'app', x: 1, y: 2 },
  { appHandle: 'app', snapshotId: 'snapshot', elementIndex: 0, windowId: 23, x: 1, y: 2 },
])('rejects incomplete or mixed hover targets %j', (params) => {
  expect(Request.safeParse({ method: 'hover', params }).success).toBe(false)
})

it.each(['click', 'hover', 'scroll', 'drag'])('validates integer thousandths for %s', (method) => {
  const params = { appHandle: 'app', windowId: 7, relative: true,
    ...method === 'drag' ? { fromX: 0, fromY: 0, toX: 1000, toY: 1000 } : { x: 0, y: 1000 },
    ...method === 'scroll' ? { deltaLinesX: 0, deltaLinesY: -1 } : {},
  }
  expect(Request.safeParse({ method, params }).success).toBe(true)
  for (const value of [-1, 1001, 0.5]) {
    expect(Request.safeParse({ method, params: { ...params, [method === 'drag' ? 'toX' : 'x']: value } }).success).toBe(false)
  }
})

it('accepts fullDisplay operations without an appHandle and validates relative display thousandths', () => {
  expect(Request.safeParse({ method: 'screenshot', params: {} }).success).toBe(true)
  expect(Request.safeParse({ method: 'screenshot', params: { displayId: 'main' } }).success).toBe(true)
  expect(Request.safeParse({ method: 'click', params: { x: 120, y: 80, intent: 'submit' } }).success).toBe(true)
  expect(Request.safeParse({ method: 'click', params: { displayId: 'main', x: 500, y: 500, relative: true } }).success).toBe(true)
  expect(Request.safeParse({ method: 'click', params: { x: 1001, y: 0, relative: true } }).success).toBe(false)
  expect(Request.safeParse({ method: 'drag', params: { fromX: 10, fromY: 20, toX: 30, toY: 40, intent: 'none' } }).success).toBe(true)
  expect(Request.safeParse({ method: 'drag', params: { fromX: 0, fromY: 0, toX: 1000, toY: 1000, relative: true } }).success).toBe(true)
  expect(Request.safeParse({ method: 'scroll', params: { x: 50, y: 60, deltaLinesX: 0, deltaLinesY: -2 } }).success).toBe(true)
  expect(Request.safeParse({ method: 'scroll', params: { x: 500, y: 500, relative: true, deltaLinesX: 1, deltaLinesY: 0 } }).success).toBe(true)
  expect(Request.safeParse({ method: 'typeText', params: { text: 'hello', intent: 'send' } }).success).toBe(true)
  expect(Request.safeParse({ method: 'pressKey', params: { key: 'Return', modifiers: ['command'], intent: 'send' } }).success).toBe(true)
  expect(Request.safeParse({ method: 'screenshot', params: { displayId: '' } }).success).toBe(false)
})

it.each(['send', 'submit', 'delete', 'publish', 'pay', 'none'] as const)('accepts intent %s on all committing input methods', (intent) => {
  expect(Request.safeParse({ method: 'click', params: { appHandle: 'app', snapshotId: 's', elementIndex: 0, intent } }).success).toBe(true)
  expect(Request.safeParse({ method: 'typeText', params: { appHandle: 'app', text: 'hi', intent } }).success).toBe(true)
  expect(Request.safeParse({ method: 'pressKey', params: { appHandle: 'app', key: 'Return', intent } }).success).toBe(true)
  expect(Request.safeParse({ method: 'setValue', params: { appHandle: 'app', snapshotId: 's', elementIndex: 0, value: 'v', intent } }).success).toBe(true)
  expect(Request.safeParse({ method: 'paste', params: { appHandle: 'app', text: 'hi', intent } }).success).toBe(true)
  expect(Request.safeParse({ method: 'drag', params: { appHandle: 'app', windowId: 7, fromX: 1, fromY: 2, toX: 3, toY: 4, intent } }).success).toBe(true)
  expect(Request.safeParse({ method: 'performSecondaryAction', params: { appHandle: 'app', snapshotId: 's', elementIndex: 0, action: 'AXPress', intent } }).success).toBe(true)
})

it('rejects invalid intent values', () => {
  expect(Request.safeParse({ method: 'click', params: { appHandle: 'app', snapshotId: 's', elementIndex: 0, intent: 'buy' } }).success).toBe(false)
  expect(Request.safeParse({ method: 'typeText', params: { appHandle: 'app', text: 'x', intent: '' } }).success).toBe(false)
})

it('validates annotate marks and result metadata schemas', () => {
  const marks = [{ x: 10, y: 20, w: 120, h: 36, label: 'Send button', n: 1 }]
  expect(Request.parse({ method: 'annotate', params: { marks } })).toEqual({ method: 'annotate', params: { marks } })
  expect(AnnotateResult.parse({ marks })).toEqual({ marks })
  expect(Request.safeParse({ method: 'annotate', params: { marks: [{ x: 0, y: 0, w: -1, h: 10, label: 'Bad', n: 1 }] } }).success).toBe(false)
  expect(Request.safeParse({ method: 'annotate', params: { marks: [{ x: 0, y: 0, w: 10, h: 10, label: 'Bad', n: 0 }] } }).success).toBe(false)
  expect(Request.safeParse({ method: 'annotate', params: { marks: [{ x: 0, y: 0, w: 10, h: 10, label: '', n: 1 }] } }).success).toBe(false)
  expect(Request.safeParse({ method: 'annotate', params: { marks, extra: true } }).success).toBe(false)

  expect(CapabilitiesResult.safeParse({
    platform: 'macos', permissions: { accessibility: true, screenRecording: true },
    sessionLocked: false, methods: ['getCapabilities', 'annotate'], coordinateSpace: 'screenshot-pixels', browser: false, fullDisplay: true,
  }).success).toBe(true)
  expect(CapabilitiesResult.safeParse({
    platform: 'macos', permissions: { accessibility: true, screenRecording: true },
    sessionLocked: false, methods: ['getCapabilities'], coordinateSpace: 'screenshot-pixels', browser: false,
  }).success).toBe(false)

  expect(NativeScreenshotResult.safeParse({
    mimeType: 'image/png', data: 'AQ==', pixelWidth: 2880, pixelHeight: 1800,
    displayId: 'display-1', scaleFactor: 2,
    bounds: { x: 0, y: 0, width: 1440, height: 900 }, coordinateSpace: 'display-points',
  }).success).toBe(true)

  expect(CuaResultMetaSchema.parse({
    method: 'click',
    marks: [{ kind: 'target', bounds: { x: 10, y: 20, w: 40, h: 20 }, label: 'Send' }],
    tier: 1,
    intent: 'send',
    frameAttachmentId: 'att-1',
  })).toMatchObject({ method: 'click', tier: 1, intent: 'send', frameAttachmentId: 'att-1' })
})

it('assigns an effect to every model-submittable method and nothing else', () => {
  expect([...CUA_METHODS].sort()).toEqual(Request.options.map(option => option.shape.method.value).sort())
  expect(Object.isFrozen(CUA_METHOD_EFFECTS)).toBe(true)
  expect(CUA_METHOD_EFFECTS).toMatchObject({
    getCapabilities: 'metadata', annotate: 'metadata', screenshot: 'observe', getState: 'observe', getApp: 'launch',
    activate: 'focus', show: 'focus', hover: 'pointer-move', scroll: 'pointer-move', click: 'input', pressKey: 'input',
  })
})

it('attests metadata and observation as read and every other effect, or an unknown method, as write', () => {
  expect(['getCapabilities', 'annotate', 'listApps', 'findApps', 'getState', 'listWindows', 'screenshot']
    .map(method => cuaAttestedEffect({ method }))).toEqual(Array(7).fill('read'))
  expect(['getApp', 'activate', 'hover', 'click', 'typeText', 'shutdown'].map(method => cuaAttestedEffect({ method })))
    .toEqual(Array(6).fill('write'))
  expect(cuaAttestedEffect(undefined)).toBe('write')
  expect(cuaEffectCarriesContent('metadata')).toBe(false)
  expect(cuaEffectCarriesContent('observe')).toBe(true)
})

it('names the real method for a mistaken one and lists the valid methods', () => {
  const result = validateCuaArguments({ method: 'getAXState', params: { appHandle: 'app' } })
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.message).toContain('"getAXState" is not a cua method. Use getState.')
  expect(result.message).toContain(CUA_METHODS.join(', '))
})

it('names the parameter a method does not accept and what it takes', () => {
  const result = validateCuaArguments({ method: 'pressKey', params: { appHandle: 'app', windowId: 3, key: 'a' } })
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.message).toContain('windowId is not accepted')
  expect(result.message).toMatch(/pressKey takes appHandle, key, modifiers/)
  expect(validateCuaArguments({ method: 'pressKey', params: { appHandle: 'app', key: 'a' } }).ok).toBe(true)
})

it.each([
  ['a coordinate and the button', { x: 1001, y: 5, relative: true, mouseButton: 'primary' },
    'params.x: Too big: expected number to be <=1000; params.mouseButton: Invalid option: expected one of "left"|"right"|"middle". '],
  ['a forgotten window', { windowId: undefined, x: 10, y: 10 }, 'params.windowId: Invalid input: expected number, received undefined. '],
  ['an unknown name', { x: 10, y: 10, button: 'right' }, 'button is not accepted in params. '],
  ['a click count that no form allows', { x: 10, y: 10, clickCount: 3 },
    'params.clickCount: Invalid input: expected 1 or params.clickCount: Invalid input: expected 2. '],
])('names %s of a click', (_case, given, problems) => {
  const result = validateCuaArguments({ method: 'click', params: { appHandle: 'app', windowId: 3, ...given } })
  expect(result).toEqual({ ok: false, message: expect.stringContaining(`Invalid arguments for cua click: ${problems}`) as string })
})

it.each([
  ['one coordinate out of range', { x: 1001, y: 0, relative: true }, 'params.x: Too big: expected number to be <=1000. '],
  ['both coordinates out of range', { x: 1001, y: 1002, relative: true },
    'params.x: Too big: expected number to be <=1000; params.y: Too big: expected number to be <=1000. '],
  ['a text instead of true or false', { x: 10, y: 10, relative: 'true' },
    'params.relative: Invalid input: expected false or params.relative: Invalid input: expected true. '],
  ['no coordinates', {}, 'params.x: Invalid input: expected number, received undefined; params.y: Invalid input: expected number, received undefined. '],
])('names exactly what is wrong for %s', (_case, given, problems) => {
  for (const method of ['hover', 'click']) {
    const result = validateCuaArguments({ method, params: { appHandle: 'app', snapshotId: 'state', windowId: 3, ...given } })
    expect(result).toEqual({ ok: false, message: expect.stringContaining(`Invalid arguments for cua ${method}: ${problems}`) as string })
  }
})
