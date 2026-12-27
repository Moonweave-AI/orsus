// @vitest-environment jsdom
/** Theme builder dialog: name validation, color and slider edits, per-token overrides, warnings, and save outcomes. */
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ThemeBuilder } from '../src/client/ThemeBuilder.tsx'
import { DEFAULT_THEME_SPEC, type ThemeSpec } from '../src/theme-spec.ts'

afterEach(cleanup)

const t = ((key: string, params?: Record<string, string>) =>
  params === undefined ? key : `${key} ${JSON.stringify(params)}`) as TranslateNS<'settings.theme'>

function mount(options: {
  name?: string
  spec?: ThemeSpec
  taken?: string[]
  editing?: boolean
  onSave?: () => Promise<string | undefined>
} = {}) {
  const onSave = vi.fn<(name: string, spec: ThemeSpec) => Promise<string | undefined>>(options.onSave ?? (async () => undefined))
  const onClose = vi.fn()
  render(<ThemeBuilder t={t} editing={options.editing === true ? { id: 'one' } : undefined} initialName={options.name ?? ''}
    initialSpec={options.spec ?? DEFAULT_THEME_SPEC} takenNames={options.taken ?? []} onSave={onSave} onClose={onClose} />)
  return { onSave, onClose }
}
const nameInput = () => screen.getByPlaceholderText('member.builder.namePlaceholder')
const save = () => screen.getByRole('button', { name: 'member.builder.save' })
const hex = (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label, { selector: 'input[type=text]' }), { target: { value } }) }

describe('ThemeBuilder', () => {
  it('requires a unique name before saving and titles a new or edited theme', () => {
    mount({ taken: ['night'] })
    expect(screen.getByText('member.builder.new')).toBeTruthy()
    expect(save()).toHaveProperty('disabled', true)
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.change(nameInput(), { target: { value: 'Night' } })
    expect(screen.getByRole('alert').textContent).toBe('member.builder.nameTaken')
    expect(save()).toHaveProperty('disabled', true)
    fireEvent.change(nameInput(), { target: { value: 'Day' } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(save()).toHaveProperty('disabled', false)
    cleanup()
    mount({ editing: true, name: 'Kept' })
    expect(screen.getByText('member.builder.edit')).toBeTruthy()
  })

  it('saves the trimmed name with edited colors and sliders, then closes', async () => {
    const { onSave, onClose } = mount()
    fireEvent.change(nameInput(), { target: { value: '  Dusk ' } })
    hex('member.builder.base', '#101010')
    hex('member.builder.accent', '#ff0000')
    fireEvent.change(screen.getByRole('slider', { name: 'member.builder.contrast' }), { target: { value: '70' } })
    fireEvent.change(screen.getByRole('slider', { name: 'member.builder.saturation' }), { target: { value: '20' } })
    fireEvent.click(save())
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(onSave).toHaveBeenCalledWith('Dusk', { ...DEFAULT_THEME_SPEC, base: '#101010', accent: '#ff0000', contrast: 70, saturation: 20 })
  })

  it('keeps the dialog open and shows the Host refusal', async () => {
    const { onClose } = mount({ name: 'Named', onSave: async () => { throw new Error('disk full') } })
    fireEvent.change(nameInput(), { target: { value: 'Named 2' } })
    fireEvent.click(save())
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('disk full') })
    expect(save()).toHaveProperty('disabled', false)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('adds, recolors, and resets per-token overrides including a sidebar gradient', async () => {
    const { onSave } = mount({ name: 'Base' })
    const section = (key: string) => screen.getByText(`member.builder.override.${key}`).parentElement!
    const buttons = screen.getAllByRole('button', { name: 'member.builder.auto' })
    expect(buttons).toHaveLength(7)
    fireEvent.click(buttons[0]!)
    fireEvent.click(screen.getByRole('checkbox', { name: 'member.builder.sidebarGradient' }))
    hex('member.builder.sidebarSecond', '#222222')
    hex('member.builder.override.sidebar', '#111111')
    expect(section('sidebar').querySelectorAll('input[type=text]')).toHaveLength(2)
    fireEvent.click(screen.getByRole('checkbox', { name: 'member.builder.sidebarGradient' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'member.builder.auto' })[0]!)
    hex('member.builder.override.text', '#333333')
    fireEvent.click(screen.getAllByRole('button', { name: 'member.builder.reset' })[0]!)
    fireEvent.click(save())
    await waitFor(() => { expect(onSave).toHaveBeenCalled() })
    expect(onSave.mock.calls[0]![1].overrides).toEqual({ text: '#333333' })
    fireEvent.click(screen.getAllByRole('button', { name: 'member.builder.reset' })[0]!)
    fireEvent.click(save())
    await waitFor(() => { expect(onSave).toHaveBeenCalledTimes(2) })
    expect(onSave.mock.calls[1]![1]).not.toHaveProperty('overrides')
  })

  it('warns when an override falls below the required contrast', () => {
    mount({ name: 'Warn', spec: { ...DEFAULT_THEME_SPEC, overrides: { text: '#f7f6f3' } } })
    expect(screen.getAllByRole('status').some(node => node.textContent?.includes('member.builder.warning'))).toBe(true)
  })

  it('does nothing when saving is forced while the name is missing', () => {
    const { onSave } = mount()
    fireEvent.click(save())
    expect(onSave).not.toHaveBeenCalled()
  })

  it('closes through the footer', () => {
    const { onClose } = mount({ name: 'Same' })
    fireEvent.click(screen.getAllByRole('button', { name: 'member.builder.cancel' })[0]!)
    expect(onClose).toHaveBeenCalled()
  })
})
