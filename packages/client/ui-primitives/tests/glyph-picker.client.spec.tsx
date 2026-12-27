// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GlyphPicker, type GlyphPickerLabels, type GlyphPickerProps } from '../src/index.ts'

const labels: GlyphPickerLabels = {
  tabs: 'Page icon', icons: 'Icons', emoji: 'Emojis', searchIcons: 'Search icons', searchEmoji: 'Search emoji',
  clear: 'Clear', noIcons: 'No icons match', noEmoji: 'No emoji match', frequent: 'Frequently used', remove: 'Remove',
  tones: ['Default', 'Light', 'Medium light', 'Medium', 'Medium dark', 'Dark'],
}
const icons = Array.from({ length: 30 }, (_, i) => ({ id: `i${i}`, label: `Icon ${i}`, keywords: `Name${i}`, glyph: <svg /> }))
const emojiGroups = [
  { id: 'people', label: 'People', items: [{ emoji: '👋', name: 'wave', keywords: 'wave hand', tones: ['👋🏻', '👋🏼', '👋🏽', '👋🏾', '👋🏿'] }] },
  { id: 'things', label: 'Things', items: [{ emoji: '🚀', keywords: 'Rocket' }] },
]
const colors = {
  label: 'Colour', initial: 'default',
  options: [{ id: 'default', label: 'Plain', paint: 'var(--dsw-text-1)' }, { id: 'blue', label: 'Blue', paint: 'var(--dsw-cat-sky)' }],
}

const mount = (props: Partial<GlyphPickerProps> = {}) => {
  const onSelectEmoji = vi.fn()
  const view = render(<GlyphPicker labels={labels} emojiGroups={emojiGroups} onSelectEmoji={onSelectEmoji} {...props} />)
  return { ...view, onSelectEmoji }
}
const button = (name: string) => screen.getByRole('button', { name })
const key = (name: string) => { fireEvent.keyDown(document.activeElement!, { key: name }) }
const focused = () => document.activeElement?.getAttribute('aria-label')

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

describe('GlyphPicker icons', () => {
  it('filters by keyword, tints with the chosen colour and reports id and colour', () => {
    const onSelectIcon = vi.fn()
    mount({ icons, colors, onSelectIcon, selectedIcon: 'i1', selectedColor: 'default' })
    expect(button('Icon 1').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }))
    expect(button('Icon 1').getAttribute('aria-pressed')).toBe('false')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'name2' } })
    fireEvent.click(button('Icon 2'))
    expect(onSelectIcon).toHaveBeenCalledWith('i2', 'blue')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'zzz' } })
    expect(screen.getByText('No icons match')).toBeTruthy()
  })

  it('works without colours or a selection callback', () => {
    mount({ icons, selectedIcon: 'i0' })
    expect(button('Icon 0').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(button('Icon 0'))
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('moves through the grid from the search field', () => {
    mount({ icons })
    const search = screen.getByRole('searchbox', { name: 'Search icons' })
    const outer = vi.fn()
    document.addEventListener('keydown', outer)
    fireEvent.keyDown(search, { key: 'Home' })
    expect(outer).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'a' })
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(fireEvent.keyDown(search, { key: 'Enter' })).toBe(false)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    document.removeEventListener('keydown', outer)
    expect(focused()).toBe('Icon 0')
    const steps: [string, string][] = [
      ['ArrowRight', 'Icon 1'], ['ArrowLeft', 'Icon 0'], ['ArrowLeft', 'Icon 0'], ['ArrowDown', 'Icon 12'], ['ArrowDown', 'Icon 24'],
      ['ArrowDown', 'Icon 24'], ['ArrowUp', 'Icon 12'], ['End', 'Icon 29'], ['ArrowUp', 'Icon 17'], ['ArrowDown', 'Icon 29'],
      ['Home', 'Icon 0'], ['ArrowUp', 'Icon 0'], ['a', 'Icon 0'],
    ]
    for (const [pressed, expected] of steps) { key(pressed); expect([pressed, focused()]).toEqual([pressed, expected]) }
    button('Icon 11').focus()
    key('ArrowDown')
    key('ArrowDown')
    expect(focused()).toBe('Icon 29')
    fireEvent.keyDown(button('Icon 0').parentElement!, { key: 'ArrowRight' })
    expect(focused()).toBe('Icon 29')
  })

  it('takes focus in the search field once placed', async () => {
    mount({ icons })
    await vi.waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('searchbox')) })
  })
})

