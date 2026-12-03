/** Agent face from open-bot-avatar, with a deterministic look per agent name, plus the Moonweave BrandMark. */
import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { examples, renderAvatarSvg, type AvatarDefinition } from 'open-bot-avatar'
import { mountAvatar, type MountedAvatar } from 'open-bot-avatar/dom'
import css from './lab.module.css'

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
  { id: 'slate', dark: '#646b78', light: '#6a7080' },
  { id: 'emerald', dark: '#6fc79a', light: '#2c7a56' },
  { id: 'coral', dark: '#ff8b7b', light: '#c84b39' },
  { id: 'rose', dark: '#f490b8', light: '#be3b70' },
  { id: 'indigo', dark: '#8da2ff', light: '#4659c7' },
]

const SHAPE_BY_ID = new Map<string, BotShapePreset>(BOT_PRESETS.map(preset => [preset.id, preset]))
const COLOR_BY_ID = new Map<string, BotColorPreset>(BOT_COLOR_PRESETS.map(preset => [preset.id, preset]))
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/** Default 7 body colors indexed by name hash when no explicit avatar preset is stored. */
const DEFAULT_COLOR_COUNT = 7

/** Named lab and default workspace agents get fixed, distinct body colors; other names fall back to the hash. */
const FIXED_BODY: Record<string, number> = { Scout: 5, Atlas: 3, Ledger: 0, Quill: 2, Nova: 1, Echo: 4, Sage: 6, Relay: 1, Pixel: 4 }

const hash = (s: string): number => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h }

/**
 * Encode a bot silhouette and color preset into a compact profile `avatar` string (e.g. `crown:coral`, max 20 chars).
 * @param shapeId - chosen bot silhouette id.
 * @param colorId - chosen color preset id or 6-digit hex color.
 * @returns compact persisted avatar specification.
 */
export function encodeBotAvatar(shapeId: BotShapeId, colorId: BotColorId | string): string {
  return `${shapeId}:${colorId}`
}

/**
 * Parse a persisted agent `avatar` string into optional silhouette and color overrides.
 * Accepts `"shape:color"`, `"shape"`, `":color"`, or `"#rrggbb"`.
 * @param avatar - persisted avatar string, if any.
 * @returns parsed silhouette id, preset color id, and raw hex color when present.
 */
export function parseBotAvatar(avatar?: string | undefined): {
  readonly shapeId?: BotShapeId
  readonly colorId?: BotColorId
  readonly hexColor?: string
} {
  if (avatar === undefined) return {}
  const trimmed = avatar.trim()
  if (trimmed === '') return {}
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
 * Character and body color for an agent name and optional persisted avatar override, so one agent looks the same everywhere.
 * @param name - agent name.
 * @param theme - color scheme.
 * @param avatar - optional persisted avatar spec (`"<shape>:<color>"`).
 * @returns the avatar definition, resolved body color, and effective shape/color preset ids.
 */
export function botLook(name: string, theme: LabTheme, avatar?: string | undefined): {
  readonly def: AvatarDefinition
  readonly color: string
  readonly shapeId: BotShapeId
  readonly colorId: BotColorId
} {
  const h = hash(name)
  const defaultDef = examples[h % examples.length] as AvatarDefinition
  const fixedColorIdx = Object.hasOwn(FIXED_BODY, name) ? FIXED_BODY[name] : undefined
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
  }
}

/** Props of {@link Bot}. */
export interface BotProps {
  name: string
  /** Optional persisted avatar specification (`"<shape>:<color>"`), overriding the name-hash default. */
  avatar?: string | undefined
  state?: BotState | undefined
  /** Pixel box. */
  size: number
  /** Mount the animated renderer; otherwise a static SVG frame is rendered. */
  live?: boolean | undefined
  mood?: 'neutral' | 'happy' | undefined
  lookAt?: { x: number; y: number } | null | undefined
  /** Hold the pose without animating. */
  still?: boolean | undefined
}

/**
 * Render an agent face. `live` mounts the animated renderer (honors reduced motion) for the focused conversation,
 * peeks and the org chart; the default static frame is cheap enough for dense lists.
 * @param props - agent name, optional avatar spec, state, size and live mode.
 * @returns the decorative face element.
 */
export function Bot({ name, avatar, state = 'idle', size, live, mood = 'neutral', lookAt = null, still }: BotProps) {
  const theme = useLabTheme()
  const look = useMemo(() => botLook(name, theme, avatar), [name, theme, avatar])
  const host = useRef<HTMLSpanElement>(null)
  const mounted = useRef<MountedAvatar | null>(null)
  useEffect(() => {
    if (live !== true || host.current === null) return
    mounted.current = mountAvatar(host.current, { definition: look.def, color: look.color, state, mood, lookAt, ...(still === undefined ? {} : { still }), label: '', reducedMotion: 'system' })
    return () => { mounted.current?.destroy(); mounted.current = null }
    // Later state changes go through `update` below; remounting on each would restart the animation.
  }, [live, look])
  useEffect(() => {
    mounted.current?.update({ state, mood, lookAt, ...(still === undefined ? {} : { still }) })
  }, [state, mood, lookAt, still])
  const svg = useMemo(() => (live === true ? '' : renderAvatarSvg(look.def, { color: look.color, state, mood, size, time: 1.2, stateAge: 1.2, reducedMotion: true })), [live, look, state, mood, size])
  if (live === true) return <span key="live" ref={host} className={css.bot} data-bot-live="true" style={{ width: size, height: size }} aria-hidden="true" />
  return <span key="static" className={css.bot} style={{ width: size, height: size }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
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
 * Render the Moonweave 3-ring trefoil knot brand mark as an inline SVG on a `#000416` rounded square.
 * Works offline in both Web and Desktop without external image paths.
 * @param props - pixel size, optional class name and optional accessible label.
 * @returns the brand mark SVG element.
 */
export function BrandMark(props: BrandMarkProps) {
  const { size = 20, className, label } = props
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      role={label === undefined ? undefined : 'img'}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      style={{ borderRadius: Math.round(size * 0.24), display: 'block', flex: 'none' }}
    >
      <rect width="64" height="64" fill="#000416" />
      <g stroke="#ffffff" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="32" cy="22.5" r="11" />
        <circle cx="22.8" cy="38.5" r="11" />
        <circle cx="41.2" cy="38.5" r="11" />
      </g>
      <g fill="none" strokeLinecap="round">
        <path d="M 22.8 27.5 A 11 11 0 0 1 32 33.5" stroke="#000416" strokeWidth="6.8" />
        <path d="M 22.8 27.5 A 11 11 0 0 1 32 33.5" stroke="#ffffff" strokeWidth="4.2" />
        <path d="M 32 33.5 A 11 11 0 0 1 41.2 27.5" stroke="#000416" strokeWidth="6.8" />
        <path d="M 32 33.5 A 11 11 0 0 1 41.2 27.5" stroke="#ffffff" strokeWidth="4.2" />
        <path d="M 32 44.5 A 11 11 0 0 1 32 33.5" stroke="#000416" strokeWidth="6.8" />
        <path d="M 32 44.5 A 11 11 0 0 1 32 33.5" stroke="#ffffff" strokeWidth="4.2" />
      </g>
    </svg>
  )
}
