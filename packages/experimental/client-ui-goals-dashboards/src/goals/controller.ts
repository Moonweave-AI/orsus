/** Read-only adapter from the Host's objectives service to one explicitly configured Space. */
import { Context } from '@moonweaveai/cordis'
import type { ObjectiveNode } from '@moonweaveai/dsh-experimental-objectives'
import type {} from '@moonweaveai/dsh-experimental-space-peer-auth'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import type { GoalsNode, GoalsView } from './types.ts'

/** Goals configuration after validation. Objectives have no per-record Space identity. */
export interface GoalsConfig {
  /** Space whose verified members may read this Host's shared objectives. */
  readonly spaceId: string
}

/** Required deployment binding; an empty or whitespace-padded id is rejected at load. */
export const Config = z.object({ spaceId: z.string().pattern(/^\S+$/).required() })

/** Required Host services. */
export const inject = ['objectives', 'verifiedSpaceMember']

/** A separate Remote namespace avoids replacing the objectives Service Provider. */
export class GoalsController extends TypertRemoteService {
  static readonly inject = inject

  /**
   * @param ctx - Host with objectives and verified Space peer authentication.
   * @param config - validated Space binding.
   */
  constructor(ctx: Context, private readonly config: GoalsConfig) {
    super(ctx, 'goalsPage')
  }

  /**
   * Read goals only after rechecking the caller's current Space membership.
   * No bindings are refreshed and no records are changed by this call.
   * @param signal - cancels reads when the request ends.
   * @returns the north star and tree without binding definitions or history actors.
   * @throws RemoteError for missing authentication or a different Space.
   */
  @Remote
  async getTree(signal: AbortSignal): Promise<GoalsView> {
    signal.throwIfAborted()
    const invocation = this.ctx.invocation
    const member = invocation === undefined ? undefined : this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw new RemoteError('goals/unauthenticated', 'Sign in as a Space member.', {})
    if (member.spaceId !== this.config.spaceId) {
      throw new RemoteError('goals/forbidden', 'This Space cannot read these goals.', {})
    }
    const northStar = this.ctx.objectives.northStar()
    const roots = this.ctx.objectives.tree().map(node => project(node, signal))
    signal.throwIfAborted()
    return {
      roots,
      ...northStar === undefined ? {} : { northStar: { title: northStar.title, statement: northStar.statement } },
    }
  }
}

function project(node: ObjectiveNode, signal: AbortSignal): GoalsNode {
  signal.throwIfAborted()
  const { objective, progress, keyResults, children } = node
  return {
    id: objective.id, title: objective.title, owner: objective.owner, state: objective.state, progress,
    keyResults: keyResults.map(row => ({
      id: row.id, title: row.title, target: row.target, current: row.current, state: row.state, progress: row.progress,
      history: row.history.map(({ at, value, state }) => ({ at, value, state })),
    })),
    children: children.map(child => project(child, signal)),
  }
}