describe('GlyphPicker emoji', () => {
  it('searches, chooses and remembers', () => {
    const first = mount({ selectedEmoji: '🚀' })
    expect(screen.queryByRole('tab', { name: 'Icons' })).not.toBeTruthy()
    expect(button('🚀').getAttribute('aria-pressed')).toBe('true')
    const search = screen.getByRole('searchbox', { name: 'Search emoji' })
    fireEvent.change(search, { target: { value: 'rock' } })
    expect(screen.queryByRole('button', { name: '👋' })).toBeNull()
    fireEvent.change(search, { target: { value: '👋' } })
    expect(button('👋')).toBeTruthy()
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText('No emoji match')).toBeTruthy()
    fireEvent.change(search, { target: { value: '' } })
    fireEvent.click(button('🚀'))
    expect(first.onSelectEmoji).toHaveBeenCalledWith('🚀')
    first.unmount()
    mount()
    expect(within(screen.getByRole('group', { name: 'Frequently used' })).getByRole('button', { name: '🚀' })).toBeTruthy()
    const wave = button('👋')
    wave.focus()
    key('ArrowUp')
    expect(focused()).toBe('🚀')
    key('ArrowDown')
    expect(focused()).toBe('👋')
    fireEvent.click(wave)
    expect(JSON.parse(localStorage.getItem('orsus.glyphPicker.recentEmoji')!)).toEqual(['👋', '🚀'])
  })

  it('applies a skin tone', () => {
    const view = mount()
    fireEvent.click(button('Default'))
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(screen.queryByRole('radiogroup')).toBeNull()
    fireEvent.click(button('👋🏿'))
    expect(view.onSelectEmoji).toHaveBeenCalledWith('👋🏿')
  })

  it('shows no tone control without tone names', () => {
    mount({ labels: { ...labels, tones: undefined } })
    expect(screen.queryByRole('button', { name: 'Default' })).toBeNull()
  })

  it('ignores broken or blocked storage', () => {
    localStorage.setItem('orsus.glyphPicker.recentEmoji', '{')
    mount()
    expect(screen.queryByText('Frequently used')).toBeNull()
    cleanup()
    localStorage.setItem('orsus.glyphPicker.recentEmoji', '{"a":1}')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const view = mount()
    fireEvent.click(button('🚀'))
    expect(view.onSelectEmoji).toHaveBeenCalledWith('🚀')
  })

  it('renders a long catalog in pages as it is scrolled', () => {
    const many = [
      { id: 'a', label: 'A', items: Array.from({ length: 360 }, (_, i) => ({ emoji: `a${i}`, keywords: '' })) },
      { id: 'b', label: 'B', items: [{ emoji: 'b0', keywords: '' }] },
    ]
    mount({ emojiGroups: many })
    expect(screen.queryByText('B')).toBeNull()
    const list = screen.getByText('A').parentElement!.parentElement!
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1000 })
    fireEvent.scroll(list)
    expect(screen.queryByText('B')).toBeNull()
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 0 })
    fireEvent.scroll(list)
    expect(screen.getByText('B')).toBeTruthy()
  })
})

