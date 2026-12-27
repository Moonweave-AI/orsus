/** WorkspaceState readers and activity localization for the Goals browser registration. */
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { Source, WorkspaceState } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { GOAL_ACTIONS } from './entity.ts'
import type { GoalApprovalItem, GoalProjectInfo, GoalTaskInfo } from './GoalPeek.tsx'
import type { GoalsAux } from './Goals.tsx'
import { en, type GoalsKey } from './locales.ts'
import type { GoalsTranslate } from './model.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'

const GOAL_OPS: ReadonlySet<string> = new Set(GOAL_ACTIONS)
const VALID_TASK_STATUSES: ReadonlySet<string> = new Set(['backlog', 'todo', 'progress', 'review', 'done'])

function readKindItems(state: WorkspaceState, key: string): readonly Record<string, unknown>[] {
  const kinds = state.kinds as Readonly<Record<string, { readonly items?: readonly Record<string, unknown>[] } | undefined>>
  return kinds[key]?.items ?? []
}

function isActiveTaskItem(task: Readonly<Record<string, unknown>>): boolean {
  if (task['trashed'] === true || task['archived'] === true) return false
  const status = task['status']
  return status !== 'canceled' && status !== 'cancelled'
}

function parsePeople(state: WorkspaceState): GoalPersonOption[] {
  const out: GoalPersonOption[] = []
  for (const row of readKindItems(state, 'person')) {
    const id = row['id']
    const name = row['name']
    if (typeof id !== 'string' || typeof name !== 'string') continue
    const kind = row['kind'] === 'agent' ? 'agent' : 'human'
    const rawAvatar = row['avatar']
    const avatar = typeof rawAvatar === 'string' && rawAvatar.trim() !== '' ? rawAvatar : undefined
    out.push({ id, name, kind, ...(avatar === undefined ? {} : { avatar }) })
  }
  return out
}

function parseTasks(state: WorkspaceState): GoalTaskInfo[] {
  const out: GoalTaskInfo[] = []
  for (const row of readKindItems(state, 'task')) {
    if (!isActiveTaskItem(row)) continue
    const id = row['id']
    const title = row['title']
    const project = row['project']
    const rawStatus = row['status']
    if (typeof id !== 'string' || typeof title !== 'string' || typeof project !== 'string') continue
    const status = typeof rawStatus === 'string' && VALID_TASK_STATUSES.has(rawStatus)
      ? rawStatus as GoalTaskInfo['status']
      : 'todo'
    const assignee = typeof row['assignee'] === 'string' && row['assignee'] !== '' ? row['assignee'] : undefined
    out.push({
      id, title, project, status,
      ...(assignee === undefined ? {} : { assignee }),
      ...(row['blocked'] === true ? { blocked: true } : {}),
    })
  }
  return out
}

