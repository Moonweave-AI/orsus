// @vitest-environment jsdom
/** The Docs caller of the shared glyph picker: popover dismissal, icon choices and image uploads. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DocIconPicker } from '../src/client/DocIconPicker.tsx'
import { en, type DocsKey } from '../src/client/locales.ts'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const t = (key: DocsKey): string => en[key]

function mount(value?: string) {
  const onSelect = vi.fn()
  render(<DocIconPicker t={t} value={value} onSelect={onSelect}
    trigger={p => <button ref={p.ref} type="button" onClick={p.onClick}>open</button>} />)
  const open = () => { fireEvent.click(screen.getByText('open')) }
  open()
  return { onSelect, open }
}
const popover = () => screen.queryByRole('dialog', { name: en['icon.change'] })
const click = (role: string, name: string) => { fireEvent.click(screen.getByRole(role, { name })) }

it('closes on the trigger and on a press outside, not inside', () => {
  const { open } = mount()
  fireEvent.pointerDown(popover()!)
  expect(popover()).toBeTruthy()
  open()
  expect(popover()).toBeNull()
  open()
  fireEvent.pointerDown(document.body)
  expect(popover()).toBeNull()
})

it('saves a catalog icon with its colour, and removes', () => {
  const { onSelect, open } = mount('🎯')
  click('tab', 'Icons')
  click('button', 'money')
  open()
  click('button', 'Remove icon')
  expect(onSelect.mock.calls).toEqual([['icon:lucide:circle-dollar-sign:default'], [null]])
})

it('marks a bare stored name as the chosen icon and keeps the saved address on the upload tab', () => {
  mount('folder')
  expect(screen.getByRole('button', { name: 'folder' }).getAttribute('aria-pressed')).toBe('true')
  cleanup()
  mount('icon:img:https://example.test/a.png')
  expect(screen.getByLabelText<HTMLInputElement>(en['icon.urlPlaceholder']).value).toBe('https://example.test/a.png')
})

const upload = (content: string, type: string) => {
  const input = screen.getByLabelText<HTMLInputElement>(en['icon.uploadFile'], { selector: 'input' })
  fireEvent.change(input, { target: { files: [new File([content], 'a', { type })] } })
}

it.each([
  ['scaled', { drawImage: vi.fn() }, 'data:image/png;base64,SMALL', 'load', 'data:image/png;base64,SMALL'],
  ['unusable canvas output', { drawImage: vi.fn() }, 'data:,', 'load', 'data:image/png;base64,eA=='],
  ['no context', null, '', 'load', 'data:image/png;base64,eA=='],
  ['drawing failure', { drawImage: () => { throw new Error('tainted') } }, '', 'load', 'data:image/png;base64,eA=='],
  ['decode failure', null, '', 'error', 'data:image/png;base64,eA=='],
] as const)('stores an uploaded image: %s', async (_name, context, output, event, saved) => {
  vi.stubGlobal('Image', class {
    width = 0
    height = 0
    onload: () => void = () => {}
    onerror: () => void = () => {}
    set src(_: string) { queueMicrotask(() => { if (event === 'load') this.onload(); else this.onerror() }) }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(output)
  const { onSelect } = mount()
  click('tab', en['icon.tab.upload'])
  upload('x', 'image/png')
  await waitFor(() => { expect(onSelect).toHaveBeenCalledWith(`icon:img:${saved}`) })
})

it('keeps the raw data without an image decoder and ignores other files', async () => {
  vi.stubGlobal('Image', undefined)
  const { onSelect } = mount()
  click('tab', en['icon.tab.upload'])
  upload('x', 'text/plain')
  upload('x', 'image/png')
  await waitFor(() => { expect(onSelect).toHaveBeenCalledOnce() })
  expect(onSelect).toHaveBeenCalledWith('icon:img:data:image/png;base64,eA==')
})
