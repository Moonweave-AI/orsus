/**
 * Team and objective choices for project links. Organization features are
 * optional profile entries, so their Remote namespaces are read structurally.
 */
import type { ProjectObjectiveId, ProjectTeamId } from '@moonweaveai/cantilune-space/types'
import type { RemoteFailure, RemoteResult } from '@moonweaveai/cantilune-typert-protocol'

/** One selectable team or objective. */
export interface ProjectLinkChoice<Id extends string> {
  readonly id: Id
  readonly label: string
}

/** Choices of one provider: not installed, refused, or readable. */
export type ProjectLinkList<Id extends string> =
  | { readonly state: 'absent' }
  | { readonly state: 'failed'; readonly message: string }
  | { readonly state: 'ready'; readonly items: readonly ProjectLinkChoice<Id>[] }

/** The current viewer's team and objective choices. */
export interface ProjectLinks {
  readonly teams: ProjectLinkList<ProjectTeamId>
  readonly objectives: ProjectLinkList<ProjectObjectiveId>
}

/** A refused new link, as the copy to show and the id it names. */
export interface ProjectLinkRefusal {
  readonly key: 'work.links.unknownTeam' | 'work.links.unknownObjective'
    | 'work.links.uncheckedTeam' | 'work.links.uncheckedObjective'
  readonly id: string
}

/**
 * Recognize a Host refusal of a new project link.
 * @param error - failed project command.
 * @returns the localized copy reference, or undefined for any other failure.
 */
export function projectLinkRefusal(error: RemoteFailure): ProjectLinkRefusal | undefined {
  if (!isLinkFailure(error)) return undefined
  const team = error.details.link === 'team'
  const key = error.code === 'space-project-link/unknown'
    ? team ? 'work.links.unknownTeam' : 'work.links.unknownObjective'
    : team ? 'work.links.uncheckedTeam' : 'work.links.uncheckedObjective'
  return { key, id: error.details.linkId }
}

function isLinkFailure(error: RemoteFailure): error is Extract<RemoteFailure,
  { readonly code: 'space-project-link/unknown' | 'space-project-link/unverifiable' }> {
  return error.code === 'space-project-link/unknown' || error.code === 'space-project-link/unverifiable'
}

/** Reads the choices with the current member identity. */
export type ProjectLinkReader = (signal: AbortSignal) => Promise<ProjectLinks>

/** The organization chart members that name teams. */
interface ChartRemote {
  getChart(signal: AbortSignal): Promise<RemoteResult<{
    readonly circles: readonly { readonly id: string; readonly name: string; readonly archivedAt?: unknown }[]
  }>>
}

/** One node of the objective tree. */
interface ObjectiveNode {
  readonly id: string
  readonly title: string
  readonly children: readonly ObjectiveNode[]
}

/** The objective tree members that name objectives. */
interface GoalsRemote {
  getTree(signal: AbortSignal): Promise<RemoteResult<{ readonly roots: readonly ObjectiveNode[] }>>
}

async function readList<Remote, Value, Id extends string>(remote: Remote | undefined,
  read: (remote: Remote) => Promise<RemoteResult<Value>>,
  choices: (value: Value) => readonly ProjectLinkChoice<Id>[]): Promise<ProjectLinkList<Id>> {
  if (remote === undefined) return { state: 'absent' }
  try {
    const result = await read(remote)
    return result.ok ? { state: 'ready', items: choices(result.value) } : { state: 'failed', message: result.error.message }
  } catch (error) {
    return { state: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}

function objectiveChoices(nodes: readonly ObjectiveNode[]): ProjectLinkChoice<ProjectObjectiveId>[] {
  return nodes.flatMap(node => [{ id: node.id as ProjectObjectiveId, label: node.title }, ...objectiveChoices(node.children)])
}

/** The part of the workspace store that lists goals. */
interface GoalStore {
  load(kind: 'goal'): Promise<void>
  view(kind: 'goal'): {
    readonly status: string
    readonly error?: { readonly message: string }
    readonly items: readonly { readonly id: string; readonly title: string; readonly archived?: true; readonly trashedAt?: number }[]
  }
}

/**
 * Read the goal choices from the workspace store.
 * @param store - the `workspaceStore` service when the Web Client provides it.
 * @returns an objective tree source, or undefined without a store.
 * Reading rejects with the store failure message when the `goal` kind could not be loaded.
 */
export function goalTreeOf(store: unknown): GoalsRemote | undefined {
  if (store === undefined) return undefined
  const goals = store as GoalStore
  return {
    async getTree() {
      await goals.load('goal')
      const view = goals.view('goal')
      if (view.status === 'error') throw new Error(view.error?.message ?? view.status)
      const roots = view.items.filter(goal => goal.archived !== true && goal.trashedAt === undefined)
        .map(goal => ({ id: goal.id, title: goal.title, children: [] }))
      return { ok: true as const, value: { roots } }
    },
  }
}

/**
 * Bind the choice reader to the optional organization namespaces.
 * @param chart - the `orgChart` namespace when its plugin is installed.
 * @param goals - the objective tree source when the Goals plugin is installed; see {@link goalTreeOf}.
 * @returns a reader that reports each provider independently.
 */
export function createProjectLinkReader(chart: () => unknown, goals: () => unknown): ProjectLinkReader {
  return async (signal) => {
    const [teams, objectives] = await Promise.all([
      readList(chart() as ChartRemote | undefined, remote => remote.getChart(signal),
        value => value.circles.filter(circle => circle.archivedAt === undefined)
          .map(circle => ({ id: circle.id as ProjectTeamId, label: circle.name }))),
      readList(goals() as GoalsRemote | undefined, remote => remote.getTree(signal),
        value => objectiveChoices(value.roots)),
    ])
    return { teams, objectives }
  }
}
