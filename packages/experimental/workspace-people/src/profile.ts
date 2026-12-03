/**
 * The profile fields of a person (`about`, `avatar`, `title`, `email`, `duties`) and how an action writes them.
 * @module @moonweaveai/dsh-experimental-workspace-people/profile
 */

import { z } from 'zod'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { dutySchema, type DutyRecord } from './schema.ts'
import type { PeopleDomain } from './support.ts'

/** Input fields every action that sets a profile accepts. An empty string or list clears the field. */
export const profileInputShape = {
  about: z.string().max(2000).optional(),
  avatar: z.string().max(32).optional(),
  title: z.string().max(80).optional(),
  duties: z.array(dutySchema).max(50).optional(),
}

/** Same as {@link profileInputShape} plus the email, which only a member profile edits. */
export const memberProfileInputShape = { ...profileInputShape, email: z.email().or(z.literal('')).optional() }

/** Profile fields an action sets; an absent field is unchanged and an empty one is cleared. */
export interface ProfilePatch {
  readonly about?: string | undefined
  readonly avatar?: string | undefined
  readonly title?: string | undefined
  readonly email?: string | undefined
  readonly duties?: readonly DutyRecord[] | undefined
}

const KEYS = ['about', 'avatar', 'title', 'email', 'duties'] as const

/**
 * Pick the profile fields out of an action input.
 * @param input - validated input; fields that are not profile fields are ignored.
 * @returns the patch, with only the defined fields.
 */
export function profilePatchOf(input: ProfilePatch): ProfilePatch {
  return Object.fromEntries(KEYS.flatMap(key => input[key] === undefined ? [] : [[key, input[key]]]))
}

const INTERNAL_PROFILE_KEYS: ReadonlySet<string> = new Set(['autonomy', 'agentsPerm', 'createdBy', 'paused'])

/**
 * Entity fields the profile adds to a person.
 * @param domain - the people storage domain.
 * @param id - person id.
 * @returns the stored fields, none for a person without a profile.
 */
export function profileFields(domain: PeopleDomain, id: string): Record<string, JsonValue> {
  const entries: [string, JsonValue | undefined][] = Object.entries(domain.table('profile').get(id) ?? {})
  return Object.fromEntries(
    entries.filter((entry): entry is [string, JsonValue] => entry[1] !== undefined && !INTERNAL_PROFILE_KEYS.has(entry[0])),
  )
}

/**
 * Merge a patch into the stored profile.
 * @param domain - the people storage domain.
 * @param id - person id.
 * @param patch - fields to set or clear.
 * @returns after the row is written; a profile left without fields is deleted.
 */
export function writeProfile(domain: PeopleDomain, id: string, patch: ProfilePatch & {
  readonly autonomy?: 'ask' | 'auto' | 'full' | undefined
  readonly agentsPerm?: 'read' | 'ask' | 'write' | undefined
  readonly createdBy?: string | undefined
  readonly paused?: boolean | undefined
}): Promise<void> {
  return domain.transaction((tx) => {
    const merged = { ...tx.table('profile').get(id), ...patch }
    const kept = Object.fromEntries(Object.entries(merged).filter(([, value]) => {
      if (value === undefined || value === '') return false
      if (Array.isArray(value) && value.length === 0) return false
      return true
    }))
    if (Object.keys(kept).length === 0) tx.table('profile').delete(id)
    else tx.table('profile').put(id, kept)
  })
}

/**
 * The patch that restores the profile fields a patch changes.
 * @param domain - the people storage domain.
 * @param id - person id.
 * @param patch - the patch about to be written.
 * @returns the stored value of each patched field, or its empty value.
 */
export function priorProfile(domain: PeopleDomain, id: string, patch: ProfilePatch): Record<string, JsonValue> {
  const stored: Record<string, JsonValue | undefined> = { ...domain.table('profile').get(id) }
  return Object.fromEntries(Object.keys(patch).map(key => [key, stored[key] ?? (key === 'duties' ? [] : '')]))
}
