// @vitest-environment jsdom
/** GUI tests for {@link AnswerText}, {@link AnswerCard}, {@link ScreenBar} answer states, and screen-derived panel room. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AnswerCard } from '../src/client/AnswerCard.tsx'
import { AnswerText } from '../src/client/AnswerText.tsx'
import { createScreenBarTranslator } from '../src/client/locales.ts'
import { ScreenBar, type ScreenBarProps } from '../src/client/ScreenBar.tsx'
import { CLIENT_DEFAULT_SCREEN_BAR_CONFIG } from '../src/client/ScreenBarApp.tsx'

const t = createScreenBarTranslator('en')

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function buildBarProps(overrides: Partial<ScreenBarProps> = {}): ScreenBarProps {
  return {
    state: { kind: 'working', step: { label: 'Clicking Export' } },
    snapPosition: 'center',
    agentName: 'Orsus',
    t,
    config: CLIENT_DEFAULT_SCREEN_BAR_CONFIG,
    inputMode: 'voice',
    voice: {
      listening: false,
      level: 0,
      interimText: '',
    },
    showFirstUse: false,
    onSubmit: vi.fn(),
    onDismissTeaching: vi.fn(),
    onToggleInputMode: vi.fn(),
    onPin: vi.fn(),
    onStop: vi.fn(),
    onClose: vi.fn(),
    onCollapseOrb: vi.fn(),
    onExpandOrb: vi.fn(),
    onOpenConversation: vi.fn(),
    onNewTask: vi.fn(),
    onSnapPosition: vi.fn(),
    onApprove: vi.fn(),
    onDeny: vi.fn(),
    onIllDoIt: vi.fn(),
    onOpenPermissionSettings: vi.fn(),
    onPromptPermission: vi.fn(),
    onRefreshPermissions: vi.fn(),
    onCompleteFirstUse: vi.fn(),
    onDismissFirstUse: vi.fn(),
    onShowFirstUseAgain: vi.fn(),
    ...overrides,
  }
}

describe('AnswerText', () => {
  it('renders GFM tables, lists, task lists, code, headings, safe links, plain-text javascript links, literal HTML, and image alt text', () => {
    const onOpenLink = vi.fn()
    const markdown = [
      '# Quarterly Summary',
      '',
      'Inline `orsus-cli` call:',
      '',
      '```sh',
      'pnpm test',
      '```',
      '',
      '- Bullet one',
      '- Bullet two',
      '',
      '1. Step alpha',
      '2. Step beta',
      '',
      '- [x] Export PDF',
      '- [ ] Archive draft',
      '',
      '| File | State |',
      '| --- | --- |',
      '| deck.pdf | Sent |',
      '',
      'Links: [View report](https://example.com/report) and [Mail Yuki](mailto:yuki@example.com) and [Unsafe](javascript:alert(1)).',
      '',
      '<script>window.evil = true</script>',
      '',
      '![Revenue chart](https://example.com/chart.png)',
    ].join('\n')

    const { container } = render(<AnswerText text={markdown} onOpenLink={onOpenLink} />)

    const heading = screen.getByRole('heading', { name: 'Quarterly Summary' })
    expect(heading.getAttribute('aria-level')).toBe('3')

    expect(container.querySelector('code')?.textContent).toBe('orsus-cli')
    expect(container.querySelector('pre > code')?.textContent).toBe('pnpm test')

    expect(container.querySelectorAll('ul > li')).toHaveLength(4)
    expect(container.querySelectorAll('ol > li')).toHaveLength(2)

    const checkboxes = container.querySelectorAll<HTMLInputElement>('li[data-task="true"] input[type="checkbox"]')
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes[0]?.checked).toBe(true)
    expect(checkboxes[1]?.checked).toBe(false)

    const headers = [...container.querySelectorAll('table thead th')].map(cell => cell.textContent)
    const cells = [...container.querySelectorAll('table tbody td')].map(cell => cell.textContent)
    expect(headers).toEqual(['File', 'State'])
    expect(cells).toEqual(['deck.pdf', 'Sent'])

    const reportLink = screen.getByRole('link', { name: 'View report' })
    const clickReport = new MouseEvent('click', { bubbles: true, cancelable: true })
    const notCancelled = reportLink.dispatchEvent(clickReport)
    expect(notCancelled).toBe(false)
    expect(clickReport.defaultPrevented).toBe(true)
    expect(onOpenLink).toHaveBeenCalledWith('https://example.com/report')

    const mailLink = screen.getByRole('link', { name: 'Mail Yuki' })
    const clickMail = new MouseEvent('click', { bubbles: true, cancelable: true })
    mailLink.dispatchEvent(clickMail)
    expect(clickMail.defaultPrevented).toBe(true)
    expect(onOpenLink).toHaveBeenCalledWith('mailto:yuki@example.com')

    // javascript: links render as plain text without an anchor element.
    expect(screen.queryByRole('link', { name: 'Unsafe' })).toBeNull()
    expect(container.querySelectorAll('a')).toHaveLength(2)
    expect(container.textContent).toContain('Unsafe')

    // Raw HTML stays literal text and never creates DOM elements.
    expect(container.querySelector('script')).toBeNull()
    expect(container.textContent).toContain('<script>window.evil = true</script>')

    // Markdown images render their alt description instead of loading external images.
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('Revenue chart')
  })
})

describe('AnswerCard', () => {
  it('renders streaming replies without compact clamping and shows Show all only when compact content overflows', () => {
    const onCopy = vi.fn(async () => {})
    const onOpenLink = vi.fn()

    const scrollHeightSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(40)
    const clientHeightSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(66)

    const { container, rerender } = render(
      <AnswerCard
        reply={{ text: 'Streaming draft…', streaming: true }}
        agentName="Orsus"
        t={t}
        onCopy={onCopy}
        onOpenLink={onOpenLink}
      />,
    )

    const section = container.querySelector('[data-screen-bar-answer]')
    expect(section?.getAttribute('data-screen-bar-answer')).toBe('streaming')
    expect(section?.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('[data-compact="true"]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy answer' })).toBeNull()

    // Settled mid-turn card that fits within clientHeight is compact without a Show all button.
    rerender(
      <AnswerCard
        reply={{ text: 'Short settled note.', streaming: false }}
        agentName="Orsus"
        t={t}
        onCopy={onCopy}
        onOpenLink={onOpenLink}
      />,
    )
    expect(section?.getAttribute('data-screen-bar-answer')).toBe('settled')
    expect(container.querySelector('[data-compact="true"]')).not.toBeNull()
    expect(container.querySelector('[data-clamped="true"]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()

    // Overflowing settled mid-turn card marks data-clamped and reveals Show all / Show less.
    scrollHeightSpy.mockReturnValue(180)
    clientHeightSpy.mockReturnValue(66)
    rerender(
      <AnswerCard
        reply={{ text: 'Long settled note that exceeds the compact height limit.', streaming: false }}
        agentName="Orsus"
        t={t}
        onCopy={onCopy}
        onOpenLink={onOpenLink}
      />,
    )
    expect(container.querySelector('[data-clamped="true"]')).not.toBeNull()
    const showAll = screen.getByRole('button', { name: 'Show all' })
    expect(showAll.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(showAll)
    expect(container.querySelector('[data-compact="true"]')).toBeNull()
    const showLess = screen.getByRole('button', { name: 'Show less' })
    expect(showLess.getAttribute('aria-expanded')).toBe('true')

    fireEvent.click(showLess)
    expect(screen.getByRole('button', { name: 'Show all' })).toBeTruthy()
  })

  it('switches the copy button to Copied on resolved copy and keeps Copy answer when copy rejects', async () => {
    vi.useFakeTimers()
    let shouldFail = false
    const onCopy = vi.fn(async () => {
      if (shouldFail) throw new Error('clipboard unavailable')
    })

    render(
      <AnswerCard
        reply={{ text: 'Final summary.', streaming: false }}
        outcome={{ kind: 'done', label: 'Finished' }}
        agentName="Orsus"
        t={t}
        onCopy={onCopy}
        onOpenLink={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Copy answer' }))
    await act(async () => { await Promise.resolve() })
    expect(onCopy).toHaveBeenCalledWith('Final summary.')
    const copiedButton = screen.getByRole('button', { name: 'Copied' })
    expect(copiedButton.getAttribute('data-copied')).toBe('true')

    act(() => { vi.advanceTimersByTime(1600) })
    expect(screen.getByRole('button', { name: 'Copy answer' }).getAttribute('data-copied')).toBeNull()

    shouldFail = true
    fireEvent.click(screen.getByRole('button', { name: 'Copy answer' }))
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Copy answer' }).getAttribute('data-copied')).toBeNull()
  })
})

describe('ScreenBar answer presentation and panel height', () => {
  it('shows the full answer in finished state with Continue, Review steps, Open conversation, failure details, and held=true', () => {
    const onHoldChange = vi.fn()
    const onNewTask = vi.fn()
    const onOpenConversation = vi.fn()
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(240)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(66)

    const { container } = render(
      <ScreenBar
        {...buildBarProps({
          state: {
            kind: 'finished',
            outcome: 'failed',
            failure: { kind: 'error', detail: 'Upstream HTTP 503' },
          },
          reply: { text: 'Exported slides 1–8 before the connection dropped.', streaming: false },
          earlier: [{ id: 1, at: 1_000, operation: 'click', target: 'Export' }],
          onHoldChange,
          onNewTask,
          onOpenConversation,
        })}
      />,
    )

    expect(onHoldChange).toHaveBeenCalledWith(true)
    expect(container.querySelector('[data-screen-bar-answer="failed"]')).not.toBeNull()
    expect(container.querySelector('[data-compact="true"]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()
    expect(screen.getByText('Exported slides 1–8 before the connection dropped.')).toBeTruthy()

    expect(screen.getByText('Something went wrong while answering. You can keep going from the field above.')).toBeTruthy()
    expect(screen.getByText('Details')).toBeTruthy()
    expect(screen.getByText('Upstream HTTP 503')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Review steps' }))
    expect(screen.getByText('Clicking “Export”')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onNewTask).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }))
    expect(onOpenConversation).toHaveBeenCalledOnce()
  })

  it('grows the window in few steps while an answer is written, and fits it when the answer is complete', () => {
    let height = 100
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => DOMRect.fromRect({ width: 390, height }))
    const onSheetHeightChange = vi.fn()
    const bar = (text: string, streaming: boolean) => (
      <ScreenBar {...buildBarProps({ state: { kind: 'finished', outcome: 'done' }, reply: { text, streaming }, onSheetHeightChange })} />
    )
    const { rerender } = render(bar('One', true))
    expect(onSheetHeightChange).toHaveBeenLastCalledWith(128)
    height = 111
    rerender(bar('One two', true))
    expect(onSheetHeightChange).toHaveBeenLastCalledWith(128)
    height = 4_000
    rerender(bar('One two three', false))
    expect(onSheetHeightChange).toHaveBeenLastCalledWith(480)
    height = 111
    rerender(bar('One two three', true))
    rerender(bar('One two three', false))
    expect(onSheetHeightChange).toHaveBeenLastCalledWith(127)
  })

  it('shows the answer without a duplicate thought row while working, and hides the answer card during review', () => {
    const { container, rerender } = render(
      <ScreenBar
        {...buildBarProps({
          state: { kind: 'working', step: { label: 'Export' } },
          stepsFolded: false,
          live: {
            task: 'Export deck',
            thought: 'Duplicate thought text',
            operation: { kind: 'click', target: 'Export' },
          },
          reply: { text: 'Exporting the deck to PDF now…', streaming: true },
        })}
      />,
    )

    expect(container.querySelector('[data-screen-bar-answer="streaming"]')).not.toBeNull()
    expect(screen.getByText('Exporting the deck to PDF now…')).toBeTruthy()
    expect(screen.getByText('Clicking “Export”')).toBeTruthy()
    expect(container.querySelector('[data-live="thought"]')).toBeNull()
    expect(screen.queryByText('Duplicate thought text')).toBeNull()

    rerender(
      <ScreenBar
        {...buildBarProps({
          state: {
            kind: 'review',
            approval: 'appr-1',
            review: {
              id: 'appr-1',
              kind: 'approval',
              title: 'Click “Send” in Mail',
              scopes: ['once'],
              queue: { index: 1, total: 1 },
            },
          },
          reply: { text: 'Exporting the deck to PDF now…', streaming: false },
        })}
      />,
    )

    expect(container.querySelector('[data-screen-bar-answer]')).toBeNull()
    expect(screen.queryByText('Exporting the deck to PDF now…')).toBeNull()
    expect(screen.getByText('Click “Send” in Mail')).toBeTruthy()
  })

  it('derives --screen-bar-room from screen.availHeight rather than window.innerHeight and keeps 100vh/100dvh out of ScreenBar.module.css', () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(64)
    const originalScreen = Object.getOwnPropertyDescriptor(window, 'screen')
    Object.defineProperty(window, 'screen', {
      configurable: true,
      value: { availHeight: 800 },
    })
    try {
      const { container } = render(
        <ScreenBar
          {...buildBarProps({
            state: { kind: 'finished', outcome: 'done' },
            reply: { text: 'All slides exported.', streaming: false },
          })}
        />,
      )

      const stage = container.querySelector<HTMLElement>('[data-screen-bar-state="finished"]')
      expect(stage).not.toBeNull()
      expect(stage?.style.getPropertyValue('--screen-bar-room')).toBe('784px')
    } finally {
      if (originalScreen !== undefined) Object.defineProperty(window, 'screen', originalScreen)
    }

    const cssSource = readFileSync(join(import.meta.dirname, '../src/client/ScreenBar.module.css'), 'utf8')
    expect(cssSource).not.toMatch(/100d?vh\b/u)
  })
})
