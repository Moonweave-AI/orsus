/** Full page with one card in the middle and characters looking over its upper edge. */

import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { useLabTheme } from './avatar/Bot.tsx'
import { CharacterScene, starPath, type CharacterSceneProps } from './CharacterScene.tsx'
import css from './CharacterStage.module.css'

/** Props of {@link CharacterStage}. */
export interface CharacterStageProps extends Pick<CharacterSceneProps, 'guests' | 'tiles' | 'speech' | 'hands' | 'eyes' | 'lookAt'> {
  /** Name of the current step; the card changes its height smoothly when this name changes. */
  readonly view: string
  /** Line above the characters, for example the brand. */
  readonly header?: ReactNode
  /** Line below the card, for example the version. */
  readonly footer?: ReactNode
  /** Content of the card. */
  readonly children: ReactNode
}

/** Room for the speech bubble above the tallest character, in pixels. */
const BUBBLE = 50

const STARS = [
  [92, 176, 11], [168, 318, 6], [236, 112, 7], [318, 226, 5], [66, 470, 7], [272, 512, 5],
  [806, 206, 5], [884, 116, 8], [958, 300, 6], [1032, 188, 11], [1060, 452, 7], [852, 500, 5],
] as const

/**
 * Lay out a page of a greeting, a sign-in or a guide. The characters and the sky are decoration for assistive technology.
 * @param props - characters, card content and the lines around them.
 * @returns the page, as large as its container.
 */
export function CharacterStage({ view, header, footer, children, ...scene }: CharacterStageProps): ReactNode {
  const theme = useLabTheme()
  const card = useRef<HTMLDivElement>(null)
  const last = useRef<{ view: string; height: number } | undefined>(undefined)
  useLayoutEffect(() => {
    const element = card.current
    if (element === null) return
    const before = last.current
    const height = element.offsetHeight
    last.current = { view, height }
    if (before === undefined || before.view === view || before.height === height
      || typeof element.animate !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const change = element.animate([{ height: `${before.height}px`, overflow: 'hidden' }, { height: `${height}px`, overflow: 'hidden' }],
      { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
    return () => { change.cancel() }
  })
  return (
    <div className={css.stage} data-theme={theme}>
      <svg className={css.sky} viewBox="0 0 1120 760" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <circle className={css.moon} cx="560" cy="300" r="300" />
        <path className={css.path} d="M-20 420C130 220 250 380 380 250S720 60 860 220 1040 330 1140 210" />
        {STARS.map(([x, y, r]) => <path key={x} className={css.star} d={starPath(x, y, r)} />)}
        <path className={css.far} d="M0 660q70-54 148-22 44-58 124-34 60 18 78 54 96-44 172 4 72-58 160-24 54 20 74 52 84-40 160-4 56-46 130-26 48 14 74 44V760H0Z" />
        <path className={css.near} d="M0 712q88-46 172-8 62-44 138-16 46 16 66 42 90-34 168 2 76-44 152-12 44 18 62 42 92-36 174-4 64-40 188-14V760H0Z" />
      </svg>
      {header === undefined ? null : <div className={css.header}>{header}</div>}
      <div className={css.middle} style={{ '--crowd': `${Math.max(...scene.guests.map(({ size, y }) => size + y)) + BUBBLE}px` } as CSSProperties}>
        <CharacterScene bare className={css.crowd} {...scene} />
        <div ref={card} className={css.card}>{children}</div>
      </div>
      {footer === undefined ? null : <div className={css.footer}>{footer}</div>}
    </div>
  )
}
