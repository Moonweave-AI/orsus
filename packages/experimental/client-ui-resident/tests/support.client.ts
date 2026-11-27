/** Shared fixtures and a scripted Remote port for the resident profile specs. */
import { vi } from 'vitest'
import { RemoteError, type RemoteFailure, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  ResidentFactView,
  ResidentProfileView,
} from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { ResidentProfilePort } from '../src/client/port.ts'

export const RESIDENT = 'res-1'

export function profile(patch: Partial<ResidentProfileView> = {}): ResidentProfileView {
  return {
    residentId: RESIDENT,
    name: 'Analyst',
    state: 'active',
    status: 'active',
    roles: [],
    canManage: false,
    revision: 3,
    charter: {
      residentId: RESIDENT, revision: 3, role: { title: 'Data analyst' }, purpose: 'Summarize weekly metrics',
      domains: [], accountabilities: ['Weekly report', 'Metric alerts'],
      duties: [], autonomy: autonomy(), budget: {}, scopes: [], escalation: [], quietHours: [],
      presetId: 'default', personaPage: { spaceId: 's', pageId: 'p' }, kpis: [],
    },
    duties: [{
      id: 'duty-daily', kind: 'routine', triggers: [{ kind: 'schedule', config: { cron: '0 9 * * *' } }],
      procedure: 'Daily analysis', output: 'report-page', autonomy: 1, topicKey: { template: 'daily' },
      cooldownMs: 0, maxActivationsPerDay: 2,
    }],
    autonomy: autonomy(),
    threads: [{
      residentId: RESIDENT, topicKey: 'main', sessionId: 'sess-1', kind: 'main', state: 'open', lastActivityAt: 1_700_000_000_000,
    }],
    ...patch,
  }
}

export function autonomy(): ResidentProfileView['autonomy'] {
  return {
    'read': 3, 'write-domain': 2, 'task': 2, 'message-agent': 2, 'message-human': 1,
    'external-send': 2, 'merge-deploy': 0, 'spend': 0, 'workforce': 0,
  }
}

export function fact(id: string, patch: Partial<ResidentFactView> = {}): ResidentFactView {
  return {
    id, statement: `Statement ${id}`, entities: ['Acme'], validFrom: 1_700_000_000_000,
    source: { session: 'sess-1', seq: 1 }, trust: 'verified', ...patch,
  }
}

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

export function fail(error: RemoteFailure): RemoteResult<never> {
  return { ok: false, error }
}

export const forbidden = (): RemoteResult<never> => fail(new RemoteError('resident-profile/forbidden', 'denied', { reason: 'no write' }))
export const notFound = (): RemoteResult<never> => fail(new RemoteError('resident-profile/not-found', 'missing', { residentId: RESIDENT }))
export const factGone = (): RemoteResult<never> => fail(new RemoteError('resident-profile/fact-not-found', 'gone', { residentId: RESIDENT, factId: 'f1' }))
export const conflict = (): RemoteResult<never> => fail(new RemoteError('resident-profile/revision-conflict', 'stale', { residentId: RESIDENT, expectedRevision: 3, currentRevision: 4 }))
export const badRequest = (): RemoteResult<never> => fail(new RemoteError('gateway/bad-request', 'reason too long', {}))
export const internal = (): RemoteResult<never> => fail(new RemoteError('gateway/internal', 'boom', {}))

/** A port whose methods are spies; an override replaces the default answer and stays a spy. */
export function port(patch: Partial<ResidentProfilePort> = {}) {
  return {
    getProfile: vi.fn<ResidentProfilePort['getProfile']>(patch.getProfile ?? (() => Promise.resolve(ok(profile())))),
    listFacts: vi.fn<ResidentProfilePort['listFacts']>(patch.listFacts ?? (() => Promise.resolve(ok({ items: [] as ResidentFactView[] })))),
    correctFact: vi.fn<ResidentProfilePort['correctFact']>(patch.correctFact ?? (() => Promise.resolve(ok({ ok: true as const })))),
    draftCharter: vi.fn<ResidentProfilePort['draftCharter']>(patch.draftCharter ?? (() => Promise.resolve(ok({ proposalId: 'prop-1', state: 'draft' as const })))),
  }
}