function parseProjects(state: WorkspaceState): GoalProjectInfo[] {
  const kinds = state.kinds as Readonly<
    Record<string, { readonly status?: string; readonly items?: readonly Record<string, unknown>[] } | undefined>
  >
  const taskView = kinds['task']
  const tasksReady = taskView !== undefined && (taskView.status === 'ready' || (taskView.items?.length ?? 0) > 0)
  const tasks = (taskView?.items ?? []).filter(isActiveTaskItem)
  const out: GoalProjectInfo[] = []
  const seenIds = new Set<string>()
  for (const row of readKindItems(state, 'project')) {
    const id = row['id']
    const name = row['name']
    if (typeof id !== 'string' || typeof name !== 'string' || row['status'] === 'trashed') continue
    seenIds.add(id)
    const active = row['status'] === 'active'
    const owned = tasks.filter(task => task['project'] === id)
    const done = tasksReady ? owned.filter(task => task['status'] === 'done').length : (typeof row['doneTaskCount'] === 'number' ? row['doneTaskCount'] : 0)
    const total = tasksReady ? owned.length : (typeof row['taskCount'] === 'number' ? row['taskCount'] : 0)
    const health = row['health']
    const projectState: GoalProjectInfo['state'] = !active || (total > 0 && done === total)
      ? 'done'
      : health === 'off' ? 'blocked' : health === 'risk' ? 'waiting' : 'running'
    out.push({ id, name, active, ...(typeof row['lead'] === 'string' ? { lead: row['lead'] } : {}), done, total, state: projectState })
  }
  for (const row of readKindItems(state, 'doc')) {
    const id = row['id']
    if (typeof id !== 'string' || seenIds.has(id)) continue
    if (row['trashed'] === true || row['lifecycle'] === 'trashed' || row['lifecycle'] === 'deleted') continue
    const orgRole = row['organizationRole']
    const pageKind = row['pageKind'] ?? row['kind']
    if (orgRole !== 'project' && !(pageKind === 'organization' && orgRole === 'project')) continue
    const title = typeof row['title'] === 'string' && row['title'].trim() !== ''
      ? row['title'].trim()
      : typeof row['name'] === 'string' && row['name'].trim() !== '' ? row['name'].trim() : id
    const active = row['archived'] !== true && row['lifecycle'] !== 'archived'
    const owned = tasks.filter(task => task['project'] === id)
    const done = owned.filter(task => task['status'] === 'done').length
    const total = owned.length
    const projectState: GoalProjectInfo['state'] = !active || (total > 0 && done === total) ? 'done' : 'running'
    const lead = typeof row['owner'] === 'string' ? row['owner'] : typeof row['lead'] === 'string' ? row['lead'] : undefined
    seenIds.add(id)
    out.push({ id, name: title, active, ...(lead === undefined ? {} : { lead }), done, total, state: projectState })
  }
  return out
}

function parseApprovals(state: WorkspaceState, peopleMap: ReadonlyMap<string, GoalPersonOption>): GoalApprovalItem[] {
  const out: GoalApprovalItem[] = []
  for (const row of readKindItems(state, 'inbox')) {
    if (row['status'] !== 'open') continue
    const op = row['op']
    if (op === null || typeof op !== 'object') continue
    const action = (op as { readonly action?: unknown }).action
    if (typeof action !== 'string' || !GOAL_OPS.has(action)) continue
    const id = row['id']
    const title = row['title']
    if (typeof id !== 'string' || typeof title !== 'string') continue
    const input = (op as { readonly input?: unknown }).input
    const goalId = input !== null && typeof input === 'object'
      ? (typeof (input as { id?: unknown }).id === 'string'
        ? (input as { id: string }).id
        : typeof (input as { goal?: unknown }).goal === 'string' ? (input as { goal: string }).goal : undefined)
      : undefined
    const actorId = typeof row['agent'] === 'string' ? row['agent'] : undefined
    const actor = actorId === undefined ? undefined : peopleMap.get(actorId)
    out.push({
      id, title, goalId, actorName: actorId === undefined ? '' : (actor?.name ?? actorId), actorId,
      ...(actor?.avatar === undefined ? {} : { actorAvatar: actor.avatar }),
    })
  }
  return out
}

function parseGoalSessions(state: WorkspaceState, people: readonly GoalPersonOption[]): Readonly<Record<string, string>> {
  const agentIds = new Set(people.filter(p => p.kind === 'agent').map(p => p.id))
  const goalPreferredAgent = new Map<string, string>()
  for (const g of readKindItems(state, 'goal')) {
    const gid = typeof g['id'] === 'string' ? g['id'] : ''
    if (gid === '') continue
    const owner = typeof g['owner'] === 'string' && agentIds.has(g['owner']) ? g['owner'] : undefined
    const participant = Array.isArray(g['people'])
      ? (g['people'] as unknown[]).find((id): id is string => typeof id === 'string' && agentIds.has(id))
      : undefined
    const chosen = owner ?? participant
    if (chosen !== undefined) goalPreferredAgent.set(gid, chosen)
  }
  const out: Record<string, string> = {}
  const matchedPreferred = new Set<string>()
  for (const row of readKindItems(state, 'session')) {
    if (row['status'] === 'closed') continue
    const goalId = row['goal']
    const sessionId = row['sessionId']
    if (typeof goalId === 'string' && goalId !== '' && typeof sessionId === 'string' && sessionId !== '') {
      const preferred = goalPreferredAgent.get(goalId)
      if (preferred !== undefined && row['agent'] === preferred) {
        if (!matchedPreferred.has(goalId)) {
          out[goalId] = sessionId
          matchedPreferred.add(goalId)
        }
      } else if (out[goalId] === undefined) {
        out[goalId] = sessionId
      }
    }
  }
  return out
}

