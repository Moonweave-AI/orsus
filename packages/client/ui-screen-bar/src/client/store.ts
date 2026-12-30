/**
 * Instance-scoped state store for first-use onboarding visibility (`"Show again"` hook for Settings `CU-11`
 * and bar menu) and local snap-position memory. Zero module-level singletons.
 * @module @moonweaveai/orsus-client-ui-screen-bar/client/store
 */

import type { ScreenBarFirstUseState, ScreenBarSnapPosition } from '../types.ts'

/** Immutable snapshot published by {@link ScreenBarPreferencesStore}. */
export interface ScreenBarPreferencesSnapshot {
  readonly firstUse: ScreenBarFirstUseState
  readonly snapPosition: ScreenBarSnapPosition
  /** The person folded the step list. */
  readonly stepsFolded: boolean
  /** Selected audio input device id, or `undefined` for the system default microphone. */
  readonly audioDeviceId?: string
}

/** Injectable persistence adapter (for example `window.localStorage` or an in-memory test map). */
export interface ScreenBarStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** Options for {@link createScreenBarPreferencesStore}. */
export interface ScreenBarPreferencesStoreOptions {
  /** Optional storage backend; omitted keeps preferences purely in memory. */
  readonly storage?: ScreenBarStorageLike
  /** Override whether first-use onboarding has already been completed. */
  readonly initialFirstUseCompleted?: boolean
  /** Initial horizontal snap position (default `'center'`). */
  readonly initialSnapPosition?: ScreenBarSnapPosition
  /** Initial selected microphone device id. */
  readonly initialAudioDeviceId?: string
  /** Optional bridge hook notified whenever `"Show again"` or completion runs. */
  readonly onFirstUseChange?: (state: ScreenBarFirstUseState) => void
}

const FIRST_USE_STORAGE_KEY = 'orsus.screenBar.firstUseCompleted'
const SNAP_STORAGE_KEY = 'orsus.screenBar.snapPosition'
const STEPS_STORAGE_KEY = 'orsus.screenBar.stepsFolded'
const AUDIO_DEVICE_STORAGE_KEY = 'orsus.screenBar.audioDeviceId'

function readStoredAudioDeviceId(storage: ScreenBarStorageLike | undefined): string | undefined {
  if (storage === undefined) return undefined
  const value = storage.getItem(AUDIO_DEVICE_STORAGE_KEY)?.trim()
  return value !== undefined && value.length > 0 ? value : undefined
}

function readStoredSnap(storage: ScreenBarStorageLike | undefined): ScreenBarSnapPosition | undefined {
  if (storage === undefined) return undefined
  const value = storage.getItem(SNAP_STORAGE_KEY)
  if (value === 'left' || value === 'center' || value === 'right') return value
  return undefined
}

function readStoredFirstUseCompleted(storage: ScreenBarStorageLike | undefined): boolean | undefined {
  if (storage === undefined) return undefined
  const value = storage.getItem(FIRST_USE_STORAGE_KEY)
  if (value === '1' || value === 'true') return true
  if (value === '0' || value === 'false') return false
  return undefined
}

/** Observable preferences store exposing the `"Show again"` onboarding hook for Settings and the bar. */
export interface ScreenBarPreferencesStore {
  /** @returns Current immutable snapshot (stable reference between mutations). */
  getSnapshot(): ScreenBarPreferencesSnapshot
  /**
   * Subscribe to snapshot mutations.
   * @param listener - Invoked after each state transition.
   * @returns Idempotent unsubscribe disposer.
   */
  subscribe(listener: () => void): () => void
  /** Mark first-use onboarding completed and hide the onboarding sheet. */
  completeFirstUse(): void
  /** Dismiss the onboarding sheet temporarily (`"Not now"`) without marking onboarding completed. */
  dismissFirstUseTemporarily(): void
  /** Trigger `"Show again"` so the first-use onboarding and permissions sheet opens immediately. */
  showFirstUseAgain(): void
  /** Synchronize first-use visibility pushed from Electron main / preload. */
  syncFirstUse(next: ScreenBarFirstUseState): void
  /** Persist a newly snapped horizontal position (`left`, `center`, or `right`). */
  setSnapPosition(position: ScreenBarSnapPosition): void
  /** Remember whether the step list is folded. */
  setStepsFolded(folded: boolean): void
  /** Persist a chosen microphone input device id (`undefined` restores the system default). */
  setAudioDeviceId(deviceId: string | undefined): void
}

