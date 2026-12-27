// @vitest-environment jsdom
/** The quick-capture command is listed, runs only on Home, and focuses the capture field. */
import { Context } from '@moonweaveai/cordis'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { ShortcutGesture } from '@moonweaveai/orsus-client-shortcuts/client'
import { ShortcutRegistry } from '../../../client/shortcuts/src/client/registry.ts'
import { Capture } from '../src/home/Capture.tsx'
import { CAPTURE_COMMAND, registerCaptureShortcut, type CaptureShortcut } from '../src/home/capture-shortcut.ts'
import { en } from '../src/home/locales.ts'

afterEach(cleanup)

const HOME = 'home' as MainPanelId
const gesture: ShortcutGesture = { code: 'Comma', control: false, alt: false, shift: true, meta: true, repeat: false,
  composing: false, defaultPrevented: false }
const t = makeTranslate(en)

async function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const registry = new ShortcutRegistry('web', 'macos')
  ctx.provide('shortcuts', { register: registry.register.bind(registry), catalog: registry.catalog } as never)
  const panelInfo = createSnapshotStore<{ activePanelId: MainPanelId | null }>({ activePanelId: HOME })
  ctx.provide('layout', { panelInfo } as never)
  let source: ReturnType<typeof registerCaptureShortcut> | undefined
  const fiber = ctx.plugin((scope) => { source = registerCaptureShortcut(scope, HOME, () => 'Quick capture') })
  await fiber.await()
  await ctx.fiber.await()
  if (source === undefined) throw new Error('not registered')
  return { registry, panelInfo, fiber, source }
}

it('lists the command and accepts it only on Home without a dialog', async () => {
  const b = await bench()
  const row = b.registry.catalog.getSnapshot().find(entry => entry.id === CAPTURE_COMMAND)
  expect(row).toMatchObject({ label: 'Quick capture', aria: 'Shift+Meta+,', conflicts: [], issue: null })
  expect(b.source.getSnapshot().keys).toEqual(row?.keys)
  const press = (modal: string | null = null) => b.registry.dispatch(gesture, { region: 'page', modal, target: null }, () => {}).status
  expect(press()).toBe('handled')
  expect(b.source.getSnapshot().request).toBe(1)
  expect(press('settings')).toBe('blocked')
  b.panelInfo.set({ activePanelId: null })
  expect(press()).toBe('pass')
  expect(b.source.getSnapshot().request).toBe(1)
  await b.fiber.dispose()
  expect(b.source.getSnapshot().keys).toEqual([])
})

it('names the keys in the button tooltip and focuses the field on a new request', () => {
  const capture = (shortcut: CaptureShortcut) => <Capture t={t} shortcut={shortcut} viewer="me"
    choices={{ projects: [], people: [], agents: [] }} openTitles={[]} now={0} onCapture={async () => true} />
  const view = render(capture({ request: 3, keys: ['⇧', '⌘', ','], aria: 'Shift+Meta+,' }))
  const field = screen.getByRole('textbox', { name: en['capture.label'] })
  expect(field.getAttribute('aria-keyshortcuts')).toBe('Shift+Meta+,')
  const submit = screen.getByRole('button', { name: new RegExp(en['capture.submit'], 'u') })
  expect(submit.getAttribute('title')).toBe(en['capture.shortcutHint'].replace('{keys}', '⇧ ⌘ ,'))
  expect(document.activeElement).not.toBe(field)
  act(() => { view.rerender(capture({ request: 4, keys: [], aria: undefined })) })
  expect(document.activeElement).toBe(field)
  expect(submit.getAttribute('title')).toBeNull()
})

it('sends a Work Session request on Enter and keeps Shift+Enter for a new line', async () => {
  const onAsk = vi.fn(async () => true)
  render(<Capture t={t} viewer="me" choices={{ projects: [], people: [], agents: [] }} openTitles={[]} now={0}
    onCapture={async () => true} onAsk={onAsk} />)
  const field = screen.getByRole('textbox', { name: en['capture.label'] })
  fireEvent.change(field, { target: { value: 'Check the build' } })
  fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })
  expect(onAsk).not.toHaveBeenCalled()
  fireEvent.keyDown(field, { key: 'Enter' })
  await waitFor(() => { expect(onAsk).toHaveBeenCalledWith({ prompt: 'Check the build' }) })
})
