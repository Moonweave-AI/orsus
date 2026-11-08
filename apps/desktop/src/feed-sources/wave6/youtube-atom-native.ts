/** Native YouTube video operations for the channel Atom source, preserving retained feed GUIDs. */
import { defineFeedSource } from '../../feed-descriptor.ts'
import { wave4D15Feeds } from '../wave4/d15.ts'

const youtube = wave4D15Feeds.find(source => source.sourceName === 'YouTube')
if (!youtube?.search || !youtube.detail) throw new Error('Missing bundled YouTube native operations')
const nativeSearch = youtube.search
const nativeDetail = youtube.detail

/** Public video search and description lookup; Atom GUIDs retain their original item identity. */
export const youtubeAtomNativeFeed = defineFeedSource('YouTube频道Atom', youtube.origin, {}, {
  search: { ...nativeSearch, flow: 'F5' },
  detail: {
    ...nativeDetail,
    legacyId(item) {
      const video = /^yt:video:([A-Za-z0-9_-]{11})$/.exec(item.id)?.[1]
      if (!video) return nativeDetail.legacyId?.(item)
      return item.url === undefined || nativeDetail.legacyId?.({ id: item.url, url: item.url }) === video ? video : undefined
    },
  },
})
