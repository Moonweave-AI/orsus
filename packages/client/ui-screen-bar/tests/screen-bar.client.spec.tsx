// @vitest-environment jsdom
/**
 * GUI tests for {@link ScreenBar}, {@link ReviewCard}, and {@link VoiceWaveform}:
 * every bar state, EN/ZH localization, focus discipline, Esc-never-decides-review,
 * grip drag + 3-position transform snap, 30 Hz waveform, reduced motion, and orb mode.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createScreenBarTranslator } from '../src/client/locales.ts'
import { ScreenBar, type ScreenBarProps } from '../src/client/ScreenBar.tsx'
import { VoiceWaveform } from '../src/client/VoiceWaveform.tsx'
import type { ResolvedScreenBarConfig, ScreenBarState } from '../src/types.ts'

const DEFAULT_SCREEN_BAR_CONFIG: ResolvedScreenBarConfig = {
  speculativeStableMs: 600,
  speculativeMinChars: 6,
  speculativeEnergyCeiling: 0.045,
  waveformFps: 30,
  pauseResumeMs: 2500,
  stopChordMs: 1000,
  pushToTalkHoldMs: 280,
  heardEchoMs: 2000,
  permissionsPollMs: 1000,
  audioSampleRate: 16000,
  audioFrameMs: 20,
  defaultAgentName: 'Orsus',
  liveTextMaxChars: 280,
  replyMaxChars: 16_000,
  replyIntervalMs: 80,
  screenReadyWaitMs: 5000,
  agentReadyWaitMs: 20_000,
  stopWords: ['stop', '停下'],
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** The fields that every pending approval carries, whatever it asks. */
const APPROVAL = { kind: 'approval', scopes: ['once'], queue: { index: 1, total: 1 } } as const

