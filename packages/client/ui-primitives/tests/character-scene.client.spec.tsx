// @vitest-environment jsdom
/** Scenes of greetings and guides. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { CharacterScene } from '../src/index.ts'

afterEach(cleanup)

describe('CharacterScene', () => {
  it('draws the named characters, tiles and speech as decoration', () => {
    const { container } = render(
      <CharacterScene
        speech="Hi"
        guests={[{ id: 'av36', size: 100, x: 0, y: -10 }, { id: 'av05', size: 80, x: 90, y: 4, tilt: 6 }]}
        tiles={[{ key: 'folder', x: -120, y: 40, icon: <b>folder</b> }]}
      />,
    )
    const scene = container.firstElementChild!
    expect(scene.getAttribute('aria-hidden')).toBe('true')
    expect([...scene.querySelectorAll('[data-anime-seat]')].map(face => face.getAttribute('data-anime-seat'))).toEqual(['av36', 'av05'])
    expect(scene.textContent).toBe('folderHi')
  })

  it('leaves out an unknown character and an absent speech bubble', () => {
    const { container } = render(<CharacterScene guests={[{ id: 'av99', size: 100, x: 0, y: 0 }]} />)
    expect(container.querySelector('[data-anime-seat]')).toBeNull()
    expect(container.textContent).toBe('')
  })
})
