/** Shared fixtures and a scripted Remote port for the organization-chart specs. */
import { vi } from 'vitest'
import type { ReactNode } from 'react'
import type { OrgChartProps } from '../src/chart/OrgChart.tsx'
import { RemoteError, type RemoteFailure, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { OrgChartPort } from '../src/chart/port.ts'
import type { OrgChartView, OrgCircleView, OrgMemberView } from '../src/chart/types.ts'

/** A patch whose `undefined` values remove the default field. */
type Patch<T> = { [K in keyof T]?: T[K] | undefined }

function withoutUndefined<T extends object>(value: Patch<T>): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T
}

export const GENERATED_AT = 1_700_000_000_000

export function member(patch: Patch<OrgMemberView> = {}): OrgMemberView {
  return withoutUndefined<OrgMemberView>({
    kind: 'agent',
    id: 'res-1',
    name: 'Analyst',
    role: 'Data analyst',
    roleId: 'role-analyst',
    coordinator: true,
    heartbeat: 'idle',
    lastActivityAt: GENERATED_AT - 60_000,
    autonomyLevel: 3,
    ...patch,
  })
}

export function circle(patch: Patch<OrgCircleView> = {}): OrgCircleView {
  return withoutUndefined<OrgCircleView>({
    id: 'circ-1',
    name: 'Product engineering',
    purpose: 'Ship the product',
    domains: ['product', 'engineering'],
    roles: [{ id: 'role-analyst', name: 'Data analyst', purpose: 'Read signals', filled: true }],
    members: [member()],
    heartbeat: 'idle',
    autonomyLevel: 3,
    ...patch,
  })
}

export function view(patch: Partial<OrgChartView> = {}): OrgChartView {
  return { generatedAt: GENERATED_AT, circles: [circle()], ...patch }
}

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

export function fail(error: RemoteFailure): RemoteResult<never> {
  return { ok: false, error }
}

export const unauthenticated = (): RemoteResult<never> => fail(new RemoteError('org-chart/unauthenticated', 'sign in', { reason: 'no peer' }))
export const internal = (): RemoteResult<never> => fail(new RemoteError('gateway/internal', 'boom', {}))

/** A port whose method is a spy; an override replaces the default answer and stays a spy. */
export function port(patch: Partial<OrgChartPort> = {}) {
  return { getChart: vi.fn<OrgChartPort['getChart']>(patch.getChart ?? (() => Promise.resolve(ok(view())))) }
}

/** Records the props and options passed by the chart's profile slot. */
export const renderSlotSpy = vi.fn<(name: 'resident.profile', owner: object, opts?: object) => ReactNode>(() => 'resident profile')

/** Callable slot renderer preserving the generic dispatch signature. */
export const renderSlot: OrgChartProps['renderSlot'] = (name, owner, opts) =>
  name === 'resident.profile' ? renderSlotSpy(name, owner, opts) : null
