/** Count phrases of the Agent Team surfaces with a singular dictionary variant. */
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'

/** Dictionary keys of plural count phrases; each also defines a `.one` key for exactly one item. */
export type CountPhrase = 'count.members' | 'count.teams' | 'count.agents' | 'count.tasks' | 'count.activeRuns' | 'count.roles' | 'count.vacantRoles'

/**
 * Format a count phrase, using its `.one` dictionary key for exactly one item.
 * @param t - Agent Team translator.
 * @param phrase - dictionary key of the plural phrase.
 * @param count - number of items.
 * @returns the localized phrase.
 */
export function formatCount(t: TranslateNS<typeof NS>, phrase: CountPhrase, count: number): string {
  return t(count === 1 ? `${phrase}.one` : phrase, { count })
}
