/** Host-owned preparation state shared by providers that download and load local speech resources. */
import type { SpeechPreparationState, SpeechPreparationStep, SpeechPreparationStepKind } from './types.ts'

/** A preparation state whose ordered step list is always present. */
export type SteppedSpeechPreparationState = SpeechPreparationState & { readonly steps: readonly SpeechPreparationStep[] }

/** Resources one provider prepares and how often it reports download progress. */
export interface SpeechPreparationPlan {
  /** Minimum time between two notifications for unfinished bytes of one downloading resource. */
  readonly progressIntervalMs: number
  /** Whether preparation includes a model download step. */
  readonly downloadsModel: boolean
  /** Whether preparation includes a voice-activity-detector download step. */
  readonly downloadsVad: boolean
  /** True when the provider is usable without preparation; every step then starts complete. */
  readonly ready?: boolean
}

/**
 * Tell whether a phase ends a preparation task, so cancelling the task no longer changes readiness.
 * @param phase - published preparation phase.
 * @returns true for `ready`, `standby`, `unprepared`, `failed`, and `cancelled`.
 */
export function isSettledPreparationPhase(phase: SpeechPreparationState['phase']): boolean {
  return ['ready', 'standby', 'unprepared', 'failed', 'cancelled'].includes(phase)
}

/** Current preparation state, its step progression, and its observers. */
export class SpeechPreparationProgress {
  private state: SteppedSpeechPreparationState
  private readonly listeners = new Set<() => void>()
  private lastProgressAt = 0
  private readonly progressIntervalMs: number

  /** @param plan - steps to list and the progress notification interval. */
  constructor(plan: SpeechPreparationPlan) {
    this.progressIntervalMs = plan.progressIntervalMs
    const kinds: SpeechPreparationStepKind[] = ['check']
    if (plan.downloadsModel) kinds.push('model')
    if (plan.downloadsVad) kinds.push('vad')
    kinds.push('verify', 'load')
    this.state = plan.ready === true
      ? { phase: 'ready', steps: kinds.map(kind => ({ kind, status: 'complete' })) }
      : { phase: 'unprepared', steps: kinds.map(kind => ({ kind, status: 'pending' })) }
  }

  /**
   * Read the current state.
   * @returns the latest published state with its ordered steps.
   */
  snapshot(): SteppedSpeechPreparationState { return this.state }

  /**
   * Observe state changes.
   * @param listener - invalidation callback.
   * @returns subscription disposer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Replace the state and notify observers. A state without `steps` advances the current step list from its
   * `phase` and `step`; unfinished download progress of one resource notifies at most once per interval.
   * @param state - next preparation state.
   */
  publish(state: SpeechPreparationState): void {
    const previous = this.state
    const steps = state.steps ?? previous.steps.map((item): SpeechPreparationStep => {
      if (state.phase === 'ready') return { ...item, status: 'complete' }
      if (state.step === 'check' && item.kind !== 'check') return { kind: item.kind, status: 'pending' }
      if (state.step === item.kind) {
        return item.status === 'running' ? item : { kind: item.kind, status: 'running', startedAt: Date.now() }
      }
      if (item.status !== 'running') return item
      if (state.phase === 'standby') return { ...item, status: 'cancelled' }
      if (state.phase === 'failed' || state.phase === 'cancelled') return { ...item, status: state.phase }
      return state.step === undefined ? item : { ...item, status: 'complete' }
    })
    this.state = { ...state, steps }
    const now = performance.now()
    if (state.phase === 'downloading' && previous.phase === 'downloading' && state.resource === previous.resource
      && state.completedBytes !== state.totalBytes && now - this.lastProgressAt < this.progressIntervalMs) return
    this.lastProgressAt = now
    for (const listener of this.listeners) listener()
  }

  /** Release every observer; later publications update the state without notifying. */
  close(): void { this.listeners.clear() }
}
