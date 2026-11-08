import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors } from '../../src/feed-adapters.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const api = 'https://api.gamer.com.tw/common/v1/navigation_notification.php?type=1'
const news = 'https://gnn.gamer.com.tw/detail.php?sn=75960'
const wall = 'https://wall.gamer.com.tw/post.php?sn=602921'
const guild = 'https://guild.gamer.com.tw/post_detail.php?gsn=14917&sn=24627821'
const notice = { url: `${news}&from=notification`, message: '<b>巴哈姆特</b> &amp; news', date: '2026-11-06T11:00:00+08:00' }

function token(userid: string, exp = 2147483647) {
  const claims = Buffer.from(JSON.stringify({ userid, exp })).toString('base64url')
  return [{ name: 'BAHARUNE', value: `header.${claims}.signature` }, { name: 'BAHAID', value: 'display' }]
}

function selectedReader() {
  const command = openCliFeedDescriptors.find(source => source.sourceName === 'Bahamut巴哈姆特')?.commands.F2
  if (command?.driver !== 'local' || !command.authCookies) throw new Error('Missing Bahamut subscription reader')
  expect(command.authCookies.names).toEqual(['BAHARUNE'])
  return command.read
}

it('reads subscription notices for the unchanged authenticated account and retains canonical native item links', async () => {
  const read = selectedReader()
  const dom = new JSDOM('', { url: api, runScripts: 'outside-only' })
  const getCookies = vi.fn().mockResolvedValue(token('owner'))
  const page = feedPageFixture({
    getCookies,
    evaluate: (fn: (arg: never) => unknown, arg: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  const sessionFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ data: { list: [
    notice, { ...notice, url: news }, { ...notice, url: 'https://user.gamer.com.tw/logout.php' },
    { ...notice, url: 'https://forum.gamer.com.tw/C.php?bsn=60404&snA=39701&page=2', date: '1 小時前' },
    { ...notice, url: `${wall}&from=notification` }, { ...notice, url: `${guild}&from=notification` },
    { ...notice, url: 'https://guild.gamer.com.tw.example/post_detail.php?gsn=14917&sn=24627821' },
    { ...notice, url: 'https://guild.gamer.com.tw/post_detail.php?gsn=14917' },
  ] } }))
  try {
    await expect(read({ page, sessionFetch, args: {}, fetch: vi.fn<typeof fetch>() })).resolves.toEqual([
      { id: news, title: '巴哈姆特 & news', url: news, publishedAt: notice.date },
      { id: 'https://forum.gamer.com.tw/C.php?bsn=60404&snA=39701', title: '巴哈姆特 & news', url: 'https://forum.gamer.com.tw/C.php?bsn=60404&snA=39701' },
      { id: wall, title: '巴哈姆特 & news', url: wall, publishedAt: notice.date },
      { id: guild, title: '巴哈姆特 & news', url: guild, publishedAt: notice.date },
    ])
    expect(getCookies.mock.calls).toEqual([[{ url: api }], [{ url: api }]])
    expect(sessionFetch.mock.calls[0]?.[0]).toBe(api)
  } finally {
    dom.window.close()
  }
})

it('rejects missing and expired sessions, the provider’s sign-out response, and an account switch', async () => {
  const read = selectedReader()
  const getCookies = vi.fn().mockResolvedValueOnce([{ name: 'BAHAID', value: 'owner' }])
    .mockResolvedValueOnce(token('owner', 1))
    .mockResolvedValueOnce(token('owner')).mockResolvedValueOnce(token('owner')).mockResolvedValueOnce(token('different'))
  const page = feedPageFixture({ getCookies })
  const sessionFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ error: { code: 401, status: 'NO_LOGIN' } }))
    .mockResolvedValueOnce(Response.json({ data: { list: [notice] } }))
  const context = { page, sessionFetch, args: {}, fetch: vi.fn<typeof fetch>() }
  await expect(read(context)).rejects.toThrow('Platform sign-in required')
  await expect(read(context)).rejects.toThrow('Platform sign-in required')
  expect(sessionFetch).not.toHaveBeenCalled()
  await expect(read(context)).rejects.toThrow('Platform sign-in required')
  await expect(read(context)).rejects.toThrow('Platform sign-in required')
  expect(sessionFetch).toHaveBeenCalledTimes(2)
})
