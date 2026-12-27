/** CLI agents named with `@` in a sent message: found as the Host finds them, drawn with the program's own mark. */
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { UserTextNode, UserTextNodeProps, UserTextRule } from '@moonweaveai/orsus-client-ui-conversation/client'
import { ReferenceChip } from '@moonweaveai/orsus-client-ui-primitives'
import { harnessMentionPattern, type HarnessDescriptor } from '@moonweaveai/orsus-subagent/harness-types'

declare module '@moonweaveai/orsus-client-ui-conversation/client' {
  interface UserTextDataMap {
    /** A CLI agent the message names, whatever spelling was typed. */
    'cli-agent': { readonly id: string; readonly name: string }
  }
}

type NamedAgent = Pick<HarnessDescriptor, 'id' | 'displayName'>

/**
 * Find CLI agent names before the file rule, which would read `@Codex` as a path.
 * @param agents - every CLI agent the Host knows.
 * @returns the rule for these agents.
 */
export function cliReferenceRule(agents: readonly NamedAgent[]): UserTextRule<'cli-agent'> {
  const named = agents.filter(agent => agent.id !== 'orsus')
    .map(agent => ({ data: { id: agent.id, name: agent.displayName }, pattern: harnessMentionPattern(agent) }))
  return {
    id: 'cli-agent',
    order: 12,
    match(text, from) {
      let nearest: UserTextNode<'cli-agent'> | undefined
      if (!text.includes('@', from)) return nearest
      for (const { data, pattern } of named) {
        pattern.lastIndex = from
        const hit = pattern.exec(text)
        if (hit === null) continue
        const end = hit.index + hit[0].length
        if (nearest === undefined || hit.index < nearest.start || (hit.index === nearest.start && end > nearest.end)) {
          nearest = { id: 'cli-agent', start: hit.index, end, data }
        }
      }
      return nearest
    },
  }
}

/**
 * Keep something registered for the current agent names; a run or a health check alone replaces nothing.
 * @param workers - the live CLI agent state.
 * @param register - registers for these agents and returns its disposer.
 * @returns the disposer of the subscription and the last registration.
 */
export function followAgentNames(
  workers: ObservableSnapshot<{ readonly agents: readonly HarnessDescriptor[] }>,
  register: (agents: readonly HarnessDescriptor[]) => () => void,
): () => void {
  let seen: string | undefined
  let remove: (() => void) | undefined
  const follow = (): void => {
    const { agents } = workers.getSnapshot()
    const names = JSON.stringify(agents.map(agent => [agent.id, agent.displayName]))
    if (names === seen) return
    seen = names
    remove?.()
    remove = register(agents)
  }
  follow()
  const stop = workers.subscribe(follow)
  return () => { stop(); remove?.() }
}

/** The chip of one named CLI agent. */
export function CliReference({ node, raw }: UserTextNodeProps<'cli-agent'>) {
  return <ReferenceChip appearance={`cli-${node.data.id}`} label={node.data.name} title={raw} />
}
