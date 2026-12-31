/**
 * Collects what the agent says during a turn, so the bar can show it while it is written.
 * @module @moonweaveai/orsus-client-ui-screen-bar/reply-stream
 */

import type { ScreenBarReply } from './types.ts'

/** Limits and output of {@link ReplyStreams}. */
export interface ReplyStreamsOptions {
  /** Most characters of one reply sent to the bar. */
  readonly maxChars: number
  /** Milliseconds between two updates of a reply that is being written. */
  readonly intervalMs: number
  /** Sends the current reply of a work Session to the bar. */
  readonly send: (sessionId: string, reply: ScreenBarReply) => void
}

interface ReplyDraft {
  /** Text blocks of the message by their index in it. */
  blocks: Map<number, string>
  text: string
  streaming: boolean
  /** The next text belongs to a new message and replaces the shown one. */
  replaceOnText: boolean
  timer: ReturnType<typeof setTimeout> | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Read the user-visible text of one assistant message with its line breaks and markdown.
 * @param message - `assistant/message` event `message` field.
 * @returns The text, or `undefined` when the message carries none.
 */
export function replyFromAssistantMessage(message: unknown): string | undefined {
  if (!isRecord(message)) return undefined
  const { content } = message
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? (content as readonly unknown[]).flatMap(block => (
        isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : []
      )).join('\n\n')
      : ''
  return text.trim().length === 0 ? undefined : text.trim()
}

/** The latest reply of each work Session with a bar. */
export class ReplyStreams {
  private readonly drafts = new Map<string, ReplyDraft>()

  /** @param options - Limits and the function that sends a reply. */
  constructor(private readonly options: ReplyStreamsOptions) {}

  /**
   * A new turn starts: the previous answer leaves the bar.
   * @param sessionId - Work Session identifier.
   */
  startTurn(sessionId: string): void {
    const had = this.drafts.get(sessionId)
    this.delete(sessionId)
    if (had !== undefined) this.options.send(sessionId, { text: '', streaming: false })
  }

  /**
   * Take one `agent/assistant-stream` frame.
   * @param sessionId - Work Session identifier.
   * @param frame - Frame as emitted; frames without text only open or close a message.
   */
  accept(sessionId: string, frame: unknown): void {
    if (!isRecord(frame)) return
    if (frame.type === 'start') {
      this.draft(sessionId).replaceOnText = true
      return
    }
    if (frame.type === 'end') {
      const draft = this.drafts.get(sessionId)
      if (draft?.streaming === true) this.settle(sessionId, draft)
      return
    }
    if (frame.type !== 'chunk' || !isRecord(frame.chunk) || frame.chunk.type !== 'text-delta'
      || typeof frame.chunk.text !== 'string' || frame.chunk.text === '') return
    const draft = this.draft(sessionId)
    if (draft.replaceOnText) {
      draft.replaceOnText = false
      draft.blocks = new Map()
    }
    const index = typeof frame.chunk.index === 'number' ? frame.chunk.index : 0
    draft.blocks.set(index, (draft.blocks.get(index) ?? '') + frame.chunk.text)
    draft.text = [...draft.blocks.values()].join('\n\n').trim()
    draft.streaming = true
    draft.timer ??= setTimeout(() => {
      draft.timer = undefined
      this.publish(sessionId, draft)
    }, this.options.intervalMs)
  }

  /**
   * Take a finished assistant message, which is authoritative over its streamed text.
   * @param sessionId - Work Session identifier.
   * @param message - `assistant/message` event `message` field.
   */
  finishMessage(sessionId: string, message: unknown): void {
    const text = replyFromAssistantMessage(message)
    if (text === undefined) return
    const draft = this.draft(sessionId)
    const changed = draft.text !== text || draft.streaming || draft.timer !== undefined
    draft.text = text
    draft.replaceOnText = true
    if (changed) this.settle(sessionId, draft)
  }

  /**
   * Forget a Session and its pending update.
   * @param sessionId - Work Session identifier.
   */
  delete(sessionId: string): void {
    clearTimeout(this.drafts.get(sessionId)?.timer)
    this.drafts.delete(sessionId)
  }

  /** Forget every Session. */
  dispose(): void {
    for (const sessionId of [...this.drafts.keys()]) this.delete(sessionId)
  }

  private draft(sessionId: string): ReplyDraft {
    let draft = this.drafts.get(sessionId)
    if (draft === undefined) {
      draft = { blocks: new Map(), text: '', streaming: false, replaceOnText: true, timer: undefined }
      this.drafts.set(sessionId, draft)
    }
    return draft
  }

  private settle(sessionId: string, draft: ReplyDraft): void {
    draft.streaming = false
    clearTimeout(draft.timer)
    draft.timer = undefined
    this.publish(sessionId, draft)
  }

  private publish(sessionId: string, draft: ReplyDraft): void {
    if (draft.text === '') return
    const truncated = draft.text.length > this.options.maxChars
    this.options.send(sessionId, {
      text: truncated ? draft.text.slice(0, this.options.maxChars) : draft.text,
      streaming: draft.streaming,
      ...(truncated ? { truncated } : {}),
    })
  }
}
