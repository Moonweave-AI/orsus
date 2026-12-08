/** JSON validation shared by model tool admission and the native object facade. */
import { Buffer } from 'node:buffer'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import type { CuaAppHandle, CuaSnapshotId } from './types.ts'

const id = z.number().int().positive().max(2 ** 32 - 1)
const pid = z.number().int().positive().max(2 ** 31 - 1)
const point = z.number().nonnegative()
const relativePoint = z.number().int().min(0).max(1000)
const app = { appHandle: z.string().min(1) }
const pointer = { mouseButton: z.enum(['left', 'right', 'middle']).optional(),
  modifiers: z.array(z.enum(['command', 'control', 'option', 'shift', 'fn'])).optional() }
const window = { ...app, windowId: id }
const snapshot = { ...app, snapshotId: z.string().min(1), elementIndex: z.number().int().nonnegative() }
const shortTarget = {
  ...app,
  snapshotId: z.string().min(1).optional(),
  targetId: z.string().min(1).describe('Stable short ID from a compressed accessibility tree, such as "btn_a1b2".'),
}
const coordinate = { ...window, snapshotId: z.string().min(1).optional(), x: point, y: point }
const absoluteCoordinate = { ...coordinate, relative: z.literal(false).optional().describe('Omitted or false uses pixels in the latest screenshot returned by this tool.') }
const relativeCoordinate = { ...coordinate, relative: z.literal(true).describe('Use integer thousandths of the window width and height, from 0 to 1000.'), x: relativePoint, y: relativePoint }
const bounds = z.object({
  x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative(),
})
const operation = <M extends string, S extends z.ZodRawShape>(method: M, params: S) => z.object({
  method: z.literal(method), params: z.object(params).strict(),
}).strict()
// Native responses are byte-bounded before parsing. Exact re-encoding also rejects
// whitespace, missing padding and nonzero pad bits without a recursive regex.
const imageBase64 = z.string().min(1).refine(value => Buffer.from(value, 'base64').toString('base64') === value, {
  message: 'Expected canonical base64 image data',
})

