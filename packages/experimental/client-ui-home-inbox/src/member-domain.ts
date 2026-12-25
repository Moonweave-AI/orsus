/** The parts both domains of this package share: each serves one entity per active human member, to that member only. */
import type { Context } from '@moonweaveai/cordis'
import {
  WorkspaceActionInvalid, type ActionDefinition, type ActionPlan, type EntityPage, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'

/**
 * Whether the domains serve the actor.
 * @param ctx - Host context holding the Space registry.
 * @param actor - caller of the domain.
 * @returns true for an active human member of the actor's Space.
 */
export function servesMember(ctx: Context, actor: WorkspaceActor): boolean {
  return actor.kind === 'human'
    && ctx.spaceRegistry.listMembers(actor.spaceId).some(row => row.principalId === actor.id && row.status === 'active')
}

/**
 * The list and read hooks of a kind with one entity per member.
 * @param ctx - Host context holding the Space registry.
 * @param entity - builds the caller's own entity.
 * @returns hooks that answer nothing about another member or to a non-member.
 */
export function memberReads(ctx: Context, entity: (actor: WorkspaceActor) => WorkspaceEntity): {
  readonly list: (actor: WorkspaceActor) => EntityPage
  readonly read: (id: string, actor: WorkspaceActor) => WorkspaceEntity | undefined
} {
  return {
    list: actor => ({ items: servesMember(ctx, actor) ? [entity(actor)] : [], nextCursor: null }),
    read: (id, actor) => id === actor.id && servesMember(ctx, actor) ? entity(actor) : undefined,
  }
}

/**
 * Register a routine Home action that only an active human member may plan.
 * @param ctx - Host context holding the workspace domain.
 * @returns the definer, whose result disposes the registration.
 */
export function memberActions(ctx: Context): <I, R>(
  name: string,
  summary: string,
  kind: string,
  input: ActionDefinition<I, R>['input'],
  plan: (input: I, actor: WorkspaceActor) => ActionPlan<R>,
) => () => void {
  return (name, summary, kind, input, plan) => ctx.workspaceDomain.registerAction(name, {
    authority: 'routine',
    area: 'home',
    kind,
    summary,
    input,
    plan: (value, actor) => {
      if (!servesMember(ctx, actor)) throw new WorkspaceActionInvalid({ key: 'home.not-a-member' })
      return plan(value, actor)
    },
  })
}
