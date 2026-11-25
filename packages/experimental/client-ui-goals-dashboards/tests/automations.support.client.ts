import { act, fireEvent, screen } from '@testing-library/react'
import { en } from '../src/automations/locales.ts'
/** Fixtures and a scripted Remote port for the automation editor specs. */
import { vi } from 'vitest'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { AutomationsPort } from '../src/automations/port.ts'
import type { AutomationCard, AutomationList, EditorDraft, HistoryView, PageOption, TestView } from '../src/automations/types.ts'

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

export function fail(code: 'automationsPage/forbidden' | 'automationsPage/not-found' | 'automationsPage/invalid' = 'automationsPage/forbidden'): RemoteResult<never> {
  return { ok: false, error: new RemoteError(code, 'no', { reason: 'x' }) }
}

export const generic = (): RemoteResult<never> => fail('automationsPage/forbidden')

const limits = { maxActions: 2, maxConditions: 1, maxFieldChars: 500 }

/** A form that the Host would accept. */
export function draft(patch: Partial<EditorDraft> = {}): EditorDraft {
  return {
    name: 'Stored', scopePage: 'page-1', enabled: true, approveExternal: false, triggerKind: 'record.created',
    triggerFields: {}, combiner: 'all', conditions: [], conditionsLocked: false,
    actions: [{ kind: 'set-property', fields: { propertyId: 'status', value: 'done' } }], ...patch,
  }
}

/** One page option. */
export function page(patch: Partial<PageOption> = {}): PageOption {
  return { id: 'page-1', title: 'Alpha', canWrite: true, ...patch }
}

/** One listed rule. */
export function card(patch: Partial<AutomationCard> = {}): AutomationCard {
  const form = patch.draft ?? draft()
  return {
    id: 'rule-1', name: form.name, scopePage: form.scopePage, scopeTitle: 'Alpha', authorizer: 'user',
    authorizerActive: true, enabled: form.enabled, revision: 2, origin: 'native', updatedAt: 5,
    externalApproved: false, draft: form, ...patch,
  }
}

/** A list with one writable page and no rules, unless a patch says otherwise. */
export function list(patch: Partial<AutomationList> = {}): AutomationList {
  return { rules: [], pages: [page()], truncated: false, limits, ...patch }
}

/** An empty history. */
export function history(patch: Partial<HistoryView> = {}): HistoryView {
  return { authorizerActive: true, runs: [], ...patch }
}

/** A dry-run result where the sample matches and one action would run. */
export function matched(patch: Partial<TestView> = {}): TestView {
  return { matched: true, conditionsPassed: true, wouldRun: ['set-property'], needsApproval: false, ...patch }
}

/** A port whose methods are spies. `list` answers with the given list. The other methods succeed. */
export function port(answer: AutomationsPort['list'] = () => Promise.resolve(ok(list()))) {
  return {
    list: vi.fn<AutomationsPort['list']>(answer),
    save: vi.fn<AutomationsPort['save']>(() => Promise.resolve(ok(card()))),
    deleteRule: vi.fn<AutomationsPort['deleteRule']>(() => Promise.resolve(ok({ removed: true as const }))),
    test: vi.fn<AutomationsPort['test']>(() => Promise.resolve(ok(matched()))),
    history: vi.fn<AutomationsPort['history']>(() => Promise.resolve(ok(history()))),
  }
}

/** Open the destructive confirmation and complete its keyboard hold. */
export async function confirmDeletion(button: HTMLElement): Promise<void> {
  fireEvent.click(button)
  const confirmation = screen.getByRole('button', { name: en['delete.hold'] })
  vi.useFakeTimers()
  try {
    fireEvent.keyDown(confirmation, { key: 'Enter' })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  } finally {
    vi.useRealTimers()
  }
}
