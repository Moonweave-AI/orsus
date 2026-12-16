/**
 * Pure presentation model for Computer Use step frame cards and consecutive browser/computer tool groups.
 * Derives exclusively from raw Session `ToolCallBlock` events and persisted `CuaResultMeta` — zero ephemeral
 * host-presenter side state and zero imports from experimental CUA packages.
 * @module @moonweaveai/orsus-client-ui-tool/client/tool/models/cua-step-frame-model
 */

import type { AttachmentId, ImageAttachmentRef, ImageMediaType } from '@moonweaveai/orsus-attachment'
import type { ToolCallBlock } from '@moonweaveai/orsus-client-ui-chat/client'
import type {
  ComputerDockFocusFrameDetail, CuaStepMark, CuaSurfaceKind,
} from '../../contract/slots.ts'

export type {
  ComputerDockBackToLiveDetail, ComputerDockFocusFrameDetail, CuaStepMark, CuaSurfaceKind,
} from '../../contract/slots.ts'

/** DOM event dispatched when the user asks to focus a historical CUA step frame in the Computer Dock. */
export const COMPUTER_DOCK_FOCUS_FRAME_EVENT = 'orsus:computer-dock:focus-frame' as const

/** DOM event dispatched when the user returns the Computer Dock from a step frame back to live view. */
export const COMPUTER_DOCK_BACK_TO_LIVE_EVENT = 'orsus:computer-dock:back-to-live' as const

/** High-impact intent recorded in persisted `CuaResultMeta`. */
export type CuaStepIntent = 'send' | 'submit' | 'delete' | 'publish' | 'pay' | 'none'

/** Pure step frame model rendered by {@link CuaStepFrameCard}. */
export interface CuaStepFrameModel {
  readonly callId: string
  readonly toolName: string
  readonly surface: CuaSurfaceKind
  readonly method: string
  readonly targetApp?: string | undefined
  readonly targetLabel?: string | undefined
  readonly marks: readonly CuaStepMark[]
  readonly tier?: 1 | 2 | 3 | undefined
  readonly intent?: CuaStepIntent | undefined
  readonly frameAttachmentId?: string | undefined
  readonly frameAttachment?: ImageAttachmentRef | undefined
  readonly verified?: boolean | undefined
  readonly timestamp?: number | undefined
}

/** One entry in a sequence grouped by {@link groupComputerToolSteps}. */
export type ComputerStepGroupEntry<T> =
  | { readonly kind: 'item'; readonly item: T }
  | { readonly kind: 'group'; readonly surface: CuaSurfaceKind; readonly items: readonly T[] }

const IMAGE_MEDIA_TYPES: ReadonlySet<ImageMediaType> = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
])

const VALID_INTENTS: ReadonlySet<CuaStepIntent> = new Set([
  'send', 'submit', 'delete', 'publish', 'pay', 'none',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readPositiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function isImageMediaType(value: string): value is ImageMediaType {
  return IMAGE_MEDIA_TYPES.has(value as ImageMediaType)
}

function isStepIntent(value: string): value is CuaStepIntent {
  return VALID_INTENTS.has(value as CuaStepIntent)
}

function parseArgsJson(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined || raw === '') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : undefined
  } catch (error) {
    // Incomplete or non-JSON argument strings degrade cleanly to persisted result metadata.
    void error
    return undefined
  }
}

function parseResultJson(content: readonly { type: string; text?: string }[]): Record<string, unknown> | undefined {
  for (const part of content) {
    if (part.type !== 'text' || typeof part.text !== 'string') continue
    try {
      const parsed: unknown = JSON.parse(part.text)
      if (isRecord(parsed)) return parsed
    } catch (error) {
      // Plain text lines are ignored when looking for structured CUA JSON output.
      void error
    }
  }
  return undefined
}

function parseMarks(value: unknown): CuaStepMark[] {
  if (!Array.isArray(value)) return []
  const marks: CuaStepMark[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const kind = item['kind']
    if (kind !== 'annotate' && kind !== 'target' && kind !== 'drag') continue
    const bounds = item['bounds']
    if (!isRecord(bounds)) continue
    const x = readFiniteNumber(bounds['x'])
    const y = readFiniteNumber(bounds['y'])
    const w = readFiniteNumber(bounds['w'])
    const h = readFiniteNumber(bounds['h'])
    const label = readNonEmptyString(item['label'])
    if (x === undefined || y === undefined || w === undefined || h === undefined || label === undefined) continue
    const n = readPositiveInt(item['n'])
    marks.push({
      kind,
      bounds: { x, y, w, h },
      label,
      ...(n === undefined ? {} : { n }),
    })
  }
  return marks
}

