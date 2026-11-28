/** Identity of everything the organization drawers show, as side-peek ids. */

import { brandString } from '@moonweaveai/dsh-brand'
import type { PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import { assertNever } from '@moonweaveai/dsh-util-values'

/** One drawer. Creation drawers carry an optional preselected parent. */
export type OrgEntity =
  | { readonly type: 'team'; readonly id: string }
  | { readonly type: 'new-team'; readonly parentId?: string }
  | { readonly type: 'role'; readonly id: string }
  | { readonly type: 'new-role'; readonly teamId?: string }
  | { readonly type: 'member'; readonly id: string }
  | { readonly type: 'invite' }

/**
 * Encode an entity as a peek id.
 * @param entity - drawer to identify.
 * @returns the id, `type:reference`.
 */
export function entityId(entity: OrgEntity): PeekId {
  let reference: string
  switch (entity.type) {
    case 'team':
    case 'role':
    case 'member': reference = entity.id; break
    case 'new-team': reference = entity.parentId ?? ''; break
    case 'new-role': reference = entity.teamId ?? ''; break
    case 'invite': reference = ''; break
    /* v8 ignore next -- closed-union backstop. */
    default: return assertNever(entity)
  }
  return brandString<PeekId>(`${entity.type}:${reference}`)
}

/**
 * Decode a peek id.
 * @param id - id produced by {@link entityId}.
 * @returns the entity, or `undefined` for a malformed id.
 */
export function readEntityId(id: PeekId): OrgEntity | undefined {
  const separator = id.indexOf(':')
  if (separator < 0) return undefined
  const type = id.slice(0, separator)
  const reference = id.slice(separator + 1)
  if (type === 'invite') return { type }
  if (type === 'new-team') return reference === '' ? { type } : { type, parentId: reference }
  if (type === 'new-role') return reference === '' ? { type } : { type, teamId: reference }
  if ((type === 'team' || type === 'role' || type === 'member') && reference !== '') return { type, id: reference }
  return undefined
}
