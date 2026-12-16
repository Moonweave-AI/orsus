/**
 * Floating 560 px pill + `<= 360 px` attached sheet UI (`CU-8`, `CU-14`, `CU-15`).
 * Renders every full-screen session state (`ready`, `teaching`, `working`, `paused`, `review`,
 * `finished`), collapsed orb mode, first-use live permissions sheet, 3-position transform snap,
 * 30 Hz audio waveform, and strict non-stealing focus discipline.
 * @module @moonweaveai/orsus-experimental-client-ui-screen-bar/client/ScreenBar
 */

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from 'react'
import {
  AlertCircle,
  AppWindow,
  ArrowUp,
  Check,
  CircleCheck,
  Cloud,
  GripVertical,
  Hand,
  HelpCircle,
  Lightbulb,
  Mic,
  MicOff,
  Minus,
  Play,
  Square,
  X,
} from 'lucide-react'
import type {
  ResolvedScreenBarConfig,
  ScreenBarInputMode,
  ScreenBarPermissionKind,
  ScreenBarPermissionsReport,
  ScreenBarReviewCardData,
  ScreenBarSnapPosition,
  ScreenBarSpeechProviderMeta,
  ScreenBarState,
  ScreenBarSuggestion,
} from '../types.ts'
import { FirstUseSheet, hasRequiredScreenPermissions } from './FirstUseSheet.tsx'
import type { ScreenBarTranslate } from './locales.ts'
import { ReviewCard } from './ReviewCard.tsx'
import { VoiceWaveform } from './VoiceWaveform.tsx'
import css from './ScreenBar.module.css'

/** Live voice indicators passed into {@link ScreenBar}. */
export interface ScreenBarVoiceStatus {
  /** True while microphone capture is active. */
  readonly listening: boolean
  /** Latest measured RMS amplitude `[0, 1]` updated at 30 Hz. */
  readonly level: number
  /** Current interim partial transcript displayed live in the bar. */
  readonly interimText: string
  /** Pending speculative task text triggered after 600 ms stability, when active. */
  readonly speculativeText?: string
  /** Active streaming speech provider metadata (`location === 'cloud'` shows the cloud badge). */
  readonly provider?: ScreenBarSpeechProviderMeta
  /** Latest localized/structured capture or recognition error message, when any. */
  readonly errorMessage?: string
}

