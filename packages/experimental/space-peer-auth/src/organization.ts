/** First-use binding for Host-global organization page data in the local profile. */

import type { Context } from '@moonweaveai/cordis'
import { isLoopbackOnlyHost } from './local-owner.ts'
import type { VerifiedSpaceMember } from './index.ts'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/dsh-storage-domain'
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
  const spaces = ctx.spaceRegistry.listSpaces().filter(space => space.lifecycle === 'active' && !space.archived)
  const only = spaces.length === 1 ? spaces[0]?.id : undefined
  if (only === undefined || resolveOwner()?.spaceId !== only) return undefined
  return only
}

async function bind(
  ctx: Context, domain: Domain<typeof bindingSpec>, resolveOwner: (spaceId?: string) => VerifiedSpaceMember | undefined,
): Promise<string | undefined> {
  const previous = domain.table('binding').get(BINDING)
  if (previous !== undefined) return previous.spaceId
  if (candidate(ctx, resolveOwner) === undefined) return undefined
  return domain.transaction((tx) => {
    const table = tx.table('binding')
    const current = table.get(BINDING)
    if (current !== undefined) return current.spaceId
    const spaceId = isLoopbackOnlyHost(ctx) ? candidate(ctx, resolveOwner) : undefined
    if (spaceId !== undefined) table.put(BINDING, { spaceId })
    return spaceId
  })
}

/**
 * Mount the protected pages after the local owner can attest one durable Space binding.
 * The first write requires exactly one active Space. Later loads only consider the saved Space.
 * @param ctx - Host plugin context with the local owner resolver and storage configured.
 * @param mount - page plugins to attach once the binding is durable.
 * @returns once storage opens and the first candidate has been resolved.
 */
async function bindLocalSpace(
  ctx: Context, mount: (scope: Context, spaceId: string) => void | Promise<void>,
): Promise<void> {
  const scope = ctx.inject(['resolveLocalSpaceOwner', 'spaceRegistry', 'connection', 'storageDomain'], async (local) => {
    if (!isLoopbackOnlyHost(local)) throw new Error('Local organization pages require a loopback-only Host.')
    const domain = await local.storageDomain.open(bindingSpec)
    let completed = false
    let closing = false
    let pending = Promise.resolve()

    // A call, so teardown during an await is re-read rather than narrowed away.
    const isClosing = (): boolean => closing

    const refresh = (): Promise<void> => {
      const next = pending.then(async () => {
        if (closing || completed || !isLoopbackOnlyHost(local)) return
        const spaceId = await bind(local, domain, spaceId => local.resolveLocalSpaceOwner(spaceId))
        if (isClosing() || spaceId === undefined || local.resolveLocalSpaceOwner(spaceId)?.spaceId !== spaceId) return
        await mount(local, spaceId)
        if (isClosing()) return
        completed = true
      })
      pending = next.catch((error: unknown) => { local.logger.error('Could not bind the local organization pages.', error) })
      return next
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
}

/** Verified membership of the Space selected for this Host's organization services. */
export interface LocalOrganizationSpace {
  /** @returns the current local owner when the stored Space still permits the binding. */
  readOwner(): VerifiedSpaceMember | undefined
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
 * Persist the first authorized Space and expose its live owner to organization services.
 * @param ctx - local profile Host with storage, Space registry and the local-owner policy.
 */
export async function mountLocalOrganizationSpace(ctx: Context): Promise<void> {
  let bound: string | undefined
  ctx.provide('localOrganizationSpace', {
    readOwner: () => bound === undefined || !isLoopbackOnlyHost(ctx) ? undefined : ctx.get('resolveLocalSpaceOwner')?.(bound),
  })
  await bindLocalSpace(ctx, (scope, spaceId) => {
    bound = spaceId
    scope.emit('space/changed', { spaceId, reason: 'local-organization-bound' })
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
