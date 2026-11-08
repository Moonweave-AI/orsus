import { expect, it } from 'vitest'
import captured from './fixtures/audio-douban/native-ranking.json' with { type: 'json' }
import { doubanNativePlaylistRanking as route } from '../src/platform-batches/wave7/audio-douban.ts'
import { doubanFmPlaylistDetail as detail } from '../src/platform-batches/wave4/d07-douban-fm.ts'

it('retains the complete native ranking page in source order and identifies the exact description lookup', () => {
  const items = route.parse!(JSON.stringify(captured))
  expect(items).toHaveLength(captured.request.data.playLists.length)
  expect(items.map(item => item.id)).toEqual(captured.request.data.playLists.map(row => String(row.header.id)))
  expect(items[0]).toMatchInlineSnapshot(`
    {
      "id": "8589934963",
      "summary": "2023-04-26T08:32:45.000Z
    九十年代是英伦摇滚的顶峰时期是一个无可厚非的事实。什么是英伦摇滚？oasis的狂妄不羁时，Radiohead的孤独与消沉，travis和thirteen senses的率真与优美，狂傲，内敛，优美，晦涩，不可一世，极端脆弱，仿佛所有的情感，思想都可以在这里交汇，然后幻化成一首首绝美的旋律，让你欢笑，让你哭泣，更重要的是，让你思考。",
      "title": "英伦三岛的沉浮 · 90′s Britpop",
      "url": "https://doubanfm.kuwo.cn/m/playlist.html?id=8589934963",
    }
  `)
  const item = items[0]!
  expect(detail.resolve(item, 'F4')?.href).toBe('https://u6.kuwo.cn/cgi-bin/musicu.fcg')
  expect(detail.resolve({ ...item, id: '8589934964' }, 'F4')).toBeUndefined()
  expect(detail.resolve(item, 'F5')?.href).toBe('https://u6.kuwo.cn/cgi-bin/musicu.fcg')
  expect(detail.coverage).toBe('summary')
  expect(JSON.parse(detail.postJson!(item)!)).toMatchObject({ detail: { module: 'fm.mooDetailPage.MooPlaylistDetailSvr',
    method: 'QueryPlaylistDetailEx', param: { id: 8589934963, lastIndex: 0 } } })
})

it('rejects resource-type changes and duplicate or hidden native playlist rows', () => {
  const changed = structuredClone(captured)
  changed.request.data.rankType = 3
  expect(() => route.parse!(JSON.stringify(changed))).toThrow()
  const duplicate = structuredClone(captured)
  duplicate.request.data.playLists.push(duplicate.request.data.playLists[0]!)
  expect(() => route.parse!(JSON.stringify(duplicate))).toThrow()
  const hidden = structuredClone(captured)
  hidden.request.data.playLists[0]!.header.status = 1
  expect(() => route.parse!(JSON.stringify(hidden))).toThrow()
})
