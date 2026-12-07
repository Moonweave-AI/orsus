/** Pure Home view model and the conversion of store results. */
import { describe, expect, it, vi } from 'vitest'
import type { EntityOf, KindView } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import { en } from '../src/home/locales.ts'
import {
  agoText, clock, dueInstant, dueText, greetingKey, kindKey, reminderClock, sourceText, stepsLeft, timeText,
} from '../src/home/model.ts'
import { outcomeOf, viewOf } from '../src/home/outcome.ts'
import { NOW, home, t } from './home.support.client.ts'

describe('greeting and ages', () => {
  it('picks the greeting from the local hour', () => {
    expect([0, 11, 12, 17, 18, 23].map(greetingKey)).toEqual([
      'greeting.morning', 'greeting.morning', 'greeting.afternoon', 'greeting.afternoon', 'greeting.evening', 'greeting.evening',
    ])
  })

  it('words the age in minutes, hours, and days', () => {
    expect([30_000, 5 * 60_000, 3 * 3_600_000, 50 * 3_600_000].map(age => agoText(t, NOW - age, NOW))).toEqual([
      en['ago.now'], t('ago.minutes', { count: 5 }), t('ago.hours', { count: 3 }), t('ago.days', { count: 2 }),
    ])
  })

  it('formats the clock with two digits', () => {
    expect(clock(new Date(2026, 0, 2, 7, 5).getTime())).toBe('07:05')
    expect(reminderClock(new Date(2026, 0, 2, 15, 45).getTime())).toBe('15:45')
  })
})

describe('agenda text', () => {
  it('reads the due text of a task against today', () => {
    const day = 86_400_000
    expect([undefined, NOW - day, NOW, NOW + day, NOW + 4 * day].map(due => dueText(t, due, NOW))).toEqual([
      en['today.noDate'], en['today.overdue'], en['due.today'], en['today.tomorrow'], t('today.inDays', { count: 4 }),
    ])
  })

  it('shows a block by its start and a task by its due text', () => {
    const [block, task, chore] = home().today
    expect(timeText(t, block!, NOW)).toBe('09:30')
    expect(timeText(t, task!, NOW)).toBe(en['due.today'])
    expect(timeText(t, { ...block!, startsAt: undefined } as never, NOW)).toBe(en['today.noDate'])
    expect(sourceText(t, block!)).toBe(`${en['today.calendar']} · 09:30–10:30`)
    expect(sourceText(t, { ...block!, startsAt: undefined } as never)).toBe(en['today.calendar'])
    expect(sourceText(t, task!)).toBe(`${en['today.task']} · Ada`)
    expect(sourceText(t, chore!)).toBe(`${en['today.task']} · ${en['today.unassigned']}`)
    expect(sourceText(t, { ...task!, key: 'CAN-142' })).toBe('CAN-142 · Ada')
  })

  it('maps inbox kinds and counts open steps', () => {
    expect([
      'approval', 'decision', 'review', 'failure', 'mention', 'info', 'draft', 'requisition', 'proposal', 'question', 'alert', 'brief',
    ].map(kindKey)).toEqual([
      'kind.approval', 'kind.decision', 'kind.review', 'kind.failure', 'kind.mention', 'kind.other',
      'kind.draft', 'kind.requisition', 'kind.proposal', 'kind.question', 'kind.alert', 'kind.other',
    ])
    expect(stepsLeft(home().onboarding.steps)).toBe(4)
  })
})

describe('capture due instants', () => {
  const wednesday = new Date(2026, 10, 25, 10).getTime()
  const sunday = new Date(2026, 10, 29, 10).getTime()

  it('ends the chosen local day', () => {
    expect(dueInstant('none', wednesday)).toBeUndefined()
    expect(new Date(dueInstant('today', wednesday)!).getDate()).toBe(25)
    expect(new Date(dueInstant('tomorrow', wednesday)!).getDate()).toBe(26)
    const monday = new Date(dueInstant('monday', wednesday)!)
    expect([monday.getDay(), monday.getDate()]).toEqual([1, 30])
    expect(new Date(dueInstant('monday', sunday)!).getDate()).toBe(30)
  })

  it('names the next Monday after a Monday as seven days on', () => {
    const monday = new Date(2026, 10, 30, 10).getTime()
    expect(new Date(dueInstant('monday', monday)!).getDate()).toBe(7)
  })
})

describe('store results', () => {
  const entity = { id: 'me', ...home() } as EntityOf<'home'>
  const view = (patch: Partial<KindView<EntityOf<'home'>>>) => ({ items: [], status: 'ready', ...patch }) as KindView<EntityOf<'home'>>

  it('reads the view of the kind', () => {
    expect(viewOf(undefined)).toEqual({ status: 'loading' })
    expect(viewOf(view({ status: 'idle' }))).toEqual({ status: 'loading' })
    expect(viewOf(view({ status: 'loading' }))).toEqual({ status: 'loading' })
    expect(viewOf(view({ status: 'error' }))).toEqual({ status: 'error' })
    expect(viewOf(view({ items: [entity] }))).toEqual({ status: 'ready', home: entity })
  })

  it('wraps success with an undo that converts its own result', async () => {
    expect(outcomeOf({ ok: true, value: 1, id: 'a' as never, patches: [] })).toEqual({ ok: true, value: 1 })
    const undo = vi.fn(() => Promise.resolve({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } }))
    const outcome = outcomeOf({ ok: true, value: 1, id: 'a', patches: [], undo: { undo } } as never)
    expect(outcome.ok && await outcome.undo?.()).toEqual({ ok: false, key: 'reason.undo.changed-since' })
  })

  it('maps failures to dictionary keys with a generic fallback', () => {
    expect(outcomeOf({ ok: false, status: 'pending' } as never)).toEqual({ ok: false, key: 'reason.pending' })
    expect(outcomeOf({ ok: false, status: 'unavailable' } as never)).toEqual({ ok: false, key: 'reason.unavailable' })
    expect(outcomeOf({ ok: false, status: 'invalid', reason: { key: 'home.project-unknown' } } as never)).toEqual({ ok: false, key: 'reason.home.project-unknown' })
    expect(outcomeOf({ ok: false, status: 'refused', reason: { key: 'something-new' } } as never)).toEqual({ ok: false, key: 'reason.generic' })
  })
})
