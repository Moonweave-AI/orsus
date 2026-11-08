import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { jdFollowedStores } from '../../src/feed-sources/wave4/d06-jd.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const FOLLOW = 'https://t.jd.com/follow/vender/'

it('verifies the JD actor from the account service and rejects signed-out JSON', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ msg: 'not login', retcode: '1001' }))
    .mockResolvedValueOnce(Response.json({ retcode: '0', data: { userInfo: { baseInfo: { curPin: 'account-key' } } } }))
  const verify = jdFollowedStores.authCookies.verifyActor
  await expect(verify(fetch, 'https://me-api.jd.com')).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(verify(fetch, 'https://me-api.jd.com')).resolves.toBe('account-key')
  expect(fetch.mock.calls[0]?.[0]).toContain('/user_new/info/GetJDUserInfoUnion?')
})

it('reads New Arrivals only for followed JD stores and preserves a store whose storefront is unavailable', async () => {
  const dom = new JSDOM(`<a href="https://mall.jd.com/index-5555.html">Unrelated</a>
    <main><h1>店铺关注</h1>
      <a href="https://mall.jd.com/index-1000487958.html?ref=follow">My store</a>
      <a href="https://mall.jd.com/index-1000487959.html">Unavailable store</a>
      <a href="https://item.jd.com/10000.html">A product</a>
    </main>`, { url: FOLLOW, runScripts: 'outside-only' })
  try {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(`<title>My store - 京东</title><input id="shop_id" type="hidden" value="1000487958">
        <div class="j-module"><div class="jTitle"><span class="jTitleName">新品上架</span></div>
          <ul><li class="jItem"><div class="jDesc"><a href="https://item.jd.com/10000.html">Fresh item</a></div></li></ul>
        </div>
        <div class="j-module"><div class="jTitle"><span class="jTitleName">猜你喜欢</span></div>
          <ul><li class="jItem"><div class="jDesc"><a href="https://item.jd.com/9999.html">Unrelated item</a></div></li></ul>
        </div>`))
      .mockResolvedValueOnce(new Response('Unavailable', { status: 403 }))
    const page = feedPageFixture({
      goto: async (target: string) => { expect(target).toBe(FOLLOW) },
      evaluate: async (fn: string | ((arg: unknown) => unknown), arg: unknown) =>
        dom.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
    })
    await expect(jdFollowedStores.read({ args: {}, page, fetch })).resolves.toEqual([
      { id: '10000', title: 'Fresh item', url: 'https://item.jd.com/10000.html', summary: 'My store · 新品上架' },
      { id: '1000487958', title: 'My store', url: 'https://mall.jd.com/index-1000487958.html' },
      { id: '1000487959', title: 'Unavailable store', url: 'https://mall.jd.com/index-1000487959.html', summary: '新品上架暂不可读' },
    ])
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['https://mall.jd.com/index-1000487958.html', 'https://mall.jd.com/index-1000487959.html'])
    dom.reconfigure({ url: 'https://passport.jd.com/new/login.aspx' })
    await expect(jdFollowedStores.read({ args: {}, page, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally {
    dom.window.close()
  }
})
