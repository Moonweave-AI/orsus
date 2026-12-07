/** First-use binding for Host-global organization page data in the local profile. */

import type { Context } from '@moonweaveai/cordis'
import { isLoopbackOnlyHost } from './local-owner.ts'
import type { VerifiedSpaceMember } from './index.ts'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'

/** Config value that opts into persistent binding to the local profile's first unambiguous Space. */
export const LOCAL_SPACE = '$local'

const bindingRecord = z.object({ spaceId: z.string().regex(/^\S+$/).refine(id => id !== LOCAL_SPACE) })
const bindingSpec = defineDomain({
  name: 'org_pages_space_binding',
  version: 1,
  tables: { binding: domainTable<string, z.infer<typeof bindingRecord>>(bindingRecord) },
})
const BINDING = 'local'
const BINDING_EVENTS = new Set(['space-created', 'member', 'member-role', 'space-restored'])

function candidate(ctx: Context, resolveOwner: (spaceId?: string) => VerifiedSpaceMember | undefined): string | undefined {
  const direct = resolveOwner()
  if (direct !== undefined) return direct.spaceId
  const spaces = ctx.spaceRegistry.listSpaces().filter(space => !space.deleted && space.lifecycle === 'active' && !space.archived)
  const only = spaces.length === 1 ? spaces[0]?.id : undefined
  if (only === undefined || resolveOwner(only)?.spaceId !== only) return undefined
  return only
}

async function bind(
  ctx: Context, domain: Domain<typeof bindingSpec>, resolveOwner: (spaceId?: string) => VerifiedSpaceMember | undefined,
): Promise<string | undefined> {
  const previous = domain.table('binding').get(BINDING)
  if (previous !== undefined && resolveOwner(previous.spaceId)?.spaceId === previous.spaceId) return previous.spaceId
  const next = candidate(ctx, resolveOwner)
  if (next === undefined) return undefined
  return domain.transaction((tx) => {
    const table = tx.table('binding')
    const current = table.get(BINDING)
    if (current !== undefined && resolveOwner(current.spaceId)?.spaceId === current.spaceId) return current.spaceId
    const spaceId = isLoopbackOnlyHost(ctx) ? candidate(ctx, resolveOwner) : undefined
    if (spaceId !== undefined) table.put(BINDING, { spaceId })
    return spaceId
  })
}

interface BoundSpaceController {
  readonly setActiveSpace: (spaceId: string) => Promise<VerifiedSpaceMember | undefined>
  readonly clearActiveSpace: () => void
}

/** Controller used until the persisted binding opens; it selects no Space. */
const UNBOUND_CONTROLLER: BoundSpaceController = {
  setActiveSpace: () => Promise.resolve(undefined),
  clearActiveSpace: () => {},
}

/**
 * Mount the protected pages after the local owner can attest one durable Space binding.
 * Supports switching the active bound Space to another authorized Space owned by the current local or account owner.
 * @param ctx - Host plugin context with the local owner resolver and storage configured.
 * @param mount - page plugins to attach once the binding is durable or updated.
 * @param clear - clears the active binding when the local or account owner signs out.
 * @returns controller for switching or clearing the active Space once storage opens.
 */
async function bindLocalSpace(
  ctx: Context,
  mount: (scope: Context, spaceId: string) => void | Promise<void>,
  clear: (scope: Context) => void,
): Promise<BoundSpaceController> {
  let controller = UNBOUND_CONTROLLER
  const scope = ctx.inject(['spaceRegistry', 'connection', 'storageDomain'], async (local) => {
    if (!isLoopbackOnlyHost(local)) throw new Error('Local organization pages require a loopback-only Host.')
    const domain = await local.storageDomain.open(bindingSpec)
    let boundSpaceId: string | undefined
    let closing = false
    let pending = Promise.resolve()

    // A call, so teardown during an await is re-read rather than narrowed away.
    const isClosing = (): boolean => closing
    const resolveOwner = (spaceId?: string): VerifiedSpaceMember | undefined =>
      local.get('resolveLocalSpaceOwner', false)?.(spaceId)

    const refresh = (): Promise<void> => {
      const next = pending.then(async () => {
        if (closing || !isLoopbackOnlyHost(local)) return
        if (boundSpaceId !== undefined && resolveOwner(boundSpaceId)?.spaceId === boundSpaceId) return
        const spaceId = await bind(local, domain, id => resolveOwner(id))
        if (isClosing() || spaceId === undefined || resolveOwner(spaceId)?.spaceId !== spaceId) return
        boundSpaceId = spaceId
        await mount(local, spaceId)
      })
      pending = next.catch((error: unknown) => { local.logger.error('Could not bind the local organization pages.', error) })
      return next
    }

    controller = {
      setActiveSpace: async (spaceId: string): Promise<VerifiedSpaceMember | undefined> => {
        if (closing || !isLoopbackOnlyHost(local) || spaceId === LOCAL_SPACE || !/^\S+$/.test(spaceId)) return undefined
        const resolved = resolveOwner(spaceId)
        if (resolved?.spaceId !== spaceId) return undefined
        await domain.transaction((tx) => {
          tx.table('binding').put(BINDING, { spaceId })
        })
        if (isClosing()) return undefined
        boundSpaceId = spaceId
        await mount(local, spaceId)
        return resolved
      },
      clearActiveSpace: (): void => {
        if (closing) return
        boundSpaceId = undefined
        clear(local)
      },
    }

    local.effect(() => {
      const stop = local.on('space/changed', ({ reason }) => {
        if (BINDING_EVENTS.has(reason)) void refresh()
      })
      return async () => {
        closing = true
        stop()
        await pending
        await domain.close()
      }
    }, 'organization pages: persisted local Space')
    await refresh()
  })
  await scope.await()
  return controller
}

