/** Single avatar catalog for character illustrations and previously assigned original artwork. */
import { createElement, useId, type CSSProperties, type PointerEvent, type ReactElement, type ReactNode } from 'react'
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

/** Artwork identified by a seat and its exact digest. */
export interface AnimeAvatarDef {
  /** The two artwork families share activity and pointer motion with distinct colors and proportions. */
  readonly kind: 'character' | 'original'
  /** Only existing profile references resolve this artwork. */
  readonly savedOriginal?: AnimeAvatarDef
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
  /** Digest accepted only for previously saved portraits of this seat. */
  readonly previousSha256?: string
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

/** Licensing status of the current character collection. */
export const ANIME_AVATAR_LICENSE = ROSTER.license

/** Human-readable attribution notice shown in the avatar picker. */
export const ANIME_AVATAR_ATTRIBUTION = ROSTER.attribution

/** All 9 ensemble series filter groups (`4+4+5+5+5+5+5+3+4 = 40`). */
export const ANIME_SERIES: readonly AnimeSeriesDef[] = ROSTER.series

/** The 40 selectable character illustrations in roster order (`av01`..`av40`). */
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
  if (def.previousSha256 !== undefined && !HEX_DIGEST.test(def.previousSha256)) return false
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

/** Eyes keep their own neutral expression until the agent starts a distinct action. */
function eyesFor(seat: AnimeAvatarDef, activity: AnimeActivity): ReactNode {
  const ink = seat.palette.eye
  switch (activity) {
    case 'done':
      return <path d="M34 59q5-9 10 0M56 59q5-9 10 0" stroke={ink} strokeWidth="3" />
    case 'paused':
    case 'offline':
      return <path d={activity === 'paused' ? 'M35 57q4 4 8 0M57 57q4 4 8 0' : 'M35 58h8M57 58h8'} stroke={ink} strokeWidth="2.6" />
    case 'blocked':
      return <path d="M35 52l8 5-8 5M65 52l-8 5 8 5" stroke={ink} strokeWidth="2.9" />
    case 'handoff':
      return <><rect x="36" y="51" width="6.3" height="12" rx="3.1" fill={ink} /><path d="M57 59q4-8 8 0" stroke={ink} strokeWidth="3" /></>
    case 'approval':
    case 'listening':
      return (
        <g fill={ink}>
          <ellipse cx="39" cy="57" rx="4" ry="6.9" />
          <ellipse cx="61" cy="57" rx="4" ry="6.9" />
          <path d="M38 54h.2M60 54h.2" stroke="white" strokeWidth="2.5" />
        </g>
      )
    case 'thinking':
    case 'writing':
    case 'tool':
    case 'reading':
      return (
        <g stroke={ink}>
          <path d="M39 54v6M61 54v6" strokeWidth="6.2" />
          {activity === 'thinking' && <path d="M33 50l7-2M59 50h7" strokeWidth="1.8" />}
          {activity === 'tool' && <path d="M34 49l8 3M66 49l-8 3" strokeWidth="2.2" />}
          {activity === 'reading' && <path d="M36 52h6M58 52h6" strokeWidth="2.5" />}
        </g>
      )
    case 'idle':
      return seat.layers.eyes.map((shape, idx) => renderShape(shape, String(idx)))
  }
}

const MOUTHS: Record<Exclude<AnimeActivity, 'idle'>, string> = {
  listening: 'M48 70q2 2 4 0',
  reading: 'M48 70h4',
  thinking: 'M48 71q1-2 3-1',
  tool: 'M47 70l3 1 3-1',
  writing: 'M47 69q3 4 6 0',
  approval: 'M48 71a2 2.8 0 1 0 4 0a2 2.8 0 1 0-4 0Z',
  paused: 'M48 71q2 1 4 0',
  blocked: 'M46 71q2-3 4 0q2-3 4 0',
  handoff: 'M46 69q2 4 4 1q2 3 4-1',
  done: 'M46.5 69q3.5 1.5 7 0q-.4 5-3.5 5q-3.1 0-3.5-5Z',
  offline: 'M48 71h4',
}

function gesture(activity: AnimeActivity, accent: string): ReactNode {
  switch (activity) {
    case 'listening':
      return <path d="M10 50q-4 5 0 10M5 46q-6 9 0 18M90 50q4 5 0 10M95 46q6 9 0 18" stroke={accent} strokeWidth="2.4" />
    case 'thinking':
      return <g fill={accent}><circle cx="80" cy="18" r="2.1" /><circle cx="86" cy="12" r="2.8" /><circle cx="93" cy="7" r="3.8" /></g>
    case 'reading':
      return <><path d="M32 76q9-1 18 4q7-5 18-4v12q-11 0-18 3q-10-3-18-3Z" fill="#fffaf0" stroke={accent} strokeWidth="2.6" /><path d="M50 80v10M37 81l8 2M63 81l-8 2" stroke={accent} strokeWidth="1.9" /></>
    case 'tool':
      return <path d="M82 9l-5 5 5 5m10-10 5 5-5 5M89 7l-4 14" stroke={accent} strokeWidth="3.3" />
    case 'writing':
      return <><path d="M69 82l12-15 5 4-12 15-6 2Z" fill="#ffcc66" stroke="#ac6239" strokeWidth="1.5" /><path d="M68 88l1-5 4 3Z" fill="#533343" /></>
    case 'approval':
      return <path d="M83 10q0-5 5-5c6 0 7 6 3 9q-3 2-3 4m0 5v.2" stroke="#ffa13d" strokeWidth="3.8" />
    case 'blocked':
      return <path d="M80 33q-11 15 0 16q11-1 0-16Z" fill="#73cdff" stroke="white" strokeWidth="1.3" />
    case 'handoff':
      return <path d="M87 9c-7-7-14 3 0 12 14-9 7-19 0-12Z" fill="#fb7193" stroke="#fff4f7" strokeWidth="1.7" />
    case 'done':
      return <path d="M88 3q1 10 10 11-9 1-10 11-1-10-10-11 9-1 10-11M11 37q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8" fill="#ffcd46" stroke="#fff6cd" strokeWidth="1" />
    case 'paused':
      return <path d="M80 19h6l-6 6h6M86 6h8l-8 8h8" stroke={accent} strokeWidth="2.2" />
    case 'idle':
    case 'offline':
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

/** Follow the local pointer without subscribing every roster tile to window events. */
function followPointer(event: PointerEvent<SVGSVGElement>): void {
  const el = event.currentTarget
  const box = el.getBoundingClientRect()
  if (!box.width || !box.height) return
  const x = (event.clientX - box.left) / box.width * 2 - 1
  const y = (event.clientY - box.top) / box.height * 2 - 1
  el.style.setProperty('--av-eye-x', `${x * 2}px`)
  el.style.setProperty('--av-eye-y', `${y * 1.25}px`)
  el.style.setProperty('--av-dx', `${x * 1.3}px`)
  el.style.setProperty('--av-dy', `${y * 1.05}px`)
  el.style.setProperty('--av-roll', `${x * 4}deg`)
}

function resetPointer(event: PointerEvent<SVGSVGElement>): void {
  for (const prop of ['--av-eye-x', '--av-eye-y', '--av-dx', '--av-dy', '--av-roll']) {
    event.currentTarget.style.removeProperty(prop)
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
 * Render a layered portrait. Live views move the eyes, hair and head independently. Still views retain the current expression.
 * Uses `useId()`-scoped `<defs>` identifiers so mounting 40+ avatars simultaneously produces zero duplicate DOM ids.
 * @param props - Seat definition, pixel size, theme, activity state, motion flags, and optional gaze/tint overrides.
 * @returns Sanitized declarative SVG portrait element.
 */
export function AnimeAvatar(props: AnimeAvatarProps): ReactElement {
  return drawAnimeAvatar(props, useId().replace(/[^a-zA-Z0-9_-]/g, ''))
}

/**
 * Draw the portrait.
 * @param props - props of {@link AnimeAvatar}.
 * @param prefix - start of the `<defs>` identifiers, unique in the document that shows the drawing.
 * @returns the drawing, made of plain SVG elements only.
 */
export function drawAnimeAvatar({
  seat,
  size,
  theme,
  activity = 'idle',
  live = false,
  mood = 'neutral',
  lookAt = null,
  still = false,
  accentOverride,
}: AnimeAvatarProps, prefix: string): ReactElement {
  const safe = validateAnimeAvatarDef(seat)
  const bg = theme === 'dark' ? seat.palette.backdropDark : seat.palette.backdropLight
  const accent = accentOverride ?? seat.palette.trim
  const clipId = `${prefix}-clip`
  const bgGradId = `${prefix}-bg`
  const hairGradId = `${prefix}-hair`
  const glowId = `${prefix}-glow`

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

  const layers = seat.layers
  const p = seat.palette
  const portrait = seat.kind === 'character'
  // The two-tone irises were drawn as six foreground shapes in canvas coordinates.
  // They move with the eyes, while glasses and bangs stay attached to the head.
  const twoTone = seat.accessoryId === 'two-eye-colors'
  const iris = twoTone ? layers.accessory.slice(5, 11) : []
  const ornaments = twoTone ? [...layers.accessory.slice(0, 5), ...layers.accessory.slice(11)] : layers.accessory
  const showIris = twoTone && activity !== 'blocked' && activity !== 'paused' && activity !== 'offline' && activity !== 'done' && activity !== 'handoff'
  const motionLive = live && !still && activity !== 'offline'
  const gaze = eyeGazeOffset(activity, lookAt)
  const mouth = activity === 'idle' ? (mood === 'happy' ? MOUTHS.done : layers.mouthPath) : MOUTHS[activity]
  const small = size <= 32
  const follow = motionLive && lookAt === null && activity === 'idle'
  const order = Number(seat.assetId.slice(2))
  const delay = -(order * 1.73 % 5.75)
  const period = 3.05 + (order * 7 % 13) * 0.072
  const blink = 5.1 + (order * 5 % 11) * 0.155
  const eyeTransform = small && !portrait ? 'translate(0 1)' : 'translate(5 11.3) scale(.9 .82)'
  const hair = portrait ? p.hair : `url(#${hairGradId})`

  return (
    <svg
      className={css.animeSvg}
      viewBox={small && !portrait ? '4 4 92 92' : '0 0 100 100'}
      width={size}
      height={size}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-anime-seat={seat.assetId}
      style={{ '--av-delay': `${delay.toFixed(2)}s`, '--av-beat': `${period.toFixed(2)}s`, '--av-blink': `${blink.toFixed(2)}s` } as CSSProperties}
      onPointerMove={follow ? followPointer : undefined}
      onPointerLeave={resetPointer}
      onPointerCancel={resetPointer}
      data-anime-activity={activity}
      data-anime-motion={motionLive ? 'live' : 'still'}
      data-anime-theme={theme}
      aria-hidden="true"
    >
      {!portrait && <defs>
        <clipPath id={clipId}><path d={layers.facePath} /></clipPath>
        <linearGradient id={bgGradId} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={accent} stopOpacity={theme === 'dark' ? 0.2 : accentOverride === undefined ? 0.022 : 0.1} />
          <stop offset="1" stopColor={bg} stopOpacity="0.1" />
        </linearGradient>
        <linearGradient id={hairGradId} x1="50" y1="14" x2="50" y2="83" gradientUnits="userSpaceOnUse">
          <stop stopColor={p.hairHi} />
          <stop offset=".55" stopColor={p.hair} />
          <stop offset="1" stopColor={p.hairSh} />
        </linearGradient>
        <linearGradient id={glowId} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={p.hair} />
          <stop offset="1" stopColor={p.hairSh} />
        </linearGradient>
      </defs>}
      <g data-layer="backdrop">
        <circle cx="50" cy="50" r={small && !portrait ? 46 : 50} fill={bg} />
        {portrait
          ? accentOverride !== undefined && <circle cx="50" cy="50" r="50" fill={accentOverride} opacity=".09" />
          : <circle cx="50" cy="50" r={small ? 46 : 50} fill={`url(#${bgGradId})`} />}
        {!small && <ellipse className={css.animeShadow} cx="50" cy="91" rx={portrait ? 29 : 30} ry={portrait ? 3 : 3.15} fill={p.hairSh} opacity=".11" />}
      </g>
      <g className={css.animeHead} data-layer="character">
        <g className={follow ? css.animeTurn : undefined}>
          <g className={css.animeLocks} data-layer="back-hair">
            {layers.backdrop.map((shape, i) => renderShape(shape, String(i)))}
            <path d={layers.backHairPath} fill={portrait ? p.hair : `url(#${glowId})`} />
            <path d={layers.neckPath} fill={p.hairSh} />
            {layers.outfit.map((shape, i) => renderShape(shape, String(i)))}
          </g>
          {layers.ears.map(({ cx, cy }) => <circle key={cx} cx={cx} cy={cy} r="4.1" fill={p.skin} />)}
          <g data-layer="face">
            <path d={layers.facePath} fill={p.skin} />
            {!portrait && !small && (
              <g clipPath={`url(#${clipId})`}>
                <path d={layers.bangsPath} fill={p.hairSh} opacity=".065" transform="translate(0 4.5)" />
              </g>
            )}
            <g fill={p.blush} opacity={activity === 'done' ? 0.88 : 0.66}>
              {portrait ? (
                <>
                  <ellipse cx="35.7" cy="64.6" rx="3.65" ry="1.77" />
                  <ellipse cx="64.3" cy="64.6" rx="3.65" ry="1.77" />
                </>
              ) : (
                <>
                  <ellipse cx="36.1" cy="65.1" rx="3.95" ry="1.82" transform="rotate(10 36.1 65.1)" />
                  <ellipse cx="63.9" cy="65.1" rx="3.95" ry="1.82" transform="rotate(-10 63.9 65.1)" />
                </>
              )}
            </g>
            <g transform={`translate(${gaze.dx} ${gaze.dy})`}>
              <g className={css.animeGaze}>
                <g className={follow ? css.animeFollow : undefined}>
                  <g className={css.animeEyes} data-layer="eyes">
                    <g transform={eyeTransform}>{eyesFor(seat, showIris ? 'idle' : activity)}</g>
                    {showIris && iris.map((shape, i) => renderShape(shape, String(i)))}
                  </g>
                </g>
              </g>
            </g>
            {activity === 'idle' && layers.brows.map(d => <path key={d} d={d} stroke={p.eye} strokeWidth="1.8" />)}
            <path data-layer="mouth" transform="translate(10 10.95) scale(.8)" d={mouth} stroke={p.eye} strokeWidth={small ? (portrait ? 2.5 : 2.4) : 1.85} fill={mouth.endsWith('Z') ? '#ff929a' : 'none'} />
          </g>
          <path className={css.animeLocks} data-layer="side-locks" d={layers.sideLocksPath} fill={hair} />
          <path data-layer="bangs" transform="translate(0 -1.4) scale(1 1.1)" d={layers.bangsPath} fill={hair} />
          <g data-layer="accessory" className={seat.accessoryId === 'rose-spectacles' ? undefined : css.animeOrnament}>
            {ornaments.map((shape, i) => renderShape(shape, String(i)))}
          </g>
        </g>
      </g>
      <g className={css.animeFx} data-layer="pose-fx" data-pose={activity}>
        <g transform={small ? 'translate(5 5) scale(.9)' : undefined}>{gesture(activity, accent)}</g>
      </g>
    </svg>
  )
}
