/**
 * The JSON record a user model item stores as its memory statement, and the checks that guard what may be stored.
 * @module @moonweaveai/dsh-experimental-user-model/record
 */

import type { MemoryFact } from '@moonweaveai/dsh-experimental-memory'
import { z } from 'zod'
import { UserModelError } from './errors.ts'
import type { UserModelItem, UserModelKind } from './types.ts'

/** Scope name; memory entities of user model facts are `user-model/<kind>` and the fact entities list names the scope. */
export const SCOPE = 'user-model'

const weekday = z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])
const window = z.object({ days: z.array(weekday).readonly().optional(), start: z.string(), end: z.string() })
const rule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('topics'), topics: z.array(z.string()).readonly() }),
  z.object({ kind: z.literal('hours'), windows: z.array(window).readonly(), timeZone: z.string() }),
])
const base = { scope: z.literal(SCOPE), key: z.string() }

const record = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('preference'), value: z.string() }),
  z.object({
    ...base,
    kind: z.literal('routine'),
    category: z.enum(['sleep', 'work', 'commute', 'exercise', 'meals', 'social', 'errands', 'travel', 'leisure', 'other']),
    origin: z.enum(['calendar', 'activity']),
    description: z.string(),
    confirmedBy: z.string().optional(),
  }),
  z.object({ ...base, kind: z.literal('boundary'), rule, reason: z.string().optional() }),
])

/** The parsed statement of a user model fact. */
export type UserModelRecord = z.infer<typeof record>

/**
 * Memory entity under which one kind is stored.
 * @param kind - item kind.
 * @returns the `entity` value of facts of that kind.
 */
export function entityOf(kind: UserModelKind): string {
  return `${SCOPE}/${kind}`
}

/**
 * Whether a fact belongs to the user model scope.
 * @param fact - any memory fact.
 * @returns true when its entity names a user model kind.
 */
export function inScope(fact: MemoryFact): boolean {
  return fact.entity?.startsWith(`${SCOPE}/`) === true
}

/**
 * Serialize a record as a memory statement.
 * @param value - the record.
 * @returns JSON text.
 */
export function encode(value: UserModelRecord): string {
  return JSON.stringify(value)
}

function parse(fact: MemoryFact): UserModelRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(fact.statement)
  } catch (error: unknown) {
    throw new UserModelError(`user model: fact ${fact.id} is not valid JSON`, 'USER_MODEL_CORRUPT', { cause: error })
  }
  const result = record.safeParse(parsed)
  if (!result.success || fact.entity !== entityOf(result.data.kind) || fact.predicate !== result.data.key) {
    throw new UserModelError(`user model: fact ${fact.id} is not a valid user model record`, 'USER_MODEL_CORRUPT')
  }
  return result.data
}

/**
 * Serialize the confirmed form of a fact: a routine gains `confirmedBy`, other kinds are unchanged.
 * @param fact - a fact in the user model scope.
 * @param principal - the human who confirmed it.
 * @returns the statement of the verified copy.
 * @throws {UserModelError} `USER_MODEL_CORRUPT` when the fact does not parse.
 */
export function confirmedStatement(fact: MemoryFact, principal: string): string {
  const value = parse(fact)
  return encode(value.kind === 'routine' ? { ...value, confirmedBy: principal } : value)
}

/**
 * Parse a user model fact into an item.
 * @param fact - a fact in the user model scope.
 * @returns the item.
 * @throws {UserModelError} `USER_MODEL_CORRUPT` when the statement is not a valid record or disagrees with the fact's entity and predicate.
 */
export function decode(fact: MemoryFact): UserModelItem {
  const value = parse(fact)
  const common = { id: fact.id, key: value.key, trust: fact.trust, source: fact.source, validFrom: fact.validFrom }
  switch (value.kind) {
    case 'preference':
      return { ...common, kind: 'preference', value: value.value }
    case 'routine':
      return {
        ...common, kind: 'routine', category: value.category, origin: value.origin, description: value.description,
        ...value.confirmedBy === undefined ? {} : { confirmedBy: value.confirmedBy },
      }
    case 'boundary':
      return {
        ...common, kind: 'boundary',
        rule: value.rule.kind === 'topics'
          ? value.rule
          : { kind: 'hours', timeZone: value.rule.timeZone, windows: value.rule.windows.map(({ days, start, end }) => ({ ...days === undefined ? {} : { days }, start, end })) },
        ...value.reason === undefined ? {} : { reason: value.reason },
      }
  }
}

/**
 * Refuse text that names a subject the user model never infers.
 * @param texts - the key and description of an inferred routine.
 * @param terms - sensitive terms from configuration, lower case.
 * @throws {UserModelError} `USER_MODEL_SENSITIVE` when a term occurs as a whole word or phrase, ignoring case.
 */
export function assertNotSensitive(texts: readonly string[], terms: readonly string[]): void {
  const haystack = ` ${texts.join(' ').toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, ' ')} `
  for (const term of terms) {
    const needle = ` ${term.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
    if (haystack.includes(needle)) {
      throw new UserModelError(`user model: routines are never inferred about '${term}'; the owner may state a preference instead`, 'USER_MODEL_SENSITIVE')
    }
  }
}
