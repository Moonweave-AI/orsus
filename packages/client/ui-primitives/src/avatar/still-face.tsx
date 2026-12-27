/** A resting face as one image element instead of the roughly 300 elements of its drawing. */
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { AnimeAvatar, drawAnimeAvatar, type AnimeAvatarProps } from './anime-avatar.tsx'
import css from '../kit/kit.module.css'

/** SVG attributes that keep their capital letters; every other one is written with hyphens. */
const CASED = new Set(['viewBox', 'gradientUnits', 'gradientTransform', 'patternUnits', 'preserveAspectRatio'])

const escaped = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

/**
 * Write a drawing of plain SVG elements as markup, without class names, styles and handlers.
 * @param node - what the portrait function returned.
 * @returns SVG markup.
 */
export function svgMarkup(node: ReactNode): string {
  return Children.toArray(node).map((child) => {
    if (!isValidElement<Record<string, ReactNode>>(child)) return typeof child === 'string' ? escaped(child) : ''
    if (typeof child.type !== 'string') return svgMarkup(child.props.children)
    const attributes = Object.entries(child.props).flatMap(([name, value]) => (
      name === 'className' || !(typeof value === 'string' || typeof value === 'number')
        ? []
        : [` ${CASED.has(name) ? name : name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}="${escaped(String(value))}"`]
    )).join('')
    return `<${child.type}${attributes}>${svgMarkup(child.props.children)}</${child.type}>`
  }).join('')
}

/** Images by everything that changes a resting face; faces, colors, expressions and sizes bound their number. */
const images = new Map<string, string>()

/**
 * Address of the image that holds a drawing. A drawing is written once and then shared.
 * @param key - everything that changes the drawing.
 * @param draw - makes the drawing from plain SVG elements.
 * @returns a `data:` address.
 */
export function drawingImage(key: string, draw: () => ReactElement): string {
  let src = images.get(key)
  if (src === undefined) {
    src = `data:image/svg+xml,${encodeURIComponent(svgMarkup(draw()).replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'))}`
    images.set(key, src)
  }
  return src
}

/**
 * Whether a portrait stays motionless, so that one image can stand for its drawing.
 * @param props - props of the portrait.
 * @returns true when nothing in it moves or follows the pointer.
 */
export function isResting({ live = false, still = false, activity = 'idle', lookAt = null }: AnimeAvatarProps): boolean {
  return lookAt === null && (!live || still || activity === 'offline')
}

/**
 * Resting portrait of one character.
 * @param props - props of the portrait; motion settings are ignored.
 * @returns one image that looks like the drawing.
 */
export function StillFace(props: AnimeAvatarProps): ReactElement {
  const { seat, size, theme, activity = 'idle', mood = 'neutral', accentOverride = '' } = props
  // The drawing has two versions, one up to 32 pixels and one above.
  const key = [seat.assetId, seat.sha256, theme, activity, mood, accentOverride, size <= 32].join('|')
  const src = drawingImage(key, () => drawAnimeAvatar({ ...props, live: false, still: true, lookAt: null }, 'face'))
  return (
    <img
      className={css.animeSvg}
      src={src}
      width={size}
      height={size}
      alt=""
      draggable={false}
      decoding="sync"
      data-anime-seat={seat.assetId}
      data-anime-activity={activity}
      data-anime-motion="still"
      data-anime-theme={theme}
      aria-hidden="true"
    />
  )
}

/**
 * Portrait of one character: a drawing while something in it moves, otherwise one image.
 * @param props - props of the portrait.
 * @returns the portrait.
 */
export function Portrait(props: AnimeAvatarProps): ReactElement {
  return isResting(props) ? <StillFace {...props} /> : <AnimeAvatar {...props} />
}
