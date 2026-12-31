/**
 * Preload-connected floating screen bar application combining {@link ScreenBar},
 * {@link SpeculativeVoiceController}, {@link ScreenBarVoiceCapture}, live OS permissions,
 * Host speech-model readiness and download controls, audio device selection, stop-word pausing,
 * first-use onboarding state, and `⌘D` push-to-talk / toggle shortcuts.
 * @module @moonweaveai/orsus-client-ui-screen-bar/client/ScreenBarApp
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_STOP_WORDS } from '../stop-words.ts'
import type {
  ResolvedScreenBarConfig,
  ScreenBarConfigInput,
  ScreenBarPermissionsReport,
  ScreenBarPreloadBridge,
  ScreenBarQuestionItemAnswer,
  ScreenBarReviewScope,
  ScreenBarStateSnapshot,
  ScreenBarVoiceReadinessEvent,
} from '../types.ts'
import { isScreenBarNoticeCode, screenBarNotice, type ScreenBarNoticeAction, type ScreenBarNoticeCode } from '../notices.ts'
import { ScreenBarVoiceCapture } from './audio-worklet.ts'
import {
  createScreenBarTranslator,
  type ScreenBarKey,
  type ScreenBarLocaleId,
  type ScreenBarTranslate,
} from './locales.ts'
import {
  formatModelBytes,
  resolveMicStatus,
  type MicCaptureErrorCode,
  type MicFixAction,
  type ResolvedMicStatus,
} from './mic-status.ts'
import {
  type ProgressStep,
  ScreenBar,
  type ScreenBarAudioDeviceChoice,
  type ScreenBarCommandNotice,
  type ScreenBarMicNoticeView,
} from './ScreenBar.tsx'
import { SpeculativeVoiceController, type SpeculativeVoiceSnapshot } from './speculative-voice.ts'
import {
  createScreenBarPreferencesStore,
  type ScreenBarPreferencesStore,
} from './store.ts'
import { TypingHold } from './typing-hold.ts'

/** Default client-side resolved configuration matching {@link DEFAULT_SCREEN_BAR_CONFIG}. */
export const CLIENT_DEFAULT_SCREEN_BAR_CONFIG: ResolvedScreenBarConfig = {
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
  screenReadyWaitMs: 30_000,
  agentReadyWaitMs: 20_000,
  stopWords: DEFAULT_STOP_WORDS,
}

/**
 * Resolve client bar configuration overrides explicitly with zero hidden defaults in loops.
 * @param input - Optional timing, stop-word, or audio overrides.
 * @returns Complete {@link ResolvedScreenBarConfig}.
 */
export function resolveClientScreenBarConfig(input: ScreenBarConfigInput = {}): ResolvedScreenBarConfig {
  return {
    speculativeStableMs: input.speculativeStableMs ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.speculativeStableMs,
    speculativeMinChars: input.speculativeMinChars ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.speculativeMinChars,
    speculativeEnergyCeiling: input.speculativeEnergyCeiling ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.speculativeEnergyCeiling,
    waveformFps: input.waveformFps ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.waveformFps,
    pauseResumeMs: input.pauseResumeMs ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.pauseResumeMs,
    stopChordMs: input.stopChordMs ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.stopChordMs,
    pushToTalkHoldMs: input.pushToTalkHoldMs ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.pushToTalkHoldMs,
    heardEchoMs: input.heardEchoMs ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.heardEchoMs,
    permissionsPollMs: input.permissionsPollMs ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.permissionsPollMs,
    audioSampleRate: input.audioSampleRate ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.audioSampleRate,
    audioFrameMs: input.audioFrameMs ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.audioFrameMs,
    defaultAgentName: input.defaultAgentName ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.defaultAgentName,
    liveTextMaxChars: input.liveTextMaxChars ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.liveTextMaxChars,
    replyMaxChars: input.replyMaxChars ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.replyMaxChars,
    replyIntervalMs: input.replyIntervalMs ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.replyIntervalMs,
    screenReadyWaitMs: input.screenReadyWaitMs ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.screenReadyWaitMs,
    agentReadyWaitMs: input.agentReadyWaitMs ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.agentReadyWaitMs,
    stopWords: input.stopWords ?? CLIENT_DEFAULT_SCREEN_BAR_CONFIG.stopWords,
    ...(input.speechProviderId === undefined ? {} : { speechProviderId: input.speechProviderId }),
  }
}

/** Props accepted by {@link ScreenBarApp}. */
export interface ScreenBarAppProps {
  /** Sandboxed preload bridge (`window.orsusScreenBar` in Electron, or a fake bridge in tests). */
  readonly bridge: ScreenBarPreloadBridge
  /** Fallback UI locale for snapshots without a Desktop language. */
  readonly locale?: ScreenBarLocaleId
  /** Optional externally bound translator from `ctx.locale`. */
  readonly t?: ScreenBarTranslate
  /** Optional validated timing/audio overrides. */
  readonly config?: ScreenBarConfigInput
  /** Optional shared preferences store exposing the `"Show again"` onboarding hook. */
  readonly preferencesStore?: ScreenBarPreferencesStore
  /** Optional initial state snapshot before preload `state.get()` resolves. */
  readonly initialSnapshot?: ScreenBarStateSnapshot
  /** Disable live `getUserMedia` startup when running pure UI tests without audio mocks. */
  readonly disableAudioCapture?: boolean
  /** Optional hook notified when a speculative start fires or cancels (for observability/tests). */
  readonly onSpeculativeChange?: (event: { readonly kind: 'start' | 'cancel' | 'commit'; readonly text: string }) => void
}

// Privacy limit across both public rows, including the current entries.
const MAX_PROGRESS_STEPS = 64

interface BarSnapshot extends ScreenBarStateSnapshot {
  readonly steps: readonly ProgressStep[]
  readonly taskEpoch: number
}

