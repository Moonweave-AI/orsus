// @vitest-environment jsdom
/** Saved activity filters cross the slot without granting the renderer direct Host access. */

import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { makeTranslate, SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import type { SpaceViewOwnerProps } from '@moonweaveai/orsus-client-ui-space/client'
import type { ActivityViewConfig, ViewConfig } from '@moonweaveai/orsus-space/types'
import { ActivityView } from '../src/activity/ActivityView.tsx'
import { en } from '../src/activity/locales.ts'
import { activitySettings } from '../src/activity/model.ts'
import { registerActivityView } from '../src/activity/mount.ts'

afterEach(cleanup)

const view: SpaceViewOwnerProps['view'] = {
  id: 'activity-view', spaceId: 'space', databasePageId: 'database', name: 'Activity', kind: 'activity',
  config: { actions: [], actors: { kind: 'all' } }, titleName: null, titleIcon: null, showAssignee: false,
  chartType: 'bar', chartPropertyId: null, filterPropertyId: null, filterEquals: null,
  sortPropertyId: null, groupPropertyId: null,
}

const activity: NonNullable<SpaceViewOwnerProps['activity']> = {
  spaceId: 'space', actorId: 'viewer', members: [], actorKinds: {}, avatars: {}, onRetry: vi.fn(), saveFilters: vi.fn(),
}
const onOpen = vi.fn()

it.each<ActivityViewConfig>([
  { actions: [], actors: { kind: 'all' } },
  { actions: ['write-page'], actors: { kind: 'humans' } },
  { actions: ['run-running'], actors: { kind: 'agents' } },
  { actions: ['write-page', 'create-page'], actors: { kind: 'selected', memberIds: ['agent:member-a', 'member-b'] } },
])('passes the saved filters to the authorized timeline', (filters) => {
  const config: ViewConfig = { actions: [...filters.actions], actors: filters.actors.kind === 'selected'
    ? { kind: filters.actors.kind, memberIds: [...filters.actors.memberIds] } : { kind: filters.actors.kind } }
  const renderSlot = vi.fn(() => <ol aria-label="Fixture timeline"><li>Saved source</li></ol>)
  render(<ActivityView view={{ ...view, config }} t={makeTranslate(en)} activity={activity} onOpen={onOpen} renderSlot={renderSlot} />)
  expect(renderSlot).toHaveBeenCalledExactlyOnceWith('space.activity.timeline', { ...activity, filters, viewId: view.id, openPage: onOpen },
    { fallback: expect.anything() as object })
  expect(screen.getByRole('list', { name: 'Fixture timeline' }).textContent).toBe('Saved source')
})

it.each<{ config: ViewConfig | null }>([
  { config: null },
  { config: { actions: null, actors: { kind: 'all' } } },
  { config: { actions: [''], actors: { kind: 'all' } } },
  { config: { actions: [1], actors: { kind: 'all' } } },
  { config: { actions: [] } },
  { config: { actions: [], actors: null } },
  { config: { actions: [], actors: 'humans' } },
  { config: { actions: [], actors: [] } },
  { config: { actions: [], actors: { kind: 'unknown' } } },
  { config: { actions: [], actors: { kind: 'selected', memberIds: [null] } } },
])('refuses invalid saved filters without opening a broader feed', ({ config }) => {
  expect(activitySettings(config)).toBeNull()
  const renderSlot = vi.fn()
  render(<ActivityView view={{ ...view, config }} t={makeTranslate(en)} activity={activity} onOpen={onOpen} renderSlot={renderSlot} />)
  expect(renderSlot).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toBe(`${en['activity.invalidTitle']}${en['activity.invalidFilters']}`)
})

it('explains when the owner has no activity feed', () => {
  render(<ActivityView view={view} t={makeTranslate(en)} onOpen={onOpen} renderSlot={vi.fn()} />)
  expect(screen.getByRole('status').textContent).toBe(`${en['activity.unavailableTitle']}${en['activity.unavailable']}`)
})

it('registers the activity renderer for the lifetime of the plugin', async () => {
  const runtime = await SlotTestRuntime.create()
  try {
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    await runtime.declare({ 'space.view': { kind: 'keyed', scope: 'root' } })
    const handle = await runtime.mount({ inject: ['slots', 'locale'], apply: registerActivityView })
    expect(runtime.slots.entries('space.view').some(entry => entry.options.key === 'activity')).toBe(true)
    await handle.dispose()
    expect(runtime.slots.entries('space.view')).toEqual([])
  } finally { await runtime.dispose() }
})

it('forwards the host origin opener to the authorized timeline unchanged', () => {
  const openOrigin = vi.fn()
  const renderSlot = vi.fn(() => <p>timeline</p>)
  render(<ActivityView view={view} t={makeTranslate(en)} activity={{ ...activity, openOrigin }} onOpen={onOpen} renderSlot={renderSlot} />)
  expect(renderSlot).toHaveBeenCalledExactlyOnceWith('space.activity.timeline', expect.objectContaining({ openOrigin }),
    { fallback: expect.anything() as object })
})
