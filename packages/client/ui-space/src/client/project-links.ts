/**
 * Team and objective choices for project links. Organization features are
 * optional profile entries, so their Remote namespaces are read structurally.
 */
import type { ProjectObjectiveId, ProjectTeamId } from '@moonweaveai/dsh-space/types'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'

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

/**
 * Bind the choice reader to the optional organization namespaces.
 * @param chart - the `orgChart` namespace when its plugin is installed.
 * @param goals - the `goalsPage` namespace when its plugin is installed.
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
