/** First-party original 40-seat declarative dynamic anime character SVG avatar roster and renderer. */
import { createElement, useId, type ReactElement, type ReactNode } from 'react'
import rawRoster from './anime-roster-40.json' with { type: 'json' }
import css from '../kit/kit.module.css'

/** One of the 12 runtime activity poses rendered by {@link AnimeAvatar}. */
export type AnimeActivity =
  | 'idle'
  | 'listening'
  | 'reading'
  | 'thinking'
  | 'tool'
  | 'writing'
  | 'approval'
  | 'paused'
  | 'blocked'
  | 'handoff'
  | 'done'
  | 'offline'

/** Declarative SVG shape primitive permitted inside an anime avatar layer. */
export interface AnimeSvgShape {
  readonly tag: string
  readonly d?: string | undefined
  readonly cx?: string | undefined
  readonly cy?: string | undefined
  readonly r?: string | undefined
  readonly rx?: string | undefined
  readonly ry?: string | undefined
  readonly x?: string | undefined
  readonly y?: string | undefined
  readonly x1?: string | undefined
  readonly y1?: string | undefined
  readonly x2?: string | undefined
  readonly y2?: string | undefined
  readonly width?: string | undefined
  readonly height?: string | undefined
  readonly points?: string | undefined
  readonly fill?: string | undefined
  readonly fillOpacity?: string | undefined
  readonly stroke?: string | undefined
  readonly strokeWidth?: string | undefined
  readonly strokeLinecap?: string | undefined
  readonly strokeOpacity?: string | undefined
  readonly strokeDasharray?: string | undefined
  readonly transform?: string | undefined
}

/** Thematic ensemble series descriptor indexing the 9 roster filter groups. */
export interface AnimeSeriesDef {
  readonly key: string
  readonly labelZh: string
  readonly labelEn: string
}

/** Color palette stored on one anime character avatar seat. */
export interface AnimePalette {
  readonly hair: string
  readonly hairHi: string
  readonly hairSh: string
  readonly eye: string
  readonly skin: string
  readonly blush: string
  readonly outfit: string
  readonly trim: string
  readonly backdropDark: string
  readonly backdropLight: string
}

/** Layered declarative vector geometry for one anime character portrait. */
export interface AnimeLayers {
  readonly backdrop: readonly AnimeSvgShape[]
  readonly backHairPath: string
  readonly neckPath: string
  readonly outfit: readonly AnimeSvgShape[]
  readonly facePath: string
  readonly ears: readonly { readonly cx: number; readonly cy: number }[]
  readonly eyes: readonly AnimeSvgShape[]
  readonly brows: readonly string[]
  readonly mouthPath: string
  readonly bangsPath: string
  readonly sideLocksPath: string
  readonly accessory: readonly AnimeSvgShape[]
}

/** One verified first-party original anime character avatar seat. */
export interface AnimeAvatarDef {
  readonly assetId: string
  readonly seatId: string
  readonly series: string
  readonly nameEn: string
  readonly nameZh: string
  readonly fallbackTint: string
  readonly eyeStyle: string
  readonly hairStyle: string
  readonly accessoryId: string
  readonly traits: readonly string[]
  readonly sha256: string
  readonly palette: AnimePalette
  readonly layers: AnimeLayers
}

interface RawAnimeRoster {
  readonly version: number
  readonly license: string
  readonly attribution: string
  readonly series: readonly AnimeSeriesDef[]
  readonly seats: readonly AnimeAvatarDef[]
}

const ROSTER = rawRoster as RawAnimeRoster

/** SPDX license identifier for the first-party anime portrait pack. */
export const ANIME_AVATAR_LICENSE = ROSTER.license

/** Human-readable attribution notice shown in the avatar picker. */
export const ANIME_AVATAR_ATTRIBUTION = ROSTER.attribution

/** All 9 ensemble series filter groups (`4+4+5+5+5+5+5+3+4 = 40`). */
export const ANIME_SERIES: readonly AnimeSeriesDef[] = ROSTER.series

/** All 40 first-party original declarative anime avatar definitions (`av01`..`av40`). */
export const ANIME_AVATAR_ROSTER: readonly AnimeAvatarDef[] = ROSTER.seats

const BY_ASSET_ID = new Map<string, AnimeAvatarDef>(
  ANIME_AVATAR_ROSTER.map(seat => [seat.assetId.toLowerCase(), seat]),
)
const BY_SEAT_ID = new Map<string, AnimeAvatarDef>(
  ANIME_AVATAR_ROSTER.map(seat => [seat.seatId.toLowerCase(), seat]),
)
const SERIES_BY_KEY = new Map<string, AnimeSeriesDef>(
  ANIME_SERIES.map(item => [item.key, item]),
)

