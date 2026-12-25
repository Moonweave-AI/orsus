import { afterEach, expect, it, vi } from 'vitest'
import { isSettledPreparationPhase, SpeechPreparationProgress } from '../src/index.ts'

const plan = { progressIntervalMs: 100, downloadsModel: true, downloadsVad: true }
const statuses = (progress: SpeechPreparationProgress): string[] => progress.snapshot().steps.map(step => step.status)

afterEach(() => { vi.restoreAllMocks() })

it('lists only the planned steps, pending until ready', () => {
  const idle = new SpeechPreparationProgress({ progressIntervalMs: 1, downloadsModel: false, downloadsVad: false })
  expect(idle.snapshot()).toMatchObject({ phase: 'unprepared' })
  expect(idle.snapshot().steps.map(step => step.kind)).toEqual(['check', 'verify', 'load'])
  const ready = new SpeechPreparationProgress({ ...plan, ready: true })
  expect(ready.snapshot().phase).toBe('ready')
  expect(statuses(ready)).toEqual(['complete', 'complete', 'complete', 'complete', 'complete'])
})

it('advances steps from the published phase and step', () => {
  const progress = new SpeechPreparationProgress(plan)
  progress.publish({ phase: 'checking', step: 'model', startedAt: 1 })
  const running = progress.snapshot().steps[1]
  expect(running).toMatchObject({ kind: 'model', status: 'running' })
  progress.publish({ phase: 'downloading', step: 'model', resource: 'a', completedBytes: 1 })
  expect(progress.snapshot().steps[1]).toBe(running)
  progress.publish({ phase: 'checking', step: 'vad', startedAt: 2 })
  expect(statuses(progress)).toEqual(['pending', 'complete', 'running', 'pending', 'pending'])
  progress.publish({ phase: 'cancelling', startedAt: 3 })
  expect(statuses(progress)[2]).toBe('running')
  progress.publish({ phase: 'cancelled' })
  expect(statuses(progress)[2]).toBe('cancelled')
  progress.publish({ phase: 'checking', step: 'check', startedAt: 4 })
  expect(statuses(progress)).toEqual(['running', 'pending', 'pending', 'pending', 'pending'])
  progress.publish({ phase: 'failed', message: 'no' })
  expect(statuses(progress)[0]).toBe('failed')
  progress.publish({ phase: 'checking', step: 'load', startedAt: 5 })
  progress.publish({ phase: 'standby' })
  expect(statuses(progress)[4]).toBe('cancelled')
  progress.publish({ phase: 'ready' })
  expect(statuses(progress)).toEqual(['complete', 'complete', 'complete', 'complete', 'complete'])
  const steps = [{ kind: 'check', status: 'complete' }] as const
  progress.publish({ phase: 'standby', steps })
  expect(progress.snapshot().steps).toBe(steps)
})

it('limits unfinished progress of one resource and stops notifying after unsubscribe or close', () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  const progress = new SpeechPreparationProgress(plan)
  const first = vi.fn(), second = vi.fn()
  const dispose = progress.subscribe(first)
  progress.subscribe(second)
  const bytes = (resource: string, completedBytes: number): void => {
    progress.publish({ phase: 'downloading', resource, completedBytes, totalBytes: 10 })
  }
  bytes('a', 1)
  bytes('a', 2)
  expect(first).toHaveBeenCalledTimes(1)
  expect(progress.snapshot()).toMatchObject({ completedBytes: 2 })
  bytes('b', 1)
  bytes('b', 10)
  now.mockReturnValue(1100)
  bytes('b', 3)
  expect(first).toHaveBeenCalledTimes(4)
  dispose()
  progress.publish({ phase: 'standby' })
  expect(first).toHaveBeenCalledTimes(4)
  expect(second).toHaveBeenCalledTimes(5)
  progress.close()
  progress.publish({ phase: 'ready' })
  expect(second).toHaveBeenCalledTimes(5)
})

it('names the phases which end a preparation task', () => {
  expect((['ready', 'standby', 'unprepared', 'failed', 'cancelled'] as const).every(isSettledPreparationPhase)).toBe(true)
  expect((['downloading', 'checking', 'loading', 'waking', 'cancelling'] as const).some(isSettledPreparationPhase)).toBe(false)
})
