// @vitest-environment jsdom
/** Appearance page: mode and slot pickers, preset gallery, theme actions, typography, density, shape, motion, and reset. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppearanceSection, type AppearanceEffects, type HostAppearance } from '../src/client/AppearanceSection.tsx'
import type { ThemeSnapshot } from '../src/client/index.ts'
import type { ThemeAccent } from '../src/theme-settings.ts'
import { MemberAppearanceService, mergeAppearance, type MemberPort, type MemberView, type Outcome, type StoredTheme } from '../src/client/member-service.ts'
import { DEFAULT_APPEARANCE } from '../src/member-appearance.ts'
import { DEFAULT_THEME_SPEC, encodeThemeString, type ThemeSpec } from '../src/theme-spec.ts'

afterEach(cleanup)

const t = ((key: string, params?: Record<string, string>) =>
  params === undefined ? key : `${key} ${JSON.stringify(params)}`) as TranslateNS<'settings.theme'>

const ok = <V,>(value: V): Outcome<V> => ({ ok: true, value })
const darkSpec: ThemeSpec = { ...DEFAULT_THEME_SPEC, base: '#101216' }
const lightTheme: StoredTheme = { id: 'custom:day', name: 'Day', spec: DEFAULT_THEME_SPEC }
const darkTheme: StoredTheme = { id: 'custom:night', name: 'Night', spec: darkSpec }

function view(over: Partial<MemberView> = {}): MemberView {
  return { revision: 1, appearance: DEFAULT_APPEARANCE, themes: [], ...over }
}

/** Host fields stub: writes apply to the snapshot when accepted. */
function hostStub(access: ReturnType<HostAppearance['access']> = 'writable', accepts = true) {
  const listeners = new Set<() => void>()
  let textList = ''
  let snapshot = {
    appearance: { density: 'default', accent: 'indigo', writable: access === 'writable' },
    fontSizes: { text: 14, code: 11, terminal: 13 },
    fontFamilies: { text: '', code: '', terminal: '' },
  } as ThemeSnapshot
  const publish = (next: Partial<ThemeSnapshot>): void => {
    snapshot = { ...snapshot, ...next }
    for (const listener of listeners) listener()
  }
  const write = (next: () => void) => async (): Promise<boolean> => {
    if (accepts) act(next)
    return accepts
  }
  return {
    publish,
    subscribe: vi.fn((listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }),
    getSnapshot: () => snapshot,
    access: () => access,
    textFontList: () => textList,
    setAccent: vi.fn((accent: ThemeAccent) => write(() => {
      publish({ appearance: { density: 'default', accent, writable: true } })
    })()),
    setFontSize: vi.fn<HostAppearance['setFontSize']>((role, px) => write(() => {
      publish({ fontSizes: { ...snapshot.fontSizes, [role]: px } })
    })()),
    setFontFamily: vi.fn<HostAppearance['setFontFamily']>((role, value) => write(() => {
      if (role === 'text') textList = value
      publish({ fontFamilies: { ...snapshot.fontFamilies, [role]: value } })
    })()),
    reset: vi.fn<HostAppearance['reset']>(write(() => {})),
  }
}

function setup(initial: MemberView | 'unavailable' = view(), effectOver: Partial<AppearanceEffects> = {}, host = hostStub()) {
  let current = initial === 'unavailable' ? view() : initial
  const port = {
    get: vi.fn<MemberPort['get']>(async () => initial === 'unavailable'
      ? { ok: false, code: 'gateway/internal', message: 'down' } : ok(current)),
    update: vi.fn<MemberPort['update']>(async (patch) => {
      current = { ...current, revision: current.revision + 1, appearance: mergeAppearance(current.appearance, patch.appearance) }
      return ok(current)
    }),
    reset: vi.fn<MemberPort['reset']>(async () => {
      current = { ...current, revision: current.revision + 1, appearance: DEFAULT_APPEARANCE }
      return ok(current)
    }),
    saveTheme: vi.fn<MemberPort['saveTheme']>(async (theme) => {
      const stored: StoredTheme = { id: theme.id ?? 'custom:new', name: theme.name, spec: theme.spec }
      current = { ...current, revision: current.revision + 1, themes: [...current.themes.filter(x => x.id !== stored.id), stored] }
      return ok({ theme: stored, view: current })
    }),
    deleteTheme: vi.fn<MemberPort['deleteTheme']>(async (id) => {
      current = { ...current, revision: current.revision + 1, themes: current.themes.filter(x => x.id !== id) }
      return ok(current)
    }),
  } satisfies MemberPort
  const service = new MemberAppearanceService(port)
  const effects: AppearanceEffects = {
    copyText: vi.fn(async () => true), downloadText: vi.fn(), translucentSidebar: true, ...effectOver,
  }
  render(<AppearanceSection t={t} service={service} effects={effects} host={host} />)
  return { port, service, effects, host, load: () => act(async () => { await service.load() }) }
}

