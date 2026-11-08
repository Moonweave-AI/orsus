import { describe, expect, it } from 'vitest'
import { wave5E02Feeds } from '../../src/feed-sources/wave5/e02.ts'
import { openCliFeedDescriptors } from '../../src/feed-sources/index.ts'
import { qingtingSubscribedAlbumFeed } from '../../src/feed-sources/wave7/audio-qingting.ts'

describe('wave 5 desktop batch e02', () => {
  it('uses the native selected subscribed-album reader while leaving the purchased-album batch empty', () => {
    expect(wave5E02Feeds).toEqual([])
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === '蜻蜓FM')
    expect(source?.origin).toBe('https://www.qtfm.cn')
    expect(source?.commands.F2).toBe(qingtingSubscribedAlbumFeed.commands.F2)
    expect(source?.commands.F2).toMatchObject({
      driver: 'local', browser: true, authentication: 'required', input: { kind: 'url', argument: 'album' },
      networkOrigins: ['https://webbff.qtfm.cn', 'https://user.qtfm.cn'],
    })
    expect(source?.commands.F6).toBeDefined()
    expect(source?.search).toBeDefined()
    expect(source?.detail).toBeDefined()
  })
})
