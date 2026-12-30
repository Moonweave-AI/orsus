/**
 * Skydive-grade streaming voice state machine (`CU-15`):
 * live interim partial transcript, 600 ms stable-partial speculative start (with clean cancellation
 * if speech continues), mid-run voice steering during `working`, `⌘D` push-to-talk / toggle shortcut,
 * and active cloud-speech provider metadata tracking.
 * @module @moonweaveai/orsus-client-ui-screen-bar/client/speculative-voice
 */

import { DEFAULT_STOP_WORDS, matchStopUtterance } from '../stop-words.ts'
import type {
  ResolvedScreenBarConfig,
  ScreenBarInputMode,
  ScreenBarSpeechProviderMeta,
  ScreenBarState,
  ScreenBarVoiceEvent,
} from '../types.ts'

/** Immutable snapshot published by {@link SpeculativeVoiceController}. */
export interface SpeculativeVoiceSnapshot {
  /** Latest interim partial text shown live inside the bar input or steering indicator. */
  readonly interimText: string
  /** True while VAD has detected active speech. */
  readonly speaking: boolean
  /** Pending speculative task text when 600 ms stability triggered an early start before final commit. */
  readonly speculativeText: string | undefined
  /** Active streaming recognition provider (`location: 'cloud'` drives the cloud-speech badge). */
  readonly provider: ScreenBarSpeechProviderMeta | undefined
  /** True whenever the active speech provider processes audio in the cloud rather than host-local. */
  readonly isCloudSpeech: boolean
  /** Current input mode (`'voice'` or `'text'`). */
  readonly inputMode: ScreenBarInputMode
  /** True while `⌘D` is being held as a push-to-talk key. */
  readonly pushToTalkActive: boolean
  /** Latest structured voice error message, cleared on next speech event or reset. */
  readonly errorMessage: string | undefined
}

/** Injectable timer facade enabling deterministic fake-clock tests. */
export interface VoiceClockFacade {
  now(): number
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimeout(handle: ReturnType<typeof setTimeout>): void
}

/** Callbacks invoked by {@link SpeculativeVoiceController} on task start, cancellation, and steering. */
export interface SpeculativeVoiceCallbacks {
  /** Called when a partial stays unchanged for `>= speculativeStableMs` with settled energy in `ready`/`teaching`. */
  readonly onSpeculativeStart: (text: string) => void
  /** Called if the user resumes speaking or changes the utterance before `final` arrives. */
  readonly onSpeculativeCancel: (previousText: string) => void
  /** Called when `final` arrives for a non-speculative ready/teaching utterance. */
  readonly onSubmit: (text: string) => void
  /** Called when `final` confirms an already-started speculative utterance without duplicate submit. */
  readonly onSpeculativeCommit?: (text: string) => void
  /** Called when speaking while `working`, `paused`, or `review`, or when `final` materially diverges from a speculative start. */
  readonly onSteer: (text: string) => void
  /** Called immediately on a partial or final whole-utterance stop phrase (`停`, `stop`, `wait`, `pause`, `hold on`, etc.). */
  readonly onStopWord?: (phrase: string) => void
  /** Called whenever the snapshot updates. */
  readonly onChange?: (snapshot: SpeculativeVoiceSnapshot) => void
}

/** Parameters constructing {@link SpeculativeVoiceController}. */
export interface SpeculativeVoiceOptions {
  /** Validated bar configuration: the timing and size limits of a speculative task, and optional `stopWords`. */
  readonly config: Pick<
    ResolvedScreenBarConfig,
    'speculativeStableMs' | 'speculativeMinChars' | 'speculativeEnergyCeiling' | 'pushToTalkHoldMs'
  > & { readonly stopWords?: readonly string[] }
  /** Callbacks wiring controller decisions to bar UI and preload commands. */
  readonly callbacks: SpeculativeVoiceCallbacks
  /** Initial input mode (default `'voice'`). */
  readonly initialInputMode?: ScreenBarInputMode
  /** Optional clock/timer facade for fake-clock unit tests. */
  readonly clock?: VoiceClockFacade
}

const DEFAULT_CLOCK: VoiceClockFacade = {
  now: () => Date.now(),
  setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeout: (handle) => { globalThis.clearTimeout(handle) },
}

