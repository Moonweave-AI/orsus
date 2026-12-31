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
const displayId = z.string().min(1).describe('Optional display identifier for fullDisplay operations; omit to use the active display.')
const displayScope = { displayId: displayId.optional() }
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
const displayAbsoluteCoordinate = {
  ...displayScope, x: point, y: point,
  relative: z.literal(false).optional().describe('Omitted or false uses pixels in the latest display screenshot returned by this tool (requires fullDisplay).'),
}
const displayRelativeCoordinate = {
  ...displayScope, x: relativePoint, y: relativePoint,
  relative: z.literal(true).describe('Use integer thousandths of the display width and height, from 0 to 1000 (requires fullDisplay).'),
}
const bounds = z.object({
  x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative(),
})

/** Model-declared committing intent attached to input actions for `cua/before-action` guards and persisted metadata. */
export const CuaActionIntentSchema = z.enum(['send', 'submit', 'delete', 'publish', 'pay', 'none'])

const intentField = {
  intent: CuaActionIntentSchema.optional().describe('Declare whenever this input commits an action ("send", "submit", "delete", "publish", "pay", or "none").'),
}

/** One numbered callout mark drawn by `annotate` without dispatching OS input. */
export const CuaAnnotateMarkSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
  label: z.string().min(1),
  n: z.number().int().positive(),
}).strict()

/** Result of `annotate`: echoes drawn marks without dispatching OS input. */
export const AnnotateResult = z.object({
  marks: z.array(CuaAnnotateMarkSchema),
})

/** One target or annotation mark persisted in `cua` step-frame result metadata. */
export const CuaResultMarkSchema = z.object({
  kind: z.enum(['annotate', 'target', 'drag']),
  bounds: z.object({
    x: z.number(),
    y: z.number(),
    w: z.number().nonnegative(),
    h: z.number().nonnegative(),
  }),
  label: z.string(),
  n: z.number().int().positive().optional(),
})

/** Input delivery tier recorded on persisted `cua` step-frame result metadata (`1` = AX, `2` = process event, `3` = HID/display). */
export const CuaDeliveryTierSchema = z.union([z.literal(1), z.literal(2), z.literal(3)])

