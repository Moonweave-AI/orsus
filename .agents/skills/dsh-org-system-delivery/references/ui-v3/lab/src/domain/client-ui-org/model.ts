/** Shared org/workforce model: tree building with roll-ups, holder lookup, status mapping, error reporting. */
import { useEffect, useMemo, useState } from 'react'
import { toast, type MemberOption, type Status } from '../../ds/index.ts'
import { loc, t, useLang, useT } from '../../i18n/index.ts'
import { isRemoteError, useStore, type Assignment, type Circle, type Id, type Member, type Resident, type ResidentState, type Revision, type Role, type Text } from '../../store/index.ts'
import { getOrg, type OrgState } from '../../store/domains/org.ts'

/** Route of the Space member invite flow (B4, owned by the space area). */
export const INVITE_ROUTE = '/space/members?invite=1'

/** Hire-form route prefilled for a vacant role. */
export const hireRoute = (roleId: string, circleId: string): string => `/workforce/hire?role=${roleId}&circle=${circleId}`

export const RES_CHIP: Record<ResidentState, Status> = { requisition: 'draft', rejected: 'failed', assembly: 'running', probation: 'probation', active: 'done', improvement: 'needs-you', dormant: 'paused', offboarding: 'offboarding', archived: 'archived' }

export interface Holder { assignment: Assignment; kind: 'human' | 'agent'; id: Id; name: Text; resident?: Resident; member?: Member }
export interface RoleView { role: Role; circle: Circle | undefined; holders: Holder[]; vacant: boolean }
export interface Rollup { roles: number; vacancies: number; agents: number; humans: number; cost: number; budget: number }
export interface CircleView { circle: Circle; roles: RoleView[]; children: CircleView[]; rollup: Rollup }

const sum = (a: Rollup, b: Rollup): Rollup => ({ roles: a.roles + b.roles, vacancies: a.vacancies + b.vacancies, agents: a.agents + b.agents, humans: a.humans + b.humans, cost: a.cost + b.cost, budget: a.budget + b.budget })

export interface OrgData {
  tree: CircleView[]
  archivedCircles: Circle[]
  circles: Circle[]
  roleViews: RoleView[]
  residents: Resident[]
  members: Member[]
  assignments: Assignment[]
  org: OrgState
  circleView: (id: Id) => CircleView | undefined
  roleView: (id: Id) => RoleView | undefined
  circleName: (id: Id | undefined) => string
}

/** Everything the org screens render, derived from the store for the current Space. */
export function useOrgData(): OrgData {
  const lang = useLang()
  const spaceId = useStore((s) => s.currentSpaceId)
  const allCircles = useStore((s) => s.c.circles)
  const allRoles = useStore((s) => s.c.roles)
  const allAssignments = useStore((s) => s.c.assignments)
  const allResidents = useStore((s) => s.c.residents)
  const allMembers = useStore((s) => s.c.members)
  const org = useStore((s) => s.org ?? getOrg())
  return useMemo(() => {
    const circles = allCircles.filter((c) => c.spaceId === spaceId && !c.deletedAt)
    const live = circles.filter((c) => !c.archivedAt)
    const roles = allRoles.filter((r) => r.spaceId === spaceId && !r.deletedAt)
    const residents = allResidents.filter((r) => r.spaceId === spaceId && !r.deletedAt)
    const members = allMembers.filter((m) => m.spaceId === spaceId && !m.deletedAt)
    const assignments = allAssignments
    const holderOf = (a: Assignment): Holder => {
      if (a.holderKind === 'agent') { const r = residents.find((x) => x.id === a.holderId); return { assignment: a, kind: 'agent', id: a.holderId, name: r?.name ?? a.holderId, ...(r ? { resident: r } : {}) } }
      const m = members.find((x) => x.id === a.holderId)
      return { assignment: a, kind: 'human', id: a.holderId, name: m?.name ?? a.holderId, ...(m ? { member: m } : {}) }
    }
    const roleViews: RoleView[] = roles.map((role) => { const holders = assignments.filter((a) => a.roleId === role.id && !a.endedAt).map(holderOf); return { role, circle: circles.find((c) => c.id === role.circleId), holders, vacant: holders.length === 0 } })
    const build = (c: Circle): CircleView => {
      const rv = roleViews.filter((r) => r.role.circleId === c.id)
      const children = live.filter((x) => x.parentId === c.id).map(build)
      let rollup: Rollup = { roles: rv.length, vacancies: rv.filter((r) => r.vacant).length, agents: 0, humans: 0, cost: 0, budget: 0 }
      for (const r of rv) for (const h of r.holders) { if (h.kind === 'agent') { rollup.agents++; rollup.cost += h.resident?.stats.cost ?? 0; rollup.budget += h.resident?.budget ?? 0 } else rollup.humans++ }
      for (const ch of children) rollup = sum(rollup, ch.rollup)
      return { circle: c, roles: rv, children, rollup }
    }
    const tops = live.filter((c) => !c.parentId || !live.some((p) => p.id === c.parentId))
    const tree = tops.map(build)
    const flat = (v: CircleView): CircleView[] => [v, ...v.children.flatMap(flat)]
    const flatAll = tree.flatMap(flat)
    return {
      tree, archivedCircles: circles.filter((c) => c.archivedAt), circles: live, roleViews, residents, members, assignments, org,
      circleView: (id: Id) => flatAll.find((v) => v.circle.id === id),
      roleView: (id: Id) => roleViews.find((r) => r.role.id === id),
      circleName: (id: Id | undefined) => { const c = circles.find((x) => x.id === id); return c ? loc(c.name, lang) : '' },
    }
  }, [allCircles, allRoles, allAssignments, allResidents, allMembers, spaceId, lang, org])
}

