/** Registry of the live approval cards, observable so every pending request of a Session is shown. */
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { PendingApproval } from './contract/slots.ts'

/** One live card. */
export interface ActiveCard {
  readonly pending: PendingApproval
  readonly remove: () => void
  readonly source: 'waterfall' | 'recovered'
}

/** Live cards by request identity; the snapshot lists their requests oldest first. */
export class ActiveCards implements HostObservable<readonly PendingApproval[]> {
  readonly #cards = new Map<string, ActiveCard>()
  readonly #listeners = new Set<() => void>()
  #value: readonly PendingApproval[] = []

  /** @returns the pending requests; identity changes on every update. */
  getSnapshot = (): readonly PendingApproval[] => this.#value

  /**
   * @param listener - called after each update.
   * @returns unsubscribe function.
   */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /**
   * Find the live card of one request.
   * @param identity - request identity.
   * @returns the card of that request, when live.
   */
  get(identity: string): ActiveCard | undefined {
    return this.#cards.get(identity)
  }

  /**
   * List the live cards by request identity.
   * @returns a copy, safe to delete from while iterating.
   */
  entries(): [string, ActiveCard][] {
    return [...this.#cards]
  }

  /**
   * Hold the card of one request, replacing an earlier one, and notify subscribers.
   * @param identity - request identity.
   * @param card - card to hold for it.
   */
  set(identity: string, card: ActiveCard): void {
    this.#cards.set(identity, card)
    this.#publish()
  }

  /**
   * Drop the card of one request; subscribers hear about it only when there was one.
   * @param identity - request identity to drop.
   */
  delete(identity: string): void {
    if (this.#cards.delete(identity)) this.#publish()
  }

  #publish(): void {
    this.#value = [...this.#cards.values()].map(card => card.pending)
    for (const listener of this.#listeners) listener()
  }
}
