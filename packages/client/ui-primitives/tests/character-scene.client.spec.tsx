// @vitest-environment jsdom
/** Scenes of greetings and guides. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CharacterScene, CharacterStage } from '../src/index.ts'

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

  it('shuts or half opens the eyes of the character who holds the edge and leaves the others as they are', () => {
    const scene = (eyes?: 'open' | 'shut' | 'peek') => render(
      <CharacterScene hands eyes={eyes} guests={[{ id: 'av36', size: 100, x: 0, y: 0 }]} />,
    ).container.firstElementChild!
    const drawings = [scene(), scene('shut'), scene('peek')].map(each => each.innerHTML)
    expect(new Set(drawings).size).toBe(3)
    expect(scene('peek').getAttribute('data-eyes')).toBe('peek')
    expect(scene().getAttribute('data-eyes')).toBe('open')
  })
})

describe('CharacterStage', () => {
  it('shows the card between its header and footer and keeps the sky out of the reading order', () => {
    const page = (view: string, footer?: string) => (
      <CharacterStage view={view} header="Orsus" footer={footer} guests={[{ id: 'av36', size: 100, x: 0, y: 0 }]}><p>{view}</p></CharacterStage>
    )
    const { container, rerender } = render(page('first', 'v1'))
    expect(container.textContent).toBe('Orsusfirstv1')
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    rerender(page('second'))
    expect(container.textContent).toBe('Orsussecond')
  })

  it('grows and shrinks smoothly between two steps, and not at all when motion is unwanted', () => {
    const cancel = vi.fn()
    const animate = vi.fn(() => ({ cancel }))
    let height = 100
    let still = false
    vi.stubGlobal('matchMedia', () => ({ matches: still, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height)
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate })
    try {
      const page = (view: string) => <CharacterStage view={view} guests={[]}>{view}</CharacterStage>
      const { rerender } = render(page('one'))
      height = 160
      rerender(page('one'))
      expect(animate).not.toHaveBeenCalled()
      height = 220
      rerender(page('two'))
      expect(animate).toHaveBeenCalledOnce()
      still = true
      height = 90
      rerender(page('three'))
      expect(cancel).toHaveBeenCalledOnce()
      expect(animate).toHaveBeenCalledOnce()
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'animate')
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })
})
