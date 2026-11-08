/** Native developer community feeds selected by their author. */
import type { FeedInputAdapter } from '../input-routes.ts'
import type { FeedRoute } from '../routes.ts'

/** Fixed public listings. */
export const publicRoutes: readonly FeedRoute[] = []

/** Native CSDN author feeds. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['CSDN博客', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://rss.csdn.net',
    resolve(input, flow) {
      if (flow !== 'F5' || !/^[A-Za-z0-9_-]{1,64}$/.test(input)) return undefined
      return new URL(`https://rss.csdn.net/${input}/rss/map`)
    },
  }],
])
