/** Picture for greetings and guides: characters of the avatar roster looking over its lower edge. */

import { Fragment, type CSSProperties, type ReactNode } from 'react'
import clsx from 'clsx'
import { AnimeAvatar, getAnimeAvatarById, type AnimeActivity } from './avatar/anime-avatar.tsx'
import { useLabTheme } from './avatar/Bot.tsx'
import css from './CharacterScene.module.css'

/** One character of a scene. */
export interface SceneGuest {
  /** Roster id, `av01` to `av40`. */
  readonly id: string
  /** Width in pixels. */
  readonly size: number
  /** Distance of the center from the middle of the scene, in pixels. */
  readonly x: number
  /** Height above the lower edge, in pixels; below zero hides part of the character. */
  readonly y: number
  /** Rotation in degrees. */
  readonly tilt?: number | undefined
  /** Expression and pose; a smile without it. */
  readonly activity?: AnimeActivity | undefined
}

/** What the eyes do: follow each character's own pose, squeeze shut, or leave one eye open. */
export type SceneEyes = 'open' | 'shut' | 'peek'

/** Drawn faces whose eyes are shut or half shut. */
const EYES: Record<Exclude<SceneEyes, 'open'>, AnimeActivity> = { shut: 'done', peek: 'handoff' }

/** One icon or logo on a tile that floats between the characters. */
export interface SceneTile {
  /** Unique name within the scene. */
  readonly key: string
  /** Distance of the center from the middle of the scene, in pixels. */
  readonly x: number
  /** Distance from the upper edge, in pixels. */
  readonly y: number
  /** The icon or logo. */
  readonly icon: ReactNode
}

/** Props of {@link CharacterScene}. */
export interface CharacterSceneProps {
  /** Characters; later ones overlap earlier ones. */
  readonly guests: readonly SceneGuest[]
  /** Tiles above the characters. */
  readonly tiles?: readonly SceneTile[] | undefined
  /** Words in the speech bubble. */
  readonly speech?: string | undefined
  /** Whether every character holds the lower edge with both hands. */
  readonly hands?: boolean | undefined
  /** Eyes of every character; `open` without it. */
  readonly eyes?: SceneEyes | undefined
  /** Point that every smiling character looks at, from -1 to 1 on both axes. */
  readonly lookAt?: { readonly x: number; readonly y: number } | undefined
  /** Leave out the sky, for a scene that stands on a background of its own. */
  readonly bare?: boolean | undefined
  /** Extra class on the scene, for example for its height. */
  readonly className?: string | undefined
}

const STARS = [[40, 34, 9], [96, 66, 5], [150, 26, 6], [446, 30, 6], [508, 62, 5], [560, 32, 10]] as const

/**
 * Path of a four-pointed star.
 * @param x - center from the left.
 * @param y - center from the top.
 * @param r - distance from the center to a point.
 * @returns the path data.
 */
export const starPath = (x: number, y: number, r: number): string => {
  const waist = r * 0.18
  return [
    'M', x, y - r,
    'Q', x + waist, y - waist, x + r, y,
    'Q', x + waist, y + waist, x, y + r,
    'Q', x - waist, y + waist, x - r, y,
    'Q', x - waist, y - waist, x, y - r,
    'Z',
  ].join(' ')
}

/**
 * Draw a scene in the colors of the current theme. It is decoration, so assistive technology skips it.
 * @param props - characters, tiles and speech bubble.
 * @returns the picture, as wide as its container.
 */
export function CharacterScene({ guests, tiles = [], speech, hands = false, eyes = 'open', lookAt, bare = false, className }: CharacterSceneProps): ReactNode {
  const theme = useLabTheme()
  return (
    <div className={clsx(css.scene, bare && css.bare, className)} data-theme={theme} data-eyes={eyes} aria-hidden="true">
      {!bare && <svg className={css.sky} viewBox="0 0 600 196" preserveAspectRatio="xMidYMid slice">
        <circle className={css.ring} cx="300" cy="190" r="168" />
        <path className={css.path} d="M-10 150C120 40 200 120 300 70S500 20 620 96" />
        {STARS.map(([x, y, r]) => <path key={x} className={css.star} d={starPath(x, y, r)} />)}
      </svg>}
      {tiles.map(({ key, x, y, icon }, index) => (
        <span key={key} className={css.tile} style={{ '--x': `${x}px`, '--y': `${y}px`, '--turn': index } as CSSProperties}>{icon}</span>
      ))}
      {guests.map(({ id, size, x, y, tilt = 0, activity = 'idle' }, index) => {
        const seat = getAnimeAvatarById(id)
        if (seat === undefined) return null
        const pose = eyes === 'open' ? activity : EYES[eyes]
        const place = { '--x': `${x}px`, '--y': `${y}px`, '--tilt': `${tilt}deg`, '--turn': index, '--size': `${size}px`, '--skin': seat.palette.skin } as CSSProperties
        return (
          <Fragment key={id}>
            <span className={css.guest} style={place}>
              <AnimeAvatar seat={seat} size={size} theme={theme} mood="happy" activity={pose} live lookAt={pose === 'idle' ? lookAt : undefined} />
            </span>
            {hands && <span className={css.hands} style={place}><i /><i /></span>}
          </Fragment>
        )
      })}
      {speech === undefined ? null : <span className={css.speech}>{speech}</span>}
    </div>
  )
}
