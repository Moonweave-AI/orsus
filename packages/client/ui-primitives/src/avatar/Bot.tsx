/** Agent face from open-bot-avatar, with stable id/digest-driven identity, safe declarative SVG, and Orsus BrandMark. */
import { createContext, createElement, useContext, useEffect, useId, useMemo, useRef, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { examples, renderAvatarSvg, type AvatarDefinition } from 'open-bot-avatar'
import { mountAvatar, type MountedAvatar } from 'open-bot-avatar/dom'
import { OrsusMark } from '../OrsusMark.tsx'
import { getAnimeAvatarById, type AnimeActivity, type AnimeAvatarDef } from './anime-avatar.tsx'
import { Portrait, drawingImage } from './still-face.tsx'
import css from '../kit/kit.module.css'

/** Agent states the avatar library animates; `online` and `none` render as idle. */
export type BotState = 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'done'

/** Color scheme the agent body palette follows. */
export type LabTheme = 'dark' | 'light'

/** Supplies the active color scheme to agent faces; without a provider the document theme decides. */
export const LabThemeContext = createContext<LabTheme | null>(null)

function readDocTheme(): LabTheme {
  return document.body.hasAttribute('data-ds-dark-theme') || document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

function subscribeDocTheme(onStoreChange: () => void): () => void {
  const observer = new MutationObserver(onStoreChange)
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => { observer.disconnect() }
}

/**
 * Read the color scheme for agent faces.
 * @returns the provided scheme, else `'dark'` when `document.body[data-ds-dark-theme]` or
 * `document.documentElement[data-theme="dark"]` is active, else `'light'`.
 */
export function useLabTheme(): LabTheme {
  const provided = useContext(LabThemeContext)
  const docTheme = useSyncExternalStore(subscribeDocTheme, readDocTheme)
  return provided ?? docTheme
}

/** Identifier of one curated bot silhouette preset. */
export type BotShapeId =
  | 'controller'
  | 'barbell'
  | 'mug'
  | 'lightbulb'
  | 'chat'
  | 'sprout'
  | 'watering-can'
  | 'visor'
  | 'orb'
  | 'crown'

/** Identifier of one curated dual-theme bot color preset. */
export type BotColorId =
  | 'violet'
  | 'sky'
  | 'teal'
  | 'amber'
  | 'lavender'
  | 'slate'
  | 'emerald'
  | 'coral'
  | 'rose'
  | 'indigo'

/** One curated bot silhouette preset selectable when creating or editing an agent. */
export interface BotShapePreset {
  readonly id: BotShapeId
  readonly def: AvatarDefinition
}

/** One curated dual-theme bot body color preset. */
export interface BotColorPreset {
  readonly id: BotColorId
  readonly dark: string
  readonly light: string
}

/** Persisted v1 avatar asset reference binding an opaque asset id to a verified SHA-256 digest. */
export interface AvatarAssetRef {
  readonly version: 1
  readonly assetId: string
  readonly sha256: string
  readonly fallbackTint?: BotColorId | undefined
}

const CUSTOM_SHAPES: readonly AvatarDefinition[] = [
  {
    version: 1,
    id: 'visor',
    name: 'Visor',
    body: {
      path: 'M24 24C34 18 66 18 76 24C87 31 90 45 89 60C88 74 79 82 64 83C55 84 45 84 36 83C21 82 12 74 11 60C10 45 13 31 24 24Z',
    },
    eyes: { x: 50, y: 46, spacing: 18, scale: 1.15 },
  },
  {
    version: 1,
    id: 'orb',
    name: 'Orb',
    body: {
      path: 'M50 14C71 14 86 29 86 50C86 71 71 86 50 86C29 86 14 71 14 50C14 29 29 14 50 14Z',
    },
    eyes: { x: 50, y: 47, spacing: 15, scale: 1.15 },
  },
  {
    version: 1,
    id: 'crown',
    name: 'Crown',
    body: {
      path: 'M20 30L32 18L50 27L68 18L80 30C88 38 89 54 86 69C83 80 71 84 50 84C29 84 17 80 14 69C11 54 12 38 20 30Z',
    },
    eyes: { x: 50, y: 50, spacing: 16, scale: 1.1 },
  },
]

/** All 10 curated bot silhouette presets (7 built-in open-bot-avatar characters + 3 custom silhouettes). */
export const BOT_PRESETS: readonly BotShapePreset[] = [
  ...examples.map(def => ({ id: def.id as BotShapeId, def })),
  ...CUSTOM_SHAPES.map(def => ({ id: def.id as BotShapeId, def })),
]

/** All 10 curated dual-theme bot color presets (indices 0..6 preserve the default palette order). */
export const BOT_COLOR_PRESETS: readonly BotColorPreset[] = [
  { id: 'violet', dark: '#c695ff', light: '#874cc9' },
  { id: 'sky', dark: '#81aee8', light: '#3d6da3' },
  { id: 'teal', dark: '#00bebf', light: '#007778' },
  { id: 'amber', dark: '#caa66a', light: '#846630' },
  { id: 'lavender', dark: '#b3a3d6', light: '#716392' },
  { id: 'slate', dark: '#a4abba', light: '#646b78' },
  { id: 'emerald', dark: '#6fc79a', light: '#2c7a56' },
  { id: 'coral', dark: '#ff8b7b', light: '#c84b39' },
  { id: 'rose', dark: '#f490b8', light: '#be3b70' },
  { id: 'indigo', dark: '#8da2ff', light: '#4659c7' },
]

const SHAPE_BY_ID = new Map<string, BotShapePreset>(BOT_PRESETS.map(preset => [preset.id, preset]))
const COLOR_BY_ID = new Map<string, BotColorPreset>(BOT_COLOR_PRESETS.map(preset => [preset.id, preset]))
const FALLBACK_SHAPE = SHAPE_BY_ID.get('orb') as BotShapePreset
const FALLBACK_COLOR = COLOR_BY_ID.get('slate') as BotColorPreset
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const SAFE_ASSET_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

/** Default 7 body colors indexed by stable seed hash when no explicit avatar preset is stored. */
const DEFAULT_COLOR_COUNT = 7

/** Named lab and default workspace agents keep fixed default body colors when no immutable seed id is supplied. */
const FIXED_BODY: Record<string, number> = { Scout: 5, Atlas: 3, Ledger: 0, Quill: 2, Nova: 1, Echo: 4, Sage: 6, Relay: 1, Pixel: 4 }

const hash = (s: string): number => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h }

/**
 * Validate whether a string is a lowercase 64-hex SHA-256 digest.
 * @param value - Candidate digest string.
 * @returns true when the digest is strictly 64 lowercase hex characters.
 */
export function isValidAvatarDigest(value: string): boolean {
  return SHA256_HEX.test(value)
}

/**
 * Encode a verified v1 avatar asset reference into compact persisted form (`v1:<assetId>:<sha256>[:<tint>]`).
 * @param ref - Structured asset reference with a safe opaque id and 64-hex SHA-256 digest.
 * @returns Compact persisted string suitable for `profileSchema.avatar` (<= 256 chars).
 */
export function encodeAvatarRef(ref: AvatarAssetRef): string {
  if (!SAFE_ASSET_ID.test(ref.assetId) || ref.assetId.includes('..')) {
    throw new Error(`Invalid avatar assetId: "${ref.assetId}"`)
  }
  if (!SHA256_HEX.test(ref.sha256)) {
    throw new Error(`Invalid avatar sha256 digest: "${ref.sha256}"`)
  }
  const suffix = ref.fallbackTint === undefined ? '' : `:${ref.fallbackTint}`
  return `v1:${ref.assetId}:${ref.sha256}${suffix}`
}

/**
 * Parse a persisted `v1:<assetId>:<sha256>[:<tint>]` avatar asset reference.
 * Rejects path traversal, remote URLs, and malformed or non-64-hex digests.
 * @param avatar - Persisted avatar string.
 * @returns Parsed reference, or `undefined` when invalid or not a v1 reference.
 */
export function parseAvatarRef(avatar?: string): AvatarAssetRef | undefined {
  if (avatar === undefined) return undefined
  const trimmed = avatar.trim()
  if (!trimmed.startsWith('v1:')) return undefined
  const parts = trimmed.split(':')
  if (parts.length !== 3 && parts.length !== 4) return undefined
  const assetId = parts[1] ?? ''
  const sha256 = parts[2] ?? ''
  const rawTint = parts[3]
  if (!SAFE_ASSET_ID.test(assetId) || assetId.includes('..') || !SHA256_HEX.test(sha256)) return undefined
  const tint = rawTint !== undefined && COLOR_BY_ID.has(rawTint) ? (rawTint as BotColorId) : undefined
  if (rawTint !== undefined && tint === undefined) return undefined
  return tint === undefined ? { version: 1, assetId, sha256 } : { version: 1, assetId, sha256, fallbackTint: tint }
}

/**
 * Encode a bot silhouette and color preset into a compact profile `avatar` string (e.g. `crown:coral`, max 20 chars).
 * @param shapeId - chosen bot silhouette id.
 * @param colorId - chosen color preset id or 6-digit hex color.
 * @returns compact persisted avatar specification.
 */
export function encodeBotAvatar(shapeId: BotShapeId, colorId: string): string {
  return `${shapeId}:${colorId}`
}

/**
 * Parse a persisted agent `avatar` string into optional silhouette and color overrides.
 * Accepts `"shape:color"`, `"shape"`, `":color"`, or `"#rrggbb"`.
 * @param avatar - persisted avatar string, if any.
 * @returns parsed silhouette id, preset color id, and raw hex color when present.
 */
export function parseBotAvatar(avatar?: string): {
  readonly shapeId?: BotShapeId
  readonly colorId?: BotColorId
  readonly hexColor?: string
} {
  if (avatar === undefined) return {}
  const trimmed = avatar.trim()
  if (trimmed === '' || trimmed.startsWith('v1:')) return {}
  if (HEX_COLOR.test(trimmed)) return { hexColor: trimmed }
  const parts = trimmed.split(':')
  const rawShape = parts[0]?.trim() ?? ''
  const rawColor = parts[1]?.trim() ?? ''
  const shapePreset = rawShape !== '' ? SHAPE_BY_ID.get(rawShape) : undefined
  const colorPreset = rawColor !== '' ? COLOR_BY_ID.get(rawColor) : (parts.length === 1 ? COLOR_BY_ID.get(rawShape) : undefined)
  const hexColor = rawColor !== '' && HEX_COLOR.test(rawColor) ? rawColor : undefined
  return {
    ...(shapePreset === undefined ? {} : { shapeId: shapePreset.id }),
    ...(colorPreset === undefined ? {} : { colorId: colorPreset.id }),
    ...(hexColor === undefined ? {} : { hexColor }),
  }
}

/**
 * Read-only migration helper mapping a legacy short avatar spec onto a deterministic shape/color record
 * bound to an immutable `residentId` without changing identity on rename.
 * @param spec - Legacy `<shape>:<color>`, `<shape>`, `:color`, or `#rrggbb` string.
 * @param residentId - Immutable agent identifier used as fallback seed when the legacy spec omits shape or color.
 * @returns Normalized `{ shapeId, colorId }` pair, or `undefined` when the spec is empty.
 */
export function migrateLegacyAvatarSpec(spec: string, residentId: string): {
  readonly shapeId: BotShapeId
  readonly colorId: BotColorId
  readonly hexColor?: string
} | undefined {
  if (spec.trim() === '' || residentId.trim() === '') return undefined
  const parsed = parseBotAvatar(spec)
  const h = hash(residentId)
  const fallbackDef = examples[h % examples.length] as AvatarDefinition
  const fallbackColor = BOT_COLOR_PRESETS[(h >>> 3) % DEFAULT_COLOR_COUNT] as BotColorPreset
  return {
    shapeId: parsed.shapeId ?? (fallbackDef.id as BotShapeId),
    colorId: parsed.colorId ?? fallbackColor.id,
    ...(parsed.hexColor === undefined ? {} : { hexColor: parsed.hexColor }),
  }
}

/**
 * Character and body color for an agent identity and optional persisted avatar spec/ref.
 * When `seedId` (immutable `residentId`/`agentId`) or a valid `v1:` asset ref is provided,
 * shape and color derive strictly from that immutable key so renaming never swaps the face.
 * Malformed `v1:` refs degrade gracefully to the recognizable static fallback silhouette.
 * @param name - Display name (fallback seed only when no `seedId` or `v1:` ref exists).
 * @param theme - Color scheme.
 * @param avatar - Optional persisted avatar spec (`"<shape>:<color>"`) or `v1:<assetId>:<sha256>[:<tint>]` ref.
 * @param seedId - Optional immutable agent/resident id preferred over `name` for deterministic fallback.
 * @returns Avatar definition, resolved body color, effective preset ids, and whether fallback degraded.
 */
export function botLook(name: string, theme: LabTheme, avatar?: string, seedId?: string): {
  readonly def: AvatarDefinition
  readonly color: string
  readonly shapeId: BotShapeId
  readonly colorId: BotColorId
  readonly assetRef?: AvatarAssetRef
  readonly animeSeat?: AnimeAvatarDef
  readonly fallback: boolean
} {
  const trimmedAvatar = avatar?.trim() ?? ''
  if (trimmedAvatar.startsWith('v1:')) {
    const ref = parseAvatarRef(trimmedAvatar)
    if (ref === undefined) {
      return {
        def: FALLBACK_SHAPE.def,
        color: FALLBACK_COLOR[theme],
        shapeId: FALLBACK_SHAPE.id,
        colorId: FALLBACK_COLOR.id,
        fallback: true,
      }
    }
    const seat = getAnimeAvatarById(ref.assetId)
    if (seat !== undefined) {
      const original = seat.savedOriginal
      const animeSeat = ref.sha256 === seat.sha256
        ? seat
        : original !== undefined && (ref.sha256 === original.sha256 || ref.sha256 === original.previousSha256)
          ? original
          : undefined
      if (animeSeat === undefined) {
        return {
          def: FALLBACK_SHAPE.def,
          color: FALLBACK_COLOR[theme],
          shapeId: FALLBACK_SHAPE.id,
          colorId: FALLBACK_COLOR.id,
          fallback: true,
        }
      }
      const tintKey = ref.fallbackTint ?? animeSeat.fallbackTint
      const colorPreset = COLOR_BY_ID.get(tintKey) ?? FALLBACK_COLOR
      return {
        def: FALLBACK_SHAPE.def,
        color: colorPreset[theme],
        shapeId: FALLBACK_SHAPE.id,
        colorId: colorPreset.id,
        assetRef: { ...ref, sha256: animeSeat.sha256 },
        animeSeat,
        fallback: false,
      }
    }
    const presetShape = SHAPE_BY_ID.get(ref.assetId)
    const refHash = hash(`${ref.assetId}:${ref.sha256}`)
    const def = presetShape?.def ?? examples[refHash % examples.length] ?? FALLBACK_SHAPE.def
    const colorPreset = (ref.fallbackTint === undefined ? undefined : COLOR_BY_ID.get(ref.fallbackTint))
      ?? BOT_COLOR_PRESETS[(refHash >>> 3) % DEFAULT_COLOR_COUNT]
      ?? FALLBACK_COLOR
    return {
      def,
      color: colorPreset[theme],
      shapeId: presetShape?.id ?? (def.id as BotShapeId),
      colorId: colorPreset.id,
      assetRef: ref,
      fallback: false,
    }
  }
  const bareAnime = trimmedAvatar !== '' && !trimmedAvatar.startsWith('#') ? getAnimeAvatarById(trimmedAvatar) : undefined
  if (bareAnime !== undefined) {
    const colorPreset = COLOR_BY_ID.get(bareAnime.fallbackTint) ?? FALLBACK_COLOR
    return {
      def: FALLBACK_SHAPE.def,
      color: colorPreset[theme],
      shapeId: FALLBACK_SHAPE.id,
      colorId: colorPreset.id,
      animeSeat: bareAnime,
      fallback: false,
    }
  }
  const stableSeed = seedId !== undefined && seedId.trim() !== '' ? seedId.trim() : name
  const h = hash(stableSeed)
  const defaultDef = examples[h % examples.length] as AvatarDefinition
  const fixedColorIdx = stableSeed === name && Object.hasOwn(FIXED_BODY, name) ? FIXED_BODY[name] : undefined
  const defaultColorIdx = fixedColorIdx ?? (h >>> 3) % DEFAULT_COLOR_COUNT
  const defaultColorPreset = BOT_COLOR_PRESETS[defaultColorIdx] as BotColorPreset
  const parsed = parseBotAvatar(avatar)
  const shapePreset = parsed.shapeId !== undefined ? SHAPE_BY_ID.get(parsed.shapeId) : undefined
  const colorPreset = parsed.colorId !== undefined ? COLOR_BY_ID.get(parsed.colorId) : undefined
  const resolvedColorPreset = colorPreset ?? defaultColorPreset
  return {
    def: shapePreset?.def ?? defaultDef,
    color: parsed.hexColor ?? resolvedColorPreset[theme],
    shapeId: shapePreset?.id ?? (defaultDef.id as BotShapeId),
    colorId: resolvedColorPreset.id,
    fallback: false,
  }
}

const ALLOWED_SVG_TAGS: ReadonlySet<string> = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'polygon', 'polyline', 'line',
  'defs', 'clipPath', 'linearGradient', 'radialGradient', 'stop', 'use',
])

