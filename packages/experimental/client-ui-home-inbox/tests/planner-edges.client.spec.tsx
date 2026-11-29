// @vitest-environment jsdom
/** Planner edge paths: stale-placement notice, lane reuse inside an overlap group, and the week start read from General settings. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { BreadcrumbRegistry } from '@moonweaveai/dsh-client-ui-layout/src/client/breadcrumbs.ts'
import { SidePeekController } from '@moonweaveai/dsh-client-ui-layout/src/client/side-peek.ts'
import type { PanelInfo } from '@moonweaveai/dsh-client-ui-layout/client'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { en } from '../src/planner/locales.ts'
import { dayBlocks, failureMessage } from '../src/planner/model.ts'
import { inject, registerPlanner } from '../src/planner/mount.ts'
import type { PlannerTask } from '../src/planner/types.ts'

let runtime: SlotTestRuntime | undefined

afterEach(async () => {
  cleanup()
  await runtime?.dispose()
  runtime = undefined
})

describe('planner model', () => {
  it('names a stale placement separately from other invalid requests', () => {
    expect(failureMessage(new RemoteError('planner/invalid-request', 'moved', { reason: 'stale-placement' }))).toEqual({ key: 'error.stalePlacement' })
  })

  it('puts a later task in the lane freed inside a still-open overlap group', () => {
    const at = (hour: number, minute = 0) => new Date(2026, 10, 12, hour, minute).getTime()
    const task = (id: string, start: number, end: number): PlannerTask => ({ id, title: id, startText: null, endText: null, start, end })
    const blocks = dayBlocks([task('long', at(9), at(11)), task('short', at(9), at(9, 30)), task('late', at(10), at(10, 30))], new Date(2026, 10, 12))
    expect(blocks.map(block => [block.task.id, block.lane, block.laneCount])).toEqual([['long', 0, 2], ['short', 1, 2], ['late', 1, 2]])
  })
})

describe('planner calendar week start', () => {
  it('follows the first weekday of the General settings form and stays Monday without a form', async () => {
    runtime = await SlotTestRuntime.create()
    const form = { value: { weekStartsOn: 'sunday' as 'sunday' | 'monday' | undefined } }
    const listeners = new Set<() => void>()
    const access = { signal: new AbortController().signal, revision: 0 }
    runtime.ctx.provide('uiSpaceMemberAccess', {
      getSnapshot: () => access, getIdentity: () => access.signal, subscribe: () => () => {},
    })
    runtime.ctx.provide('breadcrumbs', new BreadcrumbRegistry(createSnapshotStore<PanelInfo>({ activePanelId: null })))
    runtime.ctx.provide('sidePeek', new SidePeekController({ claim: () => () => {} } as never, () => true))
    runtime.remote.provideNamespaces({ planner: {
      getView: () => Promise.resolve({ ok: true as const, value: {
        generatedAt: 0, tasks: [], dueTasks: [], milestones: [], lanes: [], propertiesConfigured: true,
      } }),
    } })
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({ 'shell.peek': { kind: 'keyed', scope: 'root' } })
    await runtime.mount({ inject, apply: (ctx) => { registerPlanner(ctx) } })
    const Calendar = runtime.ctx.get('uiPlannerCalendar')!
    const first = render(<Calendar initialMode="week" />)
    first.unmount()
    runtime.ctx.provide('configForms', {
      get: () => ({
        getSnapshot: () => form,
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      }),
    } as never)
    const second = render(<Calendar initialMode="week" />)
    expect(await second.findByText(en['unscheduled.empty'])).toBeTruthy()
    expect(listeners.size).toBeGreaterThan(0)
    form.value = { weekStartsOn: undefined }
    act(() => { for (const listener of listeners) listener() })
    second.unmount()
    expect(listeners.size).toBe(0)
  })
})