const ALLOWED_SHAPE_TAGS: ReadonlySet<string> = new Set([
  'path', 'circle', 'ellipse', 'rect', 'polygon', 'line',
])
const FORBIDDEN_MARKUP = /<script|<foreignobject|\bon[a-z]+\s*=|javascript:|https?:\/\/|data:/i
const HEX_DIGEST = /^[0-9a-f]{64}$/
const SAFE_ID = /^av(?:0[1-9]|[1-3][0-9]|40)$/

/**
 * Look up one anime avatar seat by `assetId` (`av01`..`av40`) or `seatId` (`AV01`..`AV40`).
 * @param id - Candidate seat identifier.
 * @returns Matching avatar definition, or `undefined` when not in the 40-seat roster.
 */
export function getAnimeAvatarById(id: string): AnimeAvatarDef | undefined {
  const key = id.trim().toLowerCase()
  return BY_ASSET_ID.get(key) ?? BY_SEAT_ID.get(key)
}

/**
 * Check whether an identifier names one of the 40 shipped anime avatar seats.
 * @param id - Candidate identifier.
 * @returns True when the id resolves to `av01`..`av40` / `AV01`..`AV40`.
 */
export function isAnimeAvatarId(id: string): boolean {
  return getAnimeAvatarById(id) !== undefined
}

/**
 * Look up series display metadata by series key.
 * @param seriesKey - Series key stored on an avatar definition.
 * @returns Series label entry, or `undefined` when absent.
 */
export function getAnimeSeriesByKey(seriesKey: string): AnimeSeriesDef | undefined {
  return SERIES_BY_KEY.get(seriesKey)
}

/**
 * Verify that declarative vector text contains zero scripts, handlers, `foreignObject`, or external URLs.
 * @param value - Candidate SVG attribute or markup string.
 * @returns True when free of forbidden executable or remote patterns.
 */
export function hasSafeAnimeMarkup(value: string): boolean {
  return !FORBIDDEN_MARKUP.test(value)
}

/**
 * Validate an anime avatar definition against declarative tag, digest, and markup safety rules.
 * @param def - Candidate anime avatar definition.
 * @returns True when safe to render and structurally valid.
 */
export function validateAnimeAvatarDef(def: AnimeAvatarDef): boolean {
  if (!SAFE_ID.test(def.assetId) || !HEX_DIGEST.test(def.sha256)) return false
  const shapeLists = [
    def.layers.backdrop,
    def.layers.outfit,
    def.layers.eyes,
    def.layers.accessory,
  ]
  for (const list of shapeLists) {
    for (const shape of list) {
      if (!ALLOWED_SHAPE_TAGS.has(shape.tag)) return false
      for (const value of Object.values(shape)) {
        if (typeof value === 'string' && !hasSafeAnimeMarkup(value)) return false
      }
    }
  }
  const strings = [
    def.layers.backHairPath,
    def.layers.neckPath,
    def.layers.facePath,
    def.layers.mouthPath,
    def.layers.bangsPath,
    def.layers.sideLocksPath,
    ...def.layers.brows,
    def.palette.hair,
    def.palette.hairHi,
    def.palette.hairSh,
    def.palette.eye,
    def.palette.skin,
    def.palette.blush,
    def.palette.outfit,
    def.palette.trim,
    def.palette.backdropDark,
    def.palette.backdropLight,
  ]
  return strings.every(hasSafeAnimeMarkup)
}

function renderShape(shape: AnimeSvgShape, key: string): ReactNode {
  if (!ALLOWED_SHAPE_TAGS.has(shape.tag)) return null
  const props: Record<string, string> = { key }
  for (const [attr, value] of Object.entries(shape)) {
    if (attr === 'tag' || typeof value !== 'string') continue
    if (!hasSafeAnimeMarkup(value)) continue
    props[attr] = value
  }
  return createElement(shape.tag, props)
}