/** Model-submittable operation parameters; Host resource fields and private continuations are separate. */
export const Request = z.discriminatedUnion('method', [
  operation('getCapabilities', {}), operation('listApps', {}),
  operation('findApps', { query: z.string().min(1, 'Expected a non-empty search string').regex(/\S/, 'Expected a non-empty search string') }),
  operation('getApp', { selector: z.string().min(1) }),
  operation('activate', app),
  operation('show', { ...app, windowId: id.optional() }),
  operation('listWindows', app),
  operation('getState', { ...app, windowId: id.optional(),
    includeMenus: z.boolean().optional().describe('Expand menu contents; omitted or false shows menu-bar entries only.'),
    details: z.boolean().optional().describe('Include identifiers, global-point bounds and complete action names.'),
    compressed: z.boolean().optional().describe('Return the token-compressed short-ID accessibility tree as `tree`.'),
  }),
  z.object({ method: z.literal('hover'), params: z.union([
    z.object(snapshot).strict(),
    z.object(shortTarget).strict(),
    z.object(absoluteCoordinate).strict(),
    z.object(relativeCoordinate).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('click'), params: z.union([
    z.object({ ...snapshot, ...pointer, clickCount: z.union([z.literal(1), z.literal(2)]).optional() }).strict(),
    z.object({ ...shortTarget, ...pointer, clickCount: z.union([z.literal(1), z.literal(2)]).optional() }).strict(),
    z.object({ ...absoluteCoordinate, ...pointer, clickCount: z.union([z.literal(1), z.literal(2)]).optional() }).strict(),
    z.object({ ...relativeCoordinate, ...pointer, clickCount: z.union([z.literal(1), z.literal(2)]).optional() }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('setValue'), params: z.union([
    z.object({ ...snapshot, value: z.string() }).strict(),
    z.object({ ...shortTarget, value: z.string() }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('selectText'), params: z.union([
    z.object({ ...snapshot, text: z.string().min(1), prefix: z.string().optional(), suffix: z.string().optional(),
      selectionType: z.enum(['text', 'cursor_before', 'cursor_after']).optional() }).strict(),
    z.object({ ...shortTarget, text: z.string().min(1), prefix: z.string().optional(), suffix: z.string().optional(),
      selectionType: z.enum(['text', 'cursor_before', 'cursor_after']).optional() }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('performSecondaryAction'), params: z.union([
    z.object({ ...snapshot, action: z.string().min(1) }).strict(),
    z.object({ ...shortTarget, action: z.string().min(1) }).strict(),
  ]) }).strict(),
  operation('typeText', { ...app, text: z.string() }),
  operation('paste', { ...app, text: z.string(), format: z.enum(['text', 'html']).optional() }),
  operation('pressKey', { ...app, key: z.string().min(1), modifiers: z.array(z.enum(['command', 'control', 'option', 'shift', 'fn'])).optional() }),
  z.object({ method: z.literal('scroll'), params: z.union([
    z.object({ ...absoluteCoordinate,
      deltaLinesX: z.number().int().min(-10).max(10), deltaLinesY: z.number().int().min(-10).max(10) }).strict(),
    z.object({ ...relativeCoordinate,
      deltaLinesX: z.number().int().min(-10).max(10), deltaLinesY: z.number().int().min(-10).max(10) }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('drag'), params: z.union([
    z.object({ ...window, ...pointer, snapshotId: z.string().min(1).optional(), relative: z.literal(false).optional(),
      fromX: point, fromY: point, toX: point, toY: point }).strict(),
    z.object({ ...window, ...pointer, snapshotId: z.string().min(1).optional(), relative: z.literal(true),
      fromX: relativePoint, fromY: relativePoint, toX: relativePoint, toY: relativePoint }).strict(),
  ]) }).strict(),
  operation('screenshot', window),
])

/** Resource parameters supplied by the Host, never accepted from model tool arguments. */
export const NativeResourceParameters = {
  getState: z.object({ maxElements: z.number().int().min(1).max(10000), maxDepth: z.number().int().min(1).max(100) }).strict(),
  drag: z.object({ durationMs: z.number().int().min(1).max(5000), steps: z.number().int().min(1).max(240) }).strict(),
  paste: z.object({ maxClipboardBytes: z.number().int().min(1024), pasteReadTimeoutMs: z.number().int().min(1).max(2 ** 31 - 1),
    maxElements: z.number().int().min(1).max(10000), maxDepth: z.number().int().min(1).max(100),
  }).strict(),
  findApps: z.object({ maxAppMatches: z.number().int().min(1).max(1000) }).strict(),
}
/** Executor-only continuation after application consent; absent from the model Request union. */
export const NativeOnlyOperations = [operation('launchApp', app)] as const

/** Process identity returned only after a successful app selection. */
export const AppResult = z.object({
  appHandle: z.string().min(1).transform(value => value as CuaAppHandle), pid, name: z.string(), bundleId: z.string().optional(),
})
/** Running application records from the helper. */
export const AppsResult = z.array(z.object({ pid, name: z.string(), bundleId: z.string().optional() }))
/** Installed application matches keep running and stopped records distinct. */
export const FoundAppsResult = z.array(z.intersection(z.object({ id: z.string().min(1), displayName: z.string(), path: z.string().min(1) }),
  z.discriminatedUnion('isRunning', [z.object({ isRunning: z.literal(true), pid }), z.object({ isRunning: z.literal(false) })])))
/** Current windows and their global point bounds. */
export const WindowsResult = z.array(z.object({
  windowId: id, pid, appName: z.string(), title: z.string(), bounds,
  isOnScreen: z.boolean(), onCurrentSpace: z.boolean().nullable(),
}))
/** Observed state with window and process identity for stale-target rejection. */
export const StateResult = z.object({
  appHandle: z.string().min(1).transform(value => value as CuaAppHandle),
  pid, windowId: id.nullable(),
  focusedWindowId: id.nullable().optional(),
  snapshotId: z.string().min(1).transform(value => value as CuaSnapshotId),
  tree: z.string(), windows: WindowsResult, truncated: z.boolean(),
  compressedTree: z.string().optional(),
  stateHash: z.string().min(1).optional(),
})
/** Original native PNG and window-point geometry before Host image preparation. */
export const NativeScreenshotResult = z.object({
  mimeType: z.literal('image/png'), data: imageBase64, pixelWidth: id, pixelHeight: id, windowId: id,
  bounds: bounds.extend({ width: z.number().positive(), height: z.number().positive() }), coordinateSpace: z.literal('window-points'),
})
/** Encoded model-request image; default input coordinates use these pixel dimensions. */
export const ScreenshotResult = NativeScreenshotResult.extend({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']), coordinateSpace: z.literal('screenshot-pixels'),
})
/** Permissions are reported without opening system permission dialogs. */
export const CapabilitiesResult = z.object({
  platform: z.string(), permissions: z.object({ accessibility: z.boolean(), screenRecording: z.boolean() }),
  sessionLocked: z.boolean().nullable(),
  methods: z.array(z.string()), coordinateSpace: z.literal('screenshot-pixels'), browser: z.literal(false),
})
const unverifiedAction = z.object({
  dispatched: z.literal(true),
  verified: z.literal(false),
})
const verifiedAction = z.object({
  dispatched: z.literal(true),
  verified: z.literal(true),
  stateChanged: z.boolean(),
  diffSummary: z.string().min(1),
  stateHash: z.string().min(1).optional(),
})
/** Action dispatch result: unverified native delivery, or diff-verified outcome with state change summary. */
export const ActionResult = z.discriminatedUnion('verified', [unverifiedAction, verifiedAction])
const hoverFields = { hoverRoute: z.enum(['accessibility', 'system-pointer']), systemPointerMoved: z.boolean() }
/** Hover reports whether the selected route moved the user's system pointer. */
export const HoverResult = z.discriminatedUnion('verified', [
  unverifiedAction.extend(hoverFields),
  verifiedAction.extend(hoverFields),
])
const showFields = { windowId: id.nullable(), foregroundChanged: z.boolean().nullable() }
/** Background restoration dispatch and sampled foreground changes; null means the observation was unavailable. */
export const ShowResult = z.discriminatedUnion('verified', [
  unverifiedAction.extend(showFields),
  verifiedAction.extend(showFields),
])

/**
 * Build the provider-compatible JSON Schema for the `cua` model tool (`type: 'object'` at the top level without
 * top-level `oneOf`/`anyOf`/`allOf`/`enum`/`const`/`not`, which OpenAI rejects).
 * @returns flat-root JSON Schema object describing `{ method, params }`.
 */
export function cuaToolParameters(): Record<string, JsonValue> {
  const methods: string[] = []
  const paramBranches: JsonValue[] = []
  for (const option of Request.options) {
    const branch = z.record(z.string(), z.json()).parse(z.toJSONSchema(option))
    const props = typeof branch.properties === 'object' && branch.properties !== null && !Array.isArray(branch.properties)
      ? branch.properties
      : {}
    const methodSchema = typeof props.method === 'object' && props.method !== null && !Array.isArray(props.method)
      ? props.method
      : {}
    if (typeof methodSchema.const === 'string') methods.push(methodSchema.const)
    if (props.params !== undefined) {
      if (typeof props.params === 'object' && props.params !== null && !Array.isArray(props.params)) {
        const { $schema: _schema, ...rest } = props.params
        paramBranches.push(rest)
      } else {
        paramBranches.push(props.params)
      }
    }
  }
  return {
    type: 'object',
    properties: {
      method: {
        type: 'string',
        enum: methods,
        description: 'Computer-use operation name.',
      },
      params: {
        anyOf: paramBranches,
        description: 'Operation parameters matching the selected method.',
      },
    },
    required: ['method', 'params'],
    additionalProperties: false,
  }
}
