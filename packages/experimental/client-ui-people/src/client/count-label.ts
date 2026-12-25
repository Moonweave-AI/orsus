/** Count phrases of the People surfaces with a singular dictionary variant. */
import type { PeopleT } from './locales.ts'

/** Dictionary keys of plural count phrases; each also defines a `.one` key for exactly one item. */
export type CountPhrase = 'count.teams' | 'count.agents' | 'count.people' | 'count.roles' | 'roster.paused' | 'teams.memberCount'

/**
 * Format a count phrase, using its `.one` dictionary key for exactly one item.
 * @param t - People translator.
 * @param phrase - dictionary key of the plural phrase.
 * @param count - number of items.
 * @returns the localized phrase.
 */
export function formatCount(t: PeopleT, phrase: CountPhrase, count: number): string {
  return t(count === 1 ? `${phrase}.one` : phrase, { count })
}
