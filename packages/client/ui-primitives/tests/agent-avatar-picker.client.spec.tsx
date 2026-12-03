// @vitest-environment jsdom
/** Custom bot silhouette/color presets, global agent look sync, and AgentAvatarPicker interaction tests. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lab } from '../src/index.ts'

afterEach(() => {
  cleanup()
  lab.setAgentLook('agent-sync', undefined)
})

describe('botLook and avatar presets', () => {
  it('encodes, parses, and resolves custom silhouettes and dual-theme colors', () => {
    const spec = lab.encodeBotAvatar('crown', 'coral')
    expect(spec).toBe('crown:coral')
    expect(lab.parseBotAvatar(spec)).toEqual({ shapeId: 'crown', colorId: 'coral' })

    const darkLook = lab.botLook('Atlas', 'dark', spec)
    const lightLook = lab.botLook('Atlas', 'light', spec)
    expect(darkLook.shapeId).toBe('crown')
    expect(darkLook.colorId).toBe('coral')
    expect(darkLook.def.id).toBe('crown')
    expect(darkLook.color).toBe('#ff8b7b')
    expect(lightLook.color).toBe('#c84b39')

    const hexLook = lab.botLook('Atlas', 'dark', 'orb:#22aa88')
    expect(hexLook.shapeId).toBe('orb')
    expect(hexLook.color).toBe('#22aa88')
  })

  it('syncs persisted agent looks to mounted AgentAvatar components via syncAgentLooks', async () => {
    const { container } = render(<lab.AgentAvatar agentId="agent-sync" name="Atlas" live={false} />)
    expect(container.querySelector('[data-tinted="true"]')).toBeNull()
    await act(async () => {
      lab.syncAgentLooks([{ id: 'agent-sync', avatar: 'visor:emerald' }])
      await Promise.resolve()
    })
    expect(container.querySelector('[data-tinted="true"]')).not.toBeNull()
  })
})

describe('AgentAvatarPicker', () => {
  it('lets the user pick bot shapes, colors, shuffle, and reset to Auto', () => {
    const onChange = vi.fn()
    const { rerender } = render(<lab.AgentAvatarPicker name="Nova" value="" onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Crown' }))
    expect(onChange).toHaveBeenLastCalledWith(expect.stringMatching(/^crown:/))

    rerender(<lab.AgentAvatarPicker name="Nova" value="crown:sky" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Coral' }))
    expect(onChange).toHaveBeenLastCalledWith('crown:coral')

    fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }))
    expect(onChange).toHaveBeenCalledTimes(3)

    fireEvent.click(screen.getByRole('button', { name: 'Auto' }))
    expect(onChange).toHaveBeenLastCalledWith('')
  })
})
