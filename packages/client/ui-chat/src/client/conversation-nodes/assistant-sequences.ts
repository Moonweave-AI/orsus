/** Predecessors of visible assistant rows, independent of mounted or grouped rows. */
import type { ChatConversationViewNode, ChatNode } from '../contract/chat-nodes.ts'
import type { ChatNodeStore } from '../contract/snapshot.ts'

interface Entry {
  readonly key: string
  readonly seq: number
  readonly turn: number
}

function entryOf(node: ChatConversationViewNode): Entry | undefined {
  const assistant = node as ChatNode
  return assistant.kind === 'assistant-step' && assistant.visibility === 'visible'
    ? { key: assistant.key, seq: assistant.anchorSeq, turn: assistant.data.turn }
    : undefined
}

function withPrevious(
  node: ChatConversationViewNode,
  previous: number | undefined,
  turnPrevious: number | undefined,
): ChatConversationViewNode {
  const assistant = node as ChatNode
  if (assistant.kind !== 'assistant-step') return node
  if (assistant.data.previousAssistantSeq === previous
    && assistant.data.turnPreviousAssistantSeq === turnPrevious) return node
  return {
    ...assistant,
    data: {
      ...assistant.data,
      previousAssistantSeq: previous,
      turnPreviousAssistantSeq: turnPrevious,
    },
  }
}

/** Maintains predecessor sequences without rescanning Chat history on streaming frames. */
export class AssistantSequenceProjector {
  private readonly entries = new Map<string, Entry>()
  private ordered: Entry[] = []

  /**
   * Reconstruct predecessors from the complete loaded window.
   * @param nodes - materialized nodes, including hidden nodes.
   * @returns nodes carrying their preceding visible assistant sequence.
   */
  replace(nodes: readonly ChatConversationViewNode[]): readonly ChatConversationViewNode[] {
    this.entries.clear()
    this.ordered = nodes.flatMap((node) => {
      const entry = entryOf(node)
      if (entry === undefined) return []
      this.entries.set(entry.key, entry)
      return [entry]
    }).sort((left, right) => left.seq - right.seq)
    return nodes.map(node => this.project(node))
  }

  /**
   * Repair changed rows and their immediate successors when visibility or order changes.
   * @param upserts - incoming node replacements.
   * @param store - current resident nodes.
   * @returns upserts and any resident successor whose predecessor changed.
   */
  apply(upserts: readonly ChatConversationViewNode[], store: ChatNodeStore): readonly ChatConversationViewNode[] {
    const affected = new Set<string>()
    const output = new Map(upserts.map(node => [node.key, node]))
    for (const node of upserts) {
      const before = this.entries.get(node.key)
      const after = entryOf(node)
      if (before?.seq === after?.seq && before?.turn === after?.turn) continue
      if (before !== undefined) {
        const index = this.lowerBound(before.seq)
        const successor = this.ordered[index + 1]
        if (successor !== undefined) affected.add(successor.key)
        this.ordered.splice(index, 1)
        this.entries.delete(node.key)
      }
      if (after !== undefined) {
        const index = this.lowerBound(after.seq)
        const successor = this.ordered[index]
        if (successor !== undefined) affected.add(successor.key)
        this.ordered.splice(index, 0, after)
        this.entries.set(node.key, after)
      }
    }
    for (const key of affected) {
      const node = output.get(key) ?? store.get(key)
      if (node !== undefined) output.set(key, node)
    }
    return [...output.values()].map(node => this.project(node))
  }

  private project(node: ChatConversationViewNode): ChatConversationViewNode {
    const entry = this.entries.get(node.key)
    const predecessor = entry === undefined ? undefined : this.ordered[this.lowerBound(entry.seq) - 1]
    const previous = predecessor?.seq
    const turnPrevious = entry !== undefined && predecessor?.turn === entry.turn ? predecessor.seq : undefined
    return withPrevious(node, previous, turnPrevious)
  }

  private lowerBound(seq: number): number {
    let low = 0
    let high = this.ordered.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if ((this.ordered[middle]?.seq ?? Number.POSITIVE_INFINITY) < seq) low = middle + 1
      else high = middle
    }
    return low
  }
}
