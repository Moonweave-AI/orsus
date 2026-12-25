/** Fixtures for the Home page specs: a `home` aggregate, a view source, and a scripted action runner. */
import { vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { HOME_SECTION_IDS, type HomeFields } from '../src/home/entity.ts'
import { en } from '../src/home/locales.ts'
import type { HomeOutcome, HomeView } from '../src/home/outcome.ts'

export const NOW = new Date(2026, 10, 30, 9, 30).getTime()
export const t = makeTranslate(en)

const ada = { id: 'a1', name: 'Ada', kind: 'agent' as const }
const me = { id: 'me', name: 'Mira', kind: 'human' as const }

export function home(patch: Partial<HomeFields> = {}): HomeFields {
  return {
    viewerName: 'Mira',
    now: NOW,
    needsCount: 2,
    running: 1,
    needs: [
      { id: 'n1', title: 'Approve the purchase', kind: 'approval', from: ada, at: NOW - 5 * 60_000, risk: 'high', snoozable: false },
      { id: 'n2', title: 'Pick a headline', kind: 'question', from: ada, at: NOW - 3 * 3_600_000, snoozable: true },
    ],
    today: [
      { id: 'b1', type: 'block', title: 'Planning', startsAt: NOW, endsAt: NOW + 3_600_000, who: me, running: false, done: false },
      { id: 't1', type: 'task', title: 'Send the report', dueAt: NOW + 3_600_000, who: ada, running: true, done: false },
      { id: 't2', type: 'task', title: 'Old chore', dueAt: NOW - 86_400_000, running: false, done: true },
    ],
    later: [{ id: 't3', type: 'task', title: 'Plan the launch', dueAt: NOW + 3 * 86_400_000, who: me, running: false, done: false }],
    openTitles: [{ id: 't1', title: 'Send the report' }],
    layout: { order: [...HOME_SECTION_IDS], hidden: [] },
    onboarding: {
      dismissed: false,
      steps: [
        { id: 'agent', done: true }, { id: 'task', done: false }, { id: 'invite', done: false }, { id: 'project', done: false }, { id: 'folder', done: false },
      ],
    },
    choices: {
      projects: [{ id: 'p1', title: 'Launch' }],
      people: [{ id: 'me', name: 'Mira' }, { id: 'u2', name: 'Noor' }],
      agents: [{ id: 'a1', name: 'Ada', role: 'Analyst' }],
    },
    ...patch,
  }
}

export const ready = (patch: Partial<HomeFields> = {}): HomeView => ({ status: 'ready', home: { id: 'me', ...home(patch) } as never })

/** A `useView` hook that reads a fixed view. */
export const useViewOf = (view: HomeView) => ((pick: (current: HomeView) => unknown) => pick(view)) as never
export const useLocale = (() => 'en') as never

export const okOutcome = (undo?: () => Promise<HomeOutcome>): HomeOutcome => (
  { ok: true, value: null, ...undo === undefined ? {} : { undo } }
)

/** Action runner spy answering success unless told otherwise. */
export const runner = (answer: HomeOutcome = okOutcome()) => vi.fn((_action: string, _input: unknown) => Promise.resolve(answer))
