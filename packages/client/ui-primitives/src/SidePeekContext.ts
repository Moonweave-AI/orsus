/** Side-peek surroundings that make a nested sheet render inside the peek. */
import { createContext } from 'react'

/** The peek body a nested sheet covers instead of opening a second dialog. */
export interface SidePeekEnvironment {
  /** Positioned element the sheet covers; null until the peek body is attached. */
  readonly body: HTMLElement | null
  /**
   * Ask this sheet before the peek replaces or removes its body.
   * @param requestClose - dismisses the sheet and reports whether it closed.
   * @returns the disposer that withdraws the question.
   */
  readonly guard: (requestClose: () => boolean) => () => void
}

/** Present only inside a side-peek body. */
export const SidePeekContext = createContext<SidePeekEnvironment | undefined>(undefined)
