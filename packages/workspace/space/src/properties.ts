/**
 * Member property values: the `member` property type stores a list of {@link SpaceMemberRef} as canonical JSON text in
 * the existing property value record, so a person field points at a human or a resident agent through one code path.
 * The legacy `$assigneeAgentId` page field is read through {@link legacyAssigneeMembers} and is never migrated.
 *
 * @module
 */

import { z } from 'zod'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import type { MemberFilter } from './view-config.ts'

/** Identifier of a resident agent; the same brand name as the resident package so values are interchangeable. */
export type SpaceResidentId = Branded<'ResidentId'>

/**
 * Reference to a member of the organization, human or resident agent. Structurally identical to `MemberRef` of the
 * resident package, which this package cannot import; a value of either type is assignable to the other.
 */
export type SpaceMemberRef =
  | { readonly kind: 'human'; readonly principal: string }
  | { readonly kind: 'agent'; readonly resident: SpaceResidentId }

/** Group key of rows whose member property is empty. */
export const UNASSIGNED_MEMBER_KEY = 'unassigned'

const nonEmpty = z.string().min(1)

const memberRef: z.ZodType<SpaceMemberRef> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('human'), principal: nonEmpty }),
  z.strictObject({ kind: z.literal('agent'), resident: nonEmpty.transform(value => brandString<SpaceResidentId>(value)) }),
])

/**
 * Stable string identity of a member: `human:<principal>` or `agent:<resident>`.
 * @param ref - member reference.
 * @returns a key that differs between a human and an agent with equal ids.
 */
export function memberRefKey(ref: SpaceMemberRef): string {
  return ref.kind === 'human' ? `human:${ref.principal}` : `agent:${ref.resident}`
}

type Decoded = { readonly refs: readonly SpaceMemberRef[]; readonly problem: null } | { readonly refs: null; readonly problem: string }

function decode(text: string, multiple: boolean): Decoded {
  if (text === '') return { refs: [], problem: null }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    return { refs: null, problem: `member value is not JSON: ${String(error)}` }
  }
  const parsed = z.array(memberRef).safeParse(json)
  if (!parsed.success) return { refs: null, problem: 'member value must be a list of { kind: "human", principal } or { kind: "agent", resident }' }
  const keys = parsed.data.map(memberRefKey)
  if (new Set(keys).size !== keys.length) return { refs: null, problem: 'member value lists the same member twice' }
  if (!multiple && keys.length > 1) return { refs: null, problem: 'this member property admits one member' }
  return { refs: parsed.data, problem: null }
}

/**
 * Check stored member property text without throwing.
 * @param text - stored text; an empty string is an empty value.
 * @param multiple - whether the definition admits more than one member.
 * @returns the reason the text is not a valid value, or null when it is valid.
 */
export function memberValueProblem(text: string, multiple: boolean): string | null {
  return decode(text, multiple).problem
}

/**
 * Read stored member property text.
 * @param text - stored text, or null when no value was stored.
 * @returns the members in stored order; empty for a missing, empty, or invalid value.
 */
export function parseMemberValue(text: string | null): readonly SpaceMemberRef[] {
  return text === null ? [] : decode(text, true).refs ?? []
}

/**
 * Produce the canonical stored text of a member value.
 * @param refs - members in display order.
 * @returns an empty string for no members, otherwise compact JSON.
 */
export function formatMemberValue(refs: readonly SpaceMemberRef[]): string {
  return refs.length === 0 ? '' : JSON.stringify(refs)
}

/**
 * Present the legacy `$assigneeAgentId` page field as a member value.
 * @param assigneeAgentId - the stored field, or null when the page has no agent assignee.
 * @returns zero or one agent member.
 */
export function legacyAssigneeMembers(assigneeAgentId: string | null): readonly SpaceMemberRef[] {
  return assigneeAgentId === null ? [] : [{ kind: 'agent', resident: brandString<SpaceResidentId>(assigneeAgentId) }]
}

/**
 * Group keys of a row, shared by every member kind.
 * @param refs - members of the row.
 * @returns each member key, or {@link UNASSIGNED_MEMBER_KEY} when the row has none.
 */
export function memberGroupKeys(refs: readonly SpaceMemberRef[]): readonly string[] {
  return refs.length === 0 ? [UNASSIGNED_MEMBER_KEY] : refs.map(memberRefKey)
}

/**
 * Apply a view member filter to one member.
 * @param filter - workload or activity member filter.
 * @param ref - member to test.
 * @returns true when the filter includes the member; `selected` ids match a member key or its bare id.
 */
export function matchesMemberFilter(filter: MemberFilter, ref: SpaceMemberRef): boolean {
  if (filter.kind === 'all') return true
  if (filter.kind === 'humans') return ref.kind === 'human'
  if (filter.kind === 'agents') return ref.kind === 'agent'
  const bare = ref.kind === 'human' ? ref.principal : ref.resident
  return filter.memberIds.includes(memberRefKey(ref)) || filter.memberIds.includes(bare)
}
