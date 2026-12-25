/** The shell's place for a page's side panel, beside the whole page column. */
import { createContext } from 'react'

/** Boxless element beside the page column and its top bar; null outside a shell that offers one. */
export const PagePanelSeatContext = createContext<HTMLElement | null>(null)