function normalizeUtterance(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

function normalizedEquivalent(a: string, b: string): boolean {
  const normA = normalizeUtterance(a).toLowerCase().replace(/[.,!?;:。，！？；：]+$/u, '')
  const normB = normalizeUtterance(b).toLowerCase().replace(/[.,!?;:。，！？；：]+$/u, '')
  return normA === normB
}

/**
 * Deterministic voice controller coordinating interim transcript rendering, 600 ms stable-partial
 * speculative start with clean cancellation, mid-run steering, `⌘D` push-to-talk/toggle, and cloud badge state.
 */
export class SpeculativeVoiceController {
  private readonly config: SpeculativeVoiceOptions['config']
  private readonly callbacks: SpeculativeVoiceCallbacks
  private readonly clock: VoiceClockFacade
  private barStateKind: ScreenBarState['kind'] = 'ready'
  private interimText = ''
  private speaking = false
  private latestRms = 0
  private speechSettled = false
  private speculativeText: string | undefined
  private stableTimer: ReturnType<typeof setTimeout> | undefined
  private stableCandidate = ''
  private provider: ScreenBarSpeechProviderMeta | undefined
  private inputMode: ScreenBarInputMode
  private pttPressedAt: number | undefined
  private pttPriorMode: ScreenBarInputMode | undefined
  private pushToTalkActive = false
  private stopTriggeredForUtterance = false
  private errorMessage: string | undefined
  private snapshotCache: SpeculativeVoiceSnapshot

  /** @param options - Validated voice timing config, callbacks, and optional fake clock. */
  constructor(options: SpeculativeVoiceOptions) {
    this.config = options.config
    this.callbacks = options.callbacks
    this.clock = options.clock ?? DEFAULT_CLOCK
    this.inputMode = options.initialInputMode ?? 'voice'
    this.snapshotCache = this.buildSnapshot()
  }

  /**
   * Read the latest immutable voice streaming snapshot.
   * @returns Current {@link SpeculativeVoiceSnapshot}.
   */
  getSnapshot(): SpeculativeVoiceSnapshot {
    return this.snapshotCache
  }

  /**
   * Inform the controller of the active bar state (`ready`, `teaching`, `working`, `paused`, `review`, `finished`, `idle`).
   * Clears pending speculative timers when leaving `ready`/`teaching`.
   * @param kind - Current bar state discriminant.
   */
  setBarStateKind(kind: ScreenBarState['kind']): void {
    if (this.barStateKind === kind) return
    this.barStateKind = kind
    if (kind !== 'ready' && kind !== 'teaching') {
      this.clearStableTimer()
      this.speculativeText = undefined
      if (kind === 'idle') {
        this.interimText = ''
        this.stopTriggeredForUtterance = false
      }
      this.publish()
    }
  }

  /**
   * Explicitly set voice vs typing mode (for example when clicking the mic button).
   * @param mode - Next input mode.
   */
  setInputMode(mode: ScreenBarInputMode): void {
    if (this.inputMode === mode && !this.pushToTalkActive) return
    this.inputMode = mode
    this.pushToTalkActive = false
    this.pttPressedAt = undefined
    this.pttPriorMode = undefined
    if (mode === 'text') {
      this.cancelSpeculativeIfActive()
      this.clearStableTimer()
      this.interimText = ''
      this.speaking = false
    }
    this.publish()
  }

  /**
   * Update latest measured microphone RMS energy `[0, 1]` from the 20 ms framer.
   * When voice energy settles below `speculativeEnergyCeiling`, allows a pending stable partial to fire.
   * @param rms - Measured RMS amplitude in `[0, 1]`.
   */
  updateAudioEnergy(rms: number): void {
    this.latestRms = Math.max(0, Math.min(1, Number.isFinite(rms) ? rms : 0))
    if (this.latestRms <= this.config.speculativeEnergyCeiling) {
      this.speechSettled = true
    } else {
      this.speechSettled = false
      // Rising voice energy after a speculative start indicates the user kept speaking: cancel cleanly.
      if (this.speculativeText !== undefined && (this.barStateKind === 'ready' || this.barStateKind === 'teaching')) {
        this.cancelSpeculativeIfActive()
        this.publish()
      }
    }
  }

  /**
   * Handle `⌘D` / `Ctrl+D` keydown for push-to-talk or quick-tap voice/typing toggle.
   * Ignores key-repeat events.
   * @param repeat - True when `KeyboardEvent.repeat` is set.
   */
  handleVoiceShortcutDown(repeat = false): void {
    if (repeat || this.pttPressedAt !== undefined) return
    this.pttPressedAt = this.clock.now()
    this.pttPriorMode = this.inputMode
    if (this.inputMode === 'text') {
      this.inputMode = 'voice'
      this.pushToTalkActive = true
      this.publish()
    }
  }

  /**
   * Handle `⌘D` / `Ctrl+D` keyup.
   * A hold `>= pushToTalkHoldMs` releases push-to-talk back to `'text'`; a quick tap toggles `'voice' <-> 'text'`.
   */
  handleVoiceShortcutUp(): void {
    if (this.pttPressedAt === undefined) return
    const heldMs = this.clock.now() - this.pttPressedAt
    const prior = this.pttPriorMode ?? this.inputMode
    this.pttPressedAt = undefined
    this.pttPriorMode = undefined
    if (heldMs >= this.config.pushToTalkHoldMs) {
      this.pushToTalkActive = false
      if (prior === 'text') {
        this.inputMode = 'text'
        this.speaking = false
      }
      this.publish()
      return
    }
    // Short tap toggles cleanly between voice and text.
    this.pushToTalkActive = false
    const next: ScreenBarInputMode = prior === 'voice' ? 'text' : 'voice'
    this.setInputMode(next)
  }

  /**
   * Handle one live event emitted from Host `ctx.speechToText.openStream`.
   * @param event - Provider metadata, VAD boundary, interim partial, final transcript, or error.
   */
  handleVoiceEvent(event: ScreenBarVoiceEvent): void {
    switch (event.kind) {
      case 'provider':
        this.provider = event.provider
        this.errorMessage = undefined
        this.publish()
        return
      case 'readiness':
        if (event.phase === 'ready') {
          this.errorMessage = undefined
          this.publish()
        }
        return
      case 'speech-start':
        this.speaking = true
        this.speechSettled = false
        this.stopTriggeredForUtterance = false
        this.errorMessage = undefined
        if (this.speculativeText !== undefined && (this.barStateKind === 'ready' || this.barStateKind === 'teaching')) {
          this.cancelSpeculativeIfActive()
        }
        this.publish()
        return
      case 'speech-end':
        this.speaking = false
        this.speechSettled = true
        this.publish()
        return
      case 'partial':
        this.handlePartial(event.text)
        return
      case 'final':
        this.handleFinal(event.text)
        return
      case 'error':
        this.speaking = false
        this.errorMessage = event.message
        this.clearStableTimer()
        this.publish()
        return
    }
  }

  /** Cancel timers and reset transient utterance state (for example on bar close or new task). */
  reset(): void {
    this.clearStableTimer()
    this.interimText = ''
    this.speaking = false
    this.speechSettled = false
    this.speculativeText = undefined
    this.stableCandidate = ''
    this.stopTriggeredForUtterance = false
    this.errorMessage = undefined
    this.pushToTalkActive = false
    this.pttPressedAt = undefined
    this.pttPriorMode = undefined
    this.publish()
  }

  /** Dispose active timers cleanly on component unmount. */
  dispose(): void {
    this.clearStableTimer()
  }

  private handlePartial(rawText: string): void {
    if (this.inputMode !== 'voice') return
    const text = normalizeUtterance(rawText)
    this.errorMessage = undefined
    this.interimText = text

    const stopWords = this.config.stopWords ?? DEFAULT_STOP_WORDS
    const matchedStop = matchStopUtterance(text, stopWords)
    if (matchedStop !== undefined
      && !this.stopTriggeredForUtterance
      && (this.barStateKind === 'working' || this.barStateKind === 'paused')) {
      this.stopTriggeredForUtterance = true
      this.clearStableTimer()
      this.publish()
      this.callbacks.onStopWord?.(matchedStop)
      return
    }

    if (matchedStop !== undefined
      || this.barStateKind === 'working'
      || this.barStateKind === 'paused'
      || this.barStateKind === 'review'
      || this.barStateKind === 'finished') {
      // Live interim transcript displays in the bar while awaiting the final utterance.
      this.clearStableTimer()
      this.publish()
      return
    }
    if (this.barStateKind !== 'ready' && this.barStateKind !== 'teaching') {
      this.clearStableTimer()
      this.publish()
      return
    }

    if (this.speculativeText !== undefined && !normalizedEquivalent(this.speculativeText, text)) {
      this.cancelSpeculativeIfActive()
    }

    if (text.length < this.config.speculativeMinChars) {
      this.stableCandidate = text
      this.clearStableTimer()
      this.publish()
      return
    }

    if (text !== this.stableCandidate) {
      this.stableCandidate = text
      this.scheduleStableCheck(text)
    } else if (this.stableTimer === undefined && this.speculativeText === undefined) {
      this.scheduleStableCheck(text)
    }
    this.publish()
  }

  private handleFinal(rawText: string): void {
    this.clearStableTimer()
    this.speaking = false
    this.speechSettled = true
    const alreadyStopped = this.stopTriggeredForUtterance
    this.stopTriggeredForUtterance = false
    const text = normalizeUtterance(rawText)
    const activeSpeculative = this.speculativeText
    this.speculativeText = undefined
    this.interimText = ''
    this.stableCandidate = ''
    this.publish()

    if (text.length === 0) {
      if (activeSpeculative !== undefined) {
        this.callbacks.onSpeculativeCancel(activeSpeculative)
      }
      return
    }

    const stopWords = this.config.stopWords ?? DEFAULT_STOP_WORDS
    const matchedStop = matchStopUtterance(text, stopWords)
    if (matchedStop !== undefined) {
      if (!alreadyStopped && (this.barStateKind === 'working' || this.barStateKind === 'paused')) {
        this.callbacks.onStopWord?.(matchedStop)
      }
      // A stop phrase is never a task, also when nothing runs.
      this.publish()
      return
    }

    if (this.barStateKind === 'working' || this.barStateKind === 'paused' || this.barStateKind === 'review') {
      // Voice steers the bound conversation and never approves or declines a pending review.
      this.callbacks.onSteer(text)
      return
    }

    if (this.barStateKind === 'finished') {
      this.callbacks.onSubmit(text)
      return
    }

    if (this.barStateKind !== 'ready' && this.barStateKind !== 'teaching') {
      return
    }

    if (activeSpeculative !== undefined) {
      if (normalizedEquivalent(activeSpeculative, text)) {
        this.callbacks.onSpeculativeCommit?.(text)
      } else {
        this.callbacks.onSteer(text)
      }
      return
    }

    this.callbacks.onSubmit(text)
  }

  private scheduleStableCheck(candidate: string): void {
    this.clearStableTimer()
    this.stableTimer = this.clock.setTimeout(() => {
      this.stableTimer = undefined
      if (this.inputMode !== 'voice') return
      if (this.barStateKind !== 'ready' && this.barStateKind !== 'teaching') return
      if (this.stableCandidate !== candidate || candidate.length < this.config.speculativeMinChars) return
      const settled = this.speechSettled || this.latestRms <= this.config.speculativeEnergyCeiling
      if (!settled) {
        // Re-check once energy settles instead of triggering mid-word.
        this.scheduleStableCheck(candidate)
        return
      }
      if (this.speculativeText === undefined) {
        this.speculativeText = candidate
        this.publish()
        this.callbacks.onSpeculativeStart(candidate)
      }
    }, this.config.speculativeStableMs)
  }

  private cancelSpeculativeIfActive(): void {
    const previous = this.speculativeText
    if (previous === undefined) return
    this.speculativeText = undefined
    this.callbacks.onSpeculativeCancel(previous)
  }

  private clearStableTimer(): void {
    if (this.stableTimer !== undefined) {
      this.clock.clearTimeout(this.stableTimer)
      this.stableTimer = undefined
    }
  }

  private buildSnapshot(): SpeculativeVoiceSnapshot {
    return {
      interimText: this.interimText,
      speaking: this.speaking,
      speculativeText: this.speculativeText,
      provider: this.provider,
      isCloudSpeech: this.provider?.location === 'cloud',
      inputMode: this.inputMode,
      pushToTalkActive: this.pushToTalkActive,
      errorMessage: this.errorMessage,
    }
  }

  private publish(): void {
    this.snapshotCache = this.buildSnapshot()
    this.callbacks.onChange?.(this.snapshotCache)
  }
}
