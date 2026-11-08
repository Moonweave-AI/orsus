/** Apple Music library access in the device's isolated MusicKit browser session. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://auth.moonweaveai.org'
const PAGE = `${ORIGIN}/oauth/feeds/applemusic/device`
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const ID = '(?:library|recent-track|recent-resource|recommendation):[a-z-]{1,24}:[A-Za-z0-9][A-Za-z0-9._-]{0,127}'

interface AppleMusicItem {
  readonly id: string
  readonly title: string
  readonly url?: string
  readonly summary?: string
}

interface AppleMusicDevice {
  actor(): Promise<string | null>
  read(): Promise<readonly AppleMusicItem[] | null>
  recommendations(): Promise<readonly AppleMusicItem[] | null>
  search(query: string): Promise<readonly AppleMusicItem[] | null>
  detail(id: string): Promise<readonly AppleMusicItem[] | null>
}

type AppleMusicWindow = Window & { readonly cantiluneAppleMusicDevice?: AppleMusicDevice }

const actor: FeedPageActor = {
  url: PAGE,
  async verifyActor(page) {
    return page.evaluate(async (expected) => {
      if (location.href !== expected) throw new Error('Unexpected MusicKit document')
      const device = (window as AppleMusicWindow).cantiluneAppleMusicDevice
      if (!device) throw new Error('MusicKit is unavailable')
      const identity = await device.actor()
      if (identity !== null && !/^[a-f0-9]{64}$/.test(identity)) throw new Error('Invalid MusicKit session')
      return identity
    }, PAGE)
  },
}

function read(operation: 'read' | 'recommendations' | 'search' | 'detail'): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new FeedAuthRequiredError()
    const input = args.input
    if ((operation === 'search' || operation === 'detail') && (typeof input !== 'string' || !input)) throw new Error('Invalid MusicKit resource')
    const result = await page.evaluate(async (expected, action, input) => {
      if (location.href !== expected) throw new Error('Unexpected MusicKit document')
      const device = (window as AppleMusicWindow).cantiluneAppleMusicDevice
      if (!device) throw new Error('MusicKit is unavailable')
      if (action === 'read') return device.read()
      if (action === 'recommendations') return device.recommendations()
      if (typeof input !== 'string') throw new Error('Invalid MusicKit resource')
      return device[action](input)
    }, PAGE, operation, typeof input === 'string' ? input : null)
    if (result === null) throw new FeedAuthRequiredError()
    return result
  }
}

const session = {
  driver: 'local', browser: true, authentication: 'required', authPage: actor,
  origin: PAGE, args: {}, fields: { summary: 'summary' },
} as const

/** Read Apple Music personal recommendations, library items, and recent listening on this device. */
export const appleMusicFeed = defineFeedSource('Apple Music', ORIGIN, {
  F1: { ...session, read: read('recommendations') },
  F6: { ...session, read: read('read') },
}, {
  loginUrl: PAGE,
  search: {
    flow: 'F6',
    command: {
      ...session, parameters: [{ name: 'input', required: true }],
      input: { kind: 'query', argument: 'input', pattern: QUERY }, read: read('search'),
    },
  },
  detail: {
    input: 'id',
    command: {
      ...session, parameters: [{ name: 'input', required: true }],
      input: { kind: 'channel', argument: 'input', pattern: ID }, read: read('detail'),
    },
  },
})

/** Origin and exact initial path used by the MusicKit Web authorization popup. */
export const appleMusicConsentPopup = {
  origin: 'https://authorize.music.apple.com',
  path: '/woa',
  target: 'apple-music-service-view',
} as const satisfies { origin: string; path: string; target: string }
