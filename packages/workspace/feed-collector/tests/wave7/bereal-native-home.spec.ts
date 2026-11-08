/** Fresh current Home and MyState responses retain native operations, verified friends and daily visibility. */
import protobuf from 'protobufjs'
import { expect, it } from 'vitest'
import { BeRealNativeHome } from '../../src/platform-batches/wave7/bereal-native-home.ts'
import type { BeRealNativeRpcRequest } from '../../src/platform-batches/wave7/bereal-native-rpc.ts'
import { nativeHome, nativeState, type NativeHomePost } from './bereal-native-fixture.ts'

const actor = 'fixture-owner-uid'
const friend: NativeHomePost = { id: 'native-post-0001', userId: 'friend-uid-0001', username: 'friend', caption: 'Native current friend post' }
function fixture(state = nativeState(), home = nativeHome()) {
  const replies = [home, state], requests: BeRealNativeRpcRequest[] = []
  const reader = new BeRealNativeHome(1_048_576, async (request) => {
    requests.push(request)
    const reply = replies.shift()
    if (!reply) throw new Error('Unexpected native request')
    return reply
  })
  return { reader, requests }
}
function collect(f: ReturnType<typeof fixture>, selected?: string) {
  return f.reader.collect(actor, selected, 20, { authorization: 'Bearer private-current-token-fixture' }, AbortSignal.timeout(1000))
}

it('uses native fresh state and hard refresh, then resolves ordered operation IDs to verified current friend posts', async () => {
  const f = fixture(nativeState(), nativeHome({ inverse: true, memberIds: ['native-post-0002', 'native-post-0001'] }))
  const posts = await collect(f)
  expect(posts.map(post => post.id)).toEqual(['native-post-0002', 'native-post-0001'])
  expect(posts[0]?.url).toBe('https://bere.al/another')
  expect(posts[0]?.content?.text).toContain('Second native caption')
  expect(posts[0]?.content?.text).toContain('<img src="https://cdn-us1.bereal.network/Photos/')
  expect(f.requests.map(request => request.method)).toEqual([
    '/public.home.v2.FeedService/GetHomeFeed', '/public.home.v2.StateService/GetMyState',
  ])
  expect([...f.requests[1]!.body]).toEqual([18, 0])
  const home = protobuf.Reader.create(f.requests[0]!.body)
  expect([home.uint32(), home.string(), home.pos === home.len]).toEqual([90, 'hard_refresh', true])
  expect(f.requests[0]?.headers['bereal-flag-close-friends-ranking']).toBe('true')
  expect(f.requests.every(request => request.headers.authorization === 'Bearer private-current-token-fixture')).toBe(true)
  const selected = fixture()
  expect((await collect(selected, 'another')).map(post => post.id)).toEqual(['native-post-0002'])
})

it('excludes recommendations, public/FOF posts, own posts, sponsored entries and nonmember hydrated posts', async () => {
  const posts = [friend,
    { ...friend, id: 'stranger-post-01', userId: 'stranger-uid-01', username: 'stranger' },
    { ...friend, id: 'public-post-001', visibility: [1, 2] }, { ...friend, id: 'fof-post-000001', visibility: [2, 3] },
    { ...friend, id: 'own-post-000001', userId: actor, username: 'owner' },
    { ...friend, id: 'sponsored-post1', sponsored: true }, { ...friend, id: 'hydration-only1' },
  ]
  const f = fixture(nativeState(), nativeHome({ posts, friends: [friend.userId], memberIds: posts.slice(0, -1).map(post => post.id) }))
  expect((await collect(f)).map(post => post.id)).toEqual([friend.id])
  const unknown = fixture(nativeState(), nativeHome({ completeFriends: false }))
  await expect(collect(unknown)).rejects.toMatchObject({ code: 'unavailable' })
  const missing = fixture(nativeState(), nativeHome({ memberIds: ['missing-post-01'] }))
  await expect(collect(missing)).rejects.toMatchObject({ code: 'protocol' })
  const ad = fixture(nativeState(), nativeHome({ posts: [friend], ad: true }))
  await expect(collect(ad)).rejects.toMatchObject({ code: 'unavailable' })
})

it('binds current-moment visibility to authoritative MyState post IDs while preserving visible older posts', async () => {
  await expect(collect(fixture(nativeState([]), nativeHome({ posts: [friend] })))).rejects.toMatchObject({ code: 'denied' })
  const previous = fixture(nativeState([]), nativeHome({ posts: [{ ...friend, momentId: 'previous-moment-01' }] }))
  expect((await collect(previous)).map(post => post.id)).toEqual([friend.id])
  const failed = fixture(nativeState([], 'native-moment-0001', true))
  await expect(collect(failed)).rejects.toMatchObject({ code: 'unavailable' })
  expect(failed.requests).toHaveLength(2)
  const stale = fixture(nativeState(), nativeHome({ errors: true }))
  await expect(collect(stale)).rejects.toMatchObject({ code: 'unavailable' })
  const missing = fixture(nativeState([], ''))
  await expect(collect(missing)).rejects.toMatchObject({ code: 'protocol' })
})

it('applies the native tagged-user exception only to mention/tag types for the verified actor', async () => {
  const tagged = fixture(nativeState([]), nativeHome({
    posts: [{ ...friend, tags: [{ targetedUserId: actor, type: 1, isUntagged: true }] }],
  }))
  expect((await collect(tagged)).map(post => post.id)).toEqual([friend.id])
  for (const tag of [{ targetedUserId: actor, type: 3 }, { targetedUserId: 'unrelated-actor', type: 2 }]) {
    await expect(collect(fixture(nativeState([]), nativeHome({ posts: [{ ...friend, tags: [tag] }] })))).rejects.toMatchObject({ code: 'denied' })
  }
})

it('applies native delete members and clears in operation order without retaining hydration-only records', async () => {
  const member = protobuf.Writer.create().uint32(10).string('native-post-0001').finish()
  const deletion = protobuf.Writer.create().uint32(18).bytes(protobuf.Writer.create().uint32(10).bytes(member).finish()).finish()
  const appended = (operation: Uint8Array) => Buffer.concat([nativeHome(), protobuf.Writer.create().uint32(34).bytes(operation).finish()])
  expect((await collect(fixture(nativeState(), appended(deletion)))).map(post => post.id)).toEqual(['native-post-0002'])
  const cleared = protobuf.Writer.create().uint32(26).bytes(new Uint8Array()).finish()
  await expect(collect(fixture(nativeState(), appended(cleared)))).rejects.toMatchObject({ code: 'unavailable' })
})

it('rejects foreign or unknown native media and keeps captions escaped with native video references', async () => {
  for (const changed of [{ primaryUrl: 'https://foreign.test/Photos/private.jpg' }, { mediaType: 0 }]) {
    await expect(collect(fixture(nativeState(), nativeHome({ posts: [{ ...friend, ...changed }] })))).rejects.toMatchObject({ code: 'protocol' })
  }
  const video = fixture(nativeState(), nativeHome({ posts: [{ ...friend, mediaType: 2, caption: '<script>private</script>',
    primaryUrl: 'https://cdn-us1.bereal.network/post-media/camera.mp4?token=fixture' }] }))
  const result = await collect(video)
  expect(result[0]?.content?.text).toContain('&lt;script&gt;private&lt;/script&gt;')
  expect(result[0]?.content?.text).toContain('<video src="https://cdn-us1.bereal.network/post-media/')
})
