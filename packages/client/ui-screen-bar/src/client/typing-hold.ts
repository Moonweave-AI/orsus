/**
 * Holds the agent's input while the person writes in the bar.
 *
 * The bar and the target application share one keyboard focus: without the hold, the agent's next key would bring the
 * target forward and the rest of the person's sentence would land there.
 * @module
 */

import type { ScreenBarState } from '../types.ts'

/** Effect of the hold on the screen session. */
export interface TypingHoldOptions {
  /** Pause the agent's input (`true`) or give control back to it (`false`). */
  readonly pin: (pinned: boolean) => void
}

/** One hold per bar; it never ends a pause that the person asked for. */
export class TypingHold {
  private readonly options: TypingHoldOptions
  private state: ScreenBarState = { kind: 'idle' }
  private held = false
  /** The Host has shown the pause this hold asked for. */
  private confirmed = false

  /** @param options - how to pause and resume the agent's input. */
  constructor(options: TypingHoldOptions) {
    this.options = options
  }

  /** Whether the current pause belongs to this hold. */
  get active(): boolean {
    return this.held
  }

  /**
   * Follow the screen session. A state that ends the pause for another reason also ends the hold.
   * @param state - latest state shown by the bar.
   */
  setState(state: ScreenBarState): void {
    this.state = state
    if (!this.held) return
    if (state.kind === 'paused') {
      this.confirmed = true
      return
    }
    // `working` before the confirmation is the state from before the request.
    if (state.kind !== 'working' || this.confirmed) this.forget()
  }

  /** The person clicked into the text field or changed its text. */
  typing(): void {
    if (this.held) return
    const working = this.state.kind === 'working'
    // A pause that ends by itself after some stillness must not end while the person writes.
    const passing = this.state.kind === 'paused' && !this.state.pinned
    if (!working && !passing) return
    this.held = true
    this.confirmed = passing
    this.options.pin(true)
  }

  /** The instruction was sent, or the person left the field: the agent goes on. */
  done(): void {
    if (!this.held) return
    this.forget()
    this.options.pin(false)
  }

  /** The person paused or took over explicitly: the pause is theirs and stays. */
  keepPaused(): void {
    this.forget()
  }

  private forget(): void {
    this.held = false
    this.confirmed = false
  }
}