function extractFirstImageRef(content: readonly unknown[]): ImageAttachmentRef | undefined {
  for (const part of content) {
    if (!isRecord(part) || part['type'] !== 'image') continue
    const attachment = part['attachment']
    if (!isRecord(attachment)) continue
    const attachmentId = readNonEmptyString(attachment['attachmentId'])
    const mediaType = readNonEmptyString(attachment['mediaType'])
    const bytes = readPositiveInt(attachment['bytes'])
    const width = readPositiveInt(attachment['width'])
    const height = readPositiveInt(attachment['height'])
    if (
      attachmentId === undefined
      || mediaType === undefined
      || !isImageMediaType(mediaType)
      || bytes === undefined
      || width === undefined
      || height === undefined
    ) continue
    const name = readNonEmptyString(attachment['name'])
    return {
      attachmentId: attachmentId as AttachmentId,
      mediaType,
      bytes,
      width,
      height,
      ...(name === undefined ? {} : { name }),
    }
  }
  return undefined
}

function normalizeMethodName(toolName: string, explicitMethod: string | undefined): string {
  if (explicitMethod !== undefined) return explicitMethod
  const browserMatch = /^(?:mcp__[^_]+__)?browser[._](.+)$/iu.exec(toolName)
  if (browserMatch?.[1] !== undefined) return browserMatch[1]
  const cuaMatch = /^(?:cua|computer|screen|desktop)[._](.+)$/iu.exec(toolName)
  if (cuaMatch?.[1] !== undefined) return cuaMatch[1]
  return toolName
}

/**
 * Classify a wire tool name into `'browser'`, `'computer'`, or `null`.
 * `web_search` and `web_fetch` remain standard web tools (`null`).
 * @param toolName - Wire tool name.
 * @returns Matching computer surface kind, or `null` for non-CUA tools.
 */
export function classifyComputerSurface(toolName: string): CuaSurfaceKind | null {
  const lower = toolName.toLowerCase()
  if (lower === 'web_search' || lower === 'web_fetch') return null
  if (
    lower === 'browser'
    || lower.startsWith('browser_')
    || lower.startsWith('browser.')
    || lower.includes('__browser_')
    || /^mcp__[^_]*playwright__/iu.test(lower)
    || /^mcp__[^_]*browser__/iu.test(lower)
  ) {
    return 'browser'
  }
  if (
    lower === 'cua'
    || lower.startsWith('cua_')
    || lower.startsWith('cua.')
    || lower === 'computer'
    || lower.startsWith('computer_')
    || lower.startsWith('computer.')
    || lower.startsWith('screen_')
    || lower.startsWith('desktop_')
  ) {
    return 'computer'
  }
  return null
}

/**
 * Derive a pure {@link CuaStepFrameModel} from a settled tool call block and persisted `CuaResultMeta`.
 * Returns `null` while preparing/running, on error, or when the call is neither a CUA/browser tool nor
 * carrying persisted `CuaResultMeta`.
 * @param toolName - Wire tool name.
 * @param block - Current tool call block.
 * @returns Step frame model, or `null` when unavailable.
 */
export function cuaStepFrameModel(toolName: string, block: ToolCallBlock): CuaStepFrameModel | null {
  if (!('kind' in block) || block.isError) return null
  const meta = isRecord(block.meta) ? block.meta : undefined
  const surfaceFromTool = classifyComputerSurface(toolName)

  const hasPersistedCuaMeta = meta !== undefined
    && typeof meta['method'] === 'string'
    && Array.isArray(meta['marks'])

  if (surfaceFromTool === null && !hasPersistedCuaMeta) return null

  const args = parseArgsJson(block.call?.argsRaw)
  const payload = parseResultJson(block.content)
  const frameAttachment = extractFirstImageRef(block.content)

  const explicitMethod = readNonEmptyString(meta?.['method'])
    ?? readNonEmptyString(args?.['method'])
    ?? readNonEmptyString(args?.['action'])
    ?? readNonEmptyString(payload?.['method'])
  const method = normalizeMethodName(toolName, explicitMethod)

  const metaSurface = meta?.['surface'] === 'browser' || meta?.['surface'] === 'computer'
    ? meta['surface']
    : undefined
  const surface: CuaSurfaceKind = surfaceFromTool ?? metaSurface ?? 'computer'

  const marks = parseMarks(meta?.['marks'])
  const rawTier = meta?.['tier']
  const tier: 1 | 2 | 3 | undefined = rawTier === 1 || rawTier === 2 || rawTier === 3 ? rawTier : undefined

  const rawIntent = readNonEmptyString(meta?.['intent'])
  const intent: CuaStepIntent | undefined = rawIntent !== undefined && isStepIntent(rawIntent) ? rawIntent : undefined

  const frameAttachmentId = readNonEmptyString(meta?.['frameAttachmentId']) ?? frameAttachment?.attachmentId

  const targetApp = readNonEmptyString(meta?.['targetApp'])
    ?? readNonEmptyString(meta?.['app'])
    ?? readNonEmptyString(args?.['appHandle'])
    ?? readNonEmptyString(args?.['app'])
    ?? readNonEmptyString(payload?.['app'])

  const targetLabel = readNonEmptyString(meta?.['targetLabel'])
    ?? readNonEmptyString(meta?.['label'])
    ?? marks[0]?.label
    ?? readNonEmptyString(args?.['label'])
    ?? readNonEmptyString(args?.['selector'])
    ?? readNonEmptyString(args?.['url'])
    ?? readNonEmptyString(args?.['target'])
    ?? readNonEmptyString(args?.['key'])
    ?? readNonEmptyString(payload?.['url'])
    ?? readNonEmptyString(payload?.['title'])

  const verified = typeof meta?.['verified'] === 'boolean'
    ? meta['verified']
    : typeof payload?.['verified'] === 'boolean'
      ? payload['verified']
      : undefined

  return {
    callId: block.callId,
    toolName,
    surface,
    method,
    ...(targetApp === undefined ? {} : { targetApp }),
    ...(targetLabel === undefined ? {} : { targetLabel }),
    marks,
    ...(tier === undefined ? {} : { tier }),
    ...(intent === undefined ? {} : { intent }),
    ...(frameAttachmentId === undefined ? {} : { frameAttachmentId }),
    ...(frameAttachment === undefined ? {} : { frameAttachment }),
    ...(verified === undefined ? {} : { verified }),
    timestamp: block.time,
  }
}

