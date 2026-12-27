// @vitest-environment jsdom
/** A resting portrait is one image that holds the same drawing. */
import { cleanup, render } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { kit } from '../src/index.ts'
import { drawAnimeAvatar } from '../src/avatar/anime-avatar.tsx'
import { Portrait, svgMarkup } from '../src/avatar/still-face.tsx'

afterEach(cleanup)

/** Elements with their sorted attributes, without what an image of a resting portrait leaves out. */
const elements = (markup: string) => {
  const host = document.createElement('div')
  host.innerHTML = markup
  return [...host.querySelectorAll('*')].map(node => [
    node.tagName,
    node.parentElement?.tagName,
    ...[...node.attributes].filter(({ name }) => name !== 'class' && name !== 'style').map(({ name, value }) => `${name}=${value}`).sort(),
  ].join(' '))
}

describe('a resting portrait', () => {
  it('holds every element of the drawing for each character and expression, in both sizes and themes', () => {
    for (const [index, seat] of kit.ANIME_AVATAR_ROSTER.entries()) for (const [at, activity] of kit.ACTIVITIES.entries()) {
      const [size, theme] = (index + at) % 2 === 0 ? [22, 'light'] as const : [48, 'dark'] as const
      const drawing = drawAnimeAvatar({ seat, size, theme, activity }, 'face')
      expect(elements(svgMarkup(drawing)), `${seat.assetId} ${activity}`).toEqual(elements(renderToStaticMarkup(drawing)))
    }
  }, 30_000)

  it('is one element, and becomes a drawing while the agent works or the eyes follow something', () => {
    const [seat] = kit.ANIME_AVATAR_ROSTER
    if (seat === undefined) throw new Error('no character')
    const view = render(<Portrait seat={seat} size={22} theme="light" />)
    expect(view.container.querySelectorAll('*')).toHaveLength(1)
    expect(view.container.querySelector('img')?.src).toContain('data:image/svg+xml,%3Csvg%20xmlns%3D')
    view.rerender(<Portrait seat={seat} size={22} theme="light" live activity="thinking" />)
    expect(view.container.querySelector('svg')?.dataset['animeMotion']).toBe('live')
    view.rerender(<Portrait seat={seat} size={22} theme="light" lookAt={{ x: 1, y: 0 }} />)
    expect(view.container.querySelector('svg')).not.toBeNull()
    view.rerender(<Portrait seat={seat} size={22} theme="light" live activity="offline" />)
    expect(view.container.querySelector('img')).not.toBeNull()
  })
})