/** Props accepted by {@link ScreenBar}. */
export interface ScreenBarProps {
  /** Current full-screen session state. */
  readonly state: ScreenBarState
  /** Remembered horizontal snap position (`left`, `center`, or `right`). */
  readonly snapPosition: ScreenBarSnapPosition
  /** Agent display name shown in avatar and localized copy. */
  readonly agentName: string
  /** Localized translator bound to the `screen-bar` dictionary. */
  readonly t: ScreenBarTranslate
  /** Validated timing and framerate configuration. */
  readonly config: ResolvedScreenBarConfig
  /** True when the bar is collapsed to the floating orb. */
  readonly orbMode?: boolean
  /** True when the single-Escape stop chord hint is active. */
  readonly stopHint?: boolean
  /** Active global toggle shortcut label shown in tooltips (defaults to localized `⌃⌥Space`). */
  readonly shortcutLabel?: string
  /** Active input mode (`'voice'` or `'text'`). */
  readonly inputMode: ScreenBarInputMode
  /** Live voice streaming status, RMS level, interim transcript, and provider metadata. */
  readonly voice: ScreenBarVoiceStatus
  /** True when the bar should explicitly focus its text input on entering `ready` / `teaching`. */
  readonly focusInput?: boolean
  /** True to display the first-use onboarding and live permissions sheet. */
  readonly showFirstUse?: boolean
  /** Latest live OS permissions report pushed by `apps/desktop/src/screen-permissions.ts`. */
  readonly permissionsReport?: ScreenBarPermissionsReport
  /** Optional explicit override for reduced motion (defaults to `window.matchMedia`). */
  readonly reducedMotion?: boolean
  /** Injectable clock for deterministic countdown ring tests; defaults to `Date.now`. */
  readonly now?: () => number
  /** Submit a prompt (from `ready`, `teaching`, or mid-run steering). */
  readonly onSubmit: (text: string) => void
  /** Dismiss teaching annotations (`"Got it"`). */
  readonly onDismissTeaching?: () => void
  /** Toggle voice vs typing mode (`⌘D` or mic button). */
  readonly onToggleInputMode: (next: ScreenBarInputMode) => void
  /** Pin (`true` = `"Stay paused"`) or unpin/resume (`false` = `"Resume"`) a paused session. */
  readonly onPin: (pinned: boolean) => void
  /** Stop the active session. */
  readonly onStop: () => void
  /** Close/dismiss the bar from `ready` or `finished`. */
  readonly onClose: () => void
  /** Collapse the bar to the floating orb. */
  readonly onCollapseOrb: () => void
  /** Expand from the floating orb back to the full bar. */
  readonly onExpandOrb: () => void
  /** Open the backing conversation in the main Orsus window. */
  readonly onOpenConversation: () => void
  /** Start a fresh task from `finished`. */
  readonly onNewTask: () => void
  /** Persist a new 3-position horizontal snap choice. */
  readonly onSnapPosition: (position: ScreenBarSnapPosition) => void
  /** Approve a pending sensitive-step review (`⌘↵`). */
  readonly onApprove: (approvalId: string) => void
  /** Deny a pending sensitive-step review (`D`). */
  readonly onDeny: (approvalId: string) => void
  /** Hand control back to the person paused from a review card (`"I'll do it"`). */
  readonly onIllDoIt: (approvalId: string) => void
  /** Open OS System Settings for one permission kind. */
  readonly onOpenPermissionSettings: (kind: ScreenBarPermissionKind) => void
  /** Trigger native OS prompt for Accessibility or Microphone. */
  readonly onPromptPermission: (kind: ScreenBarPermissionKind) => void
  /** Trigger an immediate live permission re-check. */
  readonly onRefreshPermissions: () => void
  /** Inform main process whether live permission polling should run. */
  readonly onPermissionsPollingChange?: (active: boolean) => void
  /** Complete first-use onboarding (`"Start"`). */
  readonly onCompleteFirstUse: () => void
  /** Dismiss first-use sheet temporarily (`"Not now"`). */
  readonly onDismissFirstUse: () => void
  /** Re-open the first-use onboarding and permissions sheet (`"Show again"`). */
  readonly onShowFirstUseAgain: () => void
  /** Report attached sheet height changes (`<= 360 px`) so the Electron window resizes cleanly. */
  readonly onSheetHeightChange?: (height: number) => void
}

const SNAP_ORDER: readonly ScreenBarSnapPosition[] = ['left', 'center', 'right']
const RING_RADIUS = 11
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

function assertNeverState(value: never): never {
  throw new Error(`screen-bar: unexpected state ${String(value)}`)
}

function detectReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function snapFromClientX(clientX: number, viewportWidth: number): ScreenBarSnapPosition {
  const width = Math.max(1, viewportWidth)
  const ratio = clientX / width
  if (ratio < 1 / 3) return 'left'
  if (ratio > 2 / 3) return 'right'
  return 'center'
}

function nextSnapForKey(current: ScreenBarSnapPosition, direction: -1 | 1): ScreenBarSnapPosition {
  const idx = SNAP_ORDER.indexOf(current)
  const next = Math.max(0, Math.min(SNAP_ORDER.length - 1, idx + direction))
  return SNAP_ORDER[next] ?? 'center'
}

/**
 * Pure presentation and interaction controller for the floating full-screen control bar.
 * Never steals keyboard focus during `working`, `paused`, `finished`, or `idle`, and never lets
 * `Escape` approve or deny a review decision.
 * @param props - Session state, live voice indicators, permissions report, and command callbacks.
 * @returns Floating bar, attached sheet, first-use sheet, or collapsed orb.
 */
