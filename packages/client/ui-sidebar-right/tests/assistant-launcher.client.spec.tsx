// @vitest-environment jsdom
/** The assistant's top-bar icon button: where it shows, what it opens, and how a failure reads. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { TranslateNS } from '@moonweaveai/cantilune-client-locale/client'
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
const rest = {} as Omit<Props, 'usePanelInfo' | 'useShortcuts' | 'useAssistant' | 'openAssistant' | 't'>
const usePanelInfo = (activePanelId: string | null): Props['usePanelInfo'] =>
  select => select({ activePanelId } as never)
const useAssistant = (open = false): Props['useAssistant'] =>
  select => select({ open })

it('renders nothing on the Conversation and sessions pages, and stays visible on settings', () => {
  for (const id of [null, 'sessions']) {
    const { container } = render(
      <AssistantLauncher
        useShortcuts={noShortcuts} useAssistant={useAssistant()} usePanelInfo={usePanelInfo(id)}
        openAssistant={vi.fn()} t={t} {...rest}
      />,
    )
    expect(container.textContent).toBe('')
    cleanup()
  }
  render(
    <AssistantLauncher useShortcuts={withJ} useAssistant={useAssistant()} usePanelInfo={usePanelInfo('settings')} openAssistant={vi.fn()} t={t} {...rest} />,
  )
  expect(screen.getByRole('button', { name: en['assistant.open'] })).toBeTruthy()
})

it('opens the assistant from any other page and reports a failed open', async () => {
  const openAssistant = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('no provider'))
  render(<AssistantLauncher useShortcuts={noShortcuts} useAssistant={useAssistant()} usePanelInfo={usePanelInfo('home')} openAssistant={openAssistant} t={t} {...rest} />)
  const button = screen.getByRole('button', { name: en['assistant.open'] })
  fireEvent.click(button)
  await waitFor(() => { expect(openAssistant).toHaveBeenCalledOnce() })
  await waitFor(() => { expect((button as HTMLButtonElement).disabled).toBe(false) })
  fireEvent.click(button)
  expect((await screen.findByRole('alert')).textContent).toBe(en['assistant.failed'])
})

it('shows the assistant shortcut while closed and marks the button active without the keycap when open', () => {
  const { rerender } = render(
    <AssistantLauncher useShortcuts={withJ} useAssistant={useAssistant(false)} usePanelInfo={usePanelInfo('home')} openAssistant={vi.fn()} t={t} {...rest} />,
  )
  const button = screen.getByRole('button', { name: en['assistant.open'] })
  expect(button.getAttribute('aria-keyshortcuts')).toBe('Meta+J')
  expect(button.hasAttribute('data-active')).toBe(false)
  expect(button.querySelector('kbd')?.textContent).toBe('⌘J')

  rerender(
    <AssistantLauncher useShortcuts={withJ} useAssistant={useAssistant(true)} usePanelInfo={usePanelInfo('home')} openAssistant={vi.fn()} t={t} {...rest} />,
  )
  expect(button.getAttribute('data-active')).toBe('true')
  expect(button.querySelector('kbd')).toBeNull()
})
