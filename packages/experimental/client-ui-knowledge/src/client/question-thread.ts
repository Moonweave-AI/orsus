/** In-memory questions retained for the current member access lease. */

import type { KnowledgeAnswer } from '../types.ts'
import type { KnowledgePublicationLanguage } from '../publication-locales.ts'
import { failureKey } from './failure.ts'
import type { KnowledgeKey } from './locales.ts'
import type { KnowledgePort } from './port.ts'

type TurnState =
  | { readonly phase: 'asking' }
  | { readonly phase: 'failed'; readonly error: KnowledgeKey }
  | {
    readonly phase: 'ready'
    readonly answer: KnowledgeAnswer
    readonly saved?: string
    readonly task?: string
    readonly busy?: boolean
    readonly error?: KnowledgeKey
  }

type Turn = { readonly id: number; readonly question: string } & TurnState

/** A question history shared by each palette opening under one member access lease. */
export class QuestionThread {
  private turns: readonly Turn[] = []
  private readonly listeners = new Set<() => void>()
  private controller = new AbortController()
  private nextId = 0

  /** @param port - authenticated Remote calls.
   * @param lease - revoked when the current member loses access or changes Space.
   * @param publicationLanguage - current language when a task is created.
   */
  constructor(
    private readonly port: KnowledgePort,
    private readonly lease: AbortSignal,
    private readonly publicationLanguage: () => KnowledgePublicationLanguage,
  ) {}

  /**
   * Read the current question thread.
   * @returns the immutable sequence of turns.
   */
  readonly getSnapshot = (): readonly Turn[] => this.turns

  /**
   * Observe changes to the turn sequence.
   * @param listener - notified after every published turn change.
   * @returns disposer for the observer.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Clear the thread and cancel its pending work. */
  clear(): void {
    this.controller.abort()
    this.controller = new AbortController()
    this.publish([])
  }

  /**
   * Submit a new question or retry a failed turn in place.
   * @param text - the submitted question.
   * @param retry - prior failed turn to replace.
   */
  async ask(text: string, retry?: number): Promise<void> {
    const question = text.trim()
    const signal = AbortSignal.any([this.lease, this.controller.signal])
    if (!question || signal.aborted) return
    const id = retry ?? ++this.nextId
    const pending = { id, question, phase: 'asking' as const }
    if (retry === undefined) this.publish([...this.turns, pending])
    else this.update(id, pending)
    try {
      const result = await this.port.ask({ question }, signal)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (signal.aborted) return
      this.update(id, result.ok ? { phase: 'ready', answer: result.value } : { phase: 'failed', error: failureKey(result.error) })
    } catch {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (!signal.aborted) this.update(id, { phase: 'failed', error: 'error.generic' })
    }
  }

  /**
   * Publish an authorized page or task from a completed answer.
   * @param id - completed turn.
   * @param kind - destination type.
   */
  async commit(id: number, kind: 'page' | 'task'): Promise<void> {
    const turn = this.turns.find(item => item.id === id)
    const signal = AbortSignal.any([this.lease, this.controller.signal])
    if (turn?.phase !== 'ready' || turn.busy || signal.aborted) return
    const { threadId } = turn.answer
    const { error: _priorError, ...ready } = turn
    this.update(id, { ...ready, busy: true })
    try {
      const result = await (kind === 'page' ? this.port.saveAsPage({ threadId }, signal) : this.port.makeTask({ threadId, language: this.publicationLanguage() }, signal))
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (signal.aborted) return
      const destination = result.ok ? kind === 'page' ? { saved: result.value.pageId } : { task: result.value.pageId } : { error: failureKey(result.error) }
      this.update(id, { ...ready, ...destination })
    } catch {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (!signal.aborted) this.update(id, { ...ready, error: 'error.generic' })
    }
  }

  private update(id: number, state: TurnState): void {
    this.publish(this.turns.map(turn => turn.id === id ? { id, question: turn.question, ...state } : turn))
  }

  private publish(turns: readonly Turn[]): void {
    this.turns = turns
    for (const listener of this.listeners) listener()
  }
}