function renderPoseOverlay(activity: AnimeActivity, accent: string): ReactNode {
  switch (activity) {
    case 'listening':
      return (
        <g data-pose="listening">
          <path d="M13 44Q9 50 13 56" fill="none" stroke={accent} strokeWidth="2.2" strokeLinecap="round" opacity="0.82" />
          <path d="M87 44Q91 50 87 56" fill="none" stroke={accent} strokeWidth="2.2" strokeLinecap="round" opacity="0.82" />
        </g>
      )
    case 'reading':
      return (
        <g data-pose="reading">
          <rect x="64" y="75" width="22" height="16" rx="2.5" fill="#f8fafc" stroke={accent} strokeWidth="1.5" />
          <line x1="68" y1="80" x2="82" y2="80" stroke={accent} strokeWidth="1.3" strokeLinecap="round" />
          <line x1="68" y1="84.5" x2="79" y2="84.5" stroke={accent} strokeWidth="1.3" strokeLinecap="round" />
        </g>
      )
    case 'thinking':
      return (
        <g data-pose="thinking">
          <circle cx="78" cy="24" r="2.2" fill={accent} opacity="0.7" />
          <circle cx="84" cy="18" r="2.8" fill={accent} opacity="0.85" />
          <circle cx="91" cy="12" r="3.4" fill={accent} />
        </g>
      )
    case 'tool':
      return (
        <g data-pose="tool">
          <circle cx="83" cy="22" r="5.5" fill="none" stroke={accent} strokeWidth="2" strokeDasharray="3.2 2.4" />
          <circle cx="83" cy="22" r="2" fill={accent} />
        </g>
      )
    case 'writing':
      return (
        <g data-pose="writing">
          <path d="M74 87L87 72L91 76L78 91L72 92Z" fill={accent} stroke="#ffffff" strokeWidth="1" />
        </g>
      )
    case 'approval':
      return (
        <g data-pose="approval">
          <circle cx="83" cy="20" r="8" fill="#d97706" stroke="#ffffff" strokeWidth="1.4" />
          <line x1="83" y1="15.5" x2="83" y2="21.5" stroke="#ffffff" strokeWidth="2.1" strokeLinecap="round" />
          <circle cx="83" cy="24.8" r="1.2" fill="#ffffff" />
        </g>
      )
    case 'paused':
      return (
        <g data-pose="paused">
          <circle cx="83" cy="20" r="7.5" fill="#475569" stroke="#ffffff" strokeWidth="1.2" />
          <rect x="79.5" y="16.5" width="2.4" height="7" rx="0.8" fill="#ffffff" />
          <rect x="84.1" y="16.5" width="2.4" height="7" rx="0.8" fill="#ffffff" />
        </g>
      )
    case 'blocked':
      return (
        <g data-pose="blocked">
          <circle cx="83" cy="20" r="8" fill="#dc2626" stroke="#ffffff" strokeWidth="1.4" />
          <line x1="79.5" y1="16.5" x2="86.5" y2="23.5" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />
          <line x1="86.5" y1="16.5" x2="79.5" y2="23.5" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />
        </g>
      )
    case 'handoff':
      return (
        <g data-pose="handoff">
          <circle cx="83" cy="20" r="7.5" fill="#0d9488" stroke="#ffffff" strokeWidth="1.2" />
          <path d="M78.5 20H87M83.5 16.5L87.5 20L83.5 23.5" fill="none" stroke="#ffffff" strokeWidth="1.9" strokeLinecap="round" />
        </g>
      )
    case 'done':
      return (
        <g data-pose="done">
          <circle cx="83" cy="20" r="7.5" fill="#16a34a" stroke="#ffffff" strokeWidth="1.2" />
          <path d="M79 20.2L82 23.2L87.5 17" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />
        </g>
      )
    case 'offline':
      return (
        <g data-pose="offline">
          <circle cx="83" cy="20" r="6.5" fill="none" stroke="#94a3b8" strokeWidth="2" />
          <line x1="78.5" y1="24.5" x2="87.5" y2="15.5" stroke="#94a3b8" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      )
    default:
      return null
  }
}

function eyeGazeOffset(activity: AnimeActivity, lookAt?: { x: number; y: number } | null): { dx: number; dy: number } {
  if (lookAt !== null && lookAt !== undefined) {
    return { dx: Math.max(-2, Math.min(2, lookAt.x * 2)), dy: Math.max(-1.6, Math.min(1.8, lookAt.y * 1.6)) }
  }
  switch (activity) {
    case 'reading': return { dx: 0, dy: 1.4 }
    case 'thinking': return { dx: 1.3, dy: -1.1 }
    case 'handoff': return { dx: 2, dy: 0 }
    case 'listening': return { dx: 0, dy: -0.6 }
    default: return { dx: 0, dy: 0 }
  }
}

