import { describe, expect, it } from 'vitest'
import { feeds } from '../../src/feed-sources/wave2/b11.ts'

describe('wave 2 group b11 desktop feeds', () => {
  it('declares session flows and leaves TikTok Live discovery on the existing command', () => {
    const flows = new Map(feeds.map(source => [source.sourceName, Object.keys(source.commands).sort()]))
    expect(flows).toEqual(new Map([
      ['淘宝', ['F4', 'F6']],
      ['闲鱼', ['F1']],
      ['Instagram Reels', ['F1', 'F2', 'F5']],
      ['TikTok Live', ['F2']],
      ['Amazon', ['F1']],
      ['Product Hunt商店发现', ['F4']],
      ['BOSS直聘职位流', ['F1']],
      ['Indeed', ['F1', 'F5']],
      ['LinkedIn Jobs', ['F1', 'F2', 'F4', 'F6']],
      ['Upwork', ['F1', 'F2', 'F4', 'F5', 'F6']],
    ]))
    expect(feeds.find(source => source.sourceName === 'TikTok Live')?.origin).toBe('https://www.tiktok.com')
    for (const name of ['LinkedIn Jobs', 'Upwork']) {
      const readers = Object.values(feeds.find(source => source.sourceName === name)?.commands ?? {})
        .filter(command => command.driver === 'local')
      expect(readers.length).toBeGreaterThan(0)
      expect(readers.every(command => command.browser && command.authentication === 'required' && command.authPage)).toBe(true)
    }
  })
})
