// @vitest-environment jsdom
/** Theme import dialog, color field, and preview: parsing, validation messages, unique naming, and save outcomes. */
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ColorField } from '../src/client/ColorField.tsx'
import { ImportTheme, parseImport } from '../src/client/ImportTheme.tsx'
import { ThemePreview } from '../src/client/ThemePreview.tsx'
import { DEFAULT_THEME_SPEC, encodeThemeString, generateTheme } from '../src/theme-spec.ts'

afterEach(cleanup)

const t = ((key: string, params?: Record<string, string>) => params === undefined ? key : `${key} ${JSON.stringify(params)}`) as TranslateNS<'settings.theme'>
const spec = DEFAULT_THEME_SPEC

describe('parseImport', () => {
  it('reads a theme string, an exported file body, a bare spec, and refuses everything else', () => {
    expect(parseImport(encodeThemeString(spec, 'Shared'))).toMatchObject({ ok: true, name: 'Shared' })
    expect(parseImport(JSON.stringify({ name: ' Exported ', spec }))).toMatchObject({ ok: true, name: 'Exported' })
    expect(parseImport(JSON.stringify(spec))).toEqual({ ok: true, spec })
    expect(parseImport(JSON.stringify({ name: 7, spec }))).toEqual({ ok: true, spec })
    expect(parseImport('[1]')).toMatchObject({ ok: false })
    expect(parseImport('null')).toMatchObject({ ok: false })
    expect(parseImport('{broken')).toMatchObject({ ok: false })
    expect(parseImport('plain text')).toMatchObject({ ok: false })
  })

  it('reports a non-Error parse failure as invalid JSON', () => {
    const parse = vi.spyOn(JSON, 'parse').mockImplementation(() => { throw 'plain' })
    expect(parseImport('{}')).toEqual({ ok: false, error: 'invalid JSON' })
    parse.mockRestore()
  })
})

describe('ImportTheme', () => {
  function mount(onSave = vi.fn(async () => undefined as string | undefined), taken: string[] = []) {
    const onClose = vi.fn()
    render(<ImportTheme t={t} takenNames={taken} onSave={onSave} onClose={onClose} />)
    return { onSave, onClose }
  }
  const paste = (text: string) => { fireEvent.change(screen.getByRole('textbox', { name: 'member.import.title' }), { target: { value: text } }) }
  const save = () => screen.getByRole('button', { name: 'member.import.save' })

  it('keeps save disabled until the text parses and names an invalid paste', () => {
    mount()
    expect(save()).toHaveProperty('disabled', true)
    paste('nonsense')
    expect(screen.getByRole('alert').textContent).toContain('member.import.invalid')
    paste('')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('saves under the carried name, numbering a taken one, then closes', async () => {
    const { onSave, onClose } = mount(vi.fn(async () => undefined), ['shared'])
    paste(encodeThemeString(spec, 'Shared'))
    fireEvent.click(save())
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(onSave).toHaveBeenCalledWith('Shared 2', spec)
  })

  it('keeps a numbered name within the length the Host accepts', async () => {
    const long = 'n'.repeat(60)
    const { onSave } = mount(vi.fn(async () => undefined), [long])
    paste(JSON.stringify({ name: long, spec }))
    fireEvent.click(save())
    await waitFor(() => { expect(onSave).toHaveBeenCalledWith(`${'n'.repeat(58)} 2`, spec) })
  })

  it('prefers the typed name and falls back to the default name', async () => {
    const { onSave } = mount()
    paste(JSON.stringify(spec))
    fireEvent.click(save())
    await waitFor(() => { expect(onSave).toHaveBeenLastCalledWith('member.import.defaultName', spec) })
    fireEvent.change(screen.getByPlaceholderText('member.import.defaultName'), { target: { value: ' Mine ' } })
    fireEvent.click(save())
    await waitFor(() => { expect(onSave).toHaveBeenLastCalledWith('Mine', spec) })
  })

  it('shows the Host refusal and clears it when the text changes', async () => {
    const { onClose } = mount(vi.fn(async () => 'no space'))
    paste(JSON.stringify(spec))
    fireEvent.click(save())
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('no space') })
    expect(onClose).not.toHaveBeenCalled()
    paste(JSON.stringify({ ...spec, accent: '#112233' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores save while nothing parsed and loads a chosen file', async () => {
    const { onSave } = mount()
    const input = screen.getByLabelText('member.import.file', { selector: 'input' })
    const file = new File([JSON.stringify({ name: 'From file', spec })], 'theme.json', { type: 'application/json' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => { expect(screen.getByPlaceholderText('From file')).toBeTruthy() })
    fireEvent.change(input, { target: { files: [] } })
    const click = vi.spyOn(input, 'click')
    fireEvent.click(screen.getByRole('button', { name: 'member.import.file' }))
    expect(click).toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('cancels through the footer', () => {
    const { onClose } = mount()
    fireEvent.click(screen.getAllByRole('button', { name: 'member.builder.cancel' })[0]!)
    expect(onClose).toHaveBeenCalled()
  })
})

describe('ColorField', () => {
  it('commits valid colors from either input and restores the text on blur', () => {
    const onChange = vi.fn()
    const { rerender } = render(<ColorField label="Base" value="#112233" onChange={onChange} />)
    const hex = screen.getByLabelText('Base', { selector: 'input[type=text]' }) as HTMLInputElement
    fireEvent.change(hex, { target: { value: '#ABCDEF' } })
    expect(onChange).toHaveBeenLastCalledWith('#abcdef')
    fireEvent.change(hex, { target: { value: '#12' } })
    expect(hex.getAttribute('aria-invalid')).toBe('true')
    expect(onChange).toHaveBeenCalledTimes(1)
    fireEvent.blur(hex)
    expect(hex.value).toBe('#112233')
    fireEvent.change(screen.getByLabelText('Base', { selector: 'input[type=color]' }), { target: { value: '#445566' } })
    expect(onChange).toHaveBeenLastCalledWith('#445566')
    rerender(<ColorField label="Base" value="#778899" onChange={onChange} />)
    expect(hex.value).toBe('#778899')
  })
})

describe('ThemePreview', () => {
  it('paints the generated tokens, large or default, hidden from assistive technology', () => {
    const { container, rerender } = render(<ThemePreview tokens={generateTheme(spec).tokens} large />)
    const root = container.firstElementChild as HTMLElement
    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.getAttribute('data-large')).toBe('true')
    rerender(<ThemePreview />)
    expect((container.firstElementChild as HTMLElement).hasAttribute('data-large')).toBe(false)
  })
})