const SAFE_FRAGMENT_ID = /^[a-zA-Z0-9_-]+$/
const LOCAL_FRAGMENT_REF = /^#([a-zA-Z0-9_-]+)$/
const LOCAL_URL_REF = /^url\(#([a-z0-9_-]+)\)$/i

const SVG_ATTR_MAP: Readonly<Record<string, string>> = {
  viewbox: 'viewBox',
  width: 'width',
  height: 'height',
  d: 'd',
  cx: 'cx',
  cy: 'cy',
  r: 'r',
  rx: 'rx',
  ry: 'ry',
  x: 'x',
  y: 'y',
  x1: 'x1',
  y1: 'y1',
  x2: 'x2',
  y2: 'y2',
  points: 'points',
  fill: 'fill',
  'fill-opacity': 'fillOpacity',
  'fill-rule': 'fillRule',
  stroke: 'stroke',
  'stroke-width': 'strokeWidth',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-opacity': 'strokeOpacity',
  opacity: 'opacity',
  transform: 'transform',
  'clip-path': 'clipPath',
  'clip-rule': 'clipRule',
  offset: 'offset',
  'stop-color': 'stopColor',
  'stop-opacity': 'stopOpacity',
  id: 'id',
}

function isSafeSvgValue(name: string, value: string): boolean {
  if (name === 'clip-path' || name === 'fill' || name === 'stroke') {
    if (/url\s*\(/i.test(value)) {
      return /^url\(#[^'"()\s]+\)$/i.test(value.trim())
    }
  }
  return !/(?:javascript:|data:|https?:|\/\/)/i.test(value)
}

function rewriteSvgRef(name: string, value: string, idPrefix: string | undefined): string {
  if (idPrefix === undefined || idPrefix === '') return value
  if (name === 'id' && SAFE_FRAGMENT_ID.test(value)) return `${idPrefix}-${value}`
  if (name === 'clip-path' || name === 'fill' || name === 'stroke') {
    const match = LOCAL_URL_REF.exec(value.trim())
    if (match?.[1] !== undefined) return `url(#${idPrefix}-${match[1]})`
  }
  return value
}

function scopeDomSvgIds(root: Element, idPrefix: string): void {
  if (idPrefix === '') return
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    const id = el.getAttribute('id')
    if (id !== null && SAFE_FRAGMENT_ID.test(id)) el.setAttribute('id', `${idPrefix}-${id}`)
    for (const attrName of ['href', 'xlink:href'] as const) {
      const val = el.getAttribute(attrName)
      if (val !== null) {
        const match = LOCAL_FRAGMENT_REF.exec(val.trim())
        if (match?.[1] !== undefined) el.setAttribute(attrName, `#${idPrefix}-${match[1]}`)
      }
    }
    for (const attrName of ['clip-path', 'fill', 'stroke'] as const) {
      const val = el.getAttribute(attrName)
      if (val !== null) {
        const rewritten = rewriteSvgRef(attrName, val, idPrefix)
        if (rewritten !== val) el.setAttribute(attrName, rewritten)
      }
    }
  }
}

function elementToReactNode(el: Element, key: string, idPrefix: string | undefined): ReactNode | null {
  const tag = el.tagName
  if (!ALLOWED_SVG_TAGS.has(tag)) return null
  const props: Record<string, string> = { key }
  for (const attr of Array.from(el.attributes)) {
    const lower = attr.name.toLowerCase()
    if (lower.startsWith('on') || lower === 'style') continue
    if (lower === 'href' || lower === 'xlink:href') {
      // Only allow intra-SVG fragment references on `<use>` (required by open-bot-avatar silhouettes).
      if (tag !== 'use') continue
      const match = LOCAL_FRAGMENT_REF.exec(attr.value.trim())
      if (match?.[1] === undefined) continue
      const scoped = idPrefix !== undefined && idPrefix !== '' ? `${idPrefix}-${match[1]}` : match[1]
      props['href'] = `#${scoped}`
      continue
    }
    const reactName = SVG_ATTR_MAP[lower]
    if (reactName === undefined) continue
    if (!isSafeSvgValue(lower, attr.value)) continue
    props[reactName] = rewriteSvgRef(lower, attr.value, idPrefix)
  }
  const children: ReactNode[] = []
  let idx = 0
  for (const child of Array.from(el.children)) {
    const node = elementToReactNode(child, `${key}-${String(idx)}`, idPrefix)
    idx += 1
    if (node !== null) children.push(node)
  }
  return createElement(tag, props, ...children)
}

/**
 * Parse a declarative SVG string into sanitized React elements, dropping scripts,
 * foreignObject, event handlers, inline styles, and external references while
 * preserving local `<use href="#id">` fragment links scoped per instance.
 * @param markup - Raw declarative SVG markup.
 * @param fallbackColor - Color for the minimal circle fallback if parsing fails.
 * @param size - Edge size in pixels for the fallback SVG.
 * @param idPrefix - Optional per-instance prefix keeping SVG `<defs>` ids unique in the DOM.
 * @returns Sanitized declarative SVG React element.
 */
export function renderSafeDeclarativeSvg(markup: string, fallbackColor: string, size: number, idPrefix?: string): ReactElement {
  if (typeof DOMParser !== 'undefined' && markup.trim() !== '') {
    try {
      const doc = new DOMParser().parseFromString(markup, 'image/svg+xml')
      const root = doc.documentElement
      if (root.tagName === 'svg' && doc.querySelector('parsererror') === null) {
        const node = elementToReactNode(root, 'bot-svg', idPrefix)
        if (node !== null) return node as ReactElement
      }
    } catch (error) {
      // Malformed SVG falls back to the recognizable static circle glyph below.
      void error
    }
  }
  return createElement(
    'svg',
    { viewBox: '0 0 100 100', width: size, height: size, fill: 'none' },
    createElement('circle', { cx: '50', cy: '50', r: '36', fill: fallbackColor }),
    createElement('circle', { cx: '39', cy: '47', r: '5', fill: '#ffffff' }),
    createElement('circle', { cx: '61', cy: '47', r: '5', fill: '#ffffff' }),
  )
}

/** Props of {@link Bot}. */
export interface BotProps {
  name: string
  /** Immutable agent/resident id used as stable fallback seed before `name`. */
  seedId?: string | undefined
  /** Optional persisted avatar specification (`"<shape>:<color>"`) or `v1:<assetId>:<sha256>[:<tint>]` ref. */
  avatar?: string | undefined
  state?: BotState | undefined
  /** Full 12-state activity pose forwarded to first-party anime SVG portraits. */
  activity?: AnimeActivity | undefined
  /** Pixel box. */
  size: number
  /** Mount the animated renderer; otherwise a static declarative SVG frame is rendered. */
  live?: boolean | undefined
  mood?: 'neutral' | 'happy' | undefined
  lookAt?: { x: number; y: number } | null | undefined
  /** Hold the pose without animating. */
  still?: boolean | undefined
}

function stateToAnimeActivity(state: BotState): AnimeActivity {
  switch (state) {
    case 'thinking': return 'thinking'
    case 'working': return 'tool'
    case 'waiting': return 'approval'
    case 'blocked': return 'blocked'
    case 'done': return 'done'
    default: return 'idle'
  }
}

/**
 * Render an agent face. `live` mounts the animated renderer (honoring reduced motion);
 * the default static path renders sanitized declarative React SVG elements without raw HTML injection.
 * @param props - agent identity, optional avatar spec/ref, state, size and live mode.
 * @returns the decorative face element.
 */
export function Bot({ name, seedId, avatar, state = 'idle', activity, size, live, mood = 'neutral', lookAt = null, still }: BotProps) {
  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const theme = useLabTheme()
  const look = useMemo(() => botLook(name, theme, avatar, seedId), [name, theme, avatar, seedId])
  const host = useRef<HTMLSpanElement>(null)
  const mounted = useRef<MountedAvatar | null>(null)
  const isAnime = look.animeSeat !== undefined
  const canAnimate = live === true && !look.fallback
  const canAnimateClassic = canAnimate && !isAnime
  useEffect(() => {
    if (!canAnimateClassic || host.current === null) return
    mounted.current = mountAvatar(host.current, { definition: look.def, color: look.color, state, mood, lookAt, ...(still === undefined ? {} : { still }), label: '', reducedMotion: 'system' })
    const svg = host.current.querySelector('svg')
    if (svg !== null) scopeDomSvgIds(svg, instanceId)
    return () => { mounted.current?.destroy(); mounted.current = null }
    // Later state changes go through `update` below; remounting on each would restart the animation.
  }, [canAnimateClassic, instanceId, look])
  useEffect(() => {
    mounted.current?.update({ state, mood, lookAt, ...(still === undefined ? {} : { still }) })
  }, [state, mood, lookAt, still])
  const resting = useMemo(() => canAnimateClassic || isAnime
    ? ''
    : drawingImage(['classic', look.shapeId, look.color, state, mood, size].join('|'), () => renderSafeDeclarativeSvg(
      renderAvatarSvg(look.def, { color: look.color, state, mood, size, time: 1.2, stateAge: 1.2, reducedMotion: true }), look.color, size,
    )), [canAnimateClassic, isAnime, look, state, mood, size])
  if (look.animeSeat !== undefined) {
    const resolvedActivity = activity ?? stateToAnimeActivity(state)
    const accentOverride = look.assetRef?.fallbackTint !== undefined ? look.color : undefined
    return (
      <span
        key={canAnimate ? 'anime-live' : 'anime-static'}
        className={css.bot}
        data-bot-live={canAnimate ? 'true' : undefined}
        data-anime-avatar={look.animeSeat.assetId}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <Portrait
          seat={look.animeSeat}
          size={size}
          theme={theme}
          activity={resolvedActivity}
          live={canAnimate}
          mood={mood}
          lookAt={lookAt}
          still={still}
          accentOverride={accentOverride}
        />
      </span>
    )
  }
  if (canAnimateClassic) return <span key="live" ref={host} className={css.bot} data-bot-live="true" style={{ width: size, height: size }} aria-hidden="true" />
  return <span key="static" className={css.bot} data-bot-fallback={look.fallback || undefined} style={{ width: size, height: size }} aria-hidden="true">
    <img src={resting} width={size} height={size} alt="" draggable={false} decoding="sync" />
  </span>
}

/** Props of {@link BrandMark}. */
export interface BrandMarkProps {
  /** Pixel box edge (default 20). */
  size?: number | undefined
  /** Extra class for layout placement. */
  className?: string | undefined
  /** Optional localized accessible name; when omitted the mark is decorative (`aria-hidden="true"`). */
  label?: string | undefined
}

/**
 * Render the canonical Orsus lunar crescent brand mark as an inline SVG.
 * Works offline in both Web and Desktop without external image paths.
 * @param props - pixel size, optional class name and optional accessible label.
 * @returns the brand mark SVG element.
 */
export function BrandMark(props: BrandMarkProps) {
  const { size = 20, className, label } = props
  return <OrsusMark size={size} className={className} label={label} />
}
