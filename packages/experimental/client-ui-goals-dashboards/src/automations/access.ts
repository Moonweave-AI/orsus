/** Space membership and page access for the automation editor. Caller identity comes only from the invocation. */

import type { Context } from '@moonweaveai/cordis'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { forbidden, unauthenticated } from './failures.ts'

const HUMAN_KINDS: readonly string[] = ['local-user', 'account']

/** A page the caller can read, or why it is not offered. */
export type PageAccess =
  | { readonly access: 'missing' }
  | { readonly access: 'denied' }
  | { readonly access: 'visible'; readonly id: string; readonly title: string }

/**
 * Require an active human member of the editor's Space. Agents are refused.
 * @param ctx - Host context with the invocation, the member proof, and the Space registry.
 * @param spaceId - Space this editor serves.
 * @returns the verified member.
 */
export function requireMember(ctx: Context, spaceId: string): VerifiedSpaceMember {
  const invocation = ctx.invocation
  if (invocation === undefined) throw unauthenticated('missing-invocation')
  const member = ctx.verifiedSpaceMember(invocation.peer)
  if (member === undefined) throw unauthenticated('missing-member')
  if (member.spaceId !== spaceId) throw forbidden('space')
  const active = ctx.spaceRegistry.listMembers(member.spaceId)
    .some(row => row.principalId === member.principalId && row.status === 'active')
  if (!active) throw forbidden('inactive-member')
  const principal = ctx.spaceRegistry.getPrincipal(member.principalId)
  if (principal === undefined || !HUMAN_KINDS.includes(principal.kind)) throw forbidden('principal-kind')
  return member
}

/**
 * Classify one page for a principal. A page in another Space, an inactive page, and a missing page are the same result.
 * @param ctx - Host context.
 * @param spaceId - the editor's Space.
 * @param principalId - the principal whose read access is checked.
 * @param pageId - page id.
 * @returns missing, denied, or the page title.
 */
export function pageAccess(ctx: Context, spaceId: string, principalId: string, pageId: string): PageAccess {
  const page = ctx.spaceRegistry.getPage(pageId)
  if (page === undefined || page.spaceId !== spaceId || page.lifecycle !== 'active') return { access: 'missing' }
  if (!can(ctx, page.id, principalId, 'read')) return { access: 'denied' }
  return { access: 'visible', id: page.id, title: page.title }
}

/**
 * Whether a principal can write a page now.
 * @param ctx - Host context.
 * @param pageId - page id.
 * @param principalId - principal id.
 * @returns true when the registry currently allows the write.
 */
export function canWrite(ctx: Context, pageId: string, principalId: string): boolean {
  return can(ctx, pageId, principalId, 'write')
}

/**
 * Readable active pages in the Space, with the caller's current write bit.
 * @param ctx - Host context.
 * @param member - the caller.
 * @param limit - most pages to return after pinned scope pages are kept.
 * @param pinned - scope page ids that stay in the list even when they sort past the limit.
 * @returns page options.
 */
export function samplePages(
  ctx: Context, member: VerifiedSpaceMember, limit: number, pinned: ReadonlySet<string>,
): readonly { readonly id: string; readonly title: string; readonly canWrite: boolean }[] {
  const pages = ctx.spaceRegistry.listPages(member.spaceId)
    .flatMap((page) => {
      const access = pageAccess(ctx, member.spaceId, member.principalId, page.id)
      if (access.access !== 'visible') return []
      return [{ id: access.id, title: access.title, canWrite: canWrite(ctx, access.id, member.principalId) }]
    })
    .sort((left, right) => left.title.localeCompare(right.title) || left.id.localeCompare(right.id))
  const kept = pages.filter(page => pinned.has(page.id))
  const rest = pages.filter(page => !pinned.has(page.id)).slice(0, Math.max(0, limit - kept.length))
  return [...kept, ...rest]
}

function can(ctx: Context, pageId: string, principalId: string, action: 'read' | 'write'): boolean {
  try {
    ctx.spaceRegistry.assertPageAction(pageId, principalId, action)
    return true
  } catch (error: unknown) {
    const code = spaceCode(error)
    if (code === 'page/forbidden' || code === 'page/not-found' || code === 'forbidden') return false
    throw error
  }
}

function spaceCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('name' in error)) return undefined
  if (error.name !== 'SpaceStateError' || !('code' in error) || typeof error.code !== 'string') return undefined
  return error.code
}
