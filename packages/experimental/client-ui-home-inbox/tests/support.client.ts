/** Shared fixtures and a scripted Remote port for the Home page specs. */
import { vi } from 'vitest'
import { RemoteError, type RemoteFailure, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { HomePort } from '../src/home/port.ts'
import type { HomeResident, HomeView } from '../src/home/types.ts'

export const GENERATED_AT = 1_700_000_000_000

export function resident(patch: Partial<HomeResident> = {}): HomeResident {
  return {
    id: 'res-1', name: 'Analyst', role: 'Data analyst', state: 'active', heartbeat: 'idle', activationsToday: 3,
    lastActivityAt: GENERATED_AT - 60_000, budget: { limitUsd: 10, spentUsd: 2.5 }, ...patch,
  }
}

export function due(candidates: HomeView['due']['candidates'] = []): HomeView['due'] {
  return { candidates, limit: 20 }
}

export function view(patch: Partial<HomeView> = {}): HomeView {
  return {
    generatedAt: GENERATED_AT,
    due: due([
      { id: 't1', title: 'Send the report', due: new Date(GENERATED_AT - 3_600_000).toISOString(), mine: true },
      { id: 't2', title: 'Review the plan', due: new Date(GENERATED_AT + 3_600_000).toISOString(), mine: true },
    ]),
    awaiting: [
      { id: 'i1', kind: 'approval', title: 'Approve the purchase', from: 'Analyst', fromAgent: true, createdAt: GENERATED_AT - 1000 },
    ],
    awaitingTotal: 1,
    attention: [],
    attentionTotal: 0,
    captureChoices: { projects: [], people: [], agents: [] },
    sections: { order: ['away', 'setup', 'needs', 'today'], hidden: [], customizable: true },
    brief: { id: 'b1', title: 'Monday brief', body: 'Line one\nLine two', createdAt: GENERATED_AT - 5000, unread: true },
    residents: [resident()],
    ...patch,
  }
}

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

export function fail(error: RemoteFailure): RemoteResult<never> {
  return { ok: false, error }
}

export const unauthenticated = (): RemoteResult<never> => fail(new RemoteError('home/unauthenticated', 'sign in', { reason: 'no peer' }))
export const internal = (): RemoteResult<never> => fail(new RemoteError('gateway/internal', 'boom', {}))

/** A port whose method is a spy; an override replaces the default answer and stays a spy. */
export function port(patch: Partial<HomePort> = {}) {
  return {
    getToday: vi.fn<HomePort['getToday']>(patch.getToday ?? (() => Promise.resolve(ok(view())))),
    ...(patch.markVisit === undefined ? {} : { markVisit: vi.fn<NonNullable<HomePort['markVisit']>>(patch.markVisit) }),
    ...(patch.updateTask === undefined ? {} : { updateTask: vi.fn<NonNullable<HomePort['updateTask']>>(patch.updateTask) }),
    ...(patch.findDuplicate === undefined ? {} : { findDuplicate: vi.fn<NonNullable<HomePort['findDuplicate']>>(patch.findDuplicate) }),
    ...(patch.setSections === undefined ? {} : { setSections: vi.fn<NonNullable<HomePort['setSections']>>(patch.setSections) }),
  }
}
