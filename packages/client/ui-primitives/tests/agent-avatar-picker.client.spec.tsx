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

      const stateGroup = screen.getByRole('radiogroup', { name: 'State preview' })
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
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Live motion' }).disabled).toBe(true)
      expect(screen.getByText('Reduced motion')).toBeTruthy()
    } finally {
      window.matchMedia = origMatchMedia
    }
  })
})
