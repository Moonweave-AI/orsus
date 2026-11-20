/** Workforce pipeline model: requisitions, assembly, probation, offboarding and archive derived from the store. */
import { useMemo } from 'react'
import type { Status } from '../../ds/index.ts'
import { useStore, type Id, type Offboarding, type RehireProposal, type Requisition, type Resident } from '../../store/index.ts'
import { getOrg, isOffboardingRunning, type AssemblyRun, type OffboardingExtra, type OrgState } from '../../store/domains/org.ts'

export const REQ_CHIP: Record<Requisition['state'], Status> = { pending: 'needs-you', approved: 'done', rejected: 'failed', assembling: 'running', cancelled: 'archived' }

export type OffboardingPhase = 'proposal' | 'executing' | 'stalled' | 'failed' | 'rejected' | 'done'
export interface OffboardingView { o: Offboarding; resident: Resident | undefined; phase: OffboardingPhase; extra: OffboardingExtra; doneSteps: number }

export interface Workforce {
  requisitions: Requisition[]
  pending: Requisition[]
  assembling: { req: Requisition; resident: Resident | undefined; run: AssemblyRun | undefined }[]
  decided: Requisition[]
  probation: Resident[]
  due: Resident[]
  offboardings: OffboardingView[]
  archived: Resident[]
  rehires: RehireProposal[]
  org: OrgState
  /** Resident hired through a requisition (by its role), when one exists. */
  residentFor: (req: Requisition) => Resident | undefined
  offboardingFor: (residentId: Id) => OffboardingView | undefined
  needsYou: { kind: 'requisition' | 'offboarding' | 'rehire' | 'probation' | 'charter'; id: Id; residentId?: Id }[]
}

/** Probation decision is due once the counter reaches its total or the due date has passed. */
export const isDue = (r: Resident): boolean => !!r.probation && r.state === 'probation' && (r.probation.day >= r.probation.total || (r.probation.decisionDueAt ?? Infinity) <= Date.now())

export function useWorkforce(): Workforce {
  const spaceId = useStore((s) => s.currentSpaceId)
  const reqs = useStore((s) => s.c.requisitions)
  const residents = useStore((s) => s.c.residents)
  const obs = useStore((s) => s.c.offboardings)
  const rehires = useStore((s) => s.c.rehires)
  const org = useStore((s) => s.org ?? getOrg())
  return useMemo(() => {
    const requisitions = reqs.filter((r) => r.spaceId === spaceId && !r.deletedAt).sort((a, b) => b.createdAt - a.createdAt)
    const res = residents.filter((r) => r.spaceId === spaceId && !r.deletedAt)
    const residentFor = (req: Requisition): Resident | undefined => { const rid = org.requisitionExtra[req.id]?.roleId; return rid ? res.find((r) => r.roleId === rid && org.assembly[r.id] !== undefined) ?? res.find((r) => r.roleId === rid) : undefined }
    const offboardings = obs.filter((o) => res.some((r) => r.id === o.residentId)).map((o): OffboardingView => {
      const extra = org.offboardingExtra[o.id] ?? {}
      const phase: OffboardingPhase = o.state === 'executing' ? (isOffboardingRunning(o.id) ? 'executing' : 'stalled') : o.state === 'failed' ? (extra.outcome === 'rejected' ? 'rejected' : 'failed') : o.state
      return { o, resident: res.find((r) => r.id === o.residentId), phase, extra, doneSteps: o.steps.filter((x) => x.done).length }
    }).sort((a, b) => b.o.createdAt - a.o.createdAt)
    const probation = res.filter((r) => r.state === 'probation' || r.state === 'improvement')
    const pending = requisitions.filter((r) => r.state === 'pending')
    const offboardingFor = (id: Id): OffboardingView | undefined => offboardings.find((o) => o.o.residentId === id)
    const needsYou: Workforce['needsYou'] = [
      ...pending.map((r) => ({ kind: 'requisition' as const, id: r.id })),
      ...offboardings.filter((o) => o.phase === 'proposal').map((o) => ({ kind: 'offboarding' as const, id: o.o.id, residentId: o.o.residentId })),
      ...rehires.filter((r) => r.state === 'pending').map((r) => ({ kind: 'rehire' as const, id: r.id, residentId: r.residentId })),
      ...probation.filter(isDue).map((r) => ({ kind: 'probation' as const, id: r.id, residentId: r.id })),
      ...org.charterProposals.filter((p) => p.status === 'pending').map((p) => ({ kind: 'charter' as const, id: p.id, residentId: p.residentId })),
    ]
    return {
      requisitions, pending, org, residentFor, offboardingFor, needsYou,
      assembling: requisitions.filter((r) => r.state === 'assembling').map((req) => { const resident = residentFor(req); return { req, resident, run: resident ? org.assembly[resident.id] : undefined } }),
      decided: requisitions.filter((r) => r.state !== 'pending' && r.state !== 'assembling'),
      probation, due: probation.filter(isDue), offboardings, archived: res.filter((r) => r.state === 'archived'), rehires,
    }
  }, [spaceId, reqs, residents, obs, rehires, org])
}
