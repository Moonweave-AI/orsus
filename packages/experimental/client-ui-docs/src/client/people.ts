/**
 * Lookup of the members and agents a page names, and relative time text.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/people
 */

import { relativeTimeFormat, type kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { Person } from './types.ts'

/**
 * Find a person by id.
 * @param people - the Space's members and agents.
 * @param id - principal id.
 * @returns the person, or a stand-in named by the id when the Space does not list them.
 */
export function personOf(people: readonly Person[], id: string): Person {
  return people.find(person => person.id === id) ?? { id, name: id, kind: id.startsWith('agent') ? 'agent' : 'human', self: false }
}

/**
 * The options of a person picker.
 * @param people - the Space's members and agents.
 * @returns one option per person.
 */
export function pickerItems(people: readonly Person[]): kit.PersonPickerItem[] {
  return people.map(p => ({
    id: p.id,
    name: p.name,
    kind: p.kind,
    ...p.avatar === undefined ? {} : { avatar: p.avatar },
    ...p.kind === 'agent' && p.online !== undefined ? { online: p.online } : {},
  }))
}

/**
 * Describe a past instant relative to now.
 * @param locale - BCP 47 tag.
 * @param at - epoch milliseconds.
 * @param now - epoch milliseconds.
 * @returns text such as "12 minutes ago".
 */
export function ago(locale: string, at: number, now: number): string {
  const format = relativeTimeFormat(locale)
  const seconds = Math.round((at - now) / 1000)
  const steps: readonly [Intl.RelativeTimeFormatUnit, number][] = [['day', 86_400], ['hour', 3600], ['minute', 60]]
  for (const [unit, size] of steps) if (Math.abs(seconds) >= size) return format(Math.round(seconds / size), unit)
  return format(Math.min(0, seconds), 'second')
}
