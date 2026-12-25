import type { ChatNode } from '../contract/chat-nodes.ts'
import type { ChatSnapshot } from '../contract/snapshot.ts'
import type { BranchPoint } from './BranchDialog.tsx'

function openingText(snapshot: ChatSnapshot, turn: number): string {
  for (const key of snapshot.locations.getTurn(turn)) {
    const node = snapshot.nodes.get(key) as ChatNode | undefined
    if (node?.kind !== 'user') continue
    const text = node.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(' ')
    return text.trim().split('\n')[0] ?? ''
  }
  return ''
}

/**
 * List the loaded turns a branch can start from. The turn holding the pressed boundary
 * keeps that exact boundary; every other finished turn is cut at its end.
 * @param snapshot - the Chat snapshot.
 * @param from - boundary of the pressed branch button.
 * @returns the points, oldest first.
 */
export function branchPoints(snapshot: ChatSnapshot, from: number): readonly BranchPoint[] {
  const { turns, turnOrder } = snapshot.timeline
  const pressed = turnOrder.findLast(turn => (turns.get(turn)?.start?.seq ?? Infinity) <= from)
  return turnOrder.flatMap((turn) => {
    const seq = turn === pressed ? from : turns.get(turn)?.end?.seq
    return seq === undefined ? [] : [{ seq, turn, text: openingText(snapshot, turn) }]
  })
}
