// @vitest-environment jsdom
import { useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Modal } from '../src/Modal.tsx'
import { closeTopModal, isBehindModal, openPageClose, useClosablePage } from '../src/useModalLayer.ts'
import { Menu } from '../src/Menu.tsx'
import { Popover } from '../src/kit/shared/Popover.tsx'

afterEach(cleanup)
function Nested({ withSearch = true }: { withSearch?: boolean }) {
  const [settings, setSettings] = useState(false)
  const [reference, setReference] = useState(false)
  const [menu, setMenu] = useState(false)
  return <>
    <button onClick={() => { setSettings(true) }}>Settings</button>
    <Modal open={settings} title="Settings" closeLabel="Close settings" onClose={() => { setSettings(false) }}>
      <button onClick={() => { setReference(true) }}>Reference</button>
    </Modal>
    <Modal open={reference} title="Reference" closeLabel="Close reference" onClose={() => { setReference(false) }}>
      {withSearch && <input data-modal-autofocus aria-label="Search" />}
      <Menu open={menu} autoFocus anchor={<button onClick={() => { setMenu(true) }}>Menu</button>}
        items={[{ id: 'item', label: 'Item' }]} onSelect={() => { setMenu(false) }} onClose={() => { setMenu(false) }} />
    </Modal>
  </>
}
function ClosablePage({ open, onClose }: { open: boolean; onClose: () => void }) {
  const page = useRef<HTMLDivElement>(null)
  useClosablePage(page, open, onClose)
  return <div ref={page} />
}
it('names the close action of the newest open page, with its current callback', () => {
  const outer = vi.fn(), stale = vi.fn(), inner = vi.fn()
  const view = render(<><ClosablePage open onClose={outer} /><ClosablePage open onClose={stale} /></>)
  view.rerender(<><ClosablePage open onClose={outer} /><ClosablePage open onClose={inner} /></>)
  openPageClose(document)?.()
  expect([outer, stale, inner].map(close => close.mock.calls.length)).toEqual([0, 0, 1])
  view.rerender(<><ClosablePage open onClose={outer} /><ClosablePage open={false} onClose={inner} /></>)
  openPageClose(document)?.()
  expect(outer).toHaveBeenCalledOnce()
  view.unmount()
  expect(openPageClose(document)).toBeUndefined()
})
const escape = (init = {}) => fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape', code: 'Escape', ...init })
it('closes only the top modal through application commands and restores each opener', () => {
  render(<Nested />)
  const settings = screen.getByRole('button', { name: 'Settings' }); settings.focus(); fireEvent.click(settings)
  const reference = screen.getByRole('button', { name: 'Reference' }); reference.focus(); fireEvent.click(reference)
  act(() => { closeTopModal(document) })
  expect(screen.queryByRole('dialog', { name: 'Reference' })).toBeNull()
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
  expect(document.activeElement).toBe(reference)
  act(() => { closeTopModal(document) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(settings)
  closeTopModal(document)
  expect(document.activeElement).toBe(settings)
})

it.each(['menu', 'dialog'])('does not dismiss a modal behind a newer %s', (role) => {
  const onClose = vi.fn()
  render(<Modal open title="Settings" closeLabel="Close" onClose={onClose} />)
  const overlay = document.createElement('div')
  overlay.setAttribute('role', role)
  overlay.setAttribute('aria-modal', 'true')
  document.body.append(overlay)
  try { closeTopModal(document); expect(onClose).not.toHaveBeenCalled() }
  finally { overlay.remove() }
  closeTopModal(document)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it.each([[true, 1], [false, 0]] as const)('dismisses a modal in front of a page list marked inline: %s', (inline, closes) => {
  const onClose = vi.fn()
  render(<Modal open title="Settings" closeLabel="Close" onClose={onClose} />)
  const list = document.createElement('div')
  list.setAttribute('role', 'listbox')
  list.toggleAttribute('data-inline-list', inline)
  document.body.append(list)
  try { closeTopModal(document); expect(onClose).toHaveBeenCalledTimes(closes) }
  finally { list.remove() }
})

it('returns to the opener of a modal whose field takes the focus while it mounts', () => {
  function Rename() {
    const [open, setOpen] = useState(false)
    return <>
      <button onClick={() => { setOpen(true) }}>Rename</button>
      <Modal open={open} title="Rename" closeLabel="Close" onClose={() => { setOpen(false) }}><input autoFocus aria-label="Name" /></Modal>
    </>
  }
  render(<Rename />)
  const opener = screen.getByRole('button', { name: 'Rename' }); opener.focus(); fireEvent.click(opener)
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' }))
  escape()
  expect(document.activeElement).toBe(opener)
})
it('uses the latest close callback and retains a modal whose owner declines dismissal', () => {
  const first = vi.fn(), busy = vi.fn()
  const view = render(<Modal open title="Settings" closeLabel="Close" onClose={first} />)
  view.rerender(<Modal open title="Settings" closeLabel="Close" onClose={busy} />)
  closeTopModal(document)
  expect(first).not.toHaveBeenCalled()
  expect(busy).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it('closes one layer per Escape, honors local menus and IME, and restores the real opener', () => {
  expect(isBehindModal(null)).toBe(false)
  render(<Nested />)
  const settings = screen.getByRole('button', { name: 'Settings' }); settings.focus(); fireEvent.click(settings)
  const reference = screen.getByRole('button', { name: 'Reference' }); reference.focus(); fireEvent.click(reference)
  expect(document.activeElement).toBe(screen.getByRole('textbox'))
  fireEvent.compositionStart(screen.getByRole('textbox'))
  escape()
  fireEvent.compositionEnd(screen.getByRole('textbox'))
  escape()
  escape({ isComposing: true }); escape({ ctrlKey: true }); escape({ repeat: true })
  expect(screen.getAllByRole('dialog')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Menu' }))
  fireEvent.compositionStart(document.activeElement!)
  fireEvent.compositionEnd(document.activeElement!)
  escape()
  expect(screen.getByRole('menu')).toBeTruthy()
  fireEvent.keyUp(document.activeElement!, { key: 'Escape' })
  escape()
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.getAllByRole('dialog')).toHaveLength(2)
  escape()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  expect(document.activeElement).toBe(reference)
  escape()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(settings)
})

it('keeps Tab within the top dialog and releases listeners after unmount', () => {
  const view = render(<Nested />)
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  const last = screen.getByRole('button', { name: 'Reference' }); last.focus()
  fireEvent.keyDown(last, { key: 'Tab' })
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close settings' }))
  fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(last)
  view.unmount()
  const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
  document.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
})

it.each([
  { direction: 'forward', shiftKey: false, target: 'Close reference' },
  { direction: 'backward', shiftKey: true, target: 'Menu' },
])('moves $direction from the top dialog container into its controls', ({ shiftKey, target }) => {
  render(<Nested withSearch={false} />)
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  const reference = screen.getByRole('button', { name: 'Reference' })
  reference.focus()
  fireEvent.click(reference)
  const dialog = screen.getByRole('dialog', { name: 'Reference' })
  dialog.focus()

  expect(fireEvent.keyDown(dialog, { key: 'Tab', shiftKey })).toBe(false)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: target }))
  escape()
  expect(screen.queryByRole('dialog', { name: 'Reference' })).toBeNull()
  expect(document.activeElement).toBe(reference)
})

it('keeps focus in a headless empty dialog and leaves portaled menu traversal to its owner', () => {
  render(<Modal open headless title="Empty" onClose={() => {}} />)
  const dialog = screen.getByRole('dialog')
  expect(document.activeElement).toBe(dialog)
  fireEvent.keyDown(dialog, { key: 'Tab' })
  expect(document.activeElement).toBe(dialog)
  fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(dialog)
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  const button = document.createElement('button')
  menu.append(button); document.body.append(menu)
  try {
    button.focus()
    expect(fireEvent.keyDown(button, { key: 'Tab' })).toBe(true)
    fireEvent.blur(window)
  } finally { menu.remove() }
})

it('does not steal focus when a lower layer disappears and restores a remaining parent after opener removal', () => {
  const tree = (parent: boolean, child: boolean, opener: boolean) => <>
    <Modal open={parent} title="Parent" closeLabel="Close parent" onClose={() => {}}>
      {opener && <button>Child opener</button>}
    </Modal>
    <Modal open={child} title="Child" closeLabel="Close child" onClose={() => {}}><input data-modal-autofocus aria-label="Child input" /></Modal>
  </>
  const view = render(tree(true, false, true))
  screen.getByRole('button', { name: 'Child opener' }).focus()
  view.rerender(tree(true, true, true))
  view.rerender(tree(true, true, false))
  view.rerender(tree(true, false, false))
  expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Parent' }))
  view.rerender(tree(true, false, true))
  screen.getByRole('button', { name: 'Child opener' }).focus()
  view.rerender(tree(true, true, true))
  const input = screen.getByRole('textbox')
  view.rerender(tree(false, true, true))
  expect(document.activeElement).toBe(input)
  view.rerender(tree(false, false, true))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('gives a new modal Escape ahead of an older menu', () => {
  let menuClosed = false
  let childClosed = false
  render(<>
    <Modal open title="Parent" closeLabel="Close parent" onClose={() => {}}>
      <Menu open anchor={<button>Menu</button>} items={[{ id: 'item', label: 'Item' }]}
        onSelect={() => {}} onClose={() => { menuClosed = true }} />
    </Modal>
    <Modal open title="Child" closeLabel="Close child" onClose={() => { childClosed = true }}><input data-modal-autofocus /></Modal>
  </>)
  escape()
  expect(menuClosed).toBe(false)
  expect(childClosed).toBe(true)
})

it('layers lab Popover above Modal at zIndex 1100, leaves listbox Tab free, and dismisses only the popover on scrim click', () => {
  const modalClosed = vi.fn()
  const popoverClosed = vi.fn()
  function ModalWithPopover() {
    const [open, setOpen] = useState(false)
    const anchor = useRef<HTMLButtonElement>(null)
    return (
      <Modal open title="Host" closeLabel="Close host" onClose={modalClosed}>
        <button ref={anchor} type="button" onClick={() => { setOpen(o => !o) }}>Open list</button>
        <Popover
          anchor={anchor}
          open={open}
          role="listbox"
          label="Choices"
          onClose={() => { setOpen(false); popoverClosed() }}
        >
          <button type="button" role="option" aria-selected="false">Alpha</button>
        </Popover>
      </Modal>
    )
  }
  render(<ModalWithPopover />)
  fireEvent.click(screen.getByRole('button', { name: 'Open list' }))
  const listbox = screen.getByRole('listbox', { name: 'Choices' })
  expect(listbox.style.zIndex).toBe('1100')
  expect(listbox.hasAttribute('data-popover-portal')).toBe(true)

  // closeTopModal yields while a listbox/popover portal is in the foreground.
  closeTopModal(document)
  expect(modalClosed).not.toHaveBeenCalled()

  // Tab inside a portaled listbox is not stolen by Modal's focus trap.
  const option = screen.getByRole('option', { name: 'Alpha' })
  option.focus()
  const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  option.dispatchEvent(tabEvent)
  expect(tabEvent.defaultPrevented).toBe(false)

  // Reopen via trigger and click the transparent popover scrim: closes ONLY the popover, never the modal.
  fireEvent.click(screen.getByRole('button', { name: 'Open list' }))
  const scrim = document.querySelector<HTMLElement>('[data-popover-scrim]')
  expect(scrim).not.toBeNull()
  expect(scrim?.style.zIndex).toBe('1099')
  fireEvent.pointerDown(scrim!)
  expect(popoverClosed).toHaveBeenCalledTimes(2)
  expect(modalClosed).not.toHaveBeenCalled()
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(screen.getByRole('dialog', { name: 'Host' })).toBeTruthy()
})