/** Replayable step-frame metadata projected onto persisted `tool/result` and `tool/ptc-dispatch` events. */
export const CuaResultMetaSchema = z.object({
  method: z.string().min(1),
  marks: z.array(CuaResultMarkSchema),
  tier: CuaDeliveryTierSchema.optional(),
  intent: CuaActionIntentSchema.optional(),
  frameAttachmentId: z.string().min(1).optional(),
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
    z.object(displayAbsoluteCoordinate).strict(),
    z.object(displayRelativeCoordinate).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('click'), params: z.union([
    z.object({ ...snapshot, ...pointer, ...intentField, clickCount: z.union([z.literal(1), z.literal(2)]).optional() }).strict(),
    z.object({ ...shortTarget, ...pointer, ...intentField, clickCount: z.union([z.literal(1), z.literal(2)]).optional() }).strict(),
    z.object({ ...absoluteCoordinate, ...pointer, ...intentField, clickCount: z.union([z.literal(1), z.literal(2)]).optional() }).strict(),
    z.object({ ...relativeCoordinate, ...pointer, ...intentField, clickCount: z.union([z.literal(1), z.literal(2)]).optional() }).strict(),
    z.object({
      ...displayAbsoluteCoordinate, ...pointer, ...intentField,
      clickCount: z.union([z.literal(1), z.literal(2)]).optional(),
    }).strict(),
    z.object({
      ...displayRelativeCoordinate, ...pointer, ...intentField,
      clickCount: z.union([z.literal(1), z.literal(2)]).optional(),
    }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('setValue'), params: z.union([
    z.object({ ...snapshot, value: z.string(), ...intentField }).strict(),
    z.object({ ...shortTarget, value: z.string(), ...intentField }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('selectText'), params: z.union([
    z.object({ ...snapshot, text: z.string().min(1), prefix: z.string().optional(), suffix: z.string().optional(),
      selectionType: z.enum(['text', 'cursor_before', 'cursor_after']).optional() }).strict(),
    z.object({ ...shortTarget, text: z.string().min(1), prefix: z.string().optional(), suffix: z.string().optional(),
      selectionType: z.enum(['text', 'cursor_before', 'cursor_after']).optional() }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('performSecondaryAction'), params: z.union([
    z.object({ ...snapshot, action: z.string().min(1), ...intentField }).strict(),
    z.object({ ...shortTarget, action: z.string().min(1), ...intentField }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('typeText'), params: z.union([
    z.object({ ...app, text: z.string(), ...intentField }).strict(),
    z.object({ ...displayScope, text: z.string(), ...intentField }).strict(),
  ]) }).strict(),
  operation('paste', { ...app, text: z.string(), format: z.enum(['text', 'html']).optional(), ...intentField }),
  z.object({ method: z.literal('pressKey'), params: z.union([
    z.object({ ...app, key: z.string().min(1), modifiers: z.array(z.enum(['command', 'control', 'option', 'shift', 'fn'])).optional(), ...intentField }).strict(),
    z.object({ ...displayScope, key: z.string().min(1), modifiers: z.array(z.enum(['command', 'control', 'option', 'shift', 'fn'])).optional(), ...intentField }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('scroll'), params: z.union([
    z.object({ ...snapshot,
      deltaLinesX: z.number().int().min(-50).max(50).optional().describe('Horizontal scroll lines (negative = left, positive = right). Defaults to 0.'),
      deltaLinesY: z.number().int().min(-50).max(50).optional().describe('Vertical scroll lines (negative = down, positive = up). Defaults to -3 when both deltas are omitted.') }).strict(),
    z.object({ ...shortTarget,
      deltaLinesX: z.number().int().min(-50).max(50).optional().describe('Horizontal scroll lines (negative = left, positive = right). Defaults to 0.'),
      deltaLinesY: z.number().int().min(-50).max(50).optional().describe('Vertical scroll lines (negative = down, positive = up). Defaults to -3 when both deltas are omitted.') }).strict(),
    z.object({ ...absoluteCoordinate,
      deltaLinesX: z.number().int().min(-50).max(50).optional().describe('Horizontal scroll lines (negative = left, positive = right). Defaults to 0.'),
      deltaLinesY: z.number().int().min(-50).max(50).optional().describe('Vertical scroll lines (negative = down, positive = up). Defaults to -3 when both deltas are omitted.') }).strict(),
    z.object({ ...relativeCoordinate,
      deltaLinesX: z.number().int().min(-50).max(50).optional().describe('Horizontal scroll lines (negative = left, positive = right). Defaults to 0.'),
      deltaLinesY: z.number().int().min(-50).max(50).optional().describe('Vertical scroll lines (negative = down, positive = up). Defaults to -3 when both deltas are omitted.') }).strict(),
    z.object({ ...window, snapshotId: z.string().min(1).optional(),
      deltaLinesX: z.number().int().min(-50).max(50).optional().describe('Horizontal scroll lines (negative = left, positive = right). Defaults to 0.'),
      deltaLinesY: z.number().int().min(-50).max(50).optional().describe('Vertical scroll lines (negative = down, positive = up). Defaults to -3 when both deltas are omitted.') }).strict(),
    z.object({ ...displayAbsoluteCoordinate,
      deltaLinesX: z.number().int().min(-50).max(50).optional().describe('Horizontal scroll lines (negative = left, positive = right). Defaults to 0.'),
      deltaLinesY: z.number().int().min(-50).max(50).optional().describe('Vertical scroll lines (negative = down, positive = up). Defaults to -3 when both deltas are omitted.') }).strict(),
    z.object({ ...displayRelativeCoordinate,
      deltaLinesX: z.number().int().min(-50).max(50).optional().describe('Horizontal scroll lines (negative = left, positive = right). Defaults to 0.'),
      deltaLinesY: z.number().int().min(-50).max(50).optional().describe('Vertical scroll lines (negative = down, positive = up). Defaults to -3 when both deltas are omitted.') }).strict(),
    z.object({ ...displayScope,
      deltaLinesX: z.number().int().min(-50).max(50).optional().describe('Horizontal scroll lines (negative = left, positive = right). Defaults to 0.'),
      deltaLinesY: z.number().int().min(-50).max(50).optional().describe('Vertical scroll lines (negative = down, positive = up). Defaults to -3 when both deltas are omitted.') }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('drag'), params: z.union([
    z.object({ ...window, ...pointer, ...intentField, snapshotId: z.string().min(1).optional(), relative: z.literal(false).optional(),
      fromX: point, fromY: point, toX: point, toY: point }).strict(),
    z.object({ ...window, ...pointer, ...intentField, snapshotId: z.string().min(1).optional(), relative: z.literal(true),
      fromX: relativePoint, fromY: relativePoint, toX: relativePoint, toY: relativePoint }).strict(),
    z.object({ ...displayScope, ...pointer, ...intentField, relative: z.literal(false).optional(),
      fromX: point, fromY: point, toX: point, toY: point }).strict(),
    z.object({ ...displayScope, ...pointer, ...intentField, relative: z.literal(true),
      fromX: relativePoint, fromY: relativePoint, toX: relativePoint, toY: relativePoint }).strict(),
  ]) }).strict(),
  z.object({ method: z.literal('screenshot'), params: z.union([
    z.object(window).strict(),
    z.object(displayScope).strict(),
  ]) }).strict(),
  operation('annotate', {
    marks: z.array(CuaAnnotateMarkSchema).describe('Numbered overlay callout marks drawn with labels; dispatches no OS input.'),
  }),
])

/** Method name of every model-submittable `cua` operation. */
export type CuaRequestMethod = z.infer<typeof Request>['method']

/**
 * What a model-submittable `cua` method does to the desktop.
 * `metadata` returns driver facts or draws overlay marks; `observe` returns desktop or page content; `launch` may start an
 * application; `focus` raises an application or window; `pointer-move` moves the pointer or scrolls without activating a control;
 * `input` clicks, drags, types, pastes, or sets values.
 */
export type CuaMethodEffect = 'metadata' | 'observe' | 'launch' | 'focus' | 'pointer-move' | 'input'

/**
 * Effect of every {@link Request} method. The `satisfies` clause makes a method without an entry, or an entry without a
 * method, a compile error. Trust labeling, effect attestation, and approval classification all derive from this map.
 */
export const CUA_METHOD_EFFECTS = Object.freeze({
  getCapabilities: 'metadata',
  annotate: 'metadata',
  listApps: 'observe',
  findApps: 'observe',
  getState: 'observe',
  listWindows: 'observe',
  screenshot: 'observe',
  getApp: 'launch',
  activate: 'focus',
  show: 'focus',
  hover: 'pointer-move',
  scroll: 'pointer-move',
  click: 'input',
  drag: 'input',
  typeText: 'input',
  pressKey: 'input',
  paste: 'input',
  setValue: 'input',
  performSecondaryAction: 'input',
  selectText: 'input',
} as const satisfies Record<CuaRequestMethod, CuaMethodEffect>)

/** Every model-submittable `cua` method, in declaration order of {@link CUA_METHOD_EFFECTS}. */
export const CUA_METHODS: readonly CuaRequestMethod[] = Object.freeze(Object.keys(CUA_METHOD_EFFECTS) as CuaRequestMethod[])

/**
 * Look up the effect of a `cua` method name.
 * @param method - candidate method name from untrusted tool arguments.
 * @returns the effect, or undefined when the name is not a `cua` method.
 */
export function cuaMethodEffect(method: unknown): CuaMethodEffect | undefined {
  return typeof method === 'string' && Object.hasOwn(CUA_METHOD_EFFECTS, method)
    ? CUA_METHOD_EFFECTS[method as CuaRequestMethod]
    : undefined
}

/**
 * Whether results of a method carry desktop or page content a model may be steered by.
 * @param effect - the method effect.
 * @returns false only for `metadata`, whose results are driver facts and overlay echoes.
 */
export function cuaEffectCarriesContent(effect: CuaMethodEffect): boolean {
  return effect !== 'metadata'
}

/**
 * Effect attestation of a `cua` call for `ctx.tools.attestEffect`.
 * @param args - model tool arguments.
 * @returns `read` for `metadata` and `observe` methods; `write` for every other effect and for any unrecognized method.
 */
export function cuaAttestedEffect(args: unknown): 'read' | 'write' {
  const method = typeof args === 'object' && args !== null && 'method' in args ? args.method : undefined
  const effect = cuaMethodEffect(method)
  return effect === 'metadata' || effect === 'observe' ? 'read' : 'write'
}

const CUA_METHOD_HINTS: Readonly<Record<string, CuaRequestMethod>> = {
  getaxstate: 'getState', getaxtree: 'getState', axstate: 'getState', gettree: 'getState', getwindowstate: 'getState', snapshot: 'getState',
  type: 'typeText', input: 'typeText', keypress: 'pressKey', key: 'pressKey', press: 'pressKey', pressKeys: 'pressKey',
  doubleclick: 'click', rightclick: 'click', tap: 'click', mouseclick: 'click', move: 'hover', mousemove: 'hover', open: 'getApp',
  launch: 'getApp', launchapp: 'getApp', listdisplays: 'screenshot', capture: 'screenshot', takescreenshot: 'screenshot',
  focus: 'activate', setvalues: 'setValue', fill: 'setValue', listapplications: 'listApps', getwindows: 'listWindows',
}

function methodHint(method: string): CuaRequestMethod | undefined {
  const key = method.toLowerCase()
  const exact = CUA_METHODS.find(candidate => candidate.toLowerCase() === key)
  return exact ?? CUA_METHOD_HINTS[key]
}

/** Parameter names the method accepts, collected across its parameter variants. */
function acceptedParameters(method: CuaRequestMethod): readonly string[] {
  const names = new Set<string>()
  for (const option of Request.options) {
    if (option.shape.method.value !== method) continue
    const params = option.shape.params
    const variants = params instanceof z.ZodUnion ? params.options : [params]
    for (const variant of variants) {
      if (variant instanceof z.ZodObject) for (const name of Object.keys(variant.shape)) names.add(name)
    }
  }
  return [...names]
}

/**
 * Parameter variants closest to the caller's arguments: those that refuse the fewest given names, then those with the
 * fewest fixed values, such as `relative: false`, that differ, then those with the fewest problems.
 * @param variants - problems of each variant of a failed union.
 * @returns the closest variants, in schema order.
 */
export function closestVariants(variants: readonly (readonly z.core.$ZodIssue[])[]): readonly (readonly z.core.$ZodIssue[])[] {
  const distances = [
    (issues: readonly z.core.$ZodIssue[]) => issues.flatMap(issue => issue.code === 'unrecognized_keys' ? issue.keys : []).length,
    (issues: readonly z.core.$ZodIssue[]) => issues.filter(issue => issue.code === 'invalid_value' && issue.values.length === 1).length,
    (issues: readonly z.core.$ZodIssue[]) => issues.length,
  ]
  return distances.reduce((candidates, distance) => {
    const shortest = Math.min(...candidates.map(distance))
    return candidates.filter(issues => distance(issues) === shortest)
  }, variants)
}

/**
 * Problems of a refused request, with those of every parameter variant of its method. Zod alone reports a single variant
 * when that one has nothing but unknown names, although another may be closer.
 * @param method - method of the request.
 * @param params - its refused parameters.
 * @param issues - what {@link Request} reported.
 * @returns the reported problems, with one union problem for the parameters.
 */
export function requestProblems(method: unknown, params: unknown, issues: readonly z.core.$ZodIssue[]): readonly z.core.$ZodIssue[] {
  const variants = Request.options.find(option => option.shape.method.value === method)?.shape.params
  if (!(variants instanceof z.ZodUnion) || issues.every(issue => issue.path[0] !== 'params')) return issues
  return [...issues.filter(issue => issue.path[0] !== 'params'), {
    code: 'invalid_union', path: ['params'], message: 'Invalid input', input: params,
    errors: variants.options.map(variant => variant.safeParse(params).error?.issues ?? []),
  }]
}

/** Problems of the closest parameter variants; `or` separates variants that are equally close. */
function issueLines(issues: readonly z.core.$ZodIssue[], prefix: readonly PropertyKey[] = []): readonly string[] {
  return issues.flatMap((issue): readonly string[] => {
    const path = [...prefix, ...issue.path].map(String).join('.') || 'arguments'
    if (issue.code === 'invalid_union') {
      const forms = new Set(closestVariants(issue.errors).map(closest => issueLines(closest, [...prefix, ...issue.path]).join('; ')))
      return [forms.size === 0 ? `${path}: ${issue.message}` : [...forms].join(' or ')]
    }
    if (issue.code === 'unrecognized_keys') return [`${issue.keys.join(', ')} ${issue.keys.length === 1 ? 'is' : 'are'} not accepted in ${path}`]
    return [`${path}: ${issue.message}`]
  })
}

/** Outcome of {@link validateCuaArguments}. */
export type CuaArgumentValidation =
  | { readonly ok: true; readonly request: z.infer<typeof Request> }
  | { readonly ok: false; readonly message: string }

/**
 * Validate model `cua` arguments with the {@link Request} schema before any approval is requested.
 * @param args - model tool arguments.
 * @returns the parsed request, or a message naming the problem and the valid methods or parameters.
 */
export function validateCuaArguments(args: unknown): CuaArgumentValidation {
  const method = typeof args === 'object' && args !== null && 'method' in args ? args.method : undefined
  const params = typeof args === 'object' && args !== null && 'params' in args ? args.params : undefined
  if (cuaMethodEffect(method) === undefined) {
    const hint = typeof method === 'string' ? methodHint(method) : undefined
    const given = typeof method === 'string' ? `"${method}"` : 'a missing method'
    return {
      ok: false,
      message: `${given} is not a cua method.${hint === undefined ? '' : ` Use ${hint}.`} Valid methods: ${CUA_METHODS.join(', ')}.`,
    }
  }
  const parsed = Request.safeParse(args)
  if (parsed.success) return { ok: true, request: parsed.data }
  const checked = method as CuaRequestMethod
  const accepted = acceptedParameters(checked)
  return {
    ok: false,
    message: `Invalid arguments for cua ${checked}: ${issueLines(requestProblems(method, params, parsed.error.issues)).join('; ')}. ${checked} takes ${accepted.length === 0 ? 'no parameters' : accepted.join(', ')} under params.`,
  }
}

/** Resource parameters supplied by the Host, never accepted from model tool arguments. */
export const NativeResourceParameters = {
  getState: z.object({ maxElements: z.number().int().min(1).max(10000), maxDepth: z.number().int().min(1).max(100) }).strict(),
  drag: z.object({ durationMs: z.number().int().min(1).max(5000), steps: z.number().int().min(1).max(240) }).strict(),
  paste: z.object({ maxClipboardBytes: z.number().int().min(1024), pasteReadTimeoutMs: z.number().int().min(1).max(2 ** 31 - 1),
    maxElements: z.number().int().min(1).max(10000), maxDepth: z.number().int().min(1).max(100),
  }).strict(),
  findApps: z.object({ maxAppMatches: z.number().int().min(1).max(1000) }).strict(),
}
const syntheticEventTag = z.string().regex(/^0x[0-9a-fA-F]{1,16}$/)
const captureFormat = z.enum(['png', 'jpeg', 'webp'])

/** Executor-only continuations and host-screen driver RPCs; absent from the model Request union. */
export const NativeOnlyOperations = [
  operation('launchApp', app),
  operation('listDisplays', {}),
  operation('displayUnderPointer', {}),
  operation('captureDisplay', {
    displayId: displayId.optional(),
    excludedPids: z.array(pid).optional(),
    format: captureFormat.optional(),
    quality: z.number().min(1).max(100).optional(),
    maxCachedFrames: z.number().int().min(1).max(32).optional(),
  }),
  operation('cropLastFrame', {
    displayId: displayId.optional(),
    x: point,
    y: point,
    width: z.number().positive(),
    height: z.number().positive(),
    coordinateSpace: z.enum(['pixels', 'display-points']).optional(),
    format: captureFormat.optional(),
    quality: z.number().min(1).max(100).optional(),
  }),
  operation('getDisplayReconfigurationCount', {}),
  operation('inspectDisplayTarget', {
    x: point.optional(),
    y: point.optional(),
    displayId: displayId.optional(),
    excludedPids: z.array(pid).optional(),
  }),
  operation('dispatchDisplayInput', {
    displayId: displayId.optional(),
    action: z.enum(['click', 'drag', 'scroll', 'hover', 'typeText', 'pressKey', 'setValue']),
    x: point.optional(),
    y: point.optional(),
    fromX: point.optional(),
    fromY: point.optional(),
    toX: point.optional(),
    toY: point.optional(),
    ...pointer,
    clickCount: z.union([z.literal(1), z.literal(2)]).optional(),
    deltaLinesX: z.number().int().min(-50).max(50).optional(),
    deltaLinesY: z.number().int().min(-50).max(50).optional(),
    text: z.string().optional(),
    value: z.string().optional(),
    key: z.string().min(1).optional(),
    durationMs: z.number().int().min(1).max(5000).optional(),
    steps: z.number().int().min(1).max(240).optional(),
    preferredTier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    syntheticEventTag: syntheticEventTag.optional(),
  }),
  operation('releaseHeldInputs', {
    syntheticEventTag: syntheticEventTag.optional(),
  }),
  operation('startPersonMonitor', {
    syntheticEventTag: syntheticEventTag.optional(),
    maxQueuedEvents: z.number().int().min(1).max(4096).optional(),
  }),
  operation('stopPersonMonitor', {}),
  operation('pollPersonEvents', {
    maxEvents: z.number().int().min(1).max(4096).optional(),
  }),
  operation('checkScreenPermissions', {}),
] as const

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
/** Original native PNG and window- or display-point geometry before Host image preparation. */
export const NativeScreenshotResult = z.object({
  mimeType: z.literal('image/png'), data: imageBase64, pixelWidth: id, pixelHeight: id,
  windowId: id.optional(),
  displayId: z.string().min(1).optional(),
  scaleFactor: z.number().positive().optional(),
  bounds: bounds.extend({ width: z.number().positive(), height: z.number().positive() }),
  coordinateSpace: z.enum(['window-points', 'display-points']),
})
/** Encoded model-request image; default input coordinates use these pixel dimensions. */
export const ScreenshotResult = NativeScreenshotResult.extend({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']), coordinateSpace: z.literal('screenshot-pixels'),
})
/** Permissions and capabilities reported without opening system permission dialogs. */
export const CapabilitiesResult = z.object({
  platform: z.string(), permissions: z.object({ accessibility: z.boolean(), screenRecording: z.boolean() }),
  sessionLocked: z.boolean().nullable(),
  methods: z.array(z.string()), coordinateSpace: z.literal('screenshot-pixels'), browser: z.literal(false),
  fullDisplay: z.boolean(),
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

const CUA_METHOD_DESCRIPTIONS: Readonly<Record<CuaRequestMethod, string>> = {
  getCapabilities: 'Inspect available computer-use capabilities, platform, and permissions.',
  listApps: 'List currently running desktop applications.',
  findApps: 'Search installed and running applications by name.',
  getApp: 'Select or launch an application by name, bundle id, or PID and return an appHandle.',
  activate: 'Bring an application to the foreground.',
  show: 'Restore or raise an application window.',
  listWindows: 'List visible windows and bounds for a selected appHandle.',
  getState: 'Read the accessibility tree and window list for a selected appHandle.',
  hover: 'Move the pointer over an accessibility element or coordinate.',
  click: 'Click an accessibility element or coordinate (supports mouseButton, clickCount, modifiers, intent).',
  setValue: 'Set the value of an accessibility text control by targetId or elementIndex.',
  selectText: 'Select text inside an accessibility text control.',
  performSecondaryAction: 'Invoke a named secondary accessibility action on a control.',
  typeText: 'Type text into the focused control of an app or the active display.',
  paste: 'Paste text or HTML into the focused control of an app.',
  pressKey: 'Press a key with optional modifiers in an app or on the active display.',
  scroll: 'Scroll at a coordinate, element, window center, or display center. deltaLinesY < 0 scrolls down (defaults to -3); deltaLinesX defaults to 0.',
  drag: 'Drag the pointer from (fromX, fromY) to (toX, toY).',
  screenshot: 'Capture a screenshot of a window (with appHandle + windowId) or the full display (without appHandle).',
  annotate: 'Draw numbered non-acting overlay callout marks on screen.',
}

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
    const methodName = typeof methodSchema.const === 'string' ? methodSchema.const : undefined
    if (methodName !== undefined) methods.push(methodName)
    if (props.params !== undefined) {
      if (typeof props.params === 'object' && props.params !== null && !Array.isArray(props.params)) {
        const { $schema: _schema, ...rest } = props.params
        const description = methodName !== undefined && Object.hasOwn(CUA_METHOD_DESCRIPTIONS, methodName)
          ? `${methodName}: ${CUA_METHOD_DESCRIPTIONS[methodName as CuaRequestMethod]}`
          : undefined
        paramBranches.push(description === undefined ? rest : { ...rest, description })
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
