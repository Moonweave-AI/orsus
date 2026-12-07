/**
 * @-mention matching for space comments.
 * A reply is owed only when the body names an agent after `@`.
 * @module @moonweaveai/cantilune-space/src/mention
 */

/** Agent name that can be @-mentioned. */
export interface NamedAgent {
  /** Stable agent id. */
  readonly id: string
  /** Display name matched after `@`. */
  readonly name: string
}

/**
 * Longest agent name that appears as `@name` at the start of the body or after whitespace.
 * @param body - comment text.
 * @param agents - agents in the same space.
 * @returns the mentioned agent, or null when the body names none.
 */
export function mentionedAgent(body: string, agents: readonly NamedAgent[]): NamedAgent | null {
  const ranked = agents
    .filter(agent => agent.name.length > 0)
    .sort((left, right) => right.name.length - left.name.length || left.name.localeCompare(right.name))
  for (const agent of ranked) {
    const needle = `@${agent.name}`
    let from = 0
    while (from < body.length) {
      const at = body.indexOf(needle, from)
      if (at < 0) break
      const before = at === 0 ? '' : body.charAt(at - 1)
      if (before === '' || /\s/u.test(before)) return agent
      from = at + 1
    }
  }
  return null
}
