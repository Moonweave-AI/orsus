// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { createTrajectoryDurationStore } from '../src/client/duration-store.ts'

const key = 'orsus.trajectory.duration'

afterEach(() => { localStorage.removeItem(key) })

it('starts with durations off and saves the choice under the trajectory duration key', () => {
  localStorage.removeItem(key)
  const store = createTrajectoryDurationStore()
  expect(store.getSnapshot()).toBe(false)
  store.set(true)
  expect(localStorage.getItem(key)).toContain('true')
  expect(createTrajectoryDurationStore().getSnapshot()).toBe(true)
})
