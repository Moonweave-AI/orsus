/** The "CLI agents" group of the `@` menu and the composer's "+" menu row. */
import type { InputTriggerSource, ReferenceInsert } from '@moonweaveai/orsus-client-ui-input-trigger/client'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { CliMentionRow } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { HarnessDescriptor } from '@moonweaveai/orsus-subagent/harness-types'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from '../locales.ts'
import { cliIcon } from './CliLogo.tsx'

const SOURCE = 'cli-agents'

/**
 * The chip that names a CLI agent in the composer; the Host reads the same `@name` a person could type.
 * @param agent - a CLI agent.
 * @returns the chip to insert.
 */
export function cliReference(agent: Pick<HarnessDescriptor, 'id' | 'displayName'>): ReferenceInsert {
  const text = `@${agent.displayName}`
  return { source: SOURCE, ref: text, label: agent.displayName, appearance: `cli-${agent.id}`, clipboardText: text }
}

/**
 * Tell why a CLI agent cannot take a task now.
 * @param agent - a CLI agent.
 * @returns why it cannot be asked, or `undefined` when it can.
 */
export function agentProblem(
  agent: HarnessDescriptor,
): 'missing' | 'wslOnly' | 'unauthenticated' | 'needsUpdate' | 'degraded' | 'off' | undefined {
  if (!agent.installed) return agent.readiness === 'wsl-only' ? 'wslOnly' : 'missing'
  if (!agent.enabled) return 'off'
  if (agent.readiness === 'needs-update' || agent.needsUpdate === true) return 'needsUpdate'
  if (agent.health === 'unauthenticated' || agent.readiness === 'needs-sign-in') return 'unauthenticated'
  if (agent.health === 'degraded' || agent.readiness === 'degraded') return 'degraded'
  return undefined
}

/**
 * A program that runs once cannot ask Orsus before it acts.
 * @param agent - a CLI agent.
 * @returns the sentence that says what it does with files, or `undefined` for an agent that asks.
 */
export function ownRulesNote(agent: HarnessDescriptor): 'worker.ownRules' | 'worker.onlyReads' | undefined {
  if (agent.protocol !== 'cli' && agent.protocol !== 'stream-json') return undefined
  return agent.canOnlyRead === true && agent.permissionMode !== 'full' ? 'worker.onlyReads' : 'worker.ownRules'
}

/**
 * The line under a CLI agent wherever one is started.
 * @param agent - a CLI agent.
 * @param t - the `subagent` translator.
 * @returns why it cannot be asked, else what a program that cannot ask does, else that it is ready.
 */
export function agentLine(agent: HarnessDescriptor, t: TranslateNS<typeof NS>): string {
  const problem = agentProblem(agent)
  return t(problem === undefined ? ownRulesNote(agent) ?? 'worker.agent.ready' : `worker.agent.${problem}`)
}

/**
 * The CLI agents a person can name: installed ones, ready first.
 * @param agents - every CLI agent the Host knows.
 * @returns the rows in menu order.
 */
export function mentionable(agents: readonly HarnessDescriptor[]): readonly HarnessDescriptor[] {
  return agents.filter(agent => agent.id !== 'orsus' && agent.installed && agent.enabled)
    .toSorted((left, right) => Number(agentProblem(left) !== undefined) - Number(agentProblem(right) !== undefined))
}

/**
 * The same group for the Messages composer, which draws its own list.
 * @param workers - the live CLI agent state.
 * @param t - the `subagent` translator.
 * @returns rows that keep their identity until the agents or the language change.
 */
export function cliMentionRows(
  workers: ObservableSnapshot<{ readonly agents: readonly HarnessDescriptor[] }>,
  t: TranslateNS<typeof NS>,
): ObservableSnapshot<readonly CliMentionRow[]> {
  let seen: { readonly agents: readonly HarnessDescriptor[]; readonly group: string; readonly rows: readonly CliMentionRow[] } | undefined
  return {
    subscribe: listener => workers.subscribe(listener),
    getSnapshot: () => {
      const { agents } = workers.getSnapshot()
      const group = t('worker.group')
      if (seen?.agents !== agents || seen.group !== group) {
        seen = {
          agents, group,
          rows: mentionable(agents).map(agent => ({
            id: agent.id, name: agent.displayName, detail: agentLine(agent, t), group, icon: cliIcon(agent.id),
          })),
        }
      }
      return seen.rows
    },
  }
}

/**
 * Offer the CLI agents of this computer behind `@` in the composer.
 * @param agents - reads the current CLI agents.
 * @param t - the `subagent` translator.
 * @returns the `@` source.
 */
export function cliMentionSource(agents: () => readonly HarnessDescriptor[], t: TranslateNS<typeof NS>): InputTriggerSource {
  return {
    trigger: '@',
    name: SOURCE,
    order: -1,
    candidates(_session, { query }) {
      const needle = query.trim().toLowerCase()
      return Promise.resolve(mentionable(agents())
        .filter(agent => `${agent.displayName} ${agent.id}`.toLowerCase().includes(needle))
        .map(agent => ({
          name: agent.displayName,
          description: agentLine(agent, t),
          section: t('worker.group'),
          value: agent.id,
          icon: cliIcon(agent.id),
        })))
    },
    onPick({ candidate }) {
      const agent = agents().find(item => item.id === candidate.value)
      return agent === undefined ? { text: `@${candidate.name} ` } : { insert: cliReference(agent) }
    },
    codec: {
      clipboardText: ref => ref,
      serialize: ref => Promise.resolve(ref),
    },
  }
}
