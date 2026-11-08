import { expect, it } from 'vitest'
import { wave4D15Feeds } from '../../src/feed-sources/wave4/d15.ts'
import { youtubeAtomNativeFeed } from '../../src/feed-sources/wave6/youtube-atom-native.ts'

const id = 'dQw4w9WgXcQ'
const guid = `yt:video:${id}`
const url = `https://www.youtube.com/watch?v=${id}`

it('uses the existing public video search and exact-description commands under the Atom source F5', () => {
  const maintained = wave4D15Feeds.find(source => source.sourceName === 'YouTube')
  expect(youtubeAtomNativeFeed.search?.flow).toBe('F5')
  expect(youtubeAtomNativeFeed.search?.command).toBe(maintained?.search?.command)
  expect(youtubeAtomNativeFeed.detail?.command).toBe(maintained?.detail?.command)
  expect(youtubeAtomNativeFeed.search?.command.authentication).toBe('anonymous')
  expect(youtubeAtomNativeFeed.detail?.command.fields).toMatchObject({ id: 'videoId', summary: 'description' })
  expect(youtubeAtomNativeFeed.commands).toEqual({})
})

it('normalizes an exact Atom GUID to its video ID and retains the existing canonical-URL aliases', () => {
  const normalize = youtubeAtomNativeFeed.detail?.legacyId
  if (!normalize) throw new Error('Missing Atom video ID normalization')
  expect(normalize({ id: guid, url })).toBe(id)
  expect(normalize({ id: guid })).toBe(id)
  expect(normalize({ id: guid, url: `${url}&list=PLfixture` })).toBe(id)
  expect(normalize({ id: url, url })).toBe(id)
  expect(normalize({ id, url })).toBeUndefined()
})

it('rejects malformed Atom GUIDs and a GUID whose retained URL selects another video or host', () => {
  const normalize = youtubeAtomNativeFeed.detail?.legacyId
  if (!normalize) throw new Error('Missing Atom video ID normalization')
  for (const wrong of ['yt:video:short', 'yt:video:' + id + ':extra', 'yt:video:bad!bad!bad']) {
    expect(normalize({ id: wrong, url })).toBeUndefined()
  }
  for (const wrong of ['https://evil.example/watch?v=' + id, 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', `${url}&v=aqz-KE-bpKQ`]) {
    expect(normalize({ id: guid, url: wrong })).toBeUndefined()
  }
})