export function ScreenBar({
  state,
  snapPosition,
  agentName,
  t,
  config,
  orbMode = false,
  stopHint = false,
  shortcutLabel,
  inputMode,
  voice,
  focusInput = false,
  showFirstUse = false,
  permissionsReport,
  reducedMotion,
  now = () => Date.now(),
  onSubmit,
  onDismissTeaching,
  onToggleInputMode,
  onPin,
  onStop,
  onClose,
  onCollapseOrb,
  onExpandOrb,
  onOpenConversation,
  onNewTask,
  onSnapPosition,
  onApprove,
  onDeny,
  onIllDoIt,
  onOpenPermissionSettings,
  onPromptPermission,
  onRefreshPermissions,
  onPermissionsPollingChange,
  onCompleteFirstUse,
  onDismissFirstUse,
  onShowFirstUseAgain,
  onSheetHeightChange,
}: ScreenBarProps) {
  const isReduced = reducedMotion ?? detectReducedMotion()
  const resolvedShortcut = shortcutLabel ?? t('bar.shortcutToggleDefault')
  const [draft, setDraft] = useState('')
  const [dragDx, setDragDx] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [localEscHint, setLocalEscHint] = useState(false)
  const [pauseProgress, setPauseProgress] = useState(0)
  const [pauseRemainingSec, setPauseRemainingSec] = useState(() => Math.ceil(config.pauseResumeMs / 1000))

  const inputRef = useRef<HTMLInputElement | null>(null)
  const sheetHostRef = useRef<HTMLDivElement | null>(null)
  const dragOriginX = useRef<number | null>(null)
  const lastEscAt = useRef<number>(0)
  const escTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const missingRequiredPermissions = !hasRequiredScreenPermissions(permissionsReport)
  const onboardingVisible = showFirstUse || (missingRequiredPermissions && (state.kind === 'ready' || state.kind === 'idle'))

  // Strict focus discipline: focus prompt ONLY on explicit ready/teaching text focus, NEVER during working/paused/finished/idle.
  useEffect(() => {
    if (orbMode || onboardingVisible) return
    if ((state.kind === 'ready' || state.kind === 'teaching') && (focusInput || inputMode === 'text')) {
      inputRef.current?.focus()
    }
  }, [focusInput, inputMode, onboardingVisible, orbMode, state.kind])

  // Clear stale draft when transitioning to finished or idle.
  useEffect(() => {
    if (state.kind === 'finished' || state.kind === 'idle') {
      setDraft('')
    }
  }, [state.kind])

  // Paused 2.5 s stillness countdown ring + screen-reader remaining seconds.
  useEffect(() => {
    if (state.kind !== 'paused') {
      setPauseProgress(0)
      return
    }
    const resumeAfterMs = state.resumeAfterMs ?? config.pauseResumeMs
    if (state.pinned) {
      setPauseProgress(0)
      setPauseRemainingSec(Math.ceil(resumeAfterMs / 1000))
      return
    }
    const update = (): void => {
      const elapsed = Math.max(0, now() - state.since)
      const ratio = Math.min(1, elapsed / resumeAfterMs)
      setPauseProgress(ratio)
      setPauseRemainingSec(Math.max(0, Math.ceil((resumeAfterMs - elapsed) / 1000)))
    }
    update()
    const timer = window.setInterval(update, 50)
    return () => { window.clearInterval(timer) }
  }, [config.pauseResumeMs, now, state])

  // Report attached sheet height changes (capped <= 360 px) to the Electron bar window.
  useEffect(() => {
    if (onSheetHeightChange === undefined) return
    const host = sheetHostRef.current
    if (host === null || orbMode) {
      onSheetHeightChange(0)
      return
    }
    const emitHeight = (): void => {
      const rawHeight = Math.ceil(host.getBoundingClientRect().height)
      const measured = rawHeight > 0 ? Math.min(360, rawHeight + 16) : 0
      onSheetHeightChange(measured)
    }
    emitHeight()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(emitHeight)
    observer.observe(host)
    return () => { observer.disconnect() }
  }, [onSheetHeightChange, onboardingVisible, orbMode, state])

  // Cleanup double-Esc hint timer on unmount.
  useEffect(() => () => {
    if (escTimerRef.current !== undefined) clearTimeout(escTimerRef.current)
  }, [])

  // Local double-Esc handling inside the bar window; strictly inert during `review`.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Safety invariant: Esc NEVER approves, denies, or cancels a pending review.
      if (state.kind === 'review') {
        event.preventDefault()
        return
      }
      if (onboardingVisible) {
        event.preventDefault()
        onDismissFirstUse()
        return
      }
      if (state.kind === 'idle' || state.kind === 'finished') return
      const timestamp = now()
      if (timestamp - lastEscAt.current <= config.stopChordMs) {
        lastEscAt.current = 0
        setLocalEscHint(false)
        if (escTimerRef.current !== undefined) clearTimeout(escTimerRef.current)
        if (state.kind === 'ready') {
          onClose()
        } else {
          onStop()
        }
        return
      }
      lastEscAt.current = timestamp
      setLocalEscHint(true)
      if (escTimerRef.current !== undefined) clearTimeout(escTimerRef.current)
      escTimerRef.current = setTimeout(() => {
        setLocalEscHint(false)
        lastEscAt.current = 0
      }, config.stopChordMs)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [config.stopChordMs, now, onClose, onDismissFirstUse, onStop, onboardingVisible, state.kind])

  const submitPrompt = (raw: string): void => {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return
    setDraft('')
    onSubmit(trimmed)
  }

  const handleGripPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    dragOriginX.current = event.clientX
    setDragging(true)
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try { event.currentTarget.setPointerCapture(event.pointerId) } catch (_error) {
        // Synthetic test pointer events without an active pointer id safely skip capture.
      }
    }
  }

  const handleGripPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (dragOriginX.current === null) return
    setDragDx(event.clientX - dragOriginX.current)
  }

  const handleGripPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (dragOriginX.current === null) return
    dragOriginX.current = null
    setDragging(false)
    setDragDx(0)
    const nextPos = snapFromClientX(event.clientX, window.innerWidth)
    onSnapPosition(nextPos)
  }

  const handleGripKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      onSnapPosition(nextSnapForKey(snapPosition, -1))
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      onSnapPosition(nextSnapForKey(snapPosition, 1))
    }
  }

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submitPrompt(draft.length > 0 ? draft : voice.interimText)
      return
    }
    if (event.key === 'Escape' && draft.length > 0) {
      // Esc in a non-empty field clears the text first without stopping or closing.
      event.preventDefault()
      event.stopPropagation()
      setDraft('')
    }
  }

  const avatarInitial = agentName.trim().slice(0, 1).toUpperCase()
  const activeEscHint = stopHint || localEscHint
  const cloudProvider = voice.provider?.location === 'cloud' ? voice.provider : undefined
  const effectiveInputValue = draft.length > 0 ? draft : voice.interimText
  const canSendText = effectiveInputValue.trim().length > 0

  const defaultSuggestions: readonly ScreenBarSuggestion[] = [
    { id: 'teach', kind: 'teach', prompt: t('bar.suggestionTeach') },
    { id: 'do', kind: 'do', prompt: t('bar.suggestionDo') },
  ]

  const gripControl = (
    <button
      type="button"
      className={css.grip}
      aria-label={t('bar.gripLabel')}
      title={t('bar.gripLabel')}
      data-screen-bar-grip="true"
      onPointerDown={handleGripPointerDown}
      onPointerMove={handleGripPointerMove}
      onPointerUp={handleGripPointerUp}
      onPointerCancel={handleGripPointerUp}
      onKeyDown={handleGripKeyDown}
    >
      <GripVertical size={14} strokeWidth={1.6} aria-hidden="true" />
    </button>
  )

  const cloudSpeechBadge = cloudProvider !== undefined ? (
    <span
      className={css.cloudBadge}
      title={t('bar.cloudSpeechTitle', { provider: cloudProvider.name })}
      aria-label={t('bar.cloudSpeechTitle', { provider: cloudProvider.name })}
      data-cloud-speech="true"
    >
      <Cloud size={12} strokeWidth={1.75} aria-hidden="true" />
      <span>{t('bar.cloudSpeechBadge')}</span>
    </span>
  ) : null

  const micToggleControl = (
    <button
      type="button"
      className={css.micButton}
      aria-pressed={voice.listening}
      aria-label={voice.listening ? t('bar.micListening') : t('bar.micMuted')}
      title={t('bar.micTitle')}
      data-screen-bar-mic="true"
      onClick={() => { onToggleInputMode(voice.listening ? 'text' : 'voice') }}
    >
      {voice.listening
        ? <Mic size={14} strokeWidth={1.75} aria-hidden="true" />
        : <MicOff size={14} strokeWidth={1.75} aria-hidden="true" />}
      {voice.listening && (
        <VoiceWaveform
          level={voice.level}
          active={voice.listening}
          fps={config.waveformFps}
          reducedMotion={isReduced}
        />
      )}
    </button>
  )

  if (orbMode && state.kind !== 'review' && !onboardingVisible) {
    return (
      <div className={css.stage}>
        <div
          className={css.container}
          data-pos={snapPosition}
          data-state={state.kind}
          style={{ '--screen-bar-dx': '0px' } as CSSProperties}
        >
          <button
            type="button"
            className={css.orbButton}
            data-screen-bar-orb="true"
            data-working={state.kind === 'working' ? 'true' : 'false'}
            aria-label={t('bar.orbShow', { shortcut: resolvedShortcut, agent: agentName })}
            title={t('bar.orbShow', { shortcut: resolvedShortcut, agent: agentName })}
            onClick={onExpandOrb}
          >
            <span aria-hidden="true">{avatarInitial}</span>
          </button>
        </div>
      </div>
    )
  }

  let pillTone: 'default' | 'review' | 'paused' = 'default'
  let pillContent: ReactElement
  let sheetContent: ReactElement | null = null

  switch (state.kind) {
    case 'idle':
    case 'ready': {
      const placeholder = inputMode === 'voice'
        ? t('bar.placeholderListening', { agent: agentName })
        : t('bar.placeholderTyping', { agent: agentName })
      const suggestions = state.kind === 'ready' && state.suggestions !== undefined && state.suggestions.length > 0
        ? state.suggestions
        : defaultSuggestions
      pillContent = (
        <>
          {gripControl}
          <span className={css.avatar} aria-hidden="true">{avatarInitial}</span>
          <input
            ref={inputRef}
            type="text"
            className={css.input}
            value={effectiveInputValue}
            placeholder={placeholder}
            aria-label={placeholder}
            onChange={(event) => { setDraft(event.target.value) }}
            onKeyDown={handleInputKeyDown}
          />
          {voice.speculativeText !== undefined && (
            <span className={css.speculativeBadge} data-speculative-active="true">
              {t('bar.speculativeBadge')}
            </span>
          )}
          {cloudSpeechBadge}
          {canSendText ? (
            <button
              type="button"
              className={css.iconButton}
              data-tone="primary"
              aria-label={t('bar.send')}
              title={t('bar.send')}
              onClick={() => { submitPrompt(effectiveInputValue) }}
            >
              <ArrowUp size={15} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : micToggleControl}
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.howItWorksButton')}
            title={t('bar.howItWorksButton')}
            onClick={onShowFirstUseAgain}
          >
            <HelpCircle size={15} strokeWidth={1.6} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.close')}
            title={t('bar.close')}
            onClick={onClose}
          >
            <X size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </>
      )
      sheetContent = state.kind === 'ready' ? (
        <div className={css.sheet} data-kind="suggestions">
          {suggestions.map(item => (
            <button
              key={item.id}
              type="button"
              className={css.suggestionButton}
              onClick={() => { submitPrompt(item.prompt) }}
            >
              {item.kind === 'teach'
                ? <Lightbulb size={14} strokeWidth={1.6} className={css.suggestionIcon} aria-hidden="true" />
                : <Play size={14} strokeWidth={1.6} className={css.suggestionIcon} aria-hidden="true" />}
              <span>{item.prompt}</span>
            </button>
          ))}
          {voice.errorMessage !== undefined && (
            <div className={css.voiceError} role="alert">
              {t('bar.voiceError', { message: voice.errorMessage })}
            </div>
          )}
          <span className={css.hint}>
            {activeEscHint ? t('bar.escOnceHint') : t('bar.readyHint')}
          </span>
        </div>
      ) : null
      break
    }

    case 'teaching': {
      const placeholder = inputMode === 'voice'
        ? t('bar.placeholderListening', { agent: agentName })
        : t('bar.placeholderTyping', { agent: agentName })
      const followUp = state.followUpPrompt ?? t('bar.suggestionDo')
      pillContent = (
        <>
          {gripControl}
          <span className={css.avatar} aria-hidden="true">{avatarInitial}</span>
          <input
            ref={inputRef}
            type="text"
            className={css.input}
            value={effectiveInputValue}
            placeholder={placeholder}
            aria-label={placeholder}
            onChange={(event) => { setDraft(event.target.value) }}
            onKeyDown={handleInputKeyDown}
          />
          {cloudSpeechBadge}
          {canSendText ? (
            <button
              type="button"
              className={css.iconButton}
              data-tone="primary"
              aria-label={t('bar.send')}
              title={t('bar.send')}
              onClick={() => { submitPrompt(effectiveInputValue) }}
            >
              <ArrowUp size={15} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : micToggleControl}
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.pause')}
            title={t('bar.pause')}
            onClick={() => { onPin(true) }}
          >
            <Hand size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.stop')}
            title={t('bar.stop')}
            onClick={onStop}
          >
            <Square size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </>
      )
      sheetContent = (
        <div className={css.sheet} data-kind="teaching">
          {state.question !== undefined && state.question.length > 0 && (
            <div className={css.teachQuestion}>
              <span className={css.speakerTag}>{t('bar.speakerYou')}</span>
              <span>{state.question}</span>
            </div>
          )}
          {state.answer !== undefined && state.answer.length > 0 && (
            <p className={css.teachAnswer}>{state.answer}</p>
          )}
          {state.marks.length > 0 && (
            <ol className={css.teachList} aria-label={t('bar.teachingHeader')}>
              {state.marks.map(mark => (
                <li key={`${mark.n}-${mark.label}`} className={css.teachStep}>
                  <span
                    className={css.teachIndex}
                    aria-label={t('bar.teachingStepNumber', { n: mark.n })}
                  >
                    {mark.n}
                  </span>
                  <span>{mark.label}</span>
                </li>
              ))}
            </ol>
          )}
          <div className={css.actionRow}>
            <button
              type="button"
              className={css.actionButton}
              data-variant="primary"
              onClick={() => { submitPrompt(followUp) }}
            >
              <Play size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{state.followUpPrompt ?? t('bar.teachingDoIt')}</span>
            </button>
            <button
              type="button"
              className={css.actionButton}
              data-variant="ghost"
              onClick={() => { onDismissTeaching?.() }}
            >
              {t('bar.teachingGotIt')}
            </button>
          </div>
        </div>
      )
      break
    }

    case 'working': {
      const stepCount = state.stepCount ?? state.step?.stepIndex
      const liveText = activeEscHint
        ? t('bar.escOnceHint')
        : voice.interimText.length > 0
          ? voice.interimText
          : state.heardEcho !== undefined
            ? state.heardEcho.text
            : state.step?.label ?? t('bar.starting')
      const showUserTag = !activeEscHint && (voice.interimText.length > 0 || state.heardEcho?.speaker === 'user')
      const showAgentTag = !activeEscHint && voice.interimText.length === 0 && state.heardEcho?.speaker === 'agent'
      pillContent = (
        <>
          {gripControl}
          <span className={css.avatar} data-working="true" aria-hidden="true">{avatarInitial}</span>
          {inputMode === 'text' ? (
            <input
              type="text"
              className={css.input}
              value={draft}
              placeholder={t('bar.placeholderSteer', { agent: agentName })}
              aria-label={t('bar.placeholderSteer', { agent: agentName })}
              onChange={(event) => { setDraft(event.target.value) }}
              onKeyDown={handleInputKeyDown}
            />
          ) : (
            <div
              className={css.caption}
              role="status"
              aria-live={activeEscHint ? 'assertive' : 'polite'}
            >
              {showUserTag && <span className={css.speakerTag}>{t('bar.speakerYou')}</span>}
              {showAgentTag && <span className={css.speakerTag}>{agentName}</span>}
              <span className={css.captionText}>{liveText}</span>
              {stepCount !== undefined && stepCount > 0 && !activeEscHint && (
                <span className={css.stepBadge}>{t('bar.stepCount', { count: stepCount })}</span>
              )}
            </div>
          )}
          {cloudSpeechBadge}
          {inputMode === 'text' ? (
            canSendText ? (
              <button
                type="button"
                className={css.iconButton}
                data-tone="primary"
                aria-label={t('bar.send')}
                title={t('bar.send')}
                onClick={() => { submitPrompt(draft) }}
              >
                <ArrowUp size={15} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className={css.iconButton}
                aria-label={t('bar.useVoice')}
                title={t('bar.useVoice')}
                onClick={() => { onToggleInputMode('voice') }}
              >
                <Mic size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
            )
          ) : micToggleControl}
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.pause')}
            title={t('bar.pause')}
            onClick={() => { onPin(true) }}
          >
            <Hand size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.stop')}
            title={t('bar.stop')}
            onClick={onStop}
          >
            <Square size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.hide', { shortcut: resolvedShortcut })}
            title={t('bar.hide', { shortcut: resolvedShortcut })}
            onClick={onCollapseOrb}
          >
            <Minus size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.showInOrsus')}
            title={t('bar.showInOrsus')}
            onClick={onOpenConversation}
          >
            <AppWindow size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </>
      )
      break
    }

    case 'paused': {
      pillTone = 'paused'
      const dashOffset = RING_CIRCUMFERENCE * (1 - (state.pinned ? 0 : pauseProgress))
      const countdownLabel = t('bar.pausedCountdown', { seconds: pauseRemainingSec })
      pillContent = (
        <>
          {gripControl}
          <span
            className={css.countdownWrap}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round((state.pinned ? 0 : pauseProgress) * 100)}
            aria-valuetext={state.pinned ? t('bar.pausedPinned', { agent: agentName }) : countdownLabel}
            data-countdown-ring="true"
            data-pinned={state.pinned ? 'true' : 'false'}
          >
            {!isReduced && (
              <svg className={css.countdownSvg} viewBox="0 0 28 28" aria-hidden="true">
                <circle className={css.countdownTrack} cx={14} cy={14} r={RING_RADIUS} />
                <circle
                  className={css.countdownProgress}
                  cx={14}
                  cy={14}
                  r={RING_RADIUS}
                  strokeDasharray={RING_CIRCUMFERENCE}
                  strokeDashoffset={dashOffset}
                />
              </svg>
            )}
            <Hand size={13} strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className={css.caption} role="status" aria-live="assertive">
            <span className={css.captionText}>
              {activeEscHint
                ? t('bar.escOnceHint')
                : state.pinned
                  ? t('bar.pausedPinned', { agent: agentName })
                  : t('bar.pausedControl', { agent: agentName })}
            </span>
          </div>
          {!state.pinned && isReduced && (
            <span className={css.countdownText}>{countdownLabel}</span>
          )}
          {state.pinned ? (
            <button
              type="button"
              className={css.actionButton}
              data-variant="primary"
              onClick={() => { onPin(false) }}
            >
              {t('bar.resume')}
            </button>
          ) : (
            <button
              type="button"
              className={css.actionButton}
              data-variant="ghost"
              onClick={() => { onPin(true) }}
            >
              {t('bar.stayPaused')}
            </button>
          )}
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.stop')}
            title={t('bar.stop')}
            onClick={onStop}
          >
            <Square size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </>
      )
      break
    }

    case 'review': {
      pillTone = 'review'
      const fallbackReview: ScreenBarReviewCardData = state.review ?? {
        approvalId: state.approval,
        question: t('bar.reviewBarTitle'),
        whatGoesOut: { summary: t('bar.reviewBarTitle') },
        canDecide: true,
      }
      pillContent = (
        <>
          {gripControl}
          <span className={css.avatar} data-tone="review" aria-hidden="true">{avatarInitial}</span>
          <div className={css.caption} role="status" aria-live="assertive">
            <span className={css.captionText}>{t('bar.reviewBarTitle')}</span>
          </div>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.showInOrsus')}
            title={t('bar.showInOrsus')}
            onClick={onOpenConversation}
          >
            <AppWindow size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </>
      )
      sheetContent = (
        <ReviewCard
          approvalId={state.approval}
          review={fallbackReview}
          agentName={agentName}
          t={t}
          onApprove={onApprove}
          onDeny={onDeny}
          onIllDoIt={onIllDoIt}
          onDetails={onOpenConversation}
        />
      )
      break
    }

    case 'finished': {
      const outcomeHeadline = state.summary !== undefined && state.summary.length > 0
        ? state.summary
        : state.outcome === 'done'
          ? t('bar.finishedDone')
          : state.outcome === 'stopped'
            ? t('bar.finishedStopped')
            : t('bar.finishedFailed')
      const outcomeIcon = state.outcome === 'done'
        ? <CircleCheck size={18} strokeWidth={1.75} className={css.doneIcon} aria-hidden="true" />
        : state.outcome === 'failed'
          ? <AlertCircle size={18} strokeWidth={1.75} className={css.failedIcon} aria-hidden="true" />
          : <Square size={16} strokeWidth={1.75} className={css.stoppedIcon} aria-hidden="true" />
      pillContent = (
        <>
          {gripControl}
          {outcomeIcon}
          <div className={css.caption} role="status" aria-live="polite">
            <span className={css.captionText}>{outcomeHeadline}</span>
          </div>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.collapseOrb')}
            title={t('bar.collapseOrb')}
            onClick={onCollapseOrb}
          >
            <Minus size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('bar.closeFinished')}
            title={t('bar.closeFinished')}
            onClick={onClose}
          >
            <X size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </>
      )
      sheetContent = (
        <div className={css.sheet} data-kind="finished">
          {state.unverifiedInputNotice !== undefined && state.unverifiedInputNotice.length > 0 && (
            <p className={css.unverifiedNotice} role="status">{state.unverifiedInputNotice}</p>
          )}
          {state.checks !== undefined && state.checks.length > 0 && (
            <ul className={css.checksList}>
              {state.checks.map(check => (
                <li key={check.id} className={css.checkItem}>
                  <Check size={14} strokeWidth={1.75} className={css.checkIcon} aria-hidden="true" />
                  <span>{check.text}</span>
                </li>
              ))}
            </ul>
          )}
          <div className={css.actionRow}>
            <button
              type="button"
              className={css.actionButton}
              data-variant="primary"
              onClick={onOpenConversation}
            >
              {t('bar.openConversation')}
            </button>
            <button
              type="button"
              className={css.actionButton}
              data-variant="ghost"
              onClick={onNewTask}
            >
              {t('bar.newTask')}
            </button>
          </div>
        </div>
      )
      break
    }

    default:
      assertNeverState(state)
  }

  const holdsFocusRole = onboardingVisible
    || state.kind === 'ready'
    || state.kind === 'teaching'
    || state.kind === 'review'

  return (
    <div
      className={css.stage}
      role={holdsFocusRole ? 'dialog' : 'region'}
      aria-label={state.kind === 'ready' || state.kind === 'idle'
        ? t('bar.dialogReady')
        : t('bar.dialogActive', { agent: agentName })}
      data-screen-bar-state={state.kind}
    >
      <div
        className={css.container}
        data-pos={snapPosition}
        data-dragging={dragging ? 'true' : undefined}
        style={{ '--screen-bar-dx': `${dragDx}px` } as CSSProperties}
      >
        <div
          className={css.pill}
          role="toolbar"
          aria-label={t('bar.toolbar')}
          data-tone={pillTone}
        >
          {pillContent}
        </div>
        <div ref={sheetHostRef} style={{ width: '100%' }}>
          {onboardingVisible ? (
            <FirstUseSheet
              agentName={agentName}
              permissionsReport={permissionsReport}
              t={t}
              pollIntervalMs={config.permissionsPollMs}
              onOpenPermissionSettings={onOpenPermissionSettings}
              onPromptPermission={onPromptPermission}
              onRefreshPermissions={onRefreshPermissions}
              {...(onPermissionsPollingChange === undefined ? {} : { onPollingActiveChange: onPermissionsPollingChange })}
              onNotNow={onDismissFirstUse}
              onStart={onCompleteFirstUse}
            />
          ) : sheetContent}
        </div>
      </div>
    </div>
  )
}
