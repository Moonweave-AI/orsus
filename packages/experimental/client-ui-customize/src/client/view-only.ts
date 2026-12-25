/** Why the signed-in member cannot change anything on the Customize pages. */

import { createContext } from 'react'

/** Localized reason while the member is a viewer of the Space; undefined otherwise. Editing controls read it. */
export const ViewOnly = createContext<string | undefined>(undefined)
