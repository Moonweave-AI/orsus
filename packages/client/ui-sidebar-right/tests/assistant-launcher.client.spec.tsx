// @vitest-environment jsdom
/** The assistant's top-bar icon button: where it shows, what it opens, and how a failure reads. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { TranslateNS } from '@moonweaveai/dsh-client-locale/client'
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
const rest = {} as Omit<Props, 'usePanelInfo' | 'useShortcuts' | 'openAssistant' | 't'>
const usePanelInfo = (activePanelId: string | null): Props['usePanelInfo'] =>
  select => select({ activePanelId } as never)

it('renders nothing on the Conversation, settings and sessions pages', () => {
  for (const id of [null, 'settings', 'sessions']) {
    const { container } = render(
      <AssistantLauncher useShortcuts={noShortcuts} usePanelInfo={usePanelInfo(id)} openAssistant={vi.fn()} t={t} {...rest} />,
    )
    expect(container.textContent).toBe('')
    cleanup()
  }
})

it('opens the assistant from any other page and reports a failed open', async () => {
  const openAssistant = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('no provider'))
  render(<AssistantLauncher useShortcuts={noShortcuts} usePanelInfo={usePanelInfo('home')} openAssistant={openAssistant} t={t} {...rest} />)
  const button = screen.getByRole('button', { name: en['assistant.open'] })
  fireEvent.click(button)
  await waitFor(() => { expect(openAssistant).toHaveBeenCalledOnce() })
  await waitFor(() => { expect((button as HTMLButtonElement).disabled).toBe(false) })
  fireEvent.click(button)
  expect((await screen.findByRole('alert')).textContent).toBe(en['assistant.failed'])
})

it('shows the assistant shortcut on the button when the command is bound', () => {
  render(<AssistantLauncher useShortcuts={withJ} usePanelInfo={usePanelInfo('home')} openAssistant={vi.fn()} t={t} {...rest} />)
  const button = screen.getByRole('button', { name: en['assistant.open'] })
  expect(button.getAttribute('aria-keyshortcuts')).toBe('Meta+J')
  expect(button.querySelector('kbd')?.textContent).toBe('⌘J')
})
