/**
 * Pure microphone status resolver mapping permissions, Host speech-model readiness, and Web Audio
 * capture state to either active listening or one plain sentence and one button that fixes it.
 * @module @moonweaveai/orsus-client-ui-screen-bar/client/mic-status
 */

import type {
  ScreenBarInputMode,
  ScreenBarPermissionsReport,
  ScreenBarState,
  ScreenBarVoiceReadinessEvent,
} from '../types.ts'
import { hasRequiredScreenPermissions } from './FirstUseSheet.tsx'

/** Capture failure codes emitted by `ScreenBarVoiceCapture`. */
export type MicCaptureErrorCode =
  | 'unavailable'
  | 'permission'
  | 'device-missing'
  | 'device-busy'
  | 'interrupted'

/** Single corrective action offered when the microphone cannot start immediately. */
export type MicFixAction =
  | 'download-model'
  | 'cancel-download'
  | 'open-mic-settings'
  | 'choose-device'
  | 'review-permissions'
  | 'recheck-permissions'
  | 'open-orsus'
  | 'retry-mic'

/** Distinct user-facing reason why microphone listening is not yet active. */
export type MicBlockedReason =
  | 'checking'
  | 'probe-failed'
  | 'screen-permissions'
  | 'os-denied'
  | 'os-denied-linux'
  | 'speech-unavailable'
  | 'model-unprepared'
  | 'model-preparing'
  | 'model-loading'
  | 'model-failed'
  | 'no-device'
  | 'device-busy'
  | 'capture-failed'

/** Inputs inspected by {@link resolveMicStatus}. */
export interface ResolveMicStatusInput {
  readonly visible: boolean
  readonly stateKind: ScreenBarState['kind']
  readonly inputMode: ScreenBarInputMode
  readonly listening: boolean
  readonly disableAudioCapture: boolean
  readonly firstUseReady: boolean
  readonly firstUseVisible: boolean
  readonly hasPermissionsProbe: boolean
  readonly permissionsReport: ScreenBarPermissionsReport | undefined
  readonly permissionsProbeFailed: boolean
  readonly speechReadiness: ScreenBarVoiceReadinessEvent | undefined
  readonly captureError: MicCaptureErrorCode | undefined
  readonly streamErrorCode: string | undefined
}

/** Resolved microphone availability and optional single-button recovery guidance. */
export type ResolvedMicStatus =
  | {
    readonly kind: 'listening'
    readonly canStartCapture: true
  }
  | {
    readonly kind: 'off'
    readonly canStartCapture: boolean
  }
  | {
    readonly kind: 'starting'
    readonly canStartCapture: boolean
  }
  | {
    readonly kind: 'blocked'
    readonly canStartCapture: false
    readonly reason: MicBlockedReason
    readonly waiting: boolean
    readonly action?: MicFixAction
    readonly completedBytes?: number
    readonly totalBytes?: number
  }

/**
 * Format a byte count into a compact human-readable MB/GB label (for example `"245 MB"`).
 * @param bytes - Non-negative byte count.
 * @returns Human-readable size string.
 */
export function formatModelBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  const mb = bytes / 1_000_000
  if (mb >= 1000) return `${(mb / 1000).toFixed(1)} GB`
  if (mb >= 10) return `${Math.round(mb)} MB`
  return `${mb.toFixed(1)} MB`
}

/**
 * Check whether the OS permissions report explicitly denies or restricts microphone capture.
 * @param report - Latest desktop permissions report.
 * @returns `true` when microphone permission is `'denied'` or `'restricted'`.
 */
export function isMicrophonePermissionBlocked(report: ScreenBarPermissionsReport | undefined): boolean {
  if (report === undefined) return false
  return report.permissions.some(
    row => row.kind === 'microphone' && (row.status === 'denied' || row.status === 'restricted'),
  )
}

/**
 * Determine whether microphone capture is permitted to start and, when blocked in voice mode,
 * return the exact single-sentence reason and single corrective action.
 * @param input - Current bar state, OS permissions, Host speech readiness, and capture diagnostics.
 * @returns Resolved microphone status.
 */
export function resolveMicStatus(input: ResolveMicStatusInput): ResolvedMicStatus {
  const probeReady = !input.hasPermissionsProbe || input.permissionsReport !== undefined
  const screenPermsOk = hasRequiredScreenPermissions(input.permissionsReport)
  const micPermBlocked = isMicrophonePermissionBlocked(input.permissionsReport)
  const speechReady = input.speechReadiness === undefined || input.speechReadiness.phase === 'ready'

  const canStartCapture = input.visible
    && input.stateKind !== 'idle'
    && input.firstUseReady
    && !input.firstUseVisible
    && probeReady
    && screenPermsOk
    && !micPermBlocked
    && speechReady

  if (input.listening && canStartCapture) {
    return { kind: 'listening', canStartCapture: true }
  }

  if (input.inputMode !== 'voice') {
    return { kind: 'off', canStartCapture }
  }

  if (!input.visible || input.stateKind === 'idle') {
    return { kind: 'off', canStartCapture: false }
  }

  if (!input.firstUseReady || (!probeReady && !input.permissionsProbeFailed)) {
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: 'checking',
      waiting: true,
    }
  }

  if (!probeReady && input.permissionsProbeFailed) {
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: 'probe-failed',
      waiting: false,
      action: 'recheck-permissions',
    }
  }

  if (input.firstUseVisible || !screenPermsOk) {
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: 'screen-permissions',
      waiting: false,
      action: 'review-permissions',
    }
  }

  if (micPermBlocked || input.captureError === 'permission') {
    const isLinux = input.permissionsReport?.platform === 'linux'
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: isLinux ? 'os-denied-linux' : 'os-denied',
      waiting: false,
      action: isLinux ? 'retry-mic' : 'open-mic-settings',
    }
  }

  const phase = input.speechReadiness?.phase
  if (phase === 'unavailable' || input.streamErrorCode === 'speech-stream-unavailable') {
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: 'speech-unavailable',
      waiting: false,
      action: 'open-orsus',
    }
  }

  if (phase === 'unprepared') {
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: 'model-unprepared',
      waiting: false,
      action: 'download-model',
      ...(input.speechReadiness?.totalBytes === undefined ? {} : { totalBytes: input.speechReadiness.totalBytes }),
    }
  }

  if (phase === 'preparing' || phase === 'standby') {
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: phase === 'standby' ? 'model-loading' : 'model-preparing',
      waiting: true,
      ...(phase === 'preparing' ? { action: 'cancel-download' as const } : {}),
      ...(input.speechReadiness?.completedBytes === undefined ? {} : { completedBytes: input.speechReadiness.completedBytes }),
      ...(input.speechReadiness?.totalBytes === undefined ? {} : { totalBytes: input.speechReadiness.totalBytes }),
    }
  }

  if (phase === 'failed') {
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: 'model-failed',
      waiting: false,
      action: 'download-model',
      ...(input.speechReadiness?.totalBytes === undefined ? {} : { totalBytes: input.speechReadiness.totalBytes }),
    }
  }

  if (input.captureError === 'device-missing') {
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: 'no-device',
      waiting: false,
      action: 'choose-device',
    }
  }

  if (input.captureError === 'device-busy') {
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: 'device-busy',
      waiting: false,
      action: 'choose-device',
    }
  }

  if (input.captureError === 'interrupted' || input.captureError === 'unavailable') {
    return {
      kind: 'blocked',
      canStartCapture: false,
      reason: 'capture-failed',
      waiting: false,
      action: 'retry-mic',
    }
  }

  return { kind: 'starting', canStartCapture }
}
