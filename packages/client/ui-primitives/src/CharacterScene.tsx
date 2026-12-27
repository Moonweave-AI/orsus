/** Picture for greetings and guides: characters of the avatar roster looking over its lower edge. */

import type { CSSProperties, ReactNode } from 'react'
import clsx from 'clsx'
import { AnimeAvatar, getAnimeAvatarById } from './avatar/anime-avatar.tsx'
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
}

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
  /** Extra class on the scene, for example for its height. */
  readonly className?: string | undefined
}

const STARS = [[40, 34, 9], [96, 66, 5], [150, 26, 6], [446, 30, 6], [508, 62, 5], [560, 32, 10]] as const

const star = (x: number, y: number, r: number) => {
  const waist = r * 0.18
  return `M${x} ${y - r}Q${x + waist} ${y - waist} ${x + r} ${y}Q${x + waist} ${y + waist} ${x} ${y + r}`
    + `Q${x - waist} ${y + waist} ${x - r} ${y}Q${x - waist} ${y - waist} ${x} ${y - r}Z`
}

/**
 * Draw a scene in the colors of the current theme. It is decoration, so assistive technology skips it.
 * @param props - characters, tiles and speech bubble.
 * @returns the picture, as wide as its container.
 */
export function CharacterScene({ guests, tiles = [], speech, className }: CharacterSceneProps): ReactNode {
  const theme = useLabTheme()
  return (
    <div className={clsx(css.scene, className)} data-theme={theme} aria-hidden="true">
      <svg className={css.sky} viewBox="0 0 600 196" preserveAspectRatio="xMidYMid slice">
        <circle className={css.ring} cx="300" cy="190" r="168" />
        <path className={css.path} d="M-10 150C120 40 200 120 300 70S500 20 620 96" />
        {STARS.map(([x, y, r]) => <path key={x} className={css.star} d={star(x, y, r)} />)}
      </svg>
      {tiles.map(({ key, x, y, icon }, index) => (
        <span key={key} className={css.tile} style={{ '--x': `${x}px`, '--y': `${y}px`, '--turn': index } as CSSProperties}>{icon}</span>
      ))}
      {guests.map(({ id, size, x, y, tilt = 0 }, index) => {
        const seat = getAnimeAvatarById(id)
        if (seat === undefined) return null
        return (
          <span key={id} className={css.guest} style={{ '--x': `${x}px`, '--y': `${y}px`, '--tilt': `${tilt}deg`, '--turn': index } as CSSProperties}>
            <AnimeAvatar seat={seat} size={size} theme={theme} mood="happy" live />
          </span>
        )
      })}
      {speech === undefined ? null : <span className={css.speech}>{speech}</span>}
    </div>
  )
}
