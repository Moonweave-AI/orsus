// @vitest-environment jsdom
/** The Space caller of the shared glyph picker: which value each choice saves. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceIconPicker } from '../src/client/SpaceIconPicker.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(() => { cleanup(); localStorage.clear() })

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])
const click = (role: string, name: string) => { fireEvent.click(screen.getByRole(role, { name })) }

it('saves a product glyph under its stored name, offers upload and removes', () => {
  const onChange = vi.fn()
  const onUpload = vi.fn()
  render(<SpaceIconPicker value="icon:IconClockOutlineRegular" t={t} onChange={onChange} onUpload={onUpload} />)
  const clock = screen.getByRole('button', { name: t('icon.named', { name: 'Clock' }) })
  expect(clock.getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(clock)
  click('button', en['page.removeIcon'])
  click('tab', en['icon.tab.upload'])
  click('button', en['icon.uploadImage'])
  expect(onChange.mock.calls).toEqual([['icon:IconClockOutlineRegular'], [null]])
  expect(onUpload).toHaveBeenCalledOnce()
})

it('saves a plain emoji with the chosen skin tone', () => {
  const onChange = vi.fn()
  render(<SpaceIconPicker value="🚀" t={t} onChange={onChange} />)
  fireEvent.change(screen.getByRole('searchbox', { name: en['icon.searchEmoji'] }), { target: { value: 'waving hand' } })
  click('button', en['icon.skin.neutral'])
  click('radio', en['icon.skin.dark'])
  click('button', '👋🏿')
  expect(onChange).toHaveBeenCalledWith('👋🏿')
})

it('offers only emoji for text insertion', () => {
  render(<SpaceIconPicker value={null} t={t} emojiOnly onChange={() => {}} onUpload={() => {}} />)
  expect(screen.queryByRole('tab')).toBeNull()
  expect(screen.getByRole('searchbox', { name: en['icon.searchEmoji'] })).toBeTruthy()
})
