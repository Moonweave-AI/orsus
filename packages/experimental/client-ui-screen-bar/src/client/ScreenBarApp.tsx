/**
 * Preload-connected floating screen bar application combining {@link ScreenBar},
 * {@link SpeculativeVoiceController}, {@link ScreenBarVoiceCapture}, live OS permissions,
 * first-use onboarding state, and `⌘D` push-to-talk / toggle shortcuts.
 * @module @moonweaveai/orsus-experimental-client-ui-screen-bar/client/ScreenBarApp
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ResolvedScreenBarConfig,
  ScreenBarConfigInput,
  ScreenBarPermissionsReport,
  ScreenBarPreloadBridge,
  ScreenBarStateSnapshot,
} from '../types.ts'
import { ScreenBarVoiceCapture } from './audio-worklet.ts'
import {
  createScreenBarTranslator,
  type ScreenBarLocaleId,
  type ScreenBarTranslate,
} from './locales.ts'
import { ScreenBar } from './ScreenBar.tsx'
import { SpeculativeVoiceController, type SpeculativeVoiceSnapshot } from './speculative-voice.ts'
import {
  createScreenBarPreferencesStore,
  type ScreenBarPreferencesStore,
} from './store.ts'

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
}

/**
 * Resolve client bar configuration overrides explicitly with zero hidden defaults in loops.
 * @param input - Optional timing or audio overrides.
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
  }
}

/** Props accepted by {@link ScreenBarApp}. */
export interface ScreenBarAppProps {
  /** Sandboxed preload bridge (`window.orsusScreenBar` in Electron, or a fake bridge in tests). */
  readonly bridge: ScreenBarPreloadBridge
  /** Active UI locale (`'en'` or `'zh'`); ignored when `t` is supplied directly. */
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

const DEFAULT_SNAPSHOT: ScreenBarStateSnapshot = {
  visible: true,
  snapPosition: 'center',
  state: { kind: 'ready', inputMode: 'voice' },
}

/**
 * Stateful bar container binding Electron preload IPC, live OS permissions, first-use onboarding,
 * `AudioWorklet` -> `MessagePort` -> `OAF1` streaming voice capture, and speculative-start/steering.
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
  const t = useMemo(() => externalTranslate ?? createScreenBarTranslator(locale), [externalTranslate, locale])
  const internalStore = useMemo(
    () => externalStore ?? createScreenBarPreferencesStore({
      ...(typeof window === 'undefined' ? {} : { storage: window.localStorage }),
      initialSnapPosition: initialSnapshot?.snapPosition ?? 'center',
    }),
    [externalStore, initialSnapshot?.snapPosition],
  )

  const [snapshot, setSnapshot] = useState<ScreenBarStateSnapshot>(initialSnapshot ?? DEFAULT_SNAPSHOT)
  const [orbMode, setOrbMode] = useState(initialSnapshot?.orbMode ?? false)
  const [permissionsReport, setPermissionsReport] = useState<ScreenBarPermissionsReport | undefined>(undefined)
  const [firstUse, setFirstUse] = useState(() => internalStore.getSnapshot().firstUse)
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

  const voiceController = useMemo(() => new SpeculativeVoiceController({
    config,
    callbacks: {
      onSpeculativeStart: (text) => {
        speculativeCallbackRef.current?.({ kind: 'start', text })
        void bridge.screen.command.send(text)
      },
      onSpeculativeCancel: (previousText) => {
        speculativeCallbackRef.current?.({ kind: 'cancel', text: previousText })
      },
      onSpeculativeCommit: (text) => {
        speculativeCallbackRef.current?.({ kind: 'commit', text })
      },
      onSubmit: (text) => {
        void bridge.screen.command.send(text)
      },
      onSteer: (text) => {
        void bridge.screen.command.send(text)
      },
      onChange: (next) => {
        setVoiceSnapshot(next)
      },
    },
  }), [bridge, config])

  useEffect(() => () => { voiceController.dispose() }, [voiceController])

  // Subscribe to preferences store ("Show again" hook from Settings / bar).
  useEffect(() => {
    setFirstUse(internalStore.getSnapshot().firstUse)
    return internalStore.subscribe(() => {
      setFirstUse(internalStore.getSnapshot().firstUse)
    })
  }, [internalStore])

  // Subscribe to preload screen state, first-use state, permissions, and voice transcript events.
  useEffect(() => {
    let active = true
    void bridge.screen.state.get().then((initial) => {
      if (!active) return
      setSnapshot(initial)
      if (initial.orbMode !== undefined) setOrbMode(initial.orbMode)
      if (initial.voiceProvider !== undefined) {
        voiceController.handleVoiceEvent({ kind: 'provider', provider: initial.voiceProvider })
      }
    }).catch(() => undefined)

    const unsubState = bridge.screen.state.subscribe((next) => {
      setSnapshot(next)
      if (next.orbMode !== undefined) setOrbMode(next.orbMode)
      if (next.state.kind !== 'working') setOrbMode(false)
      if (next.voiceProvider !== undefined) {
        voiceController.handleVoiceEvent({ kind: 'provider', provider: next.voiceProvider })
      }
    })

    const unsubVoice = bridge.screen.state.subscribeVoice?.((event) => {
      voiceController.handleVoiceEvent(event)
    })

    const unsubPerms = bridge.screen.state.subscribePermissions?.((report) => {
      setPermissionsReport(report)
    })

    if (bridge.screen.state.getPermissions !== undefined) {
      void bridge.screen.state.getPermissions().then((report) => {
        if (active) setPermissionsReport(report)
      }).catch(() => undefined)
    }

    const unsubFirstUse = bridge.screen.state.subscribeFirstUse?.((next) => {
      internalStore.syncFirstUse(next)
    })

    if (bridge.screen.state.getFirstUse !== undefined) {
      void bridge.screen.state.getFirstUse().then((next) => {
        if (active) internalStore.syncFirstUse(next)
      }).catch(() => undefined)
    }

    return () => {
      active = false
      unsubState()
      unsubVoice?.()
      unsubPerms?.()
      unsubFirstUse?.()
    }
  }, [bridge, internalStore, voiceController])

  // Mirror bar state kind into SpeculativeVoiceController.
  useEffect(() => {
    voiceController.setBarStateKind(snapshot.state.kind)
  }, [snapshot.state.kind, voiceController])

  // Manage AudioWorklet microphone capture lifecycle according to visibility, state, and voice mode.
  const shouldListen = !disableAudioCapture
    && snapshot.visible
    && !orbMode
    && !firstUse.show
    && voiceSnapshot.inputMode === 'voice'
    && (snapshot.state.kind === 'ready' || snapshot.state.kind === 'teaching' || snapshot.state.kind === 'working')

  useEffect(() => {
    if (!shouldListen) {
      const existing = captureRef.current
      captureRef.current = undefined
      if (existing !== undefined) void existing.dispose()
      setAudioLevel(0)
      return
    }
    const capture = new ScreenBarVoiceCapture({
      sink: bridge.audio.frames,
      streamId: streamCounter.current++,
      sampleRate: config.audioSampleRate,
      frameMs: config.audioFrameMs,
      levelFps: config.waveformFps,
      onLevel: (level) => {
        setAudioLevel(level)
        voiceController.updateAudioEnergy(level)
      },
      onError: (code, message) => {
        voiceController.handleVoiceEvent({ kind: 'error', code, message })
      },
    })
    captureRef.current = capture
    void capture.start()
    return () => {
      if (captureRef.current === capture) captureRef.current = undefined
      void capture.dispose()
    }
  }, [bridge.audio.frames, config.audioFrameMs, config.audioSampleRate, config.waveformFps, shouldListen, voiceController])

  // Synchronize compact orb window sizing with Electron main process whenever orbMode toggles.
  useEffect(() => {
    bridge.screen.state.setOrbMode?.(orbMode)
  }, [bridge, orbMode])

  // Global keyboard shortcuts inside the bar window: ⌘D push-to-talk / toggle and ⌃⌥Space orb toggle.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey && event.altKey && event.code === 'Space') {
        event.preventDefault()
        setOrbMode(prev => !prev)
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        voiceController.handleVoiceShortcutDown(event.repeat)
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() === 'd' || event.key === 'Meta' || event.key === 'Control') {
        voiceController.handleVoiceShortcutUp()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [voiceController])

  const handleOpenPermissionSettings = useCallback((kind: Parameters<NonNullable<ScreenBarPreloadBridge['screen']['command']['openPermissionSettings']>>[0]) => {
    void bridge.screen.command.openPermissionSettings?.(kind).then((report) => {
      setPermissionsReport(report)
    }).catch(() => undefined)
  }, [bridge])

  const handlePromptPermission = useCallback((kind: Parameters<NonNullable<ScreenBarPreloadBridge['screen']['command']['promptPermission']>>[0]) => {
    void bridge.screen.command.promptPermission?.(kind).then((report) => {
      setPermissionsReport(report)
    }).catch(() => undefined)
  }, [bridge])

  const handleRefreshPermissions = useCallback(() => {
    const pending = bridge.screen.command.refreshPermissions !== undefined
      ? bridge.screen.command.refreshPermissions()
      : bridge.screen.state.getPermissions?.()
    if (pending === undefined) return
    void pending.then((report) => {
      setPermissionsReport(report)
    }).catch(() => undefined)
  }, [bridge])

  const handlePermissionsPollingChange = useCallback((active: boolean) => {
    bridge.screen.state.setPermissionsSheetVisible?.(active)
  }, [bridge])

  const handleCompleteFirstUse = useCallback(() => {
    internalStore.completeFirstUse()
    void bridge.screen.command.completeFirstUse?.().catch(() => undefined)
  }, [bridge, internalStore])

  const handleDismissFirstUse = useCallback(() => {
    internalStore.dismissFirstUseTemporarily()
    void bridge.screen.command.hide().catch(() => undefined)
  }, [bridge, internalStore])

  const handleShowFirstUseAgain = useCallback(() => {
    internalStore.showFirstUseAgain()
    void bridge.screen.command.showFirstUseAgain?.().catch(() => undefined)
  }, [bridge, internalStore])

  const handleIllDoIt = useCallback((approvalId: string) => {
    void bridge.screen.command.pin(true).catch(() => undefined)
    void bridge.screen.command.deny(approvalId).catch(() => undefined)
  }, [bridge])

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

  return (
    <ScreenBar
      state={snapshot.state}
      snapPosition={snapshot.snapPosition}
      agentName={snapshot.agentName ?? config.defaultAgentName}
      t={t}
      config={config}
      orbMode={orbMode}
      stopHint={snapshot.stopHint === true}
      {...(snapshot.shortcutLabel === undefined ? {} : { shortcutLabel: snapshot.shortcutLabel })}
      inputMode={voiceSnapshot.inputMode}
      voice={{
        listening: voiceSnapshot.inputMode === 'voice',
        level: audioLevel,
        interimText: voiceSnapshot.interimText,
        ...(voiceSnapshot.speculativeText === undefined ? {} : { speculativeText: voiceSnapshot.speculativeText }),
        ...(activeProvider === undefined ? {} : { provider: activeProvider }),
        ...(voiceSnapshot.errorMessage === undefined ? {} : { errorMessage: voiceSnapshot.errorMessage }),
      }}
      focusInput={snapshot.state.kind === 'ready' || snapshot.state.kind === 'teaching'}
      showFirstUse={firstUse.show}
      {...(permissionsReport === undefined ? {} : { permissionsReport })}
      onSubmit={(text) => {
        voiceController.reset()
        void bridge.screen.command.send(text)
      }}
      onDismissTeaching={() => {
        void bridge.screen.command.newTask()
      }}
      onToggleInputMode={(next) => {
        voiceController.setInputMode(next)
      }}
      onPin={(pinned) => {
        void bridge.screen.command.pin(pinned)
      }}
      onStop={() => {
        voiceController.reset()
        void bridge.screen.command.stop()
      }}
      onClose={() => {
        voiceController.reset()
        void bridge.screen.command.hide()
      }}
      onCollapseOrb={() => {
        setOrbMode(true)
      }}
      onExpandOrb={() => {
        setOrbMode(false)
        void bridge.screen.command.show()
      }}
      onOpenConversation={() => {
        void bridge.screen.command.openConversation(snapshot.sessionId)
      }}
      onNewTask={() => {
        voiceController.reset()
        void bridge.screen.command.newTask()
      }}
      onSnapPosition={(position) => {
        internalStore.setSnapPosition(position)
        setSnapshot(prev => ({ ...prev, snapPosition: position }))
        void bridge.screen.command.snapPosition(position)
      }}
      {...(handleDragMoveScreen === undefined ? {} : { onDragMoveScreen: handleDragMoveScreen })}
      {...(handleDragEndScreen === undefined ? {} : { onDragEndScreen: handleDragEndScreen })}
      onApprove={(approvalId) => {
        void bridge.screen.command.approve(approvalId)
      }}
      onDeny={(approvalId) => {
        void bridge.screen.command.deny(approvalId)
      }}
      onIllDoIt={handleIllDoIt}
      onOpenPermissionSettings={handleOpenPermissionSettings}
      onPromptPermission={handlePromptPermission}
      onRefreshPermissions={handleRefreshPermissions}
      onPermissionsPollingChange={handlePermissionsPollingChange}
      onCompleteFirstUse={handleCompleteFirstUse}
      onDismissFirstUse={handleDismissFirstUse}
      onShowFirstUseAgain={handleShowFirstUseAgain}
      onSheetHeightChange={handleSheetHeightChange}
    />
  )
}
