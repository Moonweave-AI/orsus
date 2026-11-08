/** Native plugin status reflects real Loader entries and current read availability. */
import { expect, it } from 'vitest'
import { brandString } from '@moonweaveai/dsh-brand'
import type { PluginInventorySnapshot } from '@moonweaveai/dsh-api-remotes/client'
import { NativePluginInventoryController, nativePluginEntries, nativePluginStatus } from '../src/client/inventory.ts'
import type { NativePluginEntry, NativePluginInventoryState } from '../src/client/inventory.ts'

function entry(phase: NativePluginEntry['fiberPhase'], enabled = true): NativePluginEntry {
  return { entryId: brandString<NativePluginEntry['entryId']>('cantilune-work'),
    moduleName: '@moonweaveai/dsh-cantilune-tools/work', enabled, fiberPhase: phase }
}
function ready(entries: readonly NativePluginEntry[]): NativePluginInventoryState { return { status: 'ready', snapshot: { entries } } }

it('distinguishes unavailable, absent, disabled, and actual active lifecycle state', () => {
  expect(nativePluginStatus({ status: 'loading', snapshot: null }, 'work')).toBe('loading')
  expect(nativePluginStatus({ status: 'failed', snapshot: null }, 'work')).toBe('unavailable')
  expect(nativePluginStatus(ready([]), 'work')).toBe('notConfigured')
  expect(nativePluginEntries(ready([entry('active')]), 'space')).toEqual([])
  expect(nativePluginStatus(ready([entry('active', false)]), 'work')).toBe('disabled')
  expect(nativePluginStatus(ready([entry(null)]), 'work')).toBe('inactive')
  expect(nativePluginStatus(ready([entry('pending')]), 'work')).toBe('starting')
  expect(nativePluginStatus(ready([entry('loading')]), 'work')).toBe('starting')
  expect(nativePluginStatus(ready([entry('unloading')]), 'work')).toBe('unloading')
  expect(nativePluginStatus(ready([entry('active')]), 'work')).toBe('active')
  expect(nativePluginStatus(ready([entry('active'), entry('failed')]), 'work')).toBe('failed')
  expect(nativePluginStatus(ready([entry('active'), entry(null)]), 'work')).toBe('inactive')
})

it('keeps the previous read visible after failure without presenting its active state as current', async () => {
  let fail = false
  const controller = new NativePluginInventoryController(() => {
    if (fail) return Promise.reject(new Error('Host disconnected'))
    return Promise.resolve({ entries: [entry('active')] })
  })
  await controller.reload()
  expect(nativePluginStatus(controller.state.getSnapshot(), 'work')).toBe('active')
  fail = true
  await controller.reload()
  expect(nativePluginStatus(controller.state.getSnapshot(), 'work')).toBe('unavailable')
  expect(nativePluginEntries(controller.state.getSnapshot(), 'work')).toEqual([entry('active')])
  controller.dispose()
})

it('retains the latest read when requests settle out of order and ignores results after disposal', async () => {
  const first = Promise.withResolvers<PluginInventorySnapshot>()
  const second = Promise.withResolvers<PluginInventorySnapshot>()
  const third = Promise.withResolvers<PluginInventorySnapshot>()
  const requests = [first, second, third]
  const controller = new NativePluginInventoryController(() => {
    const next = requests.shift()
    if (next === undefined) throw new Error('unexpected inventory read')
    return next.promise
  })
  const oldRead = controller.reload(), newRead = controller.reload()
  second.resolve({ entries: [entry('active', false)] })
  await newRead
  first.resolve({ entries: [entry('active')] })
  await oldRead
  expect(nativePluginStatus(controller.state.getSnapshot(), 'work')).toBe('disabled')
  const lateRead = controller.reload()
  controller.dispose()
  const atDisposal = controller.state.getSnapshot()
  third.reject(new Error('Host stopped'))
  await lateRead
  await controller.reload()
  expect(controller.state.getSnapshot()).toBe(atDisposal)
})
