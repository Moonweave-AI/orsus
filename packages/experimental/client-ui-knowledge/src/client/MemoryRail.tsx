/** Memory's list in the app sidebar: the sidebar gives the place, the open Memory page draws into it. */
import { createElement, type ReactElement } from 'react'
import css from './memory/components/MemoryWorkspace.module.css'

/** The sidebar element the Memory page draws its list into, while the sidebar shows that level. */
export interface MemoryRailHost {
  readonly set: (element: HTMLElement | null) => void
  readonly getSnapshot: () => HTMLElement | null
  readonly subscribe: (listener: () => void) => () => void
}

/**
 * Create the hand-over point of one plugin instance.
 * @returns the host element store.
 */
export function createMemoryRailHost(): MemoryRailHost {
  let element: HTMLElement | null = null
  const listeners = new Set<() => void>()
  return {
    set(next) {
      if (next === element) return
      element = next
      for (const listener of listeners) listener()
    },
    getSnapshot: () => element,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/**
 * The sidebar level of Memory: its name over the list the page draws.
 * @param props.title - localized page name.
 * @param props.host - hand-over point to the page.
 * @returns the level content.
 */
export function MemoryRailView({ title, host }: { readonly title: string; readonly host: MemoryRailHost }): ReactElement {
  return createElement('div', { className: css.rail },
    createElement('h2', { className: css.railTitle }, title),
    createElement('div', { ref: host.set, className: css.railBody }))
}
