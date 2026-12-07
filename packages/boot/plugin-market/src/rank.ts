/** Local ranking of an index's plugins against agent charters. */
import type { MarketIndex } from '@moonweaveai/cantilune-plugin-market-index'
import { searchTerms, variants } from './search.ts'
import type { MarketCharter, MarketRanking } from './types.ts'

/** Shortest term that counts as evidence; shorter terms match too many unrelated words. */
const MIN_TERM_LENGTH = 3

/** Terms of a text, lowercased, without short ones. */
function termsOf(text: string): Set<string> {
  return new Set(searchTerms(text).map(term => term.toLowerCase()).filter(term => term.length >= MIN_TERM_LENGTH))
}

/**
 * Score every plugin by the distinct terms of its name, title, keywords and description that appear in the charters.
 * Keywords and names count double because authors choose them to describe the plugin.
 * @param index - the validated index.
 * @param charters - the agents' charter texts.
 * @returns plugins with a positive score, best first; ties keep index order.
 */
export function rankPlugins(index: MarketIndex, charters: readonly MarketCharter[]): MarketRanking[] {
  const charterTerms = charters.map(charter => ({ agentId: charter.agentId, terms: termsOf(charter.text) }))
  const ranked = index.plugins.flatMap((plugin, position) => {
    const strong = termsOf([plugin.name, ...plugin.metadata.keywords].join('\n'))
    const weak = termsOf([...variants(plugin.title), ...variants(plugin.description)].join('\n'))
    const matched = new Set<string>()
    const agentIds: string[] = []
    let score = 0
    for (const { agentId, terms } of charterTerms) {
      let hit = false
      for (const term of new Set([...strong, ...weak])) {
        if (!terms.has(term)) continue
        hit = true
        if (!matched.has(term)) {
          matched.add(term)
          score += strong.has(term) ? 2 : 1
        }
      }
      if (hit) agentIds.push(agentId)
    }
    return score === 0 ? [] : [{ position, ranking: { name: plugin.name, score, agentIds, matched: [...matched].sort() } }]
  })
  return ranked.sort((a, b) => b.ranking.score - a.ranking.score || a.position - b.position).map(item => item.ranking)
}
