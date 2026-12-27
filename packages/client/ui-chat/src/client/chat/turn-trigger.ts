/** Presentation of durable non-human messages claimed to begin a Turn. */
import type { ContextMessageNode } from '../contract/snapshot.ts'
import type { ChatKey } from '../locale.ts'

/** Existing primitive glyph selected for a Turn trigger's source family. */
export type TurnTriggerIcon = 'agent' | 'github' | 'goal' | 'job' | 'plugin' | 'request' | 'schedule' | 'subagent' | 'team' | 'webhook'

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function field(source: Record<string, unknown>, key: string): string {
  return typeof source[key] === 'string' ? source[key] : ''
}

/**
 * Read what a due reminder says out of its recorded message, which also carries fields for the model.
 * @param node - durable context of the waking message.
 * @returns the reminder's own text, or null for another source or an unreadable record.
 */
export function reminderText(node: ContextMessageNode): string | null {
  if (field(record(node.source), 'kind') !== 'schedule' || !Array.isArray(node.content)) return null
  const text = node.content.map(block => field(record(block), 'text')).join('\n')
  const recorded = /^reminder_prompt_json: (.+)$/m.exec(text)?.[1]
  if (recorded === undefined) return null
  try {
    const prompt: unknown = JSON.parse(recorded)
    return typeof prompt === 'string' && prompt.trim() !== '' ? prompt : null
  } catch (_malformed: unknown) {
    // A record this client cannot read is shown whole instead.
    return null
  }
}

/**
 * Read the member's instruction out of an automation's trigger, which also carries fields for the model.
 * @param node - durable context of the waking message.
 * @returns the instruction, or null for another source or an unreadable record.
 */
export function automationText(node: ContextMessageNode): string | null {
  const source = record(node.source)
  if (field(source, 'kind') !== 'duty-trigger' || field(source, 'source') !== 'automations' || !Array.isArray(node.content)) return null
  const recorded = /^payload_json: (.+)$/m.exec(node.content.map(block => field(record(block), 'text')).join('\n'))?.[1]
  if (recorded === undefined) return null
  try {
    const blocks: unknown = JSON.parse(recorded)
    const text = Array.isArray(blocks) ? blocks.map(block => field(record(block), 'text')).join('\n') : ''
    return /^Instruction from the rule's authorizer: (.+)$/m.exec(text)?.[1] ?? null
  } catch (_malformed: unknown) {
    // A record this client cannot read is shown whole instead.
    return null
  }
}

/** First words of an agent's own look, as heartbeat writes them; the bracketed line is how older records began. */
const LOOK_REASONS = [
  ['Scheduled look', 'message.look.schedule'],
  ['Look asked for by a person', 'message.look.request'],
  ['Look because a task changed', 'message.look.task'],
  ['Look because someone commented', 'message.look.comment'],
  ['[HEARTBEAT TICK', 'message.look.schedule'],
] as const satisfies readonly (readonly [string, ChatKey])[]

/**
 * Read why an agent that works on its own looked, so the chat says that instead of the record written for the model.
 * @param node - durable context of the waking message.
 * @returns the reason's dictionary key, or null for every other message.
 */
export function lookReason(node: ContextMessageNode): (typeof LOOK_REASONS)[number][1] | null {
  const source = record(node.source)
  if (field(source, 'kind') !== 'duty-trigger' || field(source, 'source') !== 'heartbeat' || !Array.isArray(node.content)) return null
  const text = node.content.map(block => field(record(block), 'text')).join('\n')
  return LOOK_REASONS.find(([words]) => text.includes(`"text":"${words}`))?.[1] ?? 'message.look.schedule'
}

/**
 * Describe a waking message using its recorded source.
 * @param node - durable context, including the original notification body.
 * @returns localized title key and source-family icon.
 */
export function turnTriggerDetails(node: ContextMessageNode): {
  title: ChatKey
  icon: TurnTriggerIcon
} {
  const source = record(node.source)
  const kind = field(source, 'kind')
  let title: ChatKey = 'message.trigger.request'
  let icon: TurnTriggerIcon = 'request'
  switch (kind) {
    case 'goal': {
      title = 'message.trigger.goal'
      icon = 'goal'
      break
    }
    case 'agent-message':
      title = 'message.trigger.agent'
      icon = 'agent'
      break
    case 'team-message':
      title = 'message.trigger.team'
      icon = 'team'
      break
    case 'subagent-settled': {
      title = 'message.trigger.subagent'
      icon = 'subagent'
      break
    }
    case 'webhook': {
      const github = field(source, 'provider') === 'github'
      title = github ? 'message.trigger.github' : 'message.trigger.webhook'
      icon = github ? 'github' : 'webhook'
      break
    }
    case 'duty-trigger':
      if (field(source, 'source') === 'automations') {
        title = 'message.trigger.automation'
        icon = 'schedule'
      }
      if (field(source, 'source') === 'heartbeat') {
        title = 'message.trigger.look'
        icon = 'schedule'
      }
      break
    case 'schedule':
      title = 'message.trigger.schedule'
      icon = 'schedule'
      break
    case 'tool-jobs':
      title = 'message.trigger.job'
      icon = 'job'
      break
    case 'cordis-host-runner':
      title = 'message.trigger.plugin'
      icon = 'plugin'
      break
    default:
      // Custom sources remain visible without attributing unrecorded identity or success.
      break
  }
  return { title, icon }
}
