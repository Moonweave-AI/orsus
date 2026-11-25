/** Fixtures and a scripted Remote port for the Workforce specs. */
import { vi } from 'vitest'
import { RemoteError, type RemoteFailure, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { WorkforcePort } from '../src/workforce/port.ts'
import type {
  WorkforceArchivedView, WorkforceOffboardingPreview, WorkforceProposalView, WorkforceRequisitionView, WorkforceResidentView,
} from '../src/workforce/types.ts'

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

export function fail(error: RemoteFailure): RemoteResult<never> {
  return { ok: false, error }
}

export const refused = (reason: string): RemoteResult<never> => fail(new RemoteError('workforce/refused', 'no', { reason }))

export function requisition(patch: Partial<WorkforceRequisitionView> = {}): WorkforceRequisitionView {
  return {
    id: 'rq-1', state: 'requisition', role: 'Data analyst', circleId: 'c1', circleName: 'Product', kind: 'standing',
    purpose: 'Read signals', accountabilities: [], skills: [], tools: ['search'],
    scopes: [{ kind: 'space-page', id: 'page-1', access: 'read' }], kpis: [], budget: { dailyCostLimitUsd: 3 },
    justification: 'Overloaded', draftedBy: 'Ada', revision: 2, createdAt: 1_700_000_000_000, inboxItemId: 'inbox-1',
    canDecide: true, ...patch,
  }
}

export function proposal(patch: Partial<WorkforceProposalView> = {}): WorkforceProposalView {
  return { id: 'prop-1', type: 'offboarding', inboxItemId: 'inbox-9', detail: 'Role removed', state: 'open', canDecide: true, ...patch }
}

export function resident(patch: Partial<WorkforceResidentView> = {}): WorkforceResidentView {
  return {
    residentId: 'res-1', name: 'Analyst', role: 'Data analyst', circleName: 'Product', state: 'active', kind: 'standing',
    since: 1_700_000_000_000, scorecard: { periods: [], consecutiveBelow: 0 }, ...patch,
  }
}

export function archived(patch: Partial<WorkforceArchivedView> = {}): WorkforceArchivedView {
  return { residentId: 'res-2', name: 'Retired', role: 'Writer', circleName: 'Product', archivedAt: 1_700_000_000_000, ...patch }
}

export function preview(patch: Partial<WorkforceOffboardingPreview> = {}): WorkforceOffboardingPreview {
  return {
    residentId: 'res-1', name: 'Analyst', handoff: { name: 'Lead', kind: 'agent' },
    knowledgeExport: { title: 'Analyst', accountabilities: ['Triage'], duties: 2, kpis: ['accuracy'] },
    revocations: { scopes: [{ kind: 'space-page', id: 'page-1', access: 'write' }], duties: 2, budget: { dailyCostLimitUsd: 5 } },
    ...patch,
  }
}

export interface Script {
  circles?: WorkforcePort['listCircles']
  requisitions?: WorkforcePort['listRequisitions']
  residents?: WorkforcePort['listResidents']
  archived?: WorkforcePort['listArchived']
  listMembers?: WorkforcePort['listMembers']
}

/** A port whose methods are spies; an override replaces a list answer and stays a spy. */
export function port(script: Script = {}) {
  return {
    listMembers: vi.fn(script.listMembers ?? (() => Promise.resolve(ok([])))),
    listCircles: vi.fn<WorkforcePort['listCircles']>(script.circles ?? (() => Promise.resolve(ok([{ id: 'c1', name: 'Product' }, { id: 'c2', name: 'Ops' }])))),
    listRequisitions: vi.fn<WorkforcePort['listRequisitions']>(script.requisitions ?? (() => Promise.resolve(ok([requisition()])))),
    createRequisition: vi.fn<WorkforcePort['createRequisition']>(() => Promise.resolve(ok(requisition()))),
    decideRequisition: vi.fn<WorkforcePort['decideRequisition']>(() => Promise.resolve(ok(requisition({ state: 'assembly' })))),
    assembleRequisition: vi.fn<NonNullable<WorkforcePort['assembleRequisition']>>(() => Promise.resolve(ok(requisition({ state: 'assembly', assembled: true })))),
    listResidents: vi.fn<WorkforcePort['listResidents']>(script.residents ?? (() => Promise.resolve(ok([resident()])))),
    listArchived: vi.fn<WorkforcePort['listArchived']>(script.archived ?? (() => Promise.resolve(ok([archived()])))),
    previewOffboarding: vi.fn<WorkforcePort['previewOffboarding']>(() => Promise.resolve(ok(preview()))),
    startOffboarding: vi.fn<WorkforcePort['startOffboarding']>(() => Promise.resolve(ok(proposal()))),
    resumeOffboarding: vi.fn<WorkforcePort['resumeOffboarding']>(() => Promise.resolve(ok({ result: 'executed', state: 'archived' }))),
    proposeRehire: vi.fn<WorkforcePort['proposeRehire']>(() => Promise.resolve(ok(proposal({ type: 'rehire' })))),
    decideProposal: vi.fn<WorkforcePort['decideProposal']>(() => Promise.resolve(ok({ result: 'executed', state: 'archived' }))),
  }
}