const tab = (name: string) => screen.getByRole('tab', { name })
const card = (name: string) => screen.getByRole('button', { name }).closest('li')!
const action = (verb: string, name: string) => screen.getByRole('button', { name: `member.theme.${verb} ${name}` })

describe('AppearanceSection', () => {
  it('shows a status line while loading and when preferences are unavailable', async () => {
    const { load } = setup('unavailable')
    expect(screen.getByRole('status').textContent).toBe('member.loading')
    await load()
    expect(screen.getByRole('status').textContent).toBe('member.unavailableTitlemember.unavailable')
  })

  it('switches the color mode and shows the theme slots only while following the system', async () => {
    const { port, load } = setup()
    await load()
    expect(screen.getByRole('button', { name: 'member.slot.light' })).toBeTruthy()
    expect(screen.getByText('member.scope')).toBeTruthy()
    fireEvent.click(tab('member.mode.dark'))
    await waitFor(() => { expect(port.update).toHaveBeenCalledWith({ appearance: { mode: 'dark' } }, 1) })
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'member.slot.light' })).toBeNull() })
  })

  it('renders system light and dark theme slots in a non-wrapping label and flexible control layout', async () => {
    const { load } = setup()
    await load()
    const lightLabel = screen.getByText('member.slot.light')
    const darkLabel = screen.getByText('member.slot.dark')
    const lightTrigger = screen.getByRole('button', { name: 'member.slot.light' })
    const darkTrigger = screen.getByRole('button', { name: 'member.slot.dark' })
    expect(lightLabel.className).toContain('slotLabel')
    expect(darkLabel.className).toContain('slotLabel')
    expect(lightTrigger.parentElement?.className).toContain('slotControl')
    expect(darkTrigger.parentElement?.className).toContain('slotControl')
    const sheet = readFileSync(join(import.meta.dirname, '../src/client/AppearanceSection.module.css'), 'utf8')
    expect(sheet).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))')
    expect(sheet).toContain('.slotLabel { flex: none; white-space: nowrap; }')
    expect(sheet).toContain('.slotControl { flex: 1 1 0; min-width: 0; }')
  })

  it('sets each system slot from its own picker', async () => {
    const { port, load } = setup(view({ themes: [lightTheme, darkTheme] }))
    await load()
    fireEvent.click(screen.getByRole('button', { name: 'member.slot.light' }))
    fireEvent.click(screen.getByRole('option', { name: 'member.preset.paper' }))
    await waitFor(() => { expect(port.update).toHaveBeenCalledWith({ appearance: { lightThemeId: 'paper' } }, 1) })
    fireEvent.click(screen.getByRole('button', { name: 'member.slot.dark' }))
    const night = screen.getByRole('option', { name: 'Night' })
    expect(night).toBeTruthy()
    fireEvent.click(night)
    await waitFor(() => { expect(port.update).toHaveBeenCalledWith({ appearance: { darkThemeId: 'custom:night' } }, 2) })
  })

  it('lists every preset and member theme in separate light and dark sub-galleries ordered by active scheme', async () => {
    const { load } = setup(view({ themes: [lightTheme] }))
    await load()
    expect(screen.getByText('member.gallery.count {"n":"14"}')).toBeTruthy()
    expect(card('member.preset.light').getAttribute('data-active')).toBe('true')
    expect(card('member.preset.paper').getAttribute('data-active')).toBeNull()
    expect(card('Day')).toBeTruthy()
    const headings = screen.getAllByRole('heading', { level: 3 }).map(node => node.textContent)
    expect(headings).toEqual(['member.gallery.light', 'member.gallery.dark'])
    fireEvent.click(tab('member.mode.dark'))
    await waitFor(() => {
      expect(screen.getAllByRole('heading', { level: 3 }).map(node => node.textContent))
        .toEqual(['member.gallery.dark', 'member.gallery.light'])
    })
  })

  it('picking a theme of the other scheme moves the mode with it', async () => {
    const { port, load } = setup(view({ appearance: { ...DEFAULT_APPEARANCE, mode: 'light' }, themes: [darkTheme] }))
    await load()
    fireEvent.click(screen.getByRole('button', { name: 'member.preset.graphite' }))
    await waitFor(() => { expect(port.update).toHaveBeenCalledWith({ appearance: { darkThemeId: 'graphite', mode: 'dark' } }, 1) })
    fireEvent.click(screen.getByRole('button', { name: 'member.preset.paper' }))
    await waitFor(() => { expect(port.update).toHaveBeenCalledWith({ appearance: { lightThemeId: 'paper', mode: 'light' } }, 2) })
    fireEvent.click(screen.getByRole('button', { name: 'member.preset.midnight' }))
    await waitFor(() => { expect(port.update).toHaveBeenLastCalledWith({ appearance: { darkThemeId: 'midnight', mode: 'dark' } }, 3) })
    fireEvent.click(screen.getByRole('button', { name: 'member.preset.onyx' }))
    await waitFor(() => { expect(port.update).toHaveBeenLastCalledWith({ appearance: { darkThemeId: 'onyx' } }, 4) })
  })

  it('picking a light theme in system mode changes only its slot', async () => {
    const { port, load } = setup()
    await load()
    fireEvent.click(screen.getByRole('button', { name: 'member.preset.tide' }))
    await waitFor(() => { expect(port.update).toHaveBeenCalledWith({ appearance: { lightThemeId: 'tide' } }, 1) })
  })

  it('builds a new theme from the gallery and saves it', async () => {
    const { port, load } = setup()
    await load()
    fireEvent.click(screen.getByRole('button', { name: 'member.theme.new' }))
    fireEvent.change(screen.getByPlaceholderText('member.builder.namePlaceholder'), { target: { value: 'Fresh' } })
    fireEvent.click(screen.getByRole('button', { name: 'member.builder.save' }))
    await waitFor(() => { expect(port.saveTheme).toHaveBeenCalledWith({ name: 'Fresh', spec: DEFAULT_THEME_SPEC }, 1) })
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'member.builder.save' })).toBeNull() })
    expect(card('Fresh')).toBeTruthy()
  })

  it('duplicates a preset into the builder under a copy name', async () => {
    const { load } = setup()
    await load()
    fireEvent.click(action('duplicate', 'member.preset.paper'))
    expect(screen.getByPlaceholderText<HTMLInputElement>('member.builder.namePlaceholder').value)
      .toBe('member.theme.copyName {"name":"member.preset.paper"}')
  })

  it('edits a member theme by id and refuses a name another theme already uses', async () => {
    const { port, load } = setup(view({ themes: [lightTheme, darkTheme] }))
    await load()
    fireEvent.click(action('edit', 'Day'))
    const name = screen.getByPlaceholderText('member.builder.namePlaceholder')
    fireEvent.change(name, { target: { value: 'night' } })
    expect(screen.getByRole('alert').textContent).toBe('member.builder.nameTaken')
    fireEvent.change(name, { target: { value: 'Daylight' } })
    fireEvent.click(screen.getByRole('button', { name: 'member.builder.save' }))
    await waitFor(() => { expect(port.saveTheme).toHaveBeenCalledWith({ id: 'custom:day', name: 'Daylight', spec: DEFAULT_THEME_SPEC }, 1) })
  })

  it('keeps the builder open with the Host message when saving is refused', async () => {
    const { port, load } = setup()
    await load()
    vi.mocked(port.saveTheme).mockResolvedValueOnce({ ok: false, code: 'member-preferences/limit', message: 'too many themes' })
    fireEvent.click(screen.getByRole('button', { name: 'member.theme.new' }))
    fireEvent.change(screen.getByPlaceholderText('member.builder.namePlaceholder'), { target: { value: 'One too many' } })
    fireEvent.click(screen.getByRole('button', { name: 'member.builder.save' }))
    await waitFor(() => { expect(screen.getAllByRole('alert').some(node => node.textContent?.includes('too many themes'))).toBe(true) })
  })

  it('copies a share string and announces it, or stays quiet when the clipboard refuses', async () => {
    const copyText = vi.fn(async (_text: string) => true)
    const { load } = setup(view({ themes: [lightTheme] }), { copyText })
    await load()
    fireEvent.click(action('copy', 'Day'))
    await waitFor(() => { expect(screen.getByText('member.theme.copied')).toBeTruthy() })
    expect(copyText).toHaveBeenCalledWith(encodeThemeString(DEFAULT_THEME_SPEC, 'Day'))
    copyText.mockResolvedValueOnce(false)
    fireEvent.click(action('copy', 'Day'))
    await waitFor(() => { expect(screen.getByText('member.theme.copyFailed')).toBeTruthy() })
    await waitFor(() => { expect(screen.queryByText('member.theme.copied')).toBeNull() })
  })

  it('imports a share string and reports an invalid one', async () => {
    const { port, load } = setup()
    await load()
    fireEvent.click(screen.getByRole('button', { name: 'member.theme.import' }))
    const paste = screen.getByRole('textbox', { name: 'member.import.title' })
    fireEvent.change(paste, { target: { value: 'not a theme' } })
    expect(screen.getByRole('alert').textContent).toContain('member.import.invalid')
    fireEvent.change(paste, { target: { value: encodeThemeString(DEFAULT_THEME_SPEC, 'Shared') } })
    fireEvent.click(screen.getByRole('button', { name: 'member.import.save' }))
    await waitFor(() => { expect(port.saveTheme).toHaveBeenCalledWith({ name: 'Shared', spec: DEFAULT_THEME_SPEC }, 1) })
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: 'member.import.title' })).toBeNull() })
  })

  it('closes the import dialog without saving', async () => {
    const { port, load } = setup()
    await load()
    fireEvent.click(screen.getByRole('button', { name: 'member.theme.import' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'member.builder.cancel' })[0]!)
    expect(screen.queryByRole('textbox', { name: 'member.import.title' })).toBeNull()
    expect(port.saveTheme).not.toHaveBeenCalled()
  })

  it('exports a member theme as JSON and offers no export for a preset', async () => {
    const downloadText = vi.fn()
    const winUnsafe = { id: 'custom:win', name: '暗夜 / 蓝:1*?', spec: DEFAULT_THEME_SPEC }
    const winReserved = { id: 'custom:con', name: 'CON', spec: DEFAULT_THEME_SPEC }
    const { load } = setup(view({ themes: [lightTheme, winUnsafe, winReserved] }), { downloadText })
    await load()
    expect(screen.queryByRole('button', { name: 'member.theme.export member.preset.paper' })).toBeNull()
    fireEvent.click(action('export', 'Day'))
    expect(downloadText).toHaveBeenCalledWith('Day.theme.json', JSON.stringify({ name: 'Day', spec: DEFAULT_THEME_SPEC }, null, 2))
    fireEvent.click(action('export', '暗夜 / 蓝:1*?'))
    expect(downloadText).toHaveBeenCalledWith('暗夜 - 蓝-1-.theme.json', JSON.stringify({ name: '暗夜 / 蓝:1*?', spec: DEFAULT_THEME_SPEC }, null, 2))
    fireEvent.click(action('export', 'CON'))
    expect(downloadText).toHaveBeenCalledWith('theme.theme.json', JSON.stringify({ name: 'CON', spec: DEFAULT_THEME_SPEC }, null, 2))
  })

  it('deletes a theme only after confirmation and names the slots it is in use for', async () => {
    const { port, load } = setup(view({
      appearance: { ...DEFAULT_APPEARANCE, lightThemeId: 'custom:day', darkThemeId: 'custom:night' },
      themes: [lightTheme, darkTheme],
    }))
    await load()
    fireEvent.click(action('delete', 'Day'))
    expect(screen.getByText('member.delete.inUse {"slots":"member.delete.slot.light"}')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'member.builder.cancel' }).at(-1)!)
    expect(port.deleteTheme).not.toHaveBeenCalled()
    fireEvent.click(action('delete', 'Night'))
    expect(screen.getByText('member.delete.inUse {"slots":"member.delete.slot.dark"}')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'member.delete.confirm' }))
    await waitFor(() => { expect(port.deleteTheme).toHaveBeenCalledWith('custom:night', 1) })
  })

  it('explains a plain delete and a delete of a theme in both slots', async () => {
    const both = { ...DEFAULT_APPEARANCE, lightThemeId: 'custom:day', darkThemeId: 'custom:day' }
    const { load } = setup(view({ appearance: both, themes: [lightTheme, darkTheme] }))
    await load()
    fireEvent.click(action('delete', 'Day'))
    expect(screen.getByText('member.delete.inUse {"slots":"member.delete.slot.light / member.delete.slot.dark"}')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'member.builder.cancel' }).at(-1)!)
    fireEvent.click(action('delete', 'Night'))
    expect(screen.getByText('member.delete.plain')).toBeTruthy()
  })

  it('writes typography, density, message display, shape, and motion changes', async () => {
    const { port, load } = setup()
    await load()
    fireEvent.click(tab('member.typography.uiFont.serif'))
    await waitFor(() => { expect(port.update).toHaveBeenLastCalledWith({ appearance: { typography: { uiFont: 'serif' } } }, 1) })
    fireEvent.change(screen.getByRole('slider', { name: 'member.typography.baseSize' }), { target: { value: '16' } })
    await waitFor(() => { expect(port.update).toHaveBeenLastCalledWith({ appearance: { typography: { baseSize: 16 } } }, 2) })
    fireEvent.click(tab('member.typography.line.compact'))
    await waitFor(() => { expect(port.update).toHaveBeenLastCalledWith({ appearance: { typography: { lineSpacing: 'compact' } } }, 3) })
    fireEvent.click(tab('member.density.compact'))
    await waitFor(() => { expect(port.update).toHaveBeenLastCalledWith({ appearance: { density: 'compact' } }, 4) })
    fireEvent.click(tab('member.message.compact'))
    await waitFor(() => { expect(port.update).toHaveBeenLastCalledWith({ appearance: { messageDisplay: 'compact' } }, 5) })
    fireEvent.click(tab('member.shape.round'))
    await waitFor(() => { expect(port.update).toHaveBeenLastCalledWith({ appearance: { shape: 'round' } }, 6) })
    fireEvent.click(tab('member.motion.off'))
    await waitFor(() => { expect(port.update).toHaveBeenLastCalledWith({ appearance: { motion: 'off' } }, 7) })
  })

  it('commits the code font on blur only when it changed', async () => {
    const { port, load } = setup()
    await load()
    const font = screen.getByRole('textbox', { name: 'member.typography.codeFont' })
    fireEvent.blur(font)
    expect(port.update).not.toHaveBeenCalled()
    fireEvent.change(font, { target: { value: 'Fira Code' } })
    fireEvent.blur(font)
    await waitFor(() => { expect(port.update).toHaveBeenCalledWith({ appearance: { typography: { codeFont: 'Fira Code' } } }, 1) })
  })

  it('offers the translucent sidebar switch only where the runtime renders it', async () => {
    const { port, load } = setup()
    await load()
    fireEvent.click(screen.getByRole('switch', { name: 'member.translucent' }))
    await waitFor(() => { expect(port.update).toHaveBeenCalledWith({ appearance: { translucentSidebar: true } }, 1) })
    cleanup()
    const plain = setup(view(), { translucentSidebar: false })
    await plain.load()
    expect(screen.queryByRole('switch', { name: 'member.translucent' })).toBeNull()
  })

  it('resets only after confirmation', async () => {
    const { port, load } = setup()
    await load()
    fireEvent.click(screen.getByRole('button', { name: 'member.reset' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'member.builder.cancel' }).at(-1)!)
    expect(port.reset).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'member.reset' }))
    fireEvent.click(screen.getByRole('button', { name: 'member.reset.confirm' }))
    await waitFor(() => { expect(port.reset).toHaveBeenCalledWith(1) })
    expect(screen.queryByText('member.reset.confirmBody')).toBeNull()
  })

  it('shows the last refused write', async () => {
    const { port, load } = setup()
    await load()
    vi.mocked(port.update).mockResolvedValueOnce({ ok: false, code: 'member-preferences/invalid', message: 'bad value' })
    fireEvent.click(tab('member.mode.dark'))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('member.saveFailed {"message":"bad value"}') })
  })

  it('syncs the Full width switch live to document.body[data-layout-full-width]', async () => {
    const { load } = setup()
    await load()
    const toggle = screen.getByRole('switch', { name: 'Full width' })
    expect(document.body.getAttribute('data-layout-full-width')).toBe('false')
    fireEvent.click(toggle)
    expect(document.body.getAttribute('data-layout-full-width')).toBe('true')
    fireEvent.click(toggle)
    expect(document.body.getAttribute('data-layout-full-width')).toBe('false')
  })
})