function buildProps(overrides: Partial<ScreenBarProps> = {}): ScreenBarProps {
  return {
    state: { kind: 'ready', inputMode: 'voice' },
    snapPosition: 'center',
    agentName: 'Ledger',
    t: createScreenBarTranslator('en'),
    config: DEFAULT_SCREEN_BAR_CONFIG,
    inputMode: 'voice',
    voice: {
      listening: true,
      level: 0.25,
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

describe('ScreenBar states and accessibility', () => {
  it('renders ready state with prompt input, mic toggle, suggestions, cloud badge, and double-Esc clearing draft first', () => {
    vi.useFakeTimers()
    const onSubmit = vi.fn()
    const onClose = vi.fn()
    const onToggleInputMode = vi.fn()
    const props = buildProps({
      focusInput: true,
      voice: {
        listening: true,
        level: 0.3,
        interimText: '',
        provider: { id: 'cloud-1', name: 'OpenAI Realtime', location: 'cloud' },
      },
      onSubmit,
      onClose,
      onToggleInputMode,
    })

    render(<ScreenBar {...props} />)
    const input = screen.getByRole('textbox')
    expect(document.activeElement).toBe(input)
    expect(screen.getByText('Cloud speech')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show task progress' }))
    expect(screen.getByText('Or just talk · ⌘D to type · Esc twice to close')).toBeTruthy()

    // Clicking mic toggles to text mode.
    fireEvent.click(screen.getByRole('button', { name: 'Mute microphone' }))
    expect(onToggleInputMode).toHaveBeenCalledWith('text')

    // Typing swaps mic button to Send button; Esc once clears non-empty text instead of closing.
    fireEvent.change(input, { target: { value: 'Export deck' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect((input as HTMLInputElement).value).toBe('')
    expect(onClose).not.toHaveBeenCalled()

    // Submitting with Enter sends trimmed prompt.
    fireEvent.change(input, { target: { value: '  Export Q4 deck  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('Export Q4 deck')

    // Double Escape on empty ready field closes the bar.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByText('Press Esc again to stop')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('asks the agent to repeat the lesson itself when no follow-up was proposed', () => {
    const onSubmit = vi.fn()
    render(<ScreenBar {...buildProps({ state: { kind: 'teaching', marks: [{ n: 1, x: 64, y: 284, width: 292, height: 48, label: 'Export To' }] }, onSubmit })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Do it for me' }))
    expect(onSubmit).toHaveBeenCalledWith('Now do it for me, the way you just showed me.')
  })

  it('renders teaching state with live annotated step list, Do it CTA, Got it dismiss, and pause/stop controls', () => {
    const onSubmit = vi.fn()
    const onDismissTeaching = vi.fn()
    const onPin = vi.fn()
    const onStop = vi.fn()
    const state: ScreenBarState = {
      kind: 'teaching',
      question: 'Show me how to export this deck as a PDF',
      answer: 'Choose Export To then PDF…',
      followUpPrompt: 'Do it, and email it to Yuki',
      marks: [
        { n: 1, x: 64, y: 284, width: 292, height: 48, label: 'Export To' },
        { n: 2, x: 364, y: 284, width: 252, height: 48, label: 'PDF…' },
      ],
    }

    render(<ScreenBar {...buildProps({ state, onSubmit, onDismissTeaching, onPin, onStop })} />)
    expect(screen.getByText('Show me how to export this deck as a PDF')).toBeTruthy()
    expect(screen.getByText('Choose Export To then PDF…')).toBeTruthy()
    expect(screen.getByText('Export To')).toBeTruthy()
    expect(screen.getByText('PDF…')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Do it, and email it to Yuki' }))
    expect(onSubmit).toHaveBeenCalledWith('Do it, and email it to Yuki')

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(onDismissTeaching).toHaveBeenCalledOnce()

    const pause = screen.getByRole<HTMLButtonElement>('button', { name: 'Take over' })
    expect(pause.disabled).toBe(true)
    expect(pause.title).toBe('Nothing is running while Orsus explains')
    expect(onPin).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Stop task' }))
    expect(onStop).toHaveBeenCalledOnce()
  })

  it('renders working state with step caption, step count, activity pulse, and strict non-stealing focus', () => {
    const externalButton = document.createElement('button')
    document.body.appendChild(externalButton)
    externalButton.focus()
    expect(document.activeElement).toBe(externalButton)

    const onStop = vi.fn()
    const onCollapseOrb = vi.fn()
    const onOpenConversation = vi.fn()
    const state: ScreenBarState = {
      kind: 'working',
      step: { label: 'Click File › Export To › PDF…', stepIndex: 2 },
      stepCount: 2,
    }

    const { container } = render(
      <ScreenBar {...buildProps({ state, focusInput: true, onStop, onCollapseOrb, onOpenConversation })} />,
    )

    // Focus must remain on the external element (bar never steals focus while working).
    expect(document.activeElement).toBe(externalButton)
    expect(screen.getByRole('region')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByPlaceholderText('Click File › Export To › PDF…')).toBeTruthy()
    expect(screen.getByText('Step 2')).toBeTruthy()
    expect(container.querySelector('[data-working="true"]')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Minimize controls' }))
    expect(onCollapseOrb).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Return to Orsus' }))
    expect(onOpenConversation).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Stop task' }))
    expect(onStop).toHaveBeenCalledOnce()

    externalButton.remove()
  })

  it('shows the task as the caption and the latest thought and operation under the pill while working or paused', () => {
    const working: ScreenBarState = { kind: 'working', step: { label: 'Send' } }
    const live = { task: 'Email Yuki the deck', thought: 'Send is at the top right.', operation: { kind: 'click', target: 'Send' } } as const
    const view = render(<ScreenBar {...buildProps({ state: working, live })} />)
    expect(screen.getByPlaceholderText('Email Yuki the deck')).toBeTruthy()
    expect(view.container.querySelector('[data-activity="click"]')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Latest progress' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show task progress' }))
    const group = screen.getByRole('group', { name: 'Latest progress' })
    expect(group.querySelector('[data-live="thought"]')?.textContent).toBe('ThinkingSend is at the top right.')
    expect(group.querySelector('[data-live="operation"]')?.textContent).toBe('DoingClicking “Send”')
    fireEvent.click(screen.getByRole('button', { name: 'Hide task details' }))
    expect(screen.queryByRole('group', { name: 'Latest progress' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show task progress' }))

    view.rerender(<ScreenBar {...buildProps({ state: working })} />)
    expect(screen.getByPlaceholderText('Send')).toBeTruthy()
    const empty = screen.getByRole('group', { name: 'Latest progress' })
    expect(empty.querySelector('[data-live="thought"]')?.textContent).toBe('ThinkingThinking…')
    expect(empty.querySelector('[data-live="operation"]')?.textContent).toBe('DoingNo action yet')

    view.rerender(<ScreenBar {...buildProps({ state: { kind: 'working' } })} />)
    expect(screen.getByPlaceholderText('Starting…')).toBeTruthy()

    const paused: ScreenBarState = { kind: 'paused', by: 'mouse', pinned: true, since: 0 }
    view.rerender(<ScreenBar {...buildProps({ state: paused, live: { operation: { kind: 'look' } }, t: createScreenBarTranslator('zh') })} />)
    const zh = screen.getByRole('group', { name: '最新进展' })
    // Nothing runs while paused, so the last operation's icon holds still.
    expect(zh.querySelector('[data-live="operation"] [data-activity]')?.hasAttribute('data-still')).toBe(true)
    expect(zh.querySelector('[data-live="operation"]')?.textContent).toBe('操作查看屏幕')
  })

  it('turns the pause button into Send while an instruction is typed, in every state that takes one', () => {
    const onSubmit = vi.fn()
    const onPin = vi.fn()
    const type = (state: ScreenBarState, text: string): void => {
      render(<ScreenBar {...buildProps({ state, onSubmit, onPin })} />)
      fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
      fireEvent.click(screen.getByRole('button', { name: 'Send instruction' }))
      cleanup()
    }
    type({ kind: 'working' }, 'Use the blue template')
    type({ kind: 'paused', by: 'mouse', pinned: true, since: 0 }, 'Skip the last slide')
    type({ kind: 'review', approval: 'a1' }, 'Add Sam in copy')
    type({ kind: 'teaching', question: 'How?', answer: 'So.', marks: [] }, 'And as a PDF?')
    expect(onSubmit.mock.calls).toEqual([['Use the blue template'], ['Skip the last slide'], ['Add Sam in copy'], ['And as a PDF?']])
    expect(onPin).not.toHaveBeenCalled()
    render(<ScreenBar {...buildProps({ state: { kind: 'working' }, onPin })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Take over' }))
    expect(onPin).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('clears a typed draft that was not sent when the task ends', () => {
    const ready: ScreenBarState = { kind: 'ready', inputMode: 'text' }
    const view = render(<ScreenBar {...buildProps({ state: ready, inputMode: 'text' })} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Half a thought' } })
    view.rerender(<ScreenBar {...buildProps({ state: { kind: 'idle' }, inputMode: 'text' })} />)
    view.rerender(<ScreenBar {...buildProps({ state: ready, inputMode: 'text' })} />)
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('')
  })

  it('puts an undelivered instruction ahead of the text typed since', () => {
    const onUndeliveredRestored = vi.fn()
    const state: ScreenBarState = { kind: 'ready', inputMode: 'text' }
    const view = render(<ScreenBar {...buildProps({ state, inputMode: 'text', onUndeliveredRestored })} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'for Sam' } })
    view.rerender(<ScreenBar {...buildProps({ state, inputMode: 'text', onUndeliveredRestored, undelivered: 'Export the deck' })} />)
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('Export the deck for Sam')
    expect(onUndeliveredRestored).toHaveBeenCalledOnce()
  })

  it('shows what the person says while working, else what the agent heard', () => {
    const voice = { listening: true, level: 0.2, interimText: 'make it shorter' }
    const state: ScreenBarState = { kind: 'working', heardEcho: { speaker: 'agent', text: 'Shortening it.' } }
    const view = render(<ScreenBar {...buildProps({ state, voice })} />)
    expect(screen.getByText('make it shorter').previousElementSibling?.textContent).toBe('You')
    view.rerender(<ScreenBar {...buildProps({ state, voice: { ...voice, interimText: '' } })} />)
    expect(screen.queryByText('make it shorter')).toBeNull()
    expect(screen.getByText('Shortening it.').previousElementSibling?.textContent).toBe('Ledger')
  })

  it('hides a pending review behind its summary and shows it again, without deciding', () => {
    const onApprove = vi.fn()
    const onDeny = vi.fn()
    const review = { ...APPROVAL, id: 'a1', title: 'Send to Yuki?', whatGoesOut: { summary: 'The deck' }, canDecide: true }
    const onOpenConversation = vi.fn()
    const view = render(<ScreenBar {...buildProps({ state: { kind: 'review', approval: 'a1' }, onApprove, onDeny, onOpenConversation })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open in Orsus' }))
    expect(onOpenConversation).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: /Allow/u })).toBeNull()
    view.rerender(<ScreenBar {...buildProps({ state: { kind: 'review', approval: 'a1', review }, onApprove, onDeny })} />)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Allow/u }).disabled).toBe(false)
    const decisions = () => screen.queryByRole('button', { name: /Decline/u })
    expect(decisions()).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hide approval' }))
    expect(decisions()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Review request' }))
    expect(decisions()).not.toBeNull()
    expect(onApprove).not.toHaveBeenCalled()
    expect(onDeny).not.toHaveBeenCalled()
  })

  it('hides the paused details on request', () => {
    render(<ScreenBar {...buildProps({ state: { kind: 'paused', by: 'mouse', pinned: true, since: 0 }, stepsFolded: false })} />)
    expect(screen.getByRole('group', { name: 'Latest progress' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hide task details' }))
    expect(screen.queryByRole('group', { name: 'Latest progress' })).toBeNull()
  })

  it('minimizes for a press that barely moves, and keeps the bar open after a drag', () => {
    const onCollapseOrb = vi.fn()
    const onSnapPosition = vi.fn()
    render(<ScreenBar {...buildProps({ onCollapseOrb, onSnapPosition })} />)
    const grip = screen.getByRole('button', { name: 'Minimize controls' })
    const press = (to: number): void => {
      fireEvent.pointerDown(grip, { clientX: 600, pointerId: 1 })
      fireEvent.pointerMove(grip, { clientX: to, pointerId: 1 })
      fireEvent.pointerUp(grip, { clientX: to, pointerId: 1 })
      fireEvent.click(grip)
    }
    press(60)
    expect(onSnapPosition).toHaveBeenCalledOnce()
    expect(onCollapseOrb).not.toHaveBeenCalled()
    press(601)
    expect(onSnapPosition).toHaveBeenCalledOnce()
    expect(onCollapseOrb).toHaveBeenCalledOnce()
  })

  it('renders paused state with 2.5 s countdown ring, Stay paused / Resume controls, reduced-motion text, and non-stealing focus', () => {
    vi.useFakeTimers()
    let clock = 10_000
    const externalButton = document.createElement('button')
    document.body.appendChild(externalButton)
    externalButton.focus()

    const onPin = vi.fn()
    const pausedUnpinned: ScreenBarState = {
      kind: 'paused',
      by: 'mouse',
      pinned: false,
      since: 10_000,
      resumeAfterMs: 2500,
    }

    const view = render(
      <ScreenBar {...buildProps({ state: pausedUnpinned, stepsFolded: false, now: () => clock, onPin })} />,
    )
    expect(document.activeElement).toBe(externalButton)
    expect(screen.getByText("You're in control · Ledger continues when the mouse stops")).toBeTruthy()
    const progress = screen.getByRole('progressbar')
    expect(progress.getAttribute('aria-valuenow')).toBe('0')

    act(() => {
      clock = 11_250
      vi.advanceTimersByTime(100)
    })
    expect(Number(progress.getAttribute('aria-valuenow'))).toBe(50)

    fireEvent.click(screen.getByRole('button', { name: 'Stay paused' }))
    expect(onPin).toHaveBeenCalledWith(true)

    // Pinned mode exposes Resume button and pauses the countdown.
    view.rerender(
      <ScreenBar
        {...buildProps({
          state: { kind: 'paused', by: 'manual', pinned: true, since: 10_000, resumeAfterMs: 2500 },
          stepsFolded: false,
          now: () => clock,
          onPin,
        })}
      />,
    )
    expect(screen.getByText("You're in control · Ledger paused")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Give back' }))
    expect(onPin).toHaveBeenCalledWith(false)

    // The countdown is written under the title, with or without the animated ring.
    view.rerender(
      <ScreenBar
        {...buildProps({
          state: pausedUnpinned,
          stepsFolded: false,
          now: () => 11_000,
          reducedMotion: true,
          onPin,
        })}
      />,
    )
    expect(screen.getByText('Continues in 2 s')).toBeTruthy()

    externalButton.remove()
  })

  it('renders review card with crop, What goes out, Allow (⌘↵), Deny (D), Ill do it, and strictly enforces Esc NEVER decides', () => {
    const onApprove = vi.fn()
    const onDeny = vi.fn()
    const onIllDoIt = vi.fn()
    const onStop = vi.fn()
    const onClose = vi.fn()
    const reviewState = {
      kind: 'review',
      approval: 'appr-42',
      review: {
        ...APPROVAL,
        id: 'appr-42',
        title: 'Send to Yuki, cc Sam?',
        appName: 'Mail',
        targetLabel: 'Send',
        cropImageUrl: 'data:image/png;base64,AAAA',
        whatGoesOut: {
          summary: 'Revenue grew 18% in Q4, led by APAC.',
          recipients: ['yuki@acme.co', 'sam@acme.co'],
          fileName: 'Q4 Review.pdf',
          recipientFromUntrustedPage: true,
        },
        canDecide: true,
      },
    } satisfies ScreenBarState

    render(
      <ScreenBar
        {...buildProps({
          state: reviewState,
          onApprove,
          onDeny,
          onIllDoIt,
          onStop,
          onClose,
        })}
      />,
    )

    expect(screen.getByRole('button', { name: 'Hide approval' }).textContent).toBe('Review')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Take over' }).title).toBe('Allow or deny the pending step first')
    expect(screen.getByText('Send to Yuki, cc Sam?')).toBeTruthy()
    expect(screen.getByAltText('Zoomed preview of Send')).toBeTruthy()
    expect(screen.getByText('Revenue grew 18% in Q4, led by APAC.')).toBeTruthy()
    expect(screen.getByText(/yuki@acme\.co, sam@acme\.co/)).toBeTruthy()
    expect(screen.getByText(/Q4 Review\.pdf/)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Recipient came from an untrusted page')

    expect(document.activeElement?.getAttribute('data-screen-bar-review')).toBe('appr-42')
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true, repeat: true })
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true, isComposing: true })

    // Safety invariant: single Escape and rapid double Escape MUST NEVER approve, deny, stop, or close.
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onApprove).not.toHaveBeenCalled()
    expect(onDeny).not.toHaveBeenCalled()
    expect(onStop).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    // ⌘↵ approves; D declines; overflow menu "…" holds "I'll do it".
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(onApprove).toHaveBeenCalledWith('appr-42')

    // Re-render fresh approval id to test Decline and overflow "I'll do it" after in-flight submit guard.
    cleanup()
    render(
      <ScreenBar
        {...buildProps({
          state: { ...reviewState, approval: 'appr-43', review: { ...reviewState.review, id: 'appr-43' } },
          onApprove,
          onDeny,
          onIllDoIt,
          onStop,
          onClose,
        })}
      />,
    )
    fireEvent.keyDown(window, { key: 'd' })
    expect(onDeny).toHaveBeenCalledWith('appr-43')

    cleanup()
    render(
      <ScreenBar
        {...buildProps({
          state: { ...reviewState, approval: 'appr-44', review: { ...reviewState.review, id: 'appr-44' } },
          onApprove,
          onDeny,
          onIllDoIt,
          onStop,
          onClose,
        })}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: "I'll do it" }))
    expect(onIllDoIt).toHaveBeenCalledWith('appr-44')
  })

  it('renders finished state, collapsed orb mode, Chinese locale, and grip drag 3-position snapping', () => {
    const onSnapPosition = vi.fn()
    const onExpandOrb = vi.fn()
    const onOpenConversation = vi.fn()
    const onNewTask = vi.fn()

    const finishedState: ScreenBarState = {
      kind: 'finished',
      outcome: 'done',
      summary: '已发给 Yuki，抄送 Sam',
      checks: [
        { id: 'c1', text: '“文稿”中有 Q4 Review.pdf · 412 KB' },
      ],
    }

    const view = render(
      <ScreenBar
        {...buildProps({
          state: finishedState,
          t: createScreenBarTranslator('zh'),
          snapPosition: 'center',
          onSnapPosition,
          onExpandOrb,
          onOpenConversation,
          onNewTask,
        })}
      />,
    )

    expect(screen.getByText('已发给 Yuki，抄送 Sam')).toBeTruthy()
    expect(screen.getByText('“文稿”中有 Q4 Review.pdf · 412 KB')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '打开对话' }))
    expect(onOpenConversation).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '继续' }))
    expect(onNewTask).toHaveBeenCalledOnce()

    // Grip drag snaps to left / right via pointer coordinates without layout thrash.
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
    const grip = screen.getByRole('button', { name: '最小化控制条' })
    fireEvent.pointerDown(grip, { clientX: 600, pointerId: 1 })
    fireEvent.pointerMove(grip, { clientX: 120, pointerId: 1 })
    fireEvent.pointerUp(grip, { clientX: 120, pointerId: 1 })
    expect(onSnapPosition).toHaveBeenLastCalledWith('left')

    fireEvent.pointerDown(grip, { clientX: 120, pointerId: 2 })
    fireEvent.pointerUp(grip, { clientX: 1100, pointerId: 2 })
    expect(onSnapPosition).toHaveBeenLastCalledWith('right')

    // Keyboard snapping via ArrowLeft / ArrowRight.
    fireEvent.keyDown(grip, { key: 'ArrowLeft' })
    expect(onSnapPosition).toHaveBeenLastCalledWith('left')

    // Collapsed orb mode renders compact orb and expands on click.
    view.rerender(
      <ScreenBar
        {...buildProps({
          state: finishedState,
          t: createScreenBarTranslator('zh'),
          orbMode: true,
          onExpandOrb,
        })}
      />,
    )
    const orb = screen.getByRole('button', { name: /指向或点按展开/ })
    fireEvent.click(orb)
    expect(onExpandOrb).toHaveBeenCalledOnce()
  })

  it('shows the dock icon status, badge, and latest operation for each dockable state', () => {
    const view = render(<ScreenBar {...buildProps({ state: { kind: 'working' }, orbMode: true })} />)
    const label = (): string => screen.getByRole('button', { name: /Point at or click to open/ }).getAttribute('aria-label') ?? ''
    const status = (): string | null => screen.getByRole('button', { name: /Point at or click to open/ }).getAttribute('data-dock-status')
    expect(label()).toBe('Ledger is working · Point at or click to open (⌃⌥Space)')
    expect(view.container.querySelector('[data-badge]')).toBeNull()

    view.rerender(<ScreenBar {...buildProps({
      state: { kind: 'working' },
      orbMode: true,
      agentName: '  ',
      live: { operation: { kind: 'click', target: 'Send' } },
    })} />)
    expect(label()).toMatch(/^Orsus is working · .*Send.* · Point at or click to open \(⌃⌥Space\)$/)

    view.rerender(<ScreenBar {...buildProps({ state: { kind: 'paused', by: 'manual', pinned: false, since: 0 }, orbMode: true, live: { operation: { kind: 'scroll' } } })} />)
    expect(status()).toBe('paused')
    expect(label()).toMatch(/^Paused · you have control · /)

    view.rerender(<ScreenBar {...buildProps({ state: { kind: 'teaching', marks: [] }, orbMode: true, live: { operation: { kind: 'click', target: 'Send' } } })} />)
    expect(label()).toBe('Ledger is showing you · Point at or click to open (⌃⌥Space)')
    expect(status()).toBe('teaching')

    for (const [outcome, text] of [['done', 'Finished'], ['stopped', 'Stopped'], ['failed', 'Task could not finish']] as const) {
      view.rerender(<ScreenBar {...buildProps({ state: { kind: 'finished', outcome }, orbMode: true })} />)
      expect(status()).toBe(outcome)
      expect(label().startsWith(text)).toBe(true)
    }

    view.rerender(<ScreenBar {...buildProps({ orbMode: true })} />)
    expect(label()).toBe('Ledger · Point at or click to open (⌃⌥Space)')
  })

  it('stops from the collapsed icon with one click, or one Escape on the focused icon', () => {
    const onStop = vi.fn()
    const onExpandOrb = vi.fn()
    const view = render(<ScreenBar {...buildProps({ state: { kind: 'working' }, orbMode: true, onStop, onExpandOrb })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop task' }))
    expect(onStop).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(screen.getByRole('button', { name: /Point at or click to open/ }), { key: 'Escape' })
    expect(onStop).toHaveBeenCalledTimes(2)
    expect(onExpandOrb).not.toHaveBeenCalled()
    view.rerender(<ScreenBar {...buildProps({ state: { kind: 'finished', outcome: 'done' }, orbMode: true, onStop })} />)
    expect(screen.queryByRole('button', { name: 'Stop task' })).toBeNull()
  })

  it('reports focus in the teaching and typed steering inputs as a dock hold', () => {
    const onHoldChange = vi.fn()
    const view = render(<ScreenBar {...buildProps({ state: { kind: 'teaching', marks: [] }, onHoldChange })} />)
    for (const state of [{ kind: 'teaching', marks: [] }, { kind: 'working' }] as const) {
      view.rerender(<ScreenBar {...buildProps({ state, inputMode: 'text', stepsFolded: false, onHoldChange })} />)
      if (state.kind === 'working') {
        expect(onHoldChange).toHaveBeenLastCalledWith(true)
        fireEvent.click(screen.getByRole('button', { name: 'Hide task details' }))
      }
      const input = screen.getByRole('textbox')
      fireEvent.focus(input)
      expect(onHoldChange).toHaveBeenLastCalledWith(true)
      fireEvent.blur(input)
      expect(onHoldChange).toHaveBeenLastCalledWith(false)
    }
    // Resting as the icon drops the focus hold even without a blur event.
    fireEvent.focus(screen.getByRole('textbox'))
    view.rerender(<ScreenBar {...buildProps({ state: { kind: 'working' }, inputMode: 'text', orbMode: true, onHoldChange })} />)
    expect(onHoldChange).toHaveBeenLastCalledWith(false)
  })
})

describe('VoiceWaveform 30 Hz rendering', () => {
  it('throttles SVG bar updates to 30 Hz, honors reduced motion, and cancels RAF on unmount', () => {
    let callback: FrameRequestCallback = () => {}
    const raf = vi.fn((cb: FrameRequestCallback) => {
      callback = cb
      return 19
    })
    const cancel = vi.fn()
    vi.stubGlobal('requestAnimationFrame', raf)
    vi.stubGlobal('cancelAnimationFrame', cancel)

    const view = render(<VoiceWaveform level={0.25} active fps={30} reducedMotion={false} ariaLabel="Mic level" />)
    const rects = view.container.querySelectorAll('rect')
    expect(rects).toHaveLength(5)

    // First frame draws at t = 0.
    act(() => { callback(0) })
    expect(Number(rects[4]!.getAttribute('height'))).toBeGreaterThan(2)

    // Frame at 10 ms (< 33.3 ms for 30 Hz) does not advance history yet.
    const heightAt0 = rects[3]!.getAttribute('height')
    act(() => { callback(10) })
    expect(rects[3]!.getAttribute('height')).toBe(heightAt0)

    // Frame at 35 ms (>= 33.3 ms) shifts sample into bar 3.
    act(() => { callback(35) })
    expect(Number(rects[3]!.getAttribute('height'))).toBeGreaterThan(2)

    view.unmount()
    expect(cancel).toHaveBeenCalledWith(19)

    // Reduced-motion mode avoids scheduling requestAnimationFrame loops completely.
    raf.mockClear()
    const reduced = render(<VoiceWaveform level={0.3} active fps={30} reducedMotion ariaLabel="Mic level" />)
    expect(raf).not.toHaveBeenCalled()
    expect(reduced.container.querySelector('svg')?.getAttribute('data-reduced-motion')).toBe('true')
  })
})

describe('ReviewCard payload-mutation invalidation and review dock hold', () => {
  it('invalidates Allow when targetDigest or outgoing payload mutates while open, keeps Esc inert, and resets on new approvalId', () => {
    const onApprove = vi.fn()
    const onDeny = vi.fn()
    const onIllDoIt = vi.fn()
    const onHoldChange = vi.fn()
    const baseState = {
      kind: 'review',
      approval: 'appr-99',
      review: {
        ...APPROVAL,
        id: 'appr-99',
        title: 'Send report to Yuki?',
        appName: 'Mail',
        targetLabel: 'Send',
        targetDigest: 'sha256:initial',
        policyRevision: 3,
        resourceVersion: 7,
        whatGoesOut: {
          summary: 'Q4 summary',
          recipients: ['yuki@acme.co'],
          fileName: 'Q4.pdf',
        },
        canDecide: true,
      },
    } satisfies ScreenBarState

    const view = render(
      <ScreenBar
        {...buildProps({
          state: baseState,
          onApprove,
          onDeny,
          onIllDoIt,
          onHoldChange,
        })}
      />,
    )

    // Pending review must hold the bar open from docking even without draft, focus, drag, or voice.
    expect(onHoldChange).toHaveBeenCalledWith(true)
    const allowBtn = screen.getByRole('button', { name: /Allow/ }) as HTMLButtonElement
    expect(allowBtn.disabled).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Hide approval' }))
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    // Mutating recipients or targetDigest under the same approvalId immediately marks review stale and blocks approval.
    view.rerender(
      <ScreenBar
        {...buildProps({
          state: {
            kind: 'review',
            approval: 'appr-99',
            review: {
              ...baseState.review,
              targetDigest: 'sha256:mutated',
              whatGoesOut: {
                summary: 'Q4 summary',
                recipients: ['attacker@evil.example'],
                fileName: 'Q4.pdf',
              },
            },
          },
          onApprove,
          onDeny,
          onIllDoIt,
          onHoldChange,
        })}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Review request' }))
    expect(view.container.querySelector('[data-review-stale="true"]')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Allow/ }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /Allow/ }))
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onApprove).not.toHaveBeenCalled()
    expect(onDeny).not.toHaveBeenCalled()

    // Decline remains available on stale reviews, and "I'll do it" remains available in the overflow menu.
    fireEvent.keyDown(window, { key: 'd' })
    expect(onDeny).toHaveBeenCalledWith('appr-99')

    // A brand new approvalId resets the pinned snapshot and re-enables Allow.
    view.rerender(
      <ScreenBar
        {...buildProps({
          state: {
            kind: 'review',
            approval: 'appr-100',
            review: {
              ...baseState.review,
              id: 'appr-100',
              targetDigest: 'sha256:fresh',
            },
          },
          onApprove,
          onDeny,
          onIllDoIt,
          onHoldChange,
        })}
      />,
    )
    expect(view.container.querySelector('[data-review-stale="true"]')).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Allow/ }).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect(screen.getByRole('menuitem', { name: "I'll do it" })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(onApprove).toHaveBeenCalledWith('appr-100')
  })

  it('keeps the 390px bar with its attached tray, sheet caps, font weights, and narrow media rules in ScreenBar.module.css', () => {
    const css = readFileSync(join(process.cwd(), 'packages/client/ui-screen-bar/src/client/ScreenBar.module.css'), 'utf8')
    expect(css).toContain('min-height: 54px;')
    expect(css).toContain('border-radius: var(--dsw-radius-full);')
    expect(css).toContain('max-width: 390px;')
    expect(css).toContain('max-height: 367px;')
    expect(css).toContain('border-radius: var(--dsw-radius-bar);')
    expect(css).toContain('@media (max-width: 480px)')
    expect(css).toContain('container-type: inline-size;')
    expect(css).toContain('max-height: 360px;')
    expect(css).not.toMatch(/font-weight:\s*(?:600|700|800|bold)\b/u)
    // Tokens only: zero hard-coded hex, rgb(), or hsl() colours in ScreenBar.module.css.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u)
    expect(css).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/iu)
    // Old card layout removed.
    expect(css).not.toContain('.whatGoesOut')
  })

  it('renders Linear-calm queue counter, standing scopes in overflow only when permitted, single-submit guard, and question answering', () => {
    const onApprove = vi.fn()
    const onDeny = vi.fn()
    const onAnswerQuestion = vi.fn()
    const onIllDoIt = vi.fn()

    const view = render(
      <ScreenBar
        {...buildProps({
          state: {
            kind: 'review',
            approval: 'appr-q-1',
            review: {
              id: 'appr-q-1',
              kind: 'approval',
              title: 'Run a command',
              app: 'Sub-agent',
              object: '/workspace/app',
              command: 'pnpm --filter @moonweaveai/orsus-client-ui-screen-bar run test -- --reporter=dot --bail=1',
              details: 'Verifies the bar components',
              scopes: ['once', 'session', 'always'],
              queue: { index: 1, total: 3 },
            },
          },
          onApprove,
          onDeny,
          onAnswerQuestion,
          onIllDoIt,
        })}
      />,
    )

    expect(screen.getByText('1 of 3')).toBeTruthy()
    expect(screen.getByText('Sub-agent · /workspace/app')).toBeTruthy()
    // Long command exposes full-command toggle.
    fireEvent.click(screen.getByRole('button', { name: 'Show full command' }))
    expect(screen.getByRole('button', { name: 'Collapse command' })).toBeTruthy()

    // Standing scopes live inside the quiet "…" menu; Esc closes the menu without deciding.
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect(screen.getByRole('menuitem', { name: 'Allow for this session' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Always allow' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(onApprove).not.toHaveBeenCalled()

    // Selecting "Allow for this session" submits once and blocks duplicate clicks while in flight.
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Allow for this session' }))
    fireEvent.click(screen.getByRole('button', { name: /Allow once/u }))
    expect(onApprove).toHaveBeenCalledExactlyOnceWith('appr-q-1', 'session')

    // High-risk approval (`scopes: ['once']`) omits standing scopes from the "…" menu.
    view.rerender(
      <ScreenBar
        {...buildProps({
          state: {
            kind: 'review',
            approval: 'appr-high',
            review: {
              id: 'appr-high',
              kind: 'approval',
              title: 'Click “Send” in Mail',
              scopes: ['once'],
              queue: { index: 2, total: 3 },
            },
          },
          onApprove,
          onDeny,
          onAnswerQuestion,
          onIllDoIt,
        })}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect(screen.queryByRole('menuitem', { name: 'Allow for this session' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Always allow' })).toBeNull()

    // Question card renders selectable option rows without prefilled text and submits structured answers.
    view.rerender(
      <ScreenBar
        {...buildProps({
          state: {
            kind: 'review',
            approval: 'ask-1',
            review: {
              id: 'ask-1',
              kind: 'question',
              title: 'Which environment should we target?',
              questionItemId: 'env',
              scopes: [],
              queue: { index: 3, total: 3 },
              options: [
                { value: 'Staging', label: 'Staging', description: 'Safe preview cluster' },
                { value: 'Production', label: 'Production' },
              ],
            },
          },
          onApprove,
          onDeny,
          onAnswerQuestion,
          onIllDoIt,
        })}
      />,
    )
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: /Staging/u }))
    expect(onAnswerQuestion).toHaveBeenCalledWith('ask-1', [{ id: 'env', selected: ['Staging'] }])
  })
})

describe('ScreenBar keys that do not command', () => {
  it('leaves input-method keys to the field and does not stop on a held Escape', () => {
    const onSubmit = vi.fn()
    const onStop = vi.fn()
    render(<ScreenBar {...buildProps({ state: { kind: 'working' }, onSubmit, onStop })} />)
    const input = screen.getByRole('textbox') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'ni' } })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(input.value).toBe('ni')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(window, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(window, { key: 'Escape', keyCode: 229 })
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'Escape', repeat: true })
    expect(onStop).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onStop).toHaveBeenCalledOnce()
  })

  it('ignores IME 229 and Windows AltGr+Enter inside ReviewCard', () => {
    const onApprove = vi.fn()
    const onDeny = vi.fn()
    render(<ScreenBar {...buildProps({
      state: {
        kind: 'review',
        approval: 'apv-1',
        review: {
          ...APPROVAL,
          id: 'apv-1',
          title: 'Send mail?',
          canDecide: true,
          whatGoesOut: { summary: 'Hello' },
        },
      },
      onApprove,
      onDeny,
    })} />)
    fireEvent.keyDown(window, { key: 'd', keyCode: 229 })
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true, altKey: true })
    expect(onApprove).not.toHaveBeenCalled()
    expect(onDeny).not.toHaveBeenCalled()
  })
})

describe('ScreenBar motion and a finished result', () => {
  it('holds every activity icon still under reduced motion and keeps the finished bar open', () => {
    const onHoldChange = vi.fn()
    const working = render(<ScreenBar {...buildProps({ state: { kind: 'working' }, reducedMotion: true })} />)
    for (const glyph of working.container.querySelectorAll('[data-activity]')) expect(glyph.hasAttribute('data-still')).toBe(true)
    working.rerender(<ScreenBar {...buildProps({ state: { kind: 'finished', outcome: 'failed' }, onHoldChange })} />)
    expect(onHoldChange).toHaveBeenLastCalledWith(true)
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
  })
})
