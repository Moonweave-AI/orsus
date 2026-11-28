// @vitest-environment jsdom
/** Agent artwork: a still image per resident, animation in the open conversation, and the still as fallback. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

const mount = vi.hoisted(() => vi.fn())
vi.mock('open-bot-avatar/dom', () => ({ mountAvatar: mount }))

import { LiveArtwork, StillArtwork, stillSource } from '../src/chat/AgentArtwork.tsx'

afterEach(() => {
  cleanup()
  mount.mockReset()
})

describe('agent artwork', () => {
  it('derives one stable still image per resident and renders it without animation', () => {
    expect(stillSource('res-a')).toBe(stillSource('res-a'))
    expect(stillSource('res-a').startsWith('data:image/svg+xml')).toBe(true)
    const { container } = render(<StillArtwork residentId="res-a" />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe(stillSource('res-a'))
  })

  it('mounts the animation once for the resident, follows state changes, and destroys it on unmount', () => {
    const handle = { update: vi.fn(), destroy: vi.fn() }
    mount.mockReturnValue(handle)
    const { rerender, unmount } = render(<LiveArtwork residentId="res-a" state="thinking" />)
    expect(mount).toHaveBeenCalledOnce()
    expect(mount.mock.calls[0]?.[1]).toMatchObject({ state: 'thinking', reducedMotion: 'system' })
    rerender(<LiveArtwork residentId="res-a" state="working" />)
    expect(handle.update).toHaveBeenCalledWith({ state: 'working' })
    unmount()
    expect(handle.destroy).toHaveBeenCalledOnce()
  })

  it('falls back to the still image when the animation cannot start', () => {
    mount.mockImplementation(() => { throw new Error('no canvas') })
    const { container } = render(<LiveArtwork residentId="res-b" state="idle" />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe(stillSource('res-b'))
  })
})