/** Props of {@link AnimeAvatar}. */
export interface AnimeAvatarProps {
  /** Verified seat definition from {@link ANIME_AVATAR_ROSTER}. */
  readonly seat: AnimeAvatarDef
  /** Pixel edge size. */
  readonly size: number
  /** Active color scheme (`dark` or `light`). */
  readonly theme: 'dark' | 'light'
  /** Current runtime activity controlling pose, eyes, and animation state. */
  readonly activity?: AnimeActivity | undefined
  /** Whether motion may play when allowed by `still` and `activity`. */
  readonly live?: boolean | undefined
  /** Optional mood modifier (`happy` curves the mouth slightly warmer). */
  readonly mood?: 'neutral' | 'happy' | undefined
  /** Optional gaze target in normalized `-1..1` coordinates. */
  readonly lookAt?: { x: number; y: number } | null | undefined
  /** Force the calm static frame even when `live` is true. */
  readonly still?: boolean | undefined
  /** Optional accent color override (from `fallbackTint` selection). */
  readonly accentOverride?: string | undefined
}

/**
 * Render one first-party original declarative dynamic anime character SVG avatar.
 * Uses `useId()`-scoped `<defs>` identifiers so mounting 40+ avatars simultaneously produces zero duplicate DOM ids.
 * @param props - Seat definition, pixel size, theme, activity state, motion flags, and optional gaze/tint overrides.
 * @returns Sanitized declarative SVG portrait element.
 */