function viewerIdOf(state: WorkspaceState): string | undefined {
  for (const row of readKindItems(state, 'person')) {
    if (row['self'] === true && typeof row['id'] === 'string' && row['id'] !== '') return row['id']
  }
  return undefined
}

/**
 * Localize an activity text descriptor against the Goals dictionary when a matching key exists.
 * @param t - translator.
 * @param textObj - key and optional template parameters from `store.activity`.
 * @returns localized text or raw key fallback.
 */
export function formatActivityText(
  t: GoalsTranslate,
  textObj: { readonly key: string; readonly params?: Readonly<Record<string, string | number | boolean>> | undefined },
): string {
  const fullKey = `activity.${textObj.key}`
  if (!(fullKey in en)) return textObj.key
  if (textObj.params === undefined) return t(fullKey as GoalsKey)
  const params: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(textObj.params)) params[k] = typeof v === 'boolean' ? String(v) : v
  return t(fullKey as GoalsKey, params)
}

/**
 * Project auxiliary people, projects, tasks, approvals, and viewer/offline flags from `WorkspaceState`.
 * @param state - workspace store snapshot.
 * @returns auxiliary snapshot for {@link Goals}.
 */
export function auxOf(state: WorkspaceState): GoalsAux {
  const people = parsePeople(state)
  kit.syncAgentLooks(people)
  const peopleMap = new Map(people.map(person => [person.id, person]))
  const viewerId = viewerIdOf(state)
  const goalSessions = parseGoalSessions(state, people)
  return {
    people,
    projects: parseProjects(state),
    tasks: parseTasks(state),
    approvals: parseApprovals(state, peopleMap),
    ...(Object.keys(goalSessions).length === 0 ? {} : { goalSessions }),
    viewerOnly: readKindItems(state, 'person').some(row => row['self'] === true && row['spaceRole'] === 'guest'),
    offline: state.link === 'reconnecting' || state.link === 'closed',
    ...(viewerId === undefined ? {} : { viewerId }),
  }
}

/**
 * Combine an auxiliary store source with optional Host connection state and pending deep-link goal id.
 * @param source - base auxiliary source.
 * @param host - optional Host connection state source.
 * @param requested - requested goal id source.
 * @returns derived stable snapshot source.
 */
export function withAuxExtras(
  source: Source<GoalsAux>,
  host: Source<string | undefined> | undefined,
  requested: Source<string | undefined>,
): Source<GoalsAux> {
  let cache:
    | { readonly base: GoalsAux; readonly banner: boolean; readonly goalId: string | undefined; readonly value: GoalsAux }
    | undefined
  return {
    getSnapshot: () => {
      const base = source.getSnapshot()
      const hostState = host?.getSnapshot()
      const banner = hostState !== undefined && hostState !== 'connected'
      const goalId = requested.getSnapshot()
      if (!banner && goalId === undefined) return base
      if (cache?.base === base && cache.banner === banner && cache.goalId === goalId) return cache.value
      const value: GoalsAux = {
        ...base,
        ...(banner ? { hostBanner: true } : {}),
        ...(goalId === undefined ? {} : { requestedGoalId: goalId }),
      }
      cache = { base, banner, goalId, value }
      return value
    },
    subscribe: (listener) => {
      const stopSource = source.subscribe(listener)
      const stopHost = host === undefined ? undefined : host.subscribe(listener)
      const stopReq = requested.subscribe(listener)
      return () => { stopSource(); stopHost?.(); stopReq() }
    },
  }
}
