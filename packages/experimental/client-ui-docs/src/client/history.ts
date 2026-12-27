/**
 * Undo and redo over the page's blocks: splits, merges, moves and deletions rewrite the editor's DOM, so the
 * browser's own undo cannot take them back.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/history
 */
import type { Block } from './markdown.ts'

/** Typing in one block closer together than this is one step. */
const TYPING_GAP_MS = 1000
const MAX_STEPS = 200

/** The block whose text alone differs between two versions, or null when more than that changed. */
function typedBlock(before: readonly Block[], after: readonly Block[]): string | null {
  if (before.length !== after.length) return null
  let typed: string | null = null
  for (const [index, block] of after.entries()) {
    const old = before[index]
    if (
      old === undefined
      || old.id !== block.id
      || old.type !== block.type
      || old.checked !== block.checked
      || old.indent !== block.indent
      || old.tone !== block.tone
      || old.icon !== block.icon
      || old.lang !== block.lang
      || old.open !== block.open
    ) return null
    if (old.text === block.text && old.body === block.body) continue
    if (typed !== null) return null
    typed = block.id
  }
  return typed
}

/**
 * The first block of `to` that `from` holds differently, where the caret belongs after a step.
 * @param from - blocks before the step.
 * @param to - blocks after the step.
 * @returns a block id of `to`, or undefined when `to` is empty.
 */
export function changedBlock(from: readonly Block[], to: readonly Block[]): string | undefined {
  const old = new Map(from.map(block => [block.id, block]))
  return (to.find((block) => {
    const before = old.get(block.id)
    return (
      before === undefined
      || before.text !== block.text
      || before.body !== block.body
      || before.type !== block.type
      || before.checked !== block.checked
      || before.indent !== block.indent
      || before.tone !== block.tone
      || before.icon !== block.icon
      || before.lang !== block.lang
      || before.open !== block.open
    )
  }) ?? to.at(-1))?.id
}

/** The steps of one open page. */
export class EditHistory {
  private past: (readonly Block[])[] = []
  private future: (readonly Block[])[] = []
  private last: { readonly block: string; readonly at: number } | undefined

  /**
   * Remember the version an edit replaces.
   * @param before - blocks before the edit.
   * @param after - blocks after the edit.
   * @param now - time of the edit in milliseconds.
   */
  record(before: readonly Block[], after: readonly Block[], now: number): void {
    const block = typedBlock(before, after)
    const joins = block !== null && this.last?.block === block && now - this.last.at < TYPING_GAP_MS
    this.last = block === null ? undefined : { block, at: now }
    this.future = []
    if (joins) return
    this.past.push(before)
    if (this.past.length > MAX_STEPS) this.past.shift()
  }

  /**
   * Apply data that arrived after an edit to every remembered version, so it is no step of its own: undoing the
   * paste takes it back, and undoing something later keeps it.
   * @param change - returns the block with the data, or the block unchanged where it does not belong.
   */
  amend(change: (block: Block) => Block): void {
    const apply = (blocks: readonly Block[]): readonly Block[] => blocks.map(change)
    this.past = this.past.map(apply)
    this.future = this.future.map(apply)
  }

  /**
   * Step back or forward.
   * @param direction - which way to go.
   * @param current - blocks on screen.
   * @returns the blocks to show, or undefined at the end of the history.
   */
  step(direction: 'undo' | 'redo', current: readonly Block[]): readonly Block[] | undefined {
    const [from, to] = direction === 'undo' ? [this.past, this.future] : [this.future, this.past]
    const next = from.pop()
    if (next === undefined) return undefined
    to.push(current)
    this.last = undefined
    return next
  }

  /** Forget everything: another page is open, or the stored text changed under this one. */
  clear(): void {
    this.past = []
    this.future = []
    this.last = undefined
  }
}