function withProgress(previous: BarSnapshot | undefined, next: ScreenBarStateSnapshot, at = Date.now()): BarSnapshot {
  const epoch = previous?.taskEpoch ?? 0
  const { kind } = next.state
  // A finished task keeps its steps so the person can review them until they close the bar.
  if (kind === 'finished' && previous !== undefined && previous.sessionId === next.sessionId) {
    return { ...next, steps: previous.steps, taskEpoch: epoch }
  }
  if (next.sessionId === undefined || (kind !== 'working' && kind !== 'paused' && kind !== 'review')) {
    return { ...next, steps: [], taskEpoch: epoch }
  }
  const { thought, operation } = next.live ?? {}
  const continuing = previous?.sessionId === next.sessionId && previous.live?.task === next.live?.task
    && (thought !== undefined || operation !== undefined || previous.steps.length === 0)
  const steps = continuing ? [...previous.steps] : []
  const prior = continuing ? previous.live : undefined
  const shot = next.live?.picture
  let id = steps[0]?.id ?? 0
  // What the person did in between is a step of its own.
  if (continuing && previous.state.kind === 'paused' && kind === 'working') {
    const seconds = Math.max(1, Math.round((at - previous.state.since) / 1000))
    steps.unshift({ id: ++id, at, takeover: previous.state.by, seconds })
  }
  if (thought !== undefined && thought !== prior?.thought) steps.unshift({ id: ++id, at, text: thought })
  if (operation !== undefined && (operation.kind !== prior?.operation?.kind || operation.target !== prior.operation.target)) {
    steps.unshift({
      id: ++id, at, operation: operation.kind, ...(operation.target === undefined ? {} : { target: operation.target }),
    })
  }
  // A screenshot arrives after its operation, so it joins the newest operation step.
  if (shot !== undefined && shot.id !== prior?.picture?.id) {
    const index = steps.findIndex(step => 'operation' in step)
    const step = steps[index]
    if (step !== undefined && 'operation' in step) steps[index] = { ...step, picture: shot.url }
  }
  return { ...next, steps: steps.slice(0, MAX_PROGRESS_STEPS), taskEpoch: continuing ? epoch : epoch + 1 }
}

const DEFAULT_SNAPSHOT: ScreenBarStateSnapshot = {
  visible: false,
  snapPosition: 'center',
  state: { kind: 'ready', inputMode: 'voice' },
}

/** Locale copy names macOS keys; Windows and Linux read Ctrl and Alt instead. */
function withSystemShortcuts(t: ScreenBarTranslate, mac: boolean): ScreenBarTranslate {
  if (mac) return t
  return (key, params) => t(key, params)
    .replaceAll('⌃⌥Space', 'Ctrl+Alt+Space')
    .replaceAll('⌘↵', 'Ctrl+Enter')
    .replaceAll('⌘', 'Ctrl+')
    .replaceAll('⌃', 'Ctrl+')
    .replaceAll('⌥', 'Alt+')
    .replaceAll('⇧', 'Shift+')
    .replaceAll('↵', 'Enter')
}

function describeBlockedMicMessage(
  status: Extract<ResolvedMicStatus, { readonly kind: 'blocked' }>,
  t: ScreenBarTranslate,
): string {
  switch (status.reason) {
    case 'checking':
      return t('bar.mic.checking')
    case 'probe-failed':
      return t('bar.mic.probe-failed')
    case 'screen-permissions':
      return t('bar.mic.screen-permissions')
    case 'os-denied':
      return t('bar.mic.os-denied')
    case 'os-denied-linux':
      return t('bar.mic.os-denied-linux')
    case 'speech-unavailable':
      return t('bar.mic.speech-unavailable')
    case 'model-unprepared':
      return status.totalBytes !== undefined && status.totalBytes > 0
        ? t('bar.mic.model-unprepared-size', { size: formatModelBytes(status.totalBytes) })
        : t('bar.mic.model-unprepared')
    case 'model-preparing':
      return status.completedBytes !== undefined && status.totalBytes !== undefined && status.totalBytes > 0
        ? t('bar.mic.model-preparing-bytes', {
          done: formatModelBytes(status.completedBytes),
          total: formatModelBytes(status.totalBytes),
        })
        : t('bar.mic.model-preparing')
    case 'model-loading':
      return t('bar.mic.model-loading')
    case 'model-failed':
      return t('bar.mic.model-failed')
    case 'no-device':
      return t('bar.mic.no-device')
    case 'device-busy':
      return t('bar.mic.device-busy')
    case 'capture-failed':
      return t('bar.mic.capture-failed')
  }
}

function describeMicActionLabel(
  action: MicFixAction,
  reason: Extract<ResolvedMicStatus, { readonly kind: 'blocked' }>['reason'],
  t: ScreenBarTranslate,
): string {
  if (action === 'download-model' && reason === 'model-failed') {
    return t('bar.mic.action.retry-download')
  }
  return t(`bar.mic.action.${action}`)
}

/**
 * Stateful bar container binding Electron preload IPC, live OS permissions, first-use onboarding,
 * `AudioWorklet` -> `MessagePort` -> `OAF1` streaming voice capture, speech-model download progress,
 * audio device selection, whole-utterance stop words, and speculative-start/steering.
 * @param props - Preload bridge, locale, optional config overrides, and shared preferences store.
 * @returns Live connected {@link ScreenBar}.
 */
