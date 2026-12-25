// @vitest-environment jsdom
/** Custom bot silhouette/color presets, global agent look sync, and AgentAvatarPicker interaction tests. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kit } from '../src/index.ts'

afterEach(() => {
  cleanup()
  kit.setAgentLook('agent-sync', undefined)
})

describe('botLook and avatar presets', () => {
  it('encodes, parses, and resolves custom silhouettes and dual-theme colors', () => {
    const spec = kit.encodeBotAvatar('crown', 'coral')
    expect(spec).toBe('crown:coral')
    expect(kit.parseBotAvatar(spec)).toEqual({ shapeId: 'crown', colorId: 'coral' })

    const darkLook = kit.botLook('Atlas', 'dark', spec)
    const lightLook = kit.botLook('Atlas', 'light', spec)
    expect(darkLook.shapeId).toBe('crown')
    expect(darkLook.colorId).toBe('coral')
    expect(darkLook.def.id).toBe('crown')
    expect(darkLook.color).toBe('#ff8b7b')
    expect(lightLook.color).toBe('#c84b39')

    const hexLook = kit.botLook('Atlas', 'dark', 'orb:#22aa88')
    expect(hexLook.shapeId).toBe('orb')
    expect(hexLook.color).toBe('#22aa88')
  })

  it('syncs persisted agent looks to mounted AgentAvatar components via syncAgentLooks', async () => {
    const { container } = render(<kit.AgentAvatar agentId="agent-sync" name="Atlas" live={false} />)
    expect(container.querySelector('[data-tinted="true"]')).toBeNull()
    await act(async () => {
      kit.syncAgentLooks([{ id: 'agent-sync', avatar: 'visor:emerald' }])
      await Promise.resolve()
    })
    expect(container.querySelector('[data-tinted="true"]')).not.toBeNull()
  })

  it('draws a still portrait at rest while the agent waits, and a live one waiting', () => {
    const { container } = render(
      <>
        <kit.AgentAvatar agentId="agent-busy" name="Atlas" />
        <kit.AgentAvatar agentId="agent-busy" name="Atlas" live />
      </>,
    )
    const activities = (): (string | undefined)[] => Array.from(
      container.querySelectorAll<HTMLElement>('[data-act][data-ring]'), dot => dot.dataset.act,
    )
    act(() => { kit.setAgentActivity('agent-busy', 'approval') })
    expect(activities()).toEqual(['idle', 'approval'])
    act(() => { kit.clearAgentActivity('agent-busy') })
    expect(activities()).toEqual(['idle', 'idle'])
  })
})

describe('AgentAvatarPicker', () => {
  it('lets the user pick bot shapes, colors, shuffle, and reset to Auto', () => {
    const onChange = vi.fn()
    const { rerender } = render(<kit.AgentAvatarPicker name="Nova" value="" onChange={onChange} />)

    fireEvent.click(screen.getByRole('tab', { name: 'Classic (10)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Crown' }))
    expect(onChange).toHaveBeenLastCalledWith(expect.stringMatching(/^crown:/))

    rerender(<kit.AgentAvatarPicker name="Nova" value="crown:sky" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Coral' }))
    expect(onChange).toHaveBeenLastCalledWith('crown:coral')

    fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }))
    expect(onChange).toHaveBeenCalledTimes(3)

    fireEvent.click(screen.getByRole('button', { name: 'Auto' }))
    expect(onChange).toHaveBeenLastCalledWith('')
  })

  it('previews the automatic look that the pressed shape describes, by name before the agent exists and by id after', () => {
    const shapesOf = (root: Element | null | undefined): string[] => [...(root?.querySelectorAll('path') ?? [])].map(path => path.getAttribute('d') ?? '')
    const pressedShape = (): Element | undefined => screen.getAllByRole('button', { pressed: true }).find(button => button.getAttribute('data-active') === 'true' && button.querySelector('svg') !== null)
    const referenceShape = (look: ReturnType<typeof kit.botLook>): string[] => {
      const { container: reference, unmount } = render(<kit.Bot name="Nova" avatar={kit.encodeBotAvatar(look.shapeId, look.colorId)} size={26} live={false} />)
      const paths = shapesOf(reference)
      unmount()
      return paths
    }
    const rgb = (hex: string): string => `rgb(${[1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16)).join(', ')})`
    const previewInk = (root: HTMLElement): string | undefined => root.querySelector<HTMLElement>('[data-avatar-tab] > div > :first-child [data-bot-live]')?.style.color
    const { container, rerender } = render(<kit.AgentAvatarPicker name="Nova" value="" onChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Classic (10)' }))
    // The test document renders the light theme.
    const byName = kit.botLook('Nova', 'light')
    expect(previewInk(container)).toBe(rgb(byName.color))
    expect(shapesOf(pressedShape())).toEqual(referenceShape(byName))

    rerender(<kit.AgentAvatarPicker name="Nova" agentId="agent-7" value="" onChange={vi.fn()} />)
    const byId = kit.botLook('Nova', 'light', undefined, 'agent-7')
    expect(previewInk(container)).toBe(rgb(byId.color))
    expect(shapesOf(pressedShape())).toEqual(referenceShape(byId))
  })

  it('provides a searchable, keyboard-navigable 12-state preview strip without mutating persisted avatar value', () => {
    const onChange = vi.fn()
    const onReactEscape = vi.fn()
    const onDocEscape = vi.fn()
    const docListener = (event: KeyboardEvent): void => { if (event.key === 'Escape') onDocEscape() }
    document.addEventListener('keydown', docListener)
    try {
      const { container } = render(
        <div onKeyDown={(event) => { if (event.key === 'Escape') onReactEscape() }}>
          <kit.AgentAvatarPicker name="Nova" agentId="picker-12" value="crown:coral" onChange={onChange} />
        </div>,
      )
      const root = container.querySelector('[data-preview-activity]') as HTMLElement
      expect(root.getAttribute('data-preview-activity')).toBe('idle')

      const disclosure = screen.getByRole('button', { name: 'State preview' })
      expect(disclosure.getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByRole('radiogroup', { name: 'State preview' })).toBeNull()
      fireEvent.click(disclosure)
      expect(disclosure.getAttribute('aria-expanded')).toBe('true')
      const stateGroup = screen.getByRole('radiogroup', { name: 'State preview' })
      expect(disclosure.getAttribute('aria-controls')).toBe(stateGroup.closest('[id]')?.id)
      const radios = within(stateGroup).getAllByRole('radio')
      expect(radios).toHaveLength(12)

      // Keyboard navigation moves selection & focus across states without calling onChange.
      radios[0]?.focus()
      fireEvent.keyDown(radios[0] as HTMLElement, { key: 'ArrowRight' })
      expect(root.getAttribute('data-preview-activity')).toBe('listening')
      expect(document.activeElement?.getAttribute('data-state-option')).toBe('listening')

      fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'End' })
      expect(root.getAttribute('data-preview-activity')).toBe('offline')

      fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Home' })
      expect(root.getAttribute('data-preview-activity')).toBe('idle')
      expect(onChange).not.toHaveBeenCalled()

      // Search filters by id or label; Escape clears the query without bubbling to parent dialogs or document listeners.
      const search = screen.getByRole('searchbox', { name: 'Filter states…' })
      fireEvent.change(search, { target: { value: 'handoff' } })
      expect(within(stateGroup).getAllByRole('radio')).toHaveLength(1)
      fireEvent.click(within(stateGroup).getByRole('radio', { name: 'Handing off' }))
      expect(root.getAttribute('data-preview-activity')).toBe('handoff')
      expect(container.querySelector('[data-act="handoff"]')).not.toBeNull()

      fireEvent.change(search, { target: { value: 'zzznomatch' } })
      expect(screen.getByRole('status').textContent).toBe('No matching states')

      fireEvent.keyDown(search, { key: 'Escape' })
      expect((search as HTMLInputElement).value).toBe('')
      expect(within(screen.getByRole('radiogroup', { name: 'State preview' })).getAllByRole('radio')).toHaveLength(12)
      expect(onReactEscape).not.toHaveBeenCalled()
      expect(onDocEscape).not.toHaveBeenCalled()

      // Live motion toggle pauses animation while keeping selected state preview visible.
      const liveBtn = screen.getByRole('button', { name: 'Live motion' })
      expect(liveBtn.getAttribute('aria-pressed')).toBe('true')
      fireEvent.click(liveBtn)
      expect(liveBtn.getAttribute('aria-pressed')).toBe('false')
      expect(root.getAttribute('data-preview-live')).toBe('false')
      expect(onChange).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', docListener)
    }
  })

  it('keeps the state filter while an input method or an ordinary key owns the press', () => {
    render(<kit.AgentAvatarPicker name="Nova" value="orb:sky" onChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'State preview' }))
    const search = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Filter states…' })
    fireEvent.change(search, { target: { value: 'handoff' } })

    for (const press of [{ key: 'Escape', isComposing: true }, { key: 'Escape', keyCode: 229 }, { key: 'a' }]) {
      expect(fireEvent.keyDown(search, press)).toBe(true)
      expect(search.value).toBe('handoff')
    }

    expect(fireEvent.keyDown(search, { key: 'Escape' })).toBe(false)
    expect(search.value).toBe('')
  })

  it('disables live motion in the preview when prefers-reduced-motion is active', () => {
    const origMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      onchange: null,
      dispatchEvent: vi.fn(() => false),
    }))
    try {
      const { container } = render(<kit.AgentAvatarPicker name="Nova" value="orb:sky" onChange={vi.fn()} />)
      const root = container.querySelector('[data-preview-activity]') as HTMLElement
      expect(root.getAttribute('data-reduced-motion')).toBe('true')
      expect(root.getAttribute('data-preview-live')).toBe('false')
      fireEvent.click(screen.getByRole('button', { name: 'State preview' }))
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Live motion' }).disabled).toBe(true)
      expect(screen.getByText('Reduced motion')).toBeTruthy()
    } finally {
      window.matchMedia = origMatchMedia
    }
  })
})

describe('AgentAvatarPicker character roster', () => {
  const seatIds = Array.from({ length: 40 }, (_, index) => `AV${String(index + 1).padStart(2, '0')}`)
  const options = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('[data-anime-option]')]
  const motion = (assetId: string): string | null | undefined =>
    document.querySelector(`[data-anime-option="${assetId}"] [data-anime-motion]`)?.getAttribute('data-anime-motion')
  const seriesLabel = (key: string, locale: 'labelEn' | 'labelZh'): string | undefined =>
    kit.ANIME_SERIES.find(item => item.key === key)?.[locale]
  const reduceMotion = (): (() => void) => {
    const original = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      onchange: null,
      dispatchEvent: vi.fn(() => false),
    }))
    return () => { window.matchMedia = original }
  }

  it('labels all 40 characters with English and Chinese canonical names in the active locale', () => {
    const { unmount } = render(<kit.AgentAvatarPicker name="Nova" value="" onChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Anime (40)' }))
    expect(options().map(option => option.getAttribute('data-seat-id'))).toEqual(seatIds)
    for (const [index, seat] of kit.ANIME_AVATAR_ROSTER.entries()) {
      const option = options()[index]!
      expect(option.getAttribute('aria-label')).toBe(`${seat.seatId} ${seat.nameEn} · ${seat.nameZh} (${seriesLabel(seat.series, 'labelEn')})`)
      expect(option.textContent).toBe(seat.nameZh)
    }
    unmount()

    const seat = kit.getAnimeAvatarById('av19')!
    const value = kit.encodeAvatarRef({ version: 1, assetId: seat.assetId, sha256: seat.sha256 })
    render(
      <kit.LabCopyContext.Provider value={kit.zh}>
        <kit.AgentAvatarPicker name="Nova" value={value} onChange={vi.fn()} />
      </kit.LabCopyContext.Provider>,
    )
    expect(options().map(option => option.getAttribute('data-seat-id'))).toEqual(seatIds)
    for (const [index, item] of kit.ANIME_AVATAR_ROSTER.entries()) {
      expect(options()[index]!.getAttribute('aria-label')).toBe(`${item.seatId} ${item.nameZh} (${seriesLabel(item.series, 'labelZh')})`)
    }
    expect(screen.getByText(`AV19 · ${seat.nameZh}`)).toBeTruthy()
    expect(screen.getByRole('button', { name: `${seriesLabel('bocchi', 'labelZh')} 5` }).getAttribute('aria-pressed')).toBe('false')
  })

  it('animates a hovered character only for a mouse pointer and stops when the pointer leaves', () => {
    const onChange = vi.fn()
    const seat = kit.getAnimeAvatarById('av01')!
    render(<kit.AgentAvatarPicker name="Nova" value={kit.encodeAvatarRef({ version: 1, assetId: seat.assetId, sha256: seat.sha256 })} onChange={onChange} />)
    const hovered = document.querySelector<HTMLButtonElement>('[data-anime-option="av05"]')!
    expect(motion('av01')).toBe('live')
    expect(motion('av05')).toBe('still')

    for (const pointerType of ['touch', 'pen']) {
      fireEvent.pointerEnter(hovered, { pointerType })
      expect(motion('av05'), pointerType).toBe('still')
    }
    fireEvent.pointerEnter(hovered, { pointerType: 'mouse' })
    expect(motion('av05')).toBe('live')
    expect(document.querySelectorAll('[data-anime-option] [data-anime-motion="live"]')).toHaveLength(2)

    fireEvent.pointerLeave(hovered, { pointerType: 'mouse' })
    expect(motion('av05')).toBe('still')
    expect(motion('av01')).toBe('live')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps hovered and selected characters still under reduced motion', () => {
    const restore = reduceMotion()
    try {
      const seat = kit.getAnimeAvatarById('av01')!
      render(<kit.AgentAvatarPicker name="Nova" value={kit.encodeAvatarRef({ version: 1, assetId: seat.assetId, sha256: seat.sha256 })} onChange={vi.fn()} />)
      fireEvent.pointerEnter(document.querySelector('[data-anime-option="av05"]')!, { pointerType: 'mouse' })
      expect(document.querySelector('[data-anime-option] [data-anime-motion="live"]')).toBeNull()
      expect(document.querySelector('[data-preview-live]')!.getAttribute('data-preview-live')).toBe('false')
    } finally {
      restore()
    }
  })

  it('persists a clicked character as a digest-pinned reference that reopens selected and visible', () => {
    const onChange = vi.fn()
    const { container, rerender } = render(<kit.AgentAvatarPicker name="Nova" value="" onChange={onChange} />)
    expect(screen.getByRole('button', { name: 'Auto' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Classic (10)')
    expect(options()).toEqual([])
    fireEvent.click(screen.getByRole('tab', { name: 'Anime (40)' }))
    expect(container.querySelector('[data-anime-option][aria-checked="true"]')).toBeNull()
    expect(options()[0]!.tabIndex).toBe(0)

    fireEvent.click(document.querySelector('[data-anime-option="av05"]')!)
    const seat = kit.getAnimeAvatarById('av05')!
    const value = onChange.mock.calls.at(-1)?.[0] as string
    expect(kit.parseAvatarRef(value)).toEqual({ version: 1, assetId: 'av05', sha256: seat.sha256, fallbackTint: seat.fallbackTint })
    expect(kit.botLook('Renamed', 'light', value).animeSeat).toBe(seat)

    rerender(<kit.AgentAvatarPicker name="Renamed" value={value} onChange={onChange} />)
    const selected = container.querySelector<HTMLButtonElement>('[data-anime-option][aria-checked="true"]')!
    expect(selected.getAttribute('data-anime-option')).toBe('av05')
    expect(selected.tabIndex).toBe(0)
    expect(container.querySelector('[data-anime-avatar="av05"]')).not.toBeNull()
    expect(screen.getByText(`AV05 · ${seat.nameEn}`)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Auto' }).getAttribute('aria-pressed')).toBe('false')
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