describe('AppearanceSection Host fields', () => {
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
  const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name })
  const slider = (name: string) => screen.getByRole<HTMLInputElement>('slider', { name })

  it('picks an accent and returns to the theme default', async () => {
    const { host, load } = setup()
    await load()
    expect(screen.getByText('accent.default')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'accent.reset' })).toBeNull()
    await act(async () => { fireEvent.click(button('accent.teal')) })
    expect(host.setAccent).toHaveBeenLastCalledWith('teal')
    expect(button('accent.teal').getAttribute('aria-pressed')).toBe('true')
    await act(async () => { fireEvent.click(button('accent.reset')) })
    expect(host.setAccent).toHaveBeenLastCalledWith('indigo')
  })

  it('writes the text font list, the code size, and the terminal font and size', async () => {
    const { host, load } = setup()
    await load()
    const text = field('member.typography.textFont')
    fireEvent.blur(text)
    expect(host.setFontFamily).not.toHaveBeenCalled()
    fireEvent.change(text, { target: { value: 'Iosevka' } })
    await act(async () => { fireEvent.blur(text) })
    expect(host.setFontFamily).toHaveBeenLastCalledWith('text', 'Iosevka')
    const terminal = field('fontFamily.terminal.title')
    terminal.focus()
    fireEvent.change(terminal, { target: { value: 'Menlo' } })
    fireEvent.keyDown(terminal, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(terminal, { key: 'a' })
    expect(document.activeElement).toBe(terminal)
    await act(async () => { fireEvent.keyDown(terminal, { key: 'Enter' }) })
    expect(host.setFontFamily).toHaveBeenLastCalledWith('terminal', 'Menlo')
    await act(async () => { fireEvent.change(slider('fontSize.code.title'), { target: { value: '15' } }) })
    expect(host.setFontSize).toHaveBeenLastCalledWith('code', 15)
    await act(async () => { fireEvent.change(slider('fontSize.terminal.title'), { target: { value: '18' } }) })
    expect(host.setFontSize).toHaveBeenLastCalledWith('terminal', 18)
  })

  it('shows a size changed elsewhere, such as by the desktop keys', async () => {
    const { host, load } = setup()
    await load()
    act(() => { host.publish({ fontSizes: { text: 14, code: 12, terminal: 14 } }) })
    expect(slider('fontSize.code.title').value).toBe('12')
    expect(slider('fontSize.terminal.title').value).toBe('14')
  })

  it('clears the text font list when an interface font is chosen, and restores the Host fields on reset', async () => {
    const { host, port, load } = setup()
    await load()
    fireEvent.click(tab('member.typography.uiFont.serif'))
    expect(host.setFontFamily).not.toHaveBeenCalled()
    fireEvent.change(field('member.typography.textFont'), { target: { value: 'Iosevka' } })
    await act(async () => { fireEvent.blur(field('member.typography.textFont')) })
    await act(async () => { fireEvent.click(tab('member.typography.uiFont.system')) })
    expect(host.setFontFamily).toHaveBeenLastCalledWith('text', '')
    fireEvent.click(button('member.reset'))
    await act(async () => { fireEvent.click(button('member.reset.confirm')) })
    expect(host.reset).toHaveBeenCalledOnce()
    expect(port.reset).toHaveBeenCalledOnce()
  })

  it('reports a change the Host refused', async () => {
    const { load } = setup(view(), {}, hostStub('writable', false))
    await load()
    await act(async () => { fireEvent.click(button('accent.rose')) })
    expect(screen.getByRole('alert').textContent).toBe('member.host.saveFailed')
  })

  it('locks the fields of a read-only Host and writes nothing to it', async () => {
    const { host, load } = setup(view(), {}, hostStub('readonly'))
    await load()
    expect(button('accent.teal').disabled).toBe(true)
    expect(field('member.typography.textFont').disabled).toBe(true)
    expect(slider('fontSize.code.title').disabled).toBe(true)
    fireEvent.click(tab('member.typography.uiFont.serif'))
    fireEvent.click(button('member.reset'))
    await act(async () => { fireEvent.click(button('member.reset.confirm')) })
    expect(host.reset).not.toHaveBeenCalled()
    expect(host.setFontFamily).not.toHaveBeenCalled()
  })

  it('leaves the fields out for a Host that does not offer them', async () => {
    const { load } = setup(view(), {}, hostStub('hidden'))
    await load()
    expect(screen.queryByRole('group', { name: 'accent.title' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'member.typography.textFont' })).toBeNull()
    expect(screen.queryByRole('slider', { name: 'fontSize.code.title' })).toBeNull()
  })
})