/** People picker options: members and live residents. */
export function usePersonOptions(opts: { agents?: boolean; humans?: boolean } = {}): MemberOption[] {
  const { members, residents } = useOrgData()
  const lang = useLang()
  const tt = useT()
  return useMemo(() => [
    ...(opts.humans === false ? [] : members.map((m): MemberOption => ({ id: m.id, kind: 'human', name: loc(m.name, lang), role: loc(m.title, lang) }))),
    ...(opts.agents === false ? [] : residents.filter((r) => r.state !== 'archived' && r.state !== 'offboarding').map((r): MemberOption => ({ id: r.id, kind: 'agent', name: loc(r.name, lang), role: tt('org.agent') }))),
  ], [members, residents, lang, tt, opts.agents, opts.humans])
}

/** Heartbeat freshness for a resident: fresh under 1h, stale under 24h, else cold. */
export function heartbeatTone(r: Resident): 'fresh' | 'stale' | 'cold' {
  if (r.paused) return 'cold'
  const age = Date.now() - r.heartbeatAt
  return age < 3600_000 ? 'fresh' : age < 24 * 3600_000 ? 'stale' : 'cold'
}

/** Revisions of an entity, newest first. */
export function useRevisions(id: Id | undefined): Revision[] { return useStore((s) => (id ? s.revisions[id] ?? [] : [])) }

/** Report a failed Remote call. */
export function reportError(e: unknown, retry?: () => void): void {
  const kind = isRemoteError(e) ? e.kind : 'error'
  const body = kind === 'offline' ? t('org.err.offline') : kind === 'forbidden' ? t('org.err.forbidden') : kind === 'missing' ? t('common.missingMethod') : kind === 'conflict' ? t('common.conflictBody') : isRemoteError(e) && e.message && !/Host/.test(e.message) ? t('org.err.rule', { m: e.message }) : t('org.err.generic')
  toast({ title: t('org.err.title'), body, tone: kind === 'offline' || kind === 'forbidden' || kind === 'conflict' ? 'warn' : 'danger', ...(retry && kind !== 'forbidden' ? { action: { label: t('common.retry'), onClick: retry } } : {}) })
}

/** True when the viewport of this document is at most `width` px (the lab device iframe counts). */
export function useNarrow(width = 760): boolean {
  const q = `(max-width: ${width}px)`
  const [v, setV] = useState(() => window.matchMedia(q).matches)
  useEffect(() => { const m = window.matchMedia(q); const f = (): void => { setV(m.matches) }; f(); m.addEventListener('change', f); return () => { m.removeEventListener('change', f) } }, [q])
  return v
}

/** Categorical colour order for top-level circles; nested circles and their roles inherit it. */
export const CIRCLE_CATS = ['indigo', 'sky', 'teal', 'amber', 'rose', 'violet', 'emerald', 'orange', 'fuchsia'] as const

/** Circle id → categorical colour name, so the chart, directory and workforce tint a circle the same way. */
export function circleColors(tree: readonly CircleView[]): Map<Id, string> {
  const map = new Map<Id, string>()
  const walk = (v: CircleView, color: string): void => { map.set(v.circle.id, color); v.children.forEach((c) => { walk(c, color) }) }
  tree.forEach((c, i) => { walk(c, CIRCLE_CATS[i % CIRCLE_CATS.length] as string) })
  return map
}
