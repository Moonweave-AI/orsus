// @vitest-environment jsdom
/** The assistant's top-right icon button: where it shows, what it opens, and how a failure reads. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { TranslateNS } from '@moonweaveai/orsus-client-locale/client'
import { AssistantLauncher } from '../src/client/assistant.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const dictionary: Readonly<Record<string, string>> = en
const t: TranslateNS<'sidebarRight'> = key => dictionary[key] ?? key

type Props = Parameters<typeof AssistantLauncher>[0]
const noShortcuts: Props['useShortcuts'] = select => select([])
const jShortcut = { id: 'assistant.open', keys: ['⌘', 'J'], aria: 'Meta+J' }
const withJ: Props['useShortcuts'] = select => select([jShortcut] as never)
/** Standard props the launcher never reads. */
const rest = {} as Omit<Props, 'useShortcuts' | 'useAssistant' | 'openAssistant' | 't'>
const useAssistant = (open = false): Props['useAssistant'] =>
  select => select({ open })

it('renders an icon-only button on every page with no keycap', () => {
  render(<AssistantLauncher useShortcuts={withJ} useAssistant={useAssistant()} openAssistant={vi.fn()} t={t} {...rest} />)
  const button = screen.getByRole('button', { name: en['assistant.ask'] })
  expect(button.textContent).toBe('')
  expect(button.querySelector('svg')).not.toBeNull()
  expect(button.querySelector('kbd')).toBeNull()
})

it('opens the assistant and reports a failed open', async () => {
  const openAssistant = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('no provider'))
  render(<AssistantLauncher useShortcuts={noShortcuts} useAssistant={useAssistant()} openAssistant={openAssistant} t={t} {...rest} />)
  const button = screen.getByRole('button', { name: en['assistant.ask'] })
  fireEvent.click(button)
  await waitFor(() => { expect(openAssistant).toHaveBeenCalledOnce() })
  await waitFor(() => { expect((button as HTMLButtonElement).disabled).toBe(false) })
  fireEvent.click(button)
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe(en['assistant.failed'])
  fireEvent.click(alert.querySelector('button')!)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('exposes the shortcut and open state, marking the button active only while open', () => {
  const { rerender } = render(
    <AssistantLauncher useShortcuts={withJ} useAssistant={useAssistant(false)} openAssistant={vi.fn()} t={t} {...rest} />,
  )
  const button = screen.getByRole('button', { name: en['assistant.ask'] })
  expect(button.getAttribute('aria-keyshortcuts')).toBe('Meta+J')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(button.hasAttribute('data-active')).toBe(false)

  rerender(
    <AssistantLauncher useShortcuts={withJ} useAssistant={useAssistant(true)} openAssistant={vi.fn()} t={t} {...rest} />,
  )
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(button.getAttribute('data-active')).toBe('true')
  expect(button.querySelector('kbd')).toBeNull()
})