export function ScreenBarApp({
  bridge,
  locale = 'en',
  t: externalTranslate,
  config: rawConfig,
  preferencesStore: externalStore,
  initialSnapshot,
  disableAudioCapture = false,
  onSpeculativeChange,
}: ScreenBarAppProps) {
  const config = useMemo(() => resolveClientScreenBarConfig(rawConfig), [rawConfig])
  const internalStore = useMemo(
    () => externalStore ?? createScreenBarPreferencesStore({
      ...(typeof window === 'undefined' ? {} : { storage: window.localStorage }),
      initialSnapPosition: initialSnapshot?.snapPosition ?? 'center',
    }),
    [externalStore, initialSnapshot?.snapPosition],
  )

  const [snapshot, setSnapshot] = useState(() => withProgress(undefined, initialSnapshot ?? DEFAULT_SNAPSHOT))
  const language = snapshot.locale ?? locale
  const [permissionsReport, setPermissionsReport] = useState<ScreenBarPermissionsReport | undefined>(undefined)
  const [permissionsProbeFailed, setPermissionsProbeFailed] = useState(false)
  const [speechReadiness, setSpeechReadiness] = useState<ScreenBarVoiceReadinessEvent | undefined>(
    initialSnapshot?.speechReadiness,
  )
  const [captureError, setCaptureError] = useState<MicCaptureErrorCode | undefined>(undefined)
  const [streamErrorCode, setStreamErrorCode] = useState<string | undefined>(undefined)
  const [captureAttempt, setCaptureAttempt] = useState(0)
  const [micClickedNotice, setMicClickedNotice] = useState(false)
  const [deviceFallbackNotice, setDeviceFallbackNotice] = useState(false)
  const [devicePickerOpen, setDevicePickerOpen] = useState(false)
  const [audioDevices, setAudioDevices] = useState<readonly ScreenBarAudioDeviceChoice[]>([])
  const [selectedAudioDeviceId, setSelectedAudioDeviceId] = useState<string | undefined>(
    () => internalStore.getSnapshot().audioDeviceId,
  )
  const [stopWordPhrase, setStopWordPhrase] = useState<string | undefined>(undefined)

  const mac = permissionsReport === undefined ? /Mac/u.test(navigator.userAgent) : permissionsReport.platform === 'darwin'
  const t = useMemo(
    () => withSystemShortcuts(externalTranslate ?? createScreenBarTranslator(language), mac),
    [externalTranslate, language, mac],
  )
  useEffect(() => {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en'
  }, [language])
  const collapsed = snapshot.orbMode === true
  const iconShown = snapshot.docked ?? collapsed
  const [firstUse, setFirstUse] = useState(() => internalStore.getSnapshot().firstUse)
  const [commandFailure, setCommandFailure] = useState<{
    readonly key: ScreenBarKey
    readonly code?: ScreenBarNoticeCode
    readonly detail?: string | undefined
    readonly sessionId?: string | undefined
  }>()
  const commandError = commandFailure?.key
  const setCommandError = useCallback((key: ScreenBarKey | undefined) => {
    setCommandFailure(key === undefined ? undefined : { key })
  }, [])
  const [undelivered, setUndelivered] = useState('')
  const [stepsFolded, setStepsFolded] = useState(() => internalStore.getSnapshot().stepsFolded)
  const keepUndelivered = useCallback((text: string) => {
    setUndelivered(current => current === '' ? text : `${current} ${text}`)
  }, [])
  const [listening, setListening] = useState(false)
  const [firstUseReady, setFirstUseReady] = useState(bridge.screen.state.getFirstUse === undefined)
  const [audioLevel, setAudioLevel] = useState(0)
  const [voiceSnapshot, setVoiceSnapshot] = useState<SpeculativeVoiceSnapshot>({
    interimText: '',
    speaking: false,
    speculativeText: undefined,
    provider: initialSnapshot?.voiceProvider,
    isCloudSpeech: initialSnapshot?.voiceProvider?.location === 'cloud',
    inputMode: initialSnapshot?.state.kind === 'ready' || initialSnapshot?.state.kind === 'teaching'
      ? (initialSnapshot.state.inputMode ?? 'voice')
      : 'voice',
    pushToTalkActive: false,
    errorMessage: undefined,
  })

  const captureRef = useRef<ScreenBarVoiceCapture | undefined>(undefined)
  const streamCounter = useRef(1)
  const speculativeCallbackRef = useRef(onSpeculativeChange)
  speculativeCallbackRef.current = onSpeculativeChange
  const stateRef = useRef(snapshot.state)
  stateRef.current = snapshot.state

  const typingHold = useMemo(() => new TypingHold({
    pin: (pinned) => {
      void bridge.screen.command.pin(pinned).catch(() => { setCommandError('bar.commandFailed') })
    },
  }), [bridge, setCommandError])

  useEffect(() => {
    typingHold.setState(snapshot.state)
  }, [snapshot.state, typingHold])

  const send = useCallback((text: string) => {
    setCommandError(undefined)
    setStopWordPhrase(undefined)
    void bridge.screen.command.send(text).catch(() => {
      setCommandError('bar.promptFailed')
      keepUndelivered(text)
    })
  }, [bridge, keepUndelivered, setCommandError])

  const voiceAllowed = useRef(false)
  const voiceController = useMemo(() => new SpeculativeVoiceController({
    config,
    callbacks: {
      onSpeculativeStart: (text) => {
        speculativeCallbackRef.current?.({ kind: 'start', text })
      },
      onSpeculativeCancel: (previousText) => {
        speculativeCallbackRef.current?.({ kind: 'cancel', text: previousText })
      },
      onSpeculativeCommit: (text) => {
        speculativeCallbackRef.current?.({ kind: 'commit', text })
        send(text)
      },
      onSubmit: (text) => {
        send(text)
      },
      onSteer: (text) => {
        send(text)
      },
      onStopWord: (phrase) => {
        const current = stateRef.current
        // A spoken pause applies only while working or in an unpinned pause: during review, pin cancels the approval.
        if (current.kind === 'working' || (current.kind === 'paused' && !current.pinned)) {
          setStopWordPhrase(phrase)
          typingHold.keepPaused()
          void bridge.screen.command.pin(true).catch(() => { setCommandError('bar.commandFailed') })
        }
      },
      onChange: (next) => {
        setVoiceSnapshot(next)
      },
    },
  }), [bridge, config, send, setCommandError])

  useEffect(() => () => { voiceController.dispose() }, [voiceController])

  // Subscribe to preferences store ("Show again" hook and selected audio device id).
  useEffect(() => {
    const snap = internalStore.getSnapshot()
    setFirstUse(snap.firstUse)
    setSelectedAudioDeviceId(snap.audioDeviceId)
    return internalStore.subscribe(() => {
      const latest = internalStore.getSnapshot()
      setFirstUse(latest.firstUse)
      setSelectedAudioDeviceId(latest.audioDeviceId)
    })
  }, [internalStore])

  const probePermissionsNow = useCallback(() => {
    const pending = bridge.screen.command.refreshPermissions !== undefined
      ? bridge.screen.command.refreshPermissions()
      : bridge.screen.state.getPermissions?.()
    if (pending === undefined) return
    setPermissionsProbeFailed(false)
    void pending.then((report) => {
      setPermissionsReport(report)
      setPermissionsProbeFailed(false)
    }).catch(() => {
      setPermissionsProbeFailed(true)
    })
  }, [bridge])

  // Subscribe to preload screen state, first-use state, permissions, and voice transcript/readiness events.
  useEffect(() => {
    let active = true
    let receivedState = false
    let prior: ScreenBarStateSnapshot | undefined
    let receivedPermissions = false
    let receivedFirstUse = false
    void bridge.screen.state.get().then((initial) => {
      if (!active || receivedState) return
      prior = initial
      setSnapshot(previous => withProgress(previous, initial))
      if (initial.speechReadiness !== undefined) {
        setSpeechReadiness(initial.speechReadiness)
        voiceController.handleVoiceEvent(initial.speechReadiness)
      }
      if (initial.voiceProvider !== undefined) {
        voiceController.handleVoiceEvent({ kind: 'provider', provider: initial.voiceProvider })
      }
    }).catch(() => undefined)

    const unsubState = bridge.screen.state.subscribe((next) => {
      receivedState = true
      setSnapshot(previous => withProgress(previous, next))
      if (next.state.kind !== 'paused') {
        setStopWordPhrase(undefined)
      }
      if (next.state.kind === 'ready' && (prior?.state.kind !== 'ready' || !prior.visible || next.sessionId !== prior.sessionId)) {
        setCommandError(undefined)
      }
      if (next.state.kind === 'working' && prior?.state.kind === 'paused') {
        setCommandFailure(current => current?.code === 'paused-after-approval' ? undefined : current)
      }
      prior = next
      if (next.speechReadiness !== undefined) {
        setSpeechReadiness(next.speechReadiness)
        if (next.speechReadiness.phase === 'ready') {
          setStreamErrorCode(undefined)
        }
        voiceController.handleVoiceEvent(next.speechReadiness)
      }
      if (next.voiceProvider !== undefined) {
        voiceController.handleVoiceEvent({ kind: 'provider', provider: next.voiceProvider })
      }
    })

    const unsubReply = bridge.screen.state.subscribeReply?.((reply) => {
      setSnapshot(({ reply: _previous, ...current }) => (reply === undefined ? current : { ...current, reply }))
    })

    const unsubVoice = bridge.screen.state.subscribeVoice?.((event) => {
      if (event.kind === 'readiness') {
        setSpeechReadiness(event)
        if (event.phase === 'ready') {
          setStreamErrorCode(undefined)
        }
        voiceController.handleVoiceEvent(event)
        return
      }
      if (event.kind === 'error') {
        if (event.text !== undefined) keepUndelivered(event.text)
        if (event.code === 'prompt-failed') {
          setCommandError('bar.promptFailed')
          return
        }
        if (isScreenBarNoticeCode(event.code)) {
          setCommandFailure({ key: `bar.notice.${event.code}`, code: event.code, detail: event.detail, sessionId: event.sessionId })
          return
        }
        if (event.code === 'review-unavailable') {
          setCommandError('bar.reviewUnavailable')
          return
        }
        if (event.code === 'speech-stream-unavailable') {
          setStreamErrorCode('speech-stream-unavailable')
          setMicClickedNotice(true)
          return
        }
        const showError = voiceController.getSnapshot().inputMode === 'voice' || voiceController.getSnapshot().pushToTalkActive
        if (showError) voiceController.handleVoiceEvent(event)
        return
      }
      if (event.kind !== 'provider' && !voiceAllowed.current) return
      setStreamErrorCode(undefined)
      voiceController.handleVoiceEvent(event)
    })

    const unsubPerms = bridge.screen.state.subscribePermissions?.((report) => {
      receivedPermissions = true
      setPermissionsProbeFailed(false)
      setPermissionsReport(report)
      const micRow = report.permissions.find(row => row.kind === 'microphone')
      if (micRow?.status === 'granted' || micRow?.status === 'not-required') {
        setCaptureError(prev => prev === 'permission' ? undefined : prev)
      }
    })

    if (bridge.screen.state.getPermissions !== undefined) {
      void bridge.screen.state.getPermissions().then((report) => {
        if (!active || receivedPermissions) return
        setPermissionsReport(report)
        setPermissionsProbeFailed(false)
      }).catch(() => {
        if (active && !receivedPermissions) setPermissionsProbeFailed(true)
      })
    }

    const unsubFirstUse = bridge.screen.state.subscribeFirstUse?.((next) => {
      receivedFirstUse = true
      internalStore.syncFirstUse(next)
      setFirstUseReady(true)
    })

    if (bridge.screen.state.getFirstUse !== undefined) {
      void bridge.screen.state.getFirstUse().then((next) => {
        if (!active || receivedFirstUse) return
        internalStore.syncFirstUse(next)
        setFirstUseReady(true)
      }).catch(() => {
        if (active && !receivedFirstUse) setFirstUseReady(true)
      })
    }

    return () => {
      active = false
      unsubState()
      unsubReply?.()
      unsubVoice?.()
      unsubPerms?.()
      unsubFirstUse?.()
    }
  }, [bridge, internalStore, keepUndelivered, setCommandError, voiceController])

  const mode = snapshot.state.kind === 'ready' || snapshot.state.kind === 'teaching' ? snapshot.state.inputMode : undefined
  useEffect(() => {
    if (mode) voiceController.setInputMode(mode)
  }, [mode, voiceController])

  // Mirror bar state kind into SpeculativeVoiceController.
  useEffect(() => {
    voiceController.setBarStateKind(snapshot.state.kind)
  }, [snapshot.state.kind, voiceController])

  const hasPermissionsProbe = bridge.screen.state.getPermissions !== undefined
  const micStatus = useMemo(() => resolveMicStatus({
    visible: snapshot.visible,
    stateKind: snapshot.state.kind,
    inputMode: voiceSnapshot.inputMode,
    listening,
    disableAudioCapture,
    firstUseReady,
    firstUseVisible: firstUse.show,
    hasPermissionsProbe,
    permissionsReport,
    permissionsProbeFailed,
    speechReadiness,
    captureError,
    streamErrorCode,
  }), [
    captureError,
    disableAudioCapture,
    firstUse.show,
    firstUseReady,
    hasPermissionsProbe,
    listening,
    permissionsProbeFailed,
    permissionsReport,
    snapshot.state.kind,
    snapshot.visible,
    speechReadiness,
    streamErrorCode,
    voiceSnapshot.inputMode,
  ])

  const canReceiveVoice = micStatus.canStartCapture
    && (captureError === undefined)
    && (streamErrorCode === undefined)
    // Collapsed dock orb keeps listening during active runs (`working`, `paused`, `teaching`, `review`).
    && (!collapsed || snapshot.state.kind === 'working' || snapshot.state.kind === 'paused' || snapshot.state.kind === 'teaching' || snapshot.state.kind === 'review')

  voiceAllowed.current = canReceiveVoice
  const shouldListen = !disableAudioCapture && canReceiveVoice && voiceSnapshot.inputMode === 'voice'

  useEffect(() => {
    if (!shouldListen) {
      const existing = captureRef.current
      captureRef.current = undefined
      if (existing !== undefined) void existing.dispose()
      setListening(false)
      setAudioLevel(0)
      return
    }
    const capture = new ScreenBarVoiceCapture({
      sink: bridge.audio.frames,
      streamId: streamCounter.current++,
      ...(selectedAudioDeviceId === undefined ? {} : { deviceId: selectedAudioDeviceId }),
      sampleRate: config.audioSampleRate,
      frameMs: config.audioFrameMs,
      levelFps: config.waveformFps,
      onLevel: (level) => {
        setAudioLevel(level)
        voiceController.updateAudioEnergy(level)
      },
      onDeviceFallback: () => {
        internalStore.setAudioDeviceId(undefined)
        setDeviceFallbackNotice(true)
      },
      onError: (code) => {
        if (captureRef.current !== capture) return
        setListening(false)
        setCaptureError(code)
        setMicClickedNotice(true)
      },
    })
    captureRef.current = capture
    void capture.start().then(() => {
      if (captureRef.current === capture) {
        setListening(capture.isActive)
        if (capture.isActive) {
          setCaptureError(undefined)
        }
      }
    })
    return () => {
      if (captureRef.current === capture) captureRef.current = undefined
      void capture.dispose()
    }
  }, [
    bridge.audio.frames,
    captureAttempt,
    config.audioFrameMs,
    config.audioSampleRate,
    config.waveformFps,
    internalStore,
    selectedAudioDeviceId,
    shouldListen,
    voiceController,
  ])

  const enumerateAudioInputs = useCallback(async () => {
    const mediaDevices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices
    if (typeof mediaDevices?.enumerateDevices !== 'function') {
      setAudioDevices([])
      return
    }
    try {
      const devices = await mediaDevices.enumerateDevices()
      const inputs = devices
        .filter(item => item.kind === 'audioinput' && item.deviceId !== '' && item.deviceId !== 'default')
        .map((item, idx) => ({
          deviceId: item.deviceId,
          label: item.label.trim().length > 0 ? item.label.trim() : t('bar.mic.deviceUnnamed', { n: idx + 1 }),
        }))
      setAudioDevices(inputs)
    } catch (_error) {
      // Enumerate errors leave the list empty so the person can still select system default or retry.
      setAudioDevices([])
    }
  }, [t])

  // Incoming snapshots acknowledge a resize. Only user actions can request another one.
  const requestOrb = useCallback((enabled: boolean): void => {
    // When hover alone separates the icon from the explicit collapsed flag, the toggle stays in the bar window.
    if (enabled === collapsed) {
      if (enabled) bridge.screen.state.collapseDock?.()
      else bridge.screen.state.expandDock?.()
      return
    }
    const kind = snapshot.state.kind
    if (kind === 'working' || kind === 'paused' || kind === 'teaching') {
      if (enabled) void bridge.screen.command.hide()
      else void bridge.screen.command.show()
    } else if (snapshot.state.kind === 'finished') {
      // A completed task has no live session to show or hide.
      if (bridge.screen.state.setOrbMode) bridge.screen.state.setOrbMode(enabled)
      else setSnapshot(current => ({ ...current, orbMode: enabled }))
    }
  }, [bridge, collapsed, snapshot.state.kind])

  // Speech heard while the bar rests as its icon opens it so the person sees the words.
  useEffect(() => {
    if (iconShown && voiceSnapshot.interimText.trim() !== '') {
      if (collapsed) requestOrb(false)
      else bridge.screen.state.expandDock?.()
    }
  }, [bridge, collapsed, iconShown, requestOrb, voiceSnapshot.interimText])

  // The icon has no room for a failure, so the bar opens and a failed Stop or take-over is not silent.
  useEffect(() => {
    if ((commandError !== undefined || stopWordPhrase !== undefined) && iconShown) {
      if (collapsed) requestOrb(false)
      else bridge.screen.state.expandDock?.()
    }
  }, [bridge, collapsed, commandError, iconShown, requestOrb, stopWordPhrase])

  const handleHoldChange = useCallback((held: boolean): void => {
    bridge.screen.state.setDockHold?.(held)
  }, [bridge])

  // Global keyboard shortcuts inside the bar window: ⌘D push-to-talk / toggle and ⌃⌥Space orb toggle.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
      if (event.isComposing || event.keyCode === 229) return
      if (event.ctrlKey && event.altKey && !event.getModifierState('AltGraph') && event.code === 'Space') {
        event.preventDefault()
        if (!event.repeat) requestOrb(!iconShown)
        return
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        if (!event.repeat) {
          setMicClickedNotice(true)
          setCaptureError(undefined)
          setStreamErrorCode(undefined)
          setCaptureAttempt(prev => prev + 1)
        }
        voiceController.handleVoiceShortcutDown(event.repeat)
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() === 'd' || event.key === 'Meta' || event.key === 'Control') {
        voiceController.handleVoiceShortcutUp()
      }
    }
    // The keyup of a held shortcut goes elsewhere once the window loses focus.
    const onBlur = (): void => { voiceController.handleVoiceShortcutUp() }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [iconShown, requestOrb, voiceController])

  const handleOpenPermissionSettings = useCallback((kind: Parameters<NonNullable<ScreenBarPreloadBridge['screen']['command']['openPermissionSettings']>>[0]) => {
    void bridge.screen.command.openPermissionSettings?.(kind).then((report) => {
      setPermissionsReport(report)
      setPermissionsProbeFailed(false)
    }).catch(() => undefined)
  }, [bridge])

  const handlePromptPermission = useCallback((kind: Parameters<NonNullable<ScreenBarPreloadBridge['screen']['command']['promptPermission']>>[0]) => {
    void bridge.screen.command.promptPermission?.(kind).then((report) => {
      setPermissionsReport(report)
      setPermissionsProbeFailed(false)
    }).catch(() => undefined)
  }, [bridge])

  const handleRefreshPermissions = useCallback(() => {
    probePermissionsNow()
  }, [probePermissionsNow])

  const handleRevealApp = useCallback(() => {
    void bridge.screen.command.revealApp?.().then((report) => {
      setPermissionsReport(report)
    }).catch(() => undefined)
  }, [bridge])

  const handleRelaunchApp = useCallback(() => {
    void bridge.screen.command.relaunchApp?.().catch(() => undefined)
  }, [bridge])

  const handlePermissionsPollingChange = useCallback((active: boolean) => {
    bridge.screen.state.setPermissionsSheetVisible?.(active)
  }, [bridge])

  const handleCompleteFirstUse = useCallback(() => {
    const completion = bridge.screen.command.completeFirstUse?.()
    if (!completion) {
      internalStore.completeFirstUse()
      return
    }
    void completion.then(() => {
      internalStore.completeFirstUse()
      setCommandError(undefined)
    }).catch(() => { setCommandError('bar.commandFailed') })
  }, [bridge, internalStore, setCommandError])

  const handleDismissFirstUse = useCallback(() => {
    // Keep setup active until the window is hidden. Clearing it here can start microphone capture.
    void bridge.screen.command.hide().catch(() => { setCommandError('bar.commandFailed') })
  }, [bridge, setCommandError])

  const handleShowFirstUseAgain = useCallback(() => {
    internalStore.showFirstUseAgain()
    void bridge.screen.command.showFirstUseAgain?.().catch(() => undefined)
  }, [bridge, internalStore])

  const handleMicClick = useCallback(() => {
    setDeviceFallbackNotice(false)
    if (shouldListen && listening) {
      setDevicePickerOpen(false)
      setMicClickedNotice(false)
      voiceController.setInputMode('text')
      return
    }
    setMicClickedNotice(true)
    setCaptureError(undefined)
    setStreamErrorCode(undefined)
    voiceController.setInputMode('voice')
    if (permissionsReport === undefined || permissionsProbeFailed) {
      probePermissionsNow()
    }
    setCaptureAttempt(prev => prev + 1)
  }, [listening, permissionsProbeFailed, permissionsReport, probePermissionsNow, shouldListen, voiceController])

  const runMicFixAction = useCallback((action: MicFixAction) => {
    switch (action) {
      case 'download-model':
        setStreamErrorCode(undefined)
        voiceController.setInputMode('voice')
        void bridge.screen.command.prepareSpeech?.().catch(() => { setCommandError('bar.commandFailed') })
        return
      case 'cancel-download':
        void bridge.screen.command.cancelSpeechPreparation?.().catch(() => undefined)
        return
      case 'open-mic-settings': {
        const micRow = permissionsReport?.permissions.find(row => row.kind === 'microphone')
        if (micRow?.status === 'not-determined' && bridge.screen.command.promptPermission !== undefined) {
          handlePromptPermission('microphone')
          return
        }
        if (bridge.screen.command.openPermissionSettings !== undefined) {
          handleOpenPermissionSettings('microphone')
          return
        }
        void bridge.screen.command.openConversation(snapshot.sessionId)
        return
      }
      case 'choose-device':
        setDevicePickerOpen(true)
        void enumerateAudioInputs()
        return
      case 'review-permissions':
        handleShowFirstUseAgain()
        return
      case 'recheck-permissions':
        probePermissionsNow()
        setCaptureAttempt(prev => prev + 1)
        return
      case 'open-orsus':
        void bridge.screen.command.openConversation(snapshot.sessionId)
        return
      case 'retry-mic':
        setCaptureError(undefined)
        setStreamErrorCode(undefined)
        probePermissionsNow()
        setCaptureAttempt(prev => prev + 1)
    }
  }, [
    bridge,
    enumerateAudioInputs,
    handleOpenPermissionSettings,
    handlePromptPermission,
    handleShowFirstUseAgain,
    permissionsReport?.permissions,
    probePermissionsNow,
    setCommandError,
    snapshot.sessionId,
    voiceController,
  ])

  const micNotice: ScreenBarMicNoticeView | undefined = useMemo(() => {
    if (deviceFallbackNotice && listening) {
      return {
        reason: 'device-fallback',
        message: t('bar.mic.device-fallback'),
        waiting: false,
        action: {
          label: t('bar.mic.action.choose-device'),
          run: () => {
            setDeviceFallbackNotice(false)
            setDevicePickerOpen(true)
            void enumerateAudioInputs()
          },
        },
      }
    }
    if (micStatus.kind !== 'blocked') return undefined
    // Avoid flashing transient startup checks until the person explicitly interacts with the microphone or an actionable block exists.
    if (micStatus.reason === 'checking' && !micClickedNotice) return undefined
    if (!micClickedNotice && speechReadiness === undefined && captureError === undefined && streamErrorCode === undefined) {
      return undefined
    }
    const micAction = micStatus.action
    return {
      reason: micStatus.reason,
      message: describeBlockedMicMessage(micStatus, t),
      waiting: micStatus.waiting,
      ...(micAction === undefined ? {} : {
        action: {
          label: describeMicActionLabel(micAction, micStatus.reason, t),
          run: () => { runMicFixAction(micAction) },
        },
      }),
    }
  }, [
    captureError,
    deviceFallbackNotice,
    enumerateAudioInputs,
    listening,
    micClickedNotice,
    micStatus,
    runMicFixAction,
    speechReadiness,
    streamErrorCode,
    t,
  ])

  const handleIllDoIt = useCallback(() => {
    void bridge.screen.command.pin(true).catch(() => { setCommandError('bar.reviewUnavailable') })
  }, [bridge, setCommandError])

  const handleSheetHeightChange = useCallback((height: number) => {
    bridge.screen.state.setContentHeight?.(height)
  }, [bridge])

  const handleDragMoveScreen = useMemo(
    () => bridge.screen.command.dragMove === undefined
      ? undefined
      : (screenX: number, grabOffsetX: number): void => {
        bridge.screen.command.dragMove?.(screenX, grabOffsetX)
      },
    [bridge],
  )

  const handleDragEndScreen = useMemo(
    () => bridge.screen.command.dragEnd === undefined
      ? undefined
      : (screenX: number, grabOffsetX: number): void => {
        void bridge.screen.command.dragEnd?.(screenX, grabOffsetX).then((position) => {
          internalStore.setSnapPosition(position)
          setSnapshot(prev => ({ ...prev, snapPosition: position }))
        }).catch(() => undefined)
      },
    [bridge, internalStore],
  )

  const activeProvider = voiceSnapshot.provider ?? snapshot.voiceProvider
  const finished = snapshot.state.kind === 'finished'
  // While the agent runs, the newest thought and operation have their own rows above the list.
  const currentText = finished ? undefined : snapshot.steps.find(step => 'text' in step)
  const currentOperation = finished ? undefined : snapshot.steps.find(step => 'operation' in step)
  const newest = snapshot.steps[0]

  const runNoticeAction = (action: ScreenBarNoticeAction, sessionId: string | undefined): Promise<unknown> | undefined => {
    switch (action) {
      case 'retry':
        return bridge.screen.command.show()
      case 'open-conversation':
        return bridge.screen.command.openConversation(sessionId)
      case 'allow-screen-recording':
        return bridge.screen.command.openPermissionSettings?.('screen-recording')
      case 'continue-now':
        return bridge.screen.command.continueNow !== undefined
          ? bridge.screen.command.continueNow()
          : bridge.screen.command.pin(false)
      case 'ask-again':
        return bridge.screen.command.askAgain?.()
    }
  }
  const noticeView = (
    code: ScreenBarNoticeCode,
    failure: { readonly detail?: string | undefined; readonly sessionId?: string | undefined },
  ): ScreenBarCommandNotice => {
    const { action, waiting } = screenBarNotice(code)
    return {
      waiting: waiting === true,
      detail: failure.detail === undefined ? undefined : { label: t('bar.notice.details'), text: failure.detail },
      action: action === undefined ? undefined : {
        label: t(`bar.notice.action.${action}`),
        run: () => {
          setCommandError(undefined)
          void runNoticeAction(action, failure.sessionId)?.catch(() => { setCommandError('bar.commandFailed') })
        },
      },
    }
  }

  return (
    <ScreenBar
      state={snapshot.state}
      reply={snapshot.reply}
      onCopyAnswer={async (text) => { await bridge.screen.command.copyText?.(text) }}
      onOpenLink={(url) => {
        void bridge.screen.command.openLink?.(url).catch(() => { setCommandError('bar.commandFailed') })
      }}
      live={snapshot.live}
      earlier={snapshot.steps.filter(step => step !== currentText && step !== currentOperation)}
      taskEpoch={snapshot.taskEpoch}
      thinking={newest !== undefined && 'text' in newest}
      picture={currentOperation !== undefined && 'picture' in currentOperation ? currentOperation.picture : undefined}
      commandError={commandError === undefined ? undefined : t(commandError)}
      commandNotice={commandFailure?.code === undefined ? undefined : noticeView(commandFailure.code, commandFailure)}
      micNotice={micNotice}
      stopWordNotice={stopWordPhrase === undefined ? undefined : t('bar.voicePausedStopWord', { word: stopWordPhrase })}
      devicePickerOpen={devicePickerOpen}
      audioDevices={audioDevices}
      selectedAudioDeviceId={selectedAudioDeviceId}
      onSelectAudioDevice={(deviceId) => {
        internalStore.setAudioDeviceId(deviceId)
        setDevicePickerOpen(false)
        setDeviceFallbackNotice(false)
        setCaptureError(undefined)
        voiceController.setInputMode('voice')
        setCaptureAttempt(prev => prev + 1)
      }}
      onCloseDevicePicker={() => { setDevicePickerOpen(false) }}
      onRefreshAudioDevices={() => { void enumerateAudioInputs() }}
      undelivered={undelivered}
      onUndeliveredRestored={() => { setUndelivered('') }}
      snapPosition={snapshot.snapPosition}
      stepsFolded={stepsFolded}
      onStepsFoldedChange={(folded) => {
        internalStore.setStepsFolded(folded)
        setStepsFolded(folded)
      }}
      agentName={snapshot.agentName ?? config.defaultAgentName}
      t={t}
      config={config}
      orbMode={iconShown}
      stopHint={snapshot.stopHint === true}
      {...(snapshot.shortcutLabel === undefined ? {} : { shortcutLabel: snapshot.shortcutLabel })}
      inputMode={voiceSnapshot.inputMode}
      voice={{
        listening: shouldListen && listening,
        level: audioLevel,
        interimText: voiceSnapshot.interimText,
        ...(voiceSnapshot.speculativeText === undefined ? {} : { speculativeText: voiceSnapshot.speculativeText }),
        ...(activeProvider === undefined ? {} : { provider: activeProvider }),
        ...(voiceSnapshot.errorMessage === undefined ? {} : { errorMessage: t('bar.voiceRetry') }),
      }}
      focusInput={snapshot.state.kind === 'ready' || snapshot.state.kind === 'teaching'}
      showFirstUse={firstUse.show}
      {...(permissionsReport === undefined ? {} : { permissionsReport })}
      onSubmit={(text) => {
        voiceController.reset()
        send(text)
      }}
      onDismissTeaching={() => {
        void bridge.screen.command.newTask()
      }}
      onToggleInputMode={(next) => {
        setDevicePickerOpen(false)
        voiceController.setInputMode(next)
      }}
      onMicClick={handleMicClick}
      onPin={(pinned) => {
        setCommandError(undefined)
        if (pinned) typingHold.keepPaused()
        else setStopWordPhrase(undefined)
        void bridge.screen.command.pin(pinned).catch(() => { setCommandError('bar.commandFailed') })
      }}
      onTypingActivity={(phase) => {
        if (phase === 'typing') typingHold.typing()
        else if (phase === 'done') typingHold.done()
        else typingHold.keepPaused()
      }}
      onStop={() => {
        voiceController.reset()
        setStopWordPhrase(undefined)
        setCommandError(undefined)
        void bridge.screen.command.stop().catch(() => { setCommandError('bar.commandFailed') })
      }}
      onClose={() => {
        voiceController.reset()
        setStopWordPhrase(undefined)
        void bridge.screen.command.hide()
      }}
      onCollapseOrb={() => { requestOrb(true) }}
      onExpandOrb={() => { requestOrb(false) }}
      onHoldChange={handleHoldChange}
      onOpenConversation={() => {
        void bridge.screen.command.openConversation(snapshot.sessionId)
      }}
      onNewTask={() => {
        voiceController.reset()
        setStopWordPhrase(undefined)
        void bridge.screen.command.newTask()
      }}
      onSnapPosition={(position) => {
        internalStore.setSnapPosition(position)
        setSnapshot(prev => ({ ...prev, snapPosition: position }))
        void bridge.screen.command.snapPosition(position)
      }}
      {...(handleDragMoveScreen === undefined ? {} : { onDragMoveScreen: handleDragMoveScreen })}
      {...(handleDragEndScreen === undefined ? {} : { onDragEndScreen: handleDragEndScreen })}
      onApprove={(approvalId: string, scope?: ScreenBarReviewScope) => {
        const call = scope === undefined || scope === 'once'
          ? bridge.screen.command.approve(approvalId)
          : bridge.screen.command.approve(approvalId, scope)
        void call.catch(() => { setCommandError('bar.reviewUnavailable') })
      }}
      onDeny={(approvalId) => {
        void bridge.screen.command.deny(approvalId).catch(() => { setCommandError('bar.reviewUnavailable') })
      }}
      onAnswerQuestion={(questionId: string, answers: readonly ScreenBarQuestionItemAnswer[]) => {
        if (bridge.screen.command.answerQuestion === undefined) {
          setCommandError('bar.reviewUnavailable')
          return
        }
        void bridge.screen.command.answerQuestion(questionId, answers).catch(() => {
          setCommandError('bar.reviewUnavailable')
        })
      }}
      onIllDoIt={handleIllDoIt}
      onOpenPermissionSettings={handleOpenPermissionSettings}
      onPromptPermission={handlePromptPermission}
      onRefreshPermissions={handleRefreshPermissions}
      {...(bridge.screen.command.revealApp === undefined ? {} : { onRevealApp: handleRevealApp })}
      {...(bridge.screen.command.relaunchApp === undefined ? {} : { onRelaunchApp: handleRelaunchApp })}
      onPermissionsPollingChange={handlePermissionsPollingChange}
      onCompleteFirstUse={handleCompleteFirstUse}
      onDismissFirstUse={handleDismissFirstUse}
      onShowFirstUseAgain={handleShowFirstUseAgain}
      onSheetHeightChange={handleSheetHeightChange}
    />
  )
}