/**
 * Create a scoped preferences store for the floating screen bar and Settings `"Show again"` hook.
 * @param options - Optional persistence backend and initial values.
 * @returns Observable {@link ScreenBarPreferencesStore}.
 */
export function createScreenBarPreferencesStore(
  options: ScreenBarPreferencesStoreOptions = {},
): ScreenBarPreferencesStore {
  const storage = options.storage
  const storedCompleted = readStoredFirstUseCompleted(storage)
  const completed = options.initialFirstUseCompleted ?? storedCompleted ?? false
  const initialSnap = options.initialSnapPosition ?? readStoredSnap(storage) ?? 'center'
  const initialAudioDevice = options.initialAudioDeviceId ?? readStoredAudioDeviceId(storage)

  let snapshot: ScreenBarPreferencesSnapshot = {
    firstUse: { completed, show: !completed },
    snapPosition: initialSnap,
    stepsFolded: storage?.getItem(STEPS_STORAGE_KEY) !== '0',
    ...(initialAudioDevice === undefined ? {} : { audioDeviceId: initialAudioDevice }),
  }
  const listeners = new Set<() => void>()

  const notify = (): void => {
    for (const listener of listeners) listener()
  }

  const updateFirstUse = (next: ScreenBarFirstUseState, persistCompleted: boolean): void => {
    if (snapshot.firstUse.completed === next.completed && snapshot.firstUse.show === next.show) return
    snapshot = { ...snapshot, firstUse: next }
    if (persistCompleted && storage !== undefined) {
      try { storage.setItem(FIRST_USE_STORAGE_KEY, next.completed ? '1' : '0') } catch (_error) {
        // Storage quota or restricted contexts must not block onboarding state transitions.
      }
    }
    options.onFirstUseChange?.(next)
    notify()
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    completeFirstUse: () => {
      updateFirstUse({ completed: true, show: false }, true)
    },
    dismissFirstUseTemporarily: () => {
      updateFirstUse({ completed: snapshot.firstUse.completed, show: false }, false)
    },
    showFirstUseAgain: () => {
      updateFirstUse({ completed: snapshot.firstUse.completed, show: true }, false)
    },
    syncFirstUse: (next) => {
      if (snapshot.firstUse.completed === next.completed && snapshot.firstUse.show === next.show) return
      snapshot = { ...snapshot, firstUse: next }
      notify()
    },
    setStepsFolded: (folded) => {
      if (snapshot.stepsFolded === folded) return
      snapshot = { ...snapshot, stepsFolded: folded }
      if (storage !== undefined) {
        try { storage.setItem(STEPS_STORAGE_KEY, folded ? '1' : '0') } catch (_error) {
          // Storage write errors must not block folding the list.
        }
      }
      notify()
    },
    setSnapPosition: (position) => {
      if (snapshot.snapPosition === position) return
      snapshot = { ...snapshot, snapPosition: position }
      if (storage !== undefined) {
        try { storage.setItem(SNAP_STORAGE_KEY, position) } catch (_error) {
          // Storage write errors must not block snap positioning.
        }
      }
      notify()
    },
    setAudioDeviceId: (deviceId) => {
      const normalized = deviceId?.trim()
      const next = normalized !== undefined && normalized.length > 0 ? normalized : undefined
      if (snapshot.audioDeviceId === next) return
      const { audioDeviceId: _prev, ...rest } = snapshot
      snapshot = next === undefined ? rest : { ...rest, audioDeviceId: next }
      if (storage !== undefined) {
        try { storage.setItem(AUDIO_DEVICE_STORAGE_KEY, next ?? '') } catch (_error) {
          // Storage write errors must not block switching microphones.
        }
      }
      notify()
    },
  }
}
