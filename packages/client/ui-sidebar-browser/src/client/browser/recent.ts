/** Recently visited pages of this window's browser, kept for the start page. */
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { parseBrowserAddress } from './url.ts'

/** One visited page. */
export interface RecentPage {
  readonly url: string
  readonly title: string
}

/** Newest-first list shared by every Session's browser tabs. */
export interface RecentPages {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => readonly RecentPage[]
  /** @param page - a page that finished loading. */
  readonly add: (page: RecentPage) => void
  /** Forget every page. */
  readonly clear: () => void
}

const KEY = 'orsus.browser.recent.v1'
const LIMIT = 8

/**
 * Read the saved list and keep later visits.
 * @returns the recent-page source.
 */
export function createRecentPages(): RecentPages {
  const store = createSnapshotStore<readonly RecentPage[]>(read())
  const save = (pages: readonly RecentPage[]): void => {
    store.set(pages)
    try {
      localStorage.setItem(KEY, JSON.stringify(pages))
    } catch (_full) {
      // A full or blocked storage keeps the list for this window only.
    }
  }
  return {
    subscribe: listener => store.subscribe(listener),
    getSnapshot: () => store.getSnapshot(),
    add: ({ url, title }) => {
      const [first] = store.getSnapshot()
      if (first?.url === url && first.title === title) return
      save([{ url, title }, ...store.getSnapshot().filter(page => page.url !== url)].slice(0, LIMIT))
    },
    clear: () => { save([]) },
  }
}

function read(): readonly RecentPage[] {
  let value: unknown
  try {
    value = JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch (_unreadable) {
    return []
  }
  if (!Array.isArray(value)) return []
  return value.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null || !('url' in item) || !('title' in item)
      || typeof item.url !== 'string' || typeof item.title !== 'string' || !parseBrowserAddress(item.url).ok) return []
    return [{ url: item.url, title: item.title }]
  }).slice(0, LIMIT)
}
