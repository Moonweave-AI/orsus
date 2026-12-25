/** What the parts of one drawn block share. */

import { createContext, useContext } from 'react'
import type { Translate } from './locales.ts'

/** Shared values of one drawn block. */
export interface BlockContext {
  /** Translate this package's copy. */
  readonly t: Translate
  /** Open a checked address the way other links of the conversation open. */
  readonly openUrl: (url: string) => void
  /** False where no message box takes a button's request. */
  readonly canSay: boolean
  /** Mark a button action as refused without executing it. */
  readonly refuse: () => void
  /** True while the answer arrives for the first time, so parts may draw in once. A stored answer never does. */
  readonly entrance: boolean
}

/** Context of the current block. */
export const InterfaceContext = createContext<BlockContext>({
  t: key => key, openUrl: () => {}, canSay: false, refuse: () => {}, entrance: false,
})

/**
 * Read the current block's shared values.
 * @returns the values.
 */
export function useBlock(): BlockContext {
  return useContext(InterfaceContext)
}