/**
 * Build a minimal {@link ImageAttachmentRef} suitable for session-authorized image loaders when a persisted
 * `CuaResultMeta` supplies `frameAttachmentId` without duplicating an inline image content block.
 * @param model - Step frame model.
 * @returns Concrete `ImageAttachmentRef`, or `null` when no frame attachment exists.
 */
export function resolveFrameAttachmentRef(model: CuaStepFrameModel): ImageAttachmentRef | null {
  if (model.frameAttachment !== undefined) return model.frameAttachment
  if (model.frameAttachmentId === undefined) return null
  return {
    attachmentId: model.frameAttachmentId as AttachmentId,
    mediaType: 'image/png',
    bytes: 1,
    width: 1280,
    height: 800,
  }
}

/**
 * Build the focus-frame payload dispatched to the Computer Dock when inspecting a step frame.
 * @param model - Step frame model.
 * @param sessionId - Optional owning session id.
 * @returns Focus detail for the Computer Dock.
 */
export function buildFocusFrameDetail(
  model: CuaStepFrameModel,
  sessionId?: string,
): ComputerDockFocusFrameDetail {
  return {
    ...(sessionId === undefined ? {} : { sessionId }),
    callId: model.callId,
    surface: model.surface,
    method: model.method,
    ...(model.frameAttachmentId === undefined ? {} : { frameAttachmentId: model.frameAttachmentId }),
    marks: model.marks,
    ...(model.targetApp === undefined ? {} : { targetApp: model.targetApp }),
    ...(model.targetLabel === undefined ? {} : { targetLabel: model.targetLabel }),
    ...(model.timestamp === undefined ? {} : { timestamp: model.timestamp }),
  }
}

/**
 * Collapse consecutive browser or computer tool entries into readable summary groups while preserving order
 * and leaving all other entries untouched.
 * @param entries - Ordered sequence of tool entries.
 * @param classify - Pure classifier mapping each entry to `'browser' | 'computer' | null`.
 * @param minGroupSize - Minimum consecutive run length to collapse (defaults to `1`).
 * @returns Grouped sequence combining collapsed computer/browser runs and passthrough items.
 */
export function groupComputerToolSteps<T>(
  entries: readonly T[],
  classify: (entry: T) => CuaSurfaceKind | null,
  minGroupSize = 1,
): ComputerStepGroupEntry<T>[] {
  const result: ComputerStepGroupEntry<T>[] = []
  let activeSurface: CuaSurfaceKind | null = null
  let buffer: T[] = []

  const flush = (): void => {
    if (buffer.length === 0) return
    if (activeSurface !== null && buffer.length >= minGroupSize) {
      result.push({ kind: 'group', surface: activeSurface, items: buffer })
    } else {
      for (const item of buffer) result.push({ kind: 'item', item })
    }
    activeSurface = null
    buffer = []
  }

  for (const entry of entries) {
    const surface = classify(entry)
    if (surface === null) {
      flush()
      result.push({ kind: 'item', item: entry })
      continue
    }
    if (activeSurface === surface) {
      buffer.push(entry)
    } else {
      flush()
      activeSurface = surface
      buffer = [entry]
    }
  }
  flush()
  return result
}
