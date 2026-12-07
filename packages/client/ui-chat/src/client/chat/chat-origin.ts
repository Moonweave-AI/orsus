/** Select the native output an authorized channel message can embed. */
import type { ConversationChatOrigin, ConversationGroupedView, RenderEntry } from '@moonweaveai/cantilune-client-ui-conversation/client'
import type { ChatConversationViewNode } from '../contract/chat-nodes.ts'
import type { ProcessGroupData } from '../contract/process-groups.ts'
import type { ChatNodeStore } from '../contract/snapshot.ts'

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

function turnOf(node: ChatConversationViewNode | undefined): number | undefined {
  const location = node?.location
  return location?.kind === 'turn' || location?.kind === 'step' ? location.turn.turn : undefined
}

function matchesSource(source: Record<string, unknown> | undefined, origin: ConversationChatOrigin): boolean {
  if (source?.kind === 'chat') return source.channelId === origin.channelId && source.messageId === origin.messageId
  const prefix = `chat:${origin.messageId}:`
  return source?.kind === 'duty-trigger' && source.source === 'space-chat' && source.ref === origin.channelId
    && typeof source.eventId === 'string' && source.eventId.startsWith(prefix) && source.eventId.length > prefix.length
}

/** Require a matching recorded opening and exclude Turns that accept other human or channel inputs.
 * @param origin - channel and message identity authorized by the embed owner.
 * @param nodes - loaded native Conversation nodes.
 * @param entries - native Chat entries in render order.
 * @param grouped - native process groups referenced by those entries.
 * @returns Embedded output entries and their displayed node order.
 */
export function selectChatOrigin(
  origin: ConversationChatOrigin,
  nodes: ChatNodeStore,
  entries: readonly RenderEntry[],
  grouped: ConversationGroupedView<ProcessGroupData> | undefined,
): { readonly entries: readonly RenderEntry[]; readonly order: readonly string[] } {
  const matched = new Set<number>()
  const mixed = new Set<number>()
  for (const node of nodes.values()) {
    const turn = turnOf(node)
    if (turn === undefined) continue
    if (node.kind === 'user' || node.kind === 'steering') {
      mixed.add(turn)
      continue
    }
    if (node.kind !== 'turn-trigger' && node.kind !== 'context') continue
    const source = record(record(node.data)?.source)
    if (matchesSource(source, origin)) {
      if (node.kind === 'turn-trigger' && node.location.kind === 'step'
        && node.location.step.step === 1 && node.location.turn.start !== undefined) matched.add(turn)
    } else if (node.kind === 'turn-trigger' || source?.kind === 'chat' || source?.kind === 'duty-trigger') {
      mixed.add(turn)
    }
  }

  const visible = (key: string): boolean => {
    const node = nodes.get(key)
    const turn = turnOf(node)
    return node !== undefined && turn !== undefined && matched.has(turn) && !mixed.has(turn)
      && node.kind !== 'turn-trigger' && node.kind !== 'context' && node.kind !== 'turn-tail'
  }
  const selected: RenderEntry[] = []
  const order: string[] = []
  for (const entry of entries) {
    if (entry.kind === 'node') {
      if (!visible(entry.key)) continue
      selected.push(entry)
      order.push(entry.key)
      continue
    }
    const group = grouped?.groupSource(entry.key).getSnapshot()
    if (group === undefined) continue
    const members = group.members.filter(member => visible(member.key))
    if (members.length === 0) continue
    if (members.length === group.members.length) selected.push(entry)
    else selected.push(...members)
    order.push(...members.map(member => member.key))
  }
  return { entries: selected, order }
}
