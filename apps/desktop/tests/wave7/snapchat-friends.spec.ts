/** Snapchat Web's deployed native store, batch-stories cards and read-only collection path. */
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { normalizeOpenCliRows } from '../../src/feed-adapters.ts'
import { snapchatFriendsFeed } from '../../src/feed-sources/wave7/snapchat-friends.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const OWNER = '10000000-0000-4000-8000-000000000001'
const FRIEND = '20000000-0000-4000-8000-000000000002'
const FOREIGN = '30000000-0000-4000-8000-000000000003'
const SNAP_ID = 'eg0AeJY3ReWsmeRApWClRwAAgaXJnbmt4cmtpAaGsObfAAaGsOctkAAAAAA'

function snap(id = SNAP_ID, userId = FRIEND) {
  return { rawSnapId: id, creatorInfo: { userId, userName: 'nativefriend' }, caption: 'Native story caption',
    creationTimestampMs: '1794057485000', mediaInfo: { mediaType: 1, mediaKey: '', mediaIv: '', isZipped: false,
      mediaUrl: 'https://cf-st.sc-cdn.net/d/fixture.1034.IRZXSOY?uc=75&mo=public' } }
}

function card(owner = FRIEND, snaps: readonly unknown[] = [snap()]) {
  return { card: { $case: 'userStoryCard', userStoryCard: { userMetadata: { userId: owner }, snaps } } }
}

function fixture(cards: readonly unknown[] = [card()]) {
  const dom = new JSDOM('<main id="root"></main>', { url: 'https://www.snapchat.com/web/', runScripts: 'outside-only' })
  const writes = vi.fn(() => { throw new Error('Collection must not play or mark stories viewed') })
  let state = { auth: { authState: 1 }, user: { friendsSyncStatus: 'success', mutuallyConfirmedFriendIds: [{ str: FRIEND }] },
    friendStories: { playStory: writes, setFriendStorySnapWatchState: writes } }
  const hooks: { afterFetch?: () => void } = {}
  const batch = vi.fn(async () => {
    hooks.afterFetch?.()
    return { storiesResponses: [{ orderedStoriesStream: { cards } }] }
  })
  const nativeUuid = (value: unknown) => value && typeof value === 'object' && 'str' in value ? value.str : undefined
  const modules: Record<number, unknown> = {
    68047: { M: { getState: () => state } },
    31995: { Zw: () => ({ str: state.auth.authState === 1 ? OWNER : FOREIGN }) },
    74918: { QA: nativeUuid },
    64204: { kN: batch },
  }
  const chunks: unknown[] = []
  const originalPush = chunks.push.bind(chunks)
  const callable = (value: unknown): value is (...args: unknown[]) => unknown => typeof value === 'function'
  chunks.push = (...entries: unknown[]) => {
    for (const entry of entries) {
      if (!Array.isArray(entry)) throw new Error('Invalid runtime capture')
      const callback: unknown = entry[2]
      if (!callable(callback)) throw new Error('Missing runtime callback')
      callback((id: number) => modules[id])
    }
    return originalPush(...entries)
  }
  Reflect.set(dom.window, 'webpackChunk_snapchat_web_calling_app', chunks)
  const page = feedPageFixture({ evaluate: (fn: (value: never) => unknown, value: unknown) =>
    dom.window.eval(`(${fn.toString()})(${JSON.stringify(value)})`) })
  const command = snapchatFriendsFeed.commands.F2
  if (!command || command.driver !== 'local' || !command.authPage) throw new Error('Missing native Friends Stories')
  const collect = async () => normalizeOpenCliRows(await command.read({ page, args: {}, fetch }), 20, 1_048_576, command.fields)
  return { dom, page, command, collect, batch, writes, hooks, chunks,
    signOut: () => { state = { ...state, auth: { authState: 0 } } },
    unfollow: () => { state = { ...state, user: { ...state.user, mutuallyConfirmedFriendIds: [] } } } }
}

describe('Snapchat native Friends Stories', () => {
  it('retains native snap IDs, captions and unencrypted media through the real reader without playback writes', async () => {
    const f = fixture([card(), card(FOREIGN), card(OWNER), { card: { $case: 'singleSnapStoryCard', singleSnapStoryCard: { snaps: [snap()] } } }])
    try {
      expect(await f.command.authPage!.verifyActor(f.page)).toBe(OWNER)
      const items = await f.collect()
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({ id: SNAP_ID, title: 'Native story caption', url: 'https://www.snapchat.com/@nativefriend',
        content: { format: 'html' }, summary: 'Native story caption' })
      expect(items[0]?.content?.text).toContain('<video src="https://cf-st.sc-cdn.net/d/fixture.1034.IRZXSOY?uc=75&amp;mo=public"')
      expect(f.batch).toHaveBeenCalledTimes(1)
      expect(f.writes).not.toHaveBeenCalled()
      expect(f.chunks).toHaveLength(0)
    } finally { f.dom.window.close() }
  })

  it('keeps an encrypted story caption as a summary without publishing encrypted media or keys', async () => {
    const native = snap()
    const f = fixture([card(FRIEND, [{ ...native, mediaInfo: { ...native.mediaInfo, mediaKey: 'private-media-key', mediaIv: 'private-media-iv' } }])])
    try {
      const items = await f.collect()
      expect(items[0]?.summary).toBe('Native story caption')
      expect(items[0]?.content).toBeUndefined()
      expect(JSON.stringify(items)).not.toContain('private-media-key')
      expect(JSON.stringify(items)).not.toContain('fixture.1034')
      expect(f.writes).not.toHaveBeenCalled()
    } finally { f.dom.window.close() }
  })

  it('rejects changed actors, removed membership, empty responses and media-only encrypted cards', async () => {
    for (const action of ['signOut', 'unfollow'] as const) {
      const f = fixture()
      try {
        f.hooks.afterFetch = f[action]
        await expect(f.collect()).rejects.toThrow()
        expect(f.writes).not.toHaveBeenCalled()
      } finally { f.dom.window.close() }
    }
    const native = snap()
    for (const cards of [[], [card(FRIEND, [{ ...native, caption: '', mediaInfo: { ...native.mediaInfo, mediaKey: 'encrypted' } }])]]) {
      const f = fixture(cards)
      try { await expect(f.collect()).rejects.toThrow('no retained readable media or captions') }
      finally { f.dom.window.close() }
    }
  })
})
