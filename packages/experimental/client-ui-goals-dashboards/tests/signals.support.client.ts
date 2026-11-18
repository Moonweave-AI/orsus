/** Fixtures and a scripted Remote port for the signal radar specs. */
import { vi } from 'vitest'
import { RemoteError, type RemoteFailure, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { SignalsPort } from '../src/signals/port.ts'
import type { SignalsRadarView, SignalsStoryView } from '../src/signals/types.ts'

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

export function fail(error: RemoteFailure): RemoteResult<never> {
  return { ok: false, error }
}

export const generic = (): RemoteResult<never> => fail(new RemoteError('gateway/internal', 'x', {}))

export function story(patch: Partial<SignalsStoryView> = {}): SignalsStoryView {
  return {
    id: 'story-1', title: 'Competitor ships feature', firstSeen: 1_700_000_000_000, lastSeen: 1_700_000_600_000,
    signalCount: 4, sources: ['feed:news'], trust: 'verified',
    score: { relevance: 0.5, cosine: 0.8, credibility: 0.9, novelty: 0.7, scoredAt: 1_700_000_700_000 },
    matched: ['obj-1'], routes: [{ residentId: 'res-1', residentName: 'Analyst', dutyIds: ['duty-1', 'duty-2'] }],
    proposal: { state: 'pending', inboxItemId: 'inbox-1', title: 'Adjust plan' },
    signals: [{ source: 'feed:news', title: 'Launch post', publishedAt: 1_700_000_000_000 }], ...patch,
  }
}

export function radar(patch: Partial<SignalsRadarView> = {}): SignalsRadarView {
  return { stories: [story()], newToday: 0, withheld: 0, truncated: false, since: 1_699_000_000_000, ...patch }
}

/** A port whose single method is a spy that answers with the given radar view. */
export function port(answer: SignalsPort['listStories'] = () => Promise.resolve(ok(radar()))) {
  return { listStories: vi.fn<SignalsPort['listStories']>(answer) }
}