describe('GlyphPicker actions and upload', () => {
  it('offers removal and a random choice', () => {
    const onRemove = vi.fn()
    const onShuffle = vi.fn()
    mount({ icons, onRemove, shuffle: { label: 'Random', onShuffle }, upload: { tab: 'Upload' }, defaultTab: 'icons' })
    fireEvent.click(button('Remove'))
    fireEvent.click(button('Random'))
    fireEvent.click(screen.getByRole('tab', { name: 'Emojis' }))
    fireEvent.click(button('Random'))
    expect(onShuffle.mock.calls).toEqual([['icons'], ['emoji']])
    expect(onRemove).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('tab', { name: 'Upload' }))
    expect(screen.queryByRole('button', { name: 'Random' })).toBeNull()
  })

  it('falls back to the first tab and keeps a remove button without tabs to switch', () => {
    mount({ defaultTab: 'upload', onRemove: () => {} })
    expect(screen.getByRole('searchbox', { name: 'Search emoji' })).toBeTruthy()
    expect(button('Remove')).toBeTruthy()
  })

  it('hands over a chosen file, a button press and a valid address', () => {
    const onFile = vi.fn()
    const onClick = vi.fn()
    const onLink = vi.fn()
    mount({
      defaultTab: 'upload',
      upload: {
        tab: 'Upload', hint: 'Square works best', file: { label: 'Upload image', onFile }, button: { label: 'As page', onClick },
        link: { label: 'Image URL', apply: 'Apply', invalid: 'Bad address', onLink },
      },
    })
    const input = screen.getByLabelText<HTMLInputElement>('Upload image', { selector: 'input' })
    const opened = vi.spyOn(input, 'click').mockImplementation(() => {})
    fireEvent.click(button('Upload image'))
    expect(opened).toHaveBeenCalled()
    fireEvent.change(input, { target: { files: [] } })
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [file] } })
    expect(onFile.mock.calls).toEqual([[file]])
    fireEvent.click(button('As page'))
    expect(onClick).toHaveBeenCalled()
    const url = screen.getByLabelText('Image URL')
    fireEvent.change(url, { target: { value: 'nope' } })
    fireEvent.click(button('Apply'))
    expect(screen.getByRole('alert').textContent).toBe('Bad address')
    fireEvent.change(url, { target: { value: ' data:image/png;base64,AA ' } })
    fireEvent.keyDown(url, { key: 'a' })
    fireEvent.keyDown(url, { key: 'Enter', isComposing: true })
    expect(onLink).not.toHaveBeenCalled()
    fireEvent.keyDown(url, { key: 'Enter' })
    expect(onLink).toHaveBeenCalledWith('data:image/png;base64,AA')
  })

  it('starts from the saved address', () => {
    mount({ defaultTab: 'upload', upload: { tab: 'Upload', link: { label: 'Image URL', apply: 'Apply', invalid: 'Bad', initial: 'https://x.test/a.png', onLink: () => {} } } })
    expect(screen.getByLabelText<HTMLInputElement>('Image URL').value).toBe('https://x.test/a.png')
  })

  it('refuses unsafe schemes in IconValue icon:img: values while allowing https and data:image', async () => {
    const { IconValue } = await import('../src/IconPicker.tsx')
    const bad = render(<IconValue value="icon:img:javascript:alert(1)" fallback={<span>safe-fallback</span>} />)
    expect(bad.container.querySelector('img')).toBeNull()
    expect(bad.container.textContent).toBe('safe-fallback')
    bad.unmount()
    const good = render(<IconValue value="icon:img:https://x.test/a.png" />)
    expect(good.container.querySelector('img')?.getAttribute('src')).toBe('https://x.test/a.png')
  })

  it('honors an explicit document.documentElement.lang over navigator.language in formatUiPrimitiveText', async () => {
    const { formatUiPrimitiveText } = await import('../src/locales.ts')
    const prevDocLang = document.documentElement.lang
    const langSpy = vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('zh-CN')
    try {
      document.documentElement.lang = 'en'
      expect(formatUiPrimitiveText('unnamed.item')).toBe('Untitled item')
      document.documentElement.lang = 'zh-CN'
      expect(formatUiPrimitiveText('unnamed.item')).toBe('未命名内容')
    } finally {
      document.documentElement.lang = prevDocLang
      langSpy.mockRestore()
    }
  })
})