/** Verified membership of the Space selected for this Host's organization services. */
export interface LocalOrganizationSpace {
  /** @returns the current local owner when the stored Space still permits the binding. */
  readOwner(): VerifiedSpaceMember | undefined
  /**
   * Switch the active local organization Space to another authorized Space.
   * @param spaceId - active Space id to bind.
   * @returns the verified owner identity of that Space, or undefined if unauthorized.
   */
  setActiveSpace?(spaceId: string): Promise<VerifiedSpaceMember | undefined>
  /** Clear the active Space binding without deleting stored Spaces (for example on sign-out). */
  clearActiveSpace?(): void
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Local-only organization scope, available while the profile enables first-use binding. */
    localOrganizationSpace: LocalOrganizationSpace
    /** Space whose local organization controllers are ready to accept member calls. */
    organizationPagesSpace: string
  }
}

/**
 * Persist the active authorized Space and expose its live owner to organization services.
 * @param ctx - local profile Host with storage, Space registry and the local-owner policy.
 */
export async function mountLocalOrganizationSpace(ctx: Context): Promise<void> {
  let bound: string | undefined
  let disposed = false
  let controller = UNBOUND_CONTROLLER
  ctx.provide('organizationPagesSpace')
  const publishPagesSpace = (spaceId: string | undefined): void => {
    if (disposed) return
    bound = spaceId
    ctx.set('organizationPagesSpace', spaceId)
  }
  ctx.effect(() => () => {
    disposed = true
    bound = undefined
  }, 'organization pages: active Space provider')
  ctx.provide('localOrganizationSpace', {
    readOwner: () => bound === undefined || !isLoopbackOnlyHost(ctx) ? undefined : ctx.get('resolveLocalSpaceOwner')?.(bound),
    setActiveSpace: spaceId => controller.setActiveSpace(spaceId),
    clearActiveSpace: () => { controller.clearActiveSpace() },
  })
  controller = await bindLocalSpace(ctx, (scope, spaceId) => {
    publishPagesSpace(spaceId)
    scope.emit('space/changed', { spaceId, reason: 'local-organization-bound' })
  }, (scope) => {
    publishPagesSpace(undefined)
    scope.emit('space/changed', { spaceId: '', reason: 'local-organization-bound' })
  })
}

/**
 * Resolve the current organization owner for an owner-only action or addressed delivery.
 * @param ctx - requesting Host.
 * @param configured - explicit principal or the local profile's binding.
 * @returns principal authorized by the profile.
 */
export function organizationOwner(ctx: Context, configured: string): string {
  if (configured !== LOCAL_SPACE) return configured
  const owner = ctx.get('localOrganizationSpace')?.readOwner()
  if (owner === undefined) throw new Error('The local organization requires its active Space owner.')
  return owner.principalId
}

/**
 * Resolve the Space receiving persona pages for a hire.
 * @param ctx - workforce Host.
 * @param configured - explicit Space or the local profile's binding.
 * @returns the active destination Space.
 */
export function organizationSpace(ctx: Context, configured: string): string {
  if (configured !== LOCAL_SPACE) return configured
  const owner = ctx.get('localOrganizationSpace')?.readOwner()
  if (owner === undefined) throw new Error('The local organization requires its active Space owner.')
  return owner.spaceId
}