export function AnimeAvatar({
  seat,
  size,
  theme,
  activity = 'idle',
  live = false,
  mood = 'neutral',
  lookAt = null,
  still = false,
  accentOverride,
}: AnimeAvatarProps): ReactElement {
  const prefix = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const safe = validateAnimeAvatarDef(seat)
  const bg = theme === 'dark' ? seat.palette.backdropDark : seat.palette.backdropLight
  const accent = accentOverride ?? seat.palette.trim
  const motionLive = live && !still && activity !== 'offline'
  const closedEyes = activity === 'paused' || activity === 'offline' || activity === 'done'
  const gaze = eyeGazeOffset(activity, lookAt)
  const clipId = `${prefix}-clip`
  const bgGradId = `${prefix}-bg`
  const hairGradId = `${prefix}-hair`
  const glowId = `${prefix}-glow`
  const pose = renderPoseOverlay(activity, accent)

  if (!safe) {
    return (
      <svg
        className={css.animeSvg}
        viewBox="0 0 100 100"
        width={size}
        height={size}
        fill="none"
        data-anime-seat={seat.assetId}
        data-anime-fallback="true"
        aria-hidden="true"
      >
        <circle cx="50" cy="50" r="38" fill={bg} />
        <circle cx="38" cy="48" r="4" fill={seat.palette.trim} />
        <circle cx="62" cy="48" r="4" fill={seat.palette.trim} />
      </svg>
    )
  }

  return (
    <svg
      className={css.animeSvg}
      viewBox="0 0 100 100"
      width={size}
      height={size}
      fill="none"
      data-anime-seat={seat.assetId}
      data-anime-activity={activity}
      data-anime-motion={motionLive ? 'live' : 'still'}
      data-anime-theme={theme}
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId}>
          <rect x="0" y="0" width="100" height="100" rx="28" />
        </clipPath>
        <linearGradient id={bgGradId} x1="0" y1="0" x2="100" y2="100" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={bg} />
          <stop offset="100%" stopColor={accentOverride ?? seat.palette.trim} stopOpacity={theme === 'dark' ? '0.42' : '0.26'} />
        </linearGradient>
        <linearGradient id={hairGradId} x1="50" y1="12" x2="50" y2="90" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={seat.palette.hairHi} />
          <stop offset="45%" stopColor={seat.palette.hair} />
          <stop offset="100%" stopColor={seat.palette.hairSh} />
        </linearGradient>
        <radialGradient id={glowId} cx="50%" cy="32%" r="55%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity={theme === 'dark' ? '0.16' : '0.45'} />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <g data-layer="backdrop">
          <rect x="0" y="0" width="100" height="100" fill={bg} />
          <rect x="0" y="0" width="100" height="100" fill={`url(#${bgGradId})`} />
          <circle cx="50" cy="36" r="46" fill={`url(#${glowId})`} />
          {seat.layers.backdrop.map((shape, idx) => renderShape(shape, `bg-${String(idx)}`))}
        </g>
        <g className={css.animeHead} data-layer="character">
          <g data-layer="back-hair">
            <path d={seat.layers.backHairPath} fill={`url(#${hairGradId})`} stroke={seat.palette.hairSh} strokeWidth="1.2" />
          </g>
          <g data-layer="neck">
            <path d={seat.layers.neckPath} fill={seat.palette.skin} />
            <ellipse cx="50" cy="73.5" rx="6.2" ry="2.2" fill="#c98e7c" fillOpacity="0.28" />
          </g>
          <g data-layer="outfit">
            {seat.layers.outfit.map((shape, idx) => renderShape(shape, `out-${String(idx)}`))}
          </g>
          <g data-layer="ears">
            {seat.layers.ears.map((ear, idx) => (
              <circle key={`ear-${String(idx)}`} cx={ear.cx} cy={ear.cy} r="3.6" fill={seat.palette.skin} />
            ))}
          </g>
          <g data-layer="face">
            <path d={seat.layers.facePath} fill={seat.palette.skin} stroke="#d4a090" strokeWidth="0.9" />
            <ellipse cx="34.5" cy="60.5" rx="4.2" ry="2.2" fill={seat.palette.blush} fillOpacity="0.48" />
            <ellipse cx="65.5" cy="60.5" rx="4.2" ry="2.2" fill={seat.palette.blush} fillOpacity="0.48" />
          </g>
          <g
            className={css.animeEyes}
            data-layer="eyes"
            transform={gaze.dx !== 0 || gaze.dy !== 0 ? `translate(${gaze.dx.toFixed(1)} ${gaze.dy.toFixed(1)})` : undefined}
          >
            {closedEyes ? (
              activity === 'done' ? (
                <>
                  <path d="M33.5 55.5Q38.5 50.5 43.5 55.5" fill="none" stroke="#261f30" strokeWidth="2" strokeLinecap="round" />
                  <path d="M56.5 55.5Q61.5 50.5 66.5 55.5" fill="none" stroke="#261f30" strokeWidth="2" strokeLinecap="round" />
                </>
              ) : (
                <>
                  <path d="M33.5 55.2Q38.5 57.6 43.5 55.2" fill="none" stroke="#261f30" strokeWidth="1.9" strokeLinecap="round" />
                  <path d="M56.5 55.2Q61.5 57.6 66.5 55.2" fill="none" stroke="#261f30" strokeWidth="1.9" strokeLinecap="round" />
                </>
              )
            ) : seat.layers.eyes.map((shape, idx) => renderShape(shape, `eye-${String(idx)}`))}
          </g>
          <g data-layer="brows" transform={activity === 'blocked' ? 'translate(0 1.4)' : activity === 'approval' ? 'translate(0 -1.5)' : undefined}>
            {seat.layers.brows.map((d, idx) => (
              <path key={`br-${String(idx)}`} d={d} fill="none" stroke={seat.palette.hairSh} strokeWidth="1.3" strokeLinecap="round" />
            ))}
          </g>
          <g data-layer="mouth">
            <path
              d={activity === 'approval' ? 'M47.8 65.5A2.2 2.4 0 1 0 52.2 65.5A2.2 2.4 0 1 0 47.8 65.5Z'
                : activity === 'blocked' ? 'M46 67Q50 64.5 54 67'
                  : mood === 'happy' || activity === 'done' || activity === 'writing'
                    ? 'M45.5 64.8Q50 69.2 54.5 64.8'
                    : seat.layers.mouthPath}
              fill={activity === 'approval' ? '#a64d56' : 'none'}
              stroke={activity === 'approval' ? '#8c3b44' : '#9c5a5a'}
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </g>
          <g data-layer="side-locks">
            <path d={seat.layers.sideLocksPath} fill={`url(#${hairGradId})`} stroke={seat.palette.hairSh} strokeWidth="0.9" />
          </g>
          <g data-layer="bangs">
            <path d={seat.layers.bangsPath} fill={`url(#${hairGradId})`} stroke={seat.palette.hairSh} strokeWidth="1.1" />
            <path d="M31 28C39 24 61 24 69 28" fill="none" stroke="#ffffff" strokeOpacity="0.34" strokeWidth="3.2" strokeLinecap="round" />
          </g>
          <g data-layer="accessory">
            {seat.layers.accessory.map((shape, idx) => renderShape(shape, `acc-${String(idx)}`))}
          </g>
        </g>
        <g className={css.animeFx} data-layer="pose-fx">
          {pose}
        </g>
      </g>
    </svg>
  )
}
