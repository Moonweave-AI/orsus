import { expect, it } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { readAliRankBoard } from '../../src/feed-sources/wave4/d06-ali-rank.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const board = 'https://huodong.taobao.com/wow/z/tbhome/tbpc-venue/rank?tagId=106092566&secondTab=18'
const api = 'https://h5api.m.taobao.com/h5/mtop.tmall.kangaroo.core.service.route.aldlampservice/1.0/'
const requested = { appId: '16361998', resId: '16361998', bizId: '1111', tagId: '106092566', rankType: '18', channel: '1', curPageUrl: board }
const payload = { ret: ['SUCCESS::调用成功'], data: { resultValue: { '16361998': { data: [{ itemList: [
  { itemId: '75002', title: 'First ranking item', url: '//detail.tmall.com/item.htm?id=75002&spm=ignore' },
  { itemId: '75001', title: 'Unmatched item', url: 'https://item.taobao.com/item.htm?id=00000' },
  { itemId: '75003', title: 'Third ranking item', url: 'https://item.taobao.com/item.htm?id=75003' },
] }] } } } }

function capture(data: unknown, body: unknown) {
  return { url: api + '?' + new URLSearchParams({ data: JSON.stringify(data) }).toString(),
    captureComplete: true, responseStatus: 200, responsePreview: `mtopjsonp1(${JSON.stringify(body)})` }
}

function reader(entries: readonly unknown[], login = false) {
  let current = ''
  return feedPageFixture({
    goto: async (url: string) => { current = login ? 'https://login.taobao.com/member/login.jhtml' : url },
    startNetworkCapture: async () => true,
    readNetworkCapture: async () => entries,
    wait: async () => {},
    evaluate: async () => current,
  })
}

it('uses only the requested official board and preserves native product positions', async () => {
  const page = reader([
    capture({ ...requested, appId: '16354966' }, payload),
    capture({ ...requested, tagId: '102554721' }, payload),
    capture(requested, { ret: ['FAIL_SYS_TOKEN_EMPTY::令牌为空'] }),
    capture(requested, payload),
  ])
  await expect(readAliRankBoard({ page, fetch, args: { board: board + '&spm=a21bo.29414687.1000.d1_link' } })).resolves.toEqual([
    { id: '75002', title: 'First ranking item', url: 'https://detail.tmall.com/item.htm?id=75002', summary: '天猫榜单 · 第 1 位' },
    { id: '75003', title: 'Third ranking item', url: 'https://item.taobao.com/item.htm?id=75003', summary: '天猫榜单 · 第 3 位' },
  ])
})

it('recognizes the official login redirect and rejects out-of-scope ranking URLs', async () => {
  const page = reader([], true)
  await expect(readAliRankBoard({ page, fetch, args: { board } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(readAliRankBoard({ page, fetch, args: { board: board.replace('huodong.taobao.com', 'example.com') } })).rejects.toThrow('Invalid')
})
