import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { wave4D20Feeds } from '../src/feed-sources/wave4/d20.ts'

const bestsellers = 'https://www.aliexpress.com/ssr/300001995/N3KsYt2f3a?disableNav=YES&pha_manifest=ssr&_immersiveMode=true'

function reader() {
  const command = wave4D20Feeds[0]?.commands.F4
  if (command?.driver !== 'local') throw new Error('Expected AliExpress reader')
  expect(command.authentication).toBe('anonymous')
  return command.read
}

function browser(target: { url?: string; html: string; cookies?: string[] }, responses: readonly unknown[] = []) {
  let dom: JSDOM | undefined
  const goto = vi.fn(async (url: string) => {
    dom?.window.close()
    dom = new JSDOM(target.html, { url: target.url ?? url, runScripts: 'outside-only' })
    for (const cookie of target.cookies ?? []) dom.window.document.cookie = cookie
  })
  const evaluate = async (script: string): Promise<unknown> => dom?.window.eval(script)
  const methods = {
    goto, evaluate, startNetworkCapture: async () => true, readNetworkCapture: async () => responses, wait: async () => {},
  }
  const page = new Proxy({} as IPage, {
    get(_target, key): unknown {
      if (!(key in methods)) throw new Error(`Unexpected browser operation: ${String(key)}`)
      return Reflect.get(methods, key)
    },
  })
  return { page, goto, close: () => dom?.window.close() }
}

function product(id: string, href: string, title: string) {
  return `<a class="productContainer " id="${id}" href="${href}"><div aria-label="${title}"></div></a>`
}

it('reads ordered Bestsellers from the fixed first-party browser page', async () => {
  const { page, goto, close } = browser({ html: `<title>Bestsellers</title>
    ${product('3256812714116554', '//www.aliexpress.com/item/3256812714116554.html?pvid=one', 'First &amp; valid')}
    ${product('3256812714116554', '//www.aliexpress.com/item/3256812714116554.html?pvid=duplicate', 'Duplicate')}
    ${product('3256808208079100', '//www.aliexpress.com/item/3256812714116554.html', 'Mismatched ID')}
    ${product('3256808208079100', 'https://foreign.example/item/3256808208079100.html', 'Other host')}
    ${product('3256808208079100', '//www.aliexpress.com/item/3256808208079100.html', 'Second')}` })
  try {
    await expect(reader()({ page, fetch, args: {} })).resolves.toEqual([
      { id: '3256812714116554', title: 'First & valid', url: 'https://www.aliexpress.com/item/3256812714116554.html' },
      { id: '3256808208079100', title: 'Second', url: 'https://www.aliexpress.com/item/3256808208079100.html' },
    ])
    expect(goto.mock.calls).toEqual([[bestsellers]])
  } finally { close() }
})

it('reads the signed-in AliExpress default wishlist and ignores a shared list request', async () => {
  const command = wave4D20Feeds[0]?.commands.F6
  if (command?.driver !== 'local') throw new Error('Missing AliExpress wishlist reader')
  expect(command.authentication).toBe('required')
  const wishlist = 'https://www.aliexpress.com/p/wish-manage/index.html'
  const api = 'https://acs.aliexpress.com/h5/mtop.ae.wishlist.allitems.render/1.0/'
  const response = (request: object, payload: unknown) => ({
    url: api, captureComplete: true, responseStatus: 200,
    requestBodyPreview: new URLSearchParams({ data: JSON.stringify(request) }).toString(),
    responsePreview: `mtopjsonp1(${JSON.stringify(payload)})`,
  })
  const valid = { productId: '1005006608356666', productDetailUrl: '//www.aliexpress.com/item/1005006608356666.html?tracking=1',
    title: { displayTitle: 'Saved product' } }
  const html = '<title>Wishlist</title>'
  const success = { ret: ['SUCCESS::success'], data: { succeed: true,
    mods: { itemList: { content: [{ data: valid }, { data: { ...valid, productId: '1005006608356667' } }] } },
  } }
  const { page, goto, close } = browser({ html }, [
    response({ pageIndex: 1, spreadId: 'other-user' }, { ret: ['FAIL_SYS_NEED_LOGIN'] }),
    response({ pageIndex: 1, wishGroupId: 0 }, { ret: ['FAIL_SYS_TOKEN_EMPTY'] }),
    response({ pageIndex: 1, wishGroupId: 0 }, success),
  ])
  const empty = browser({ html }, [
    response({ pageIndex: 1, wishGroupId: 0 }, { ret: ['SUCCESS'], data: { succeed: true, pageInfo: { totalResults: 0 } } }),
  ])
  const signedOut = browser({ url: 'https://www.aliexpress.com/p/ug-login-page/login.html', html: '<title>Sign in</title>' })
  try {
    await expect(command.read({ page, fetch, args: {} })).resolves.toEqual([
      { id: '1005006608356666', title: 'Saved product', url: 'https://www.aliexpress.com/item/1005006608356666.html' },
    ])
    expect(goto).toHaveBeenCalledWith(wishlist)
    await expect(command.read({ page: empty.page, fetch, args: {} })).resolves.toEqual([])
    await expect(command.read({ page: signedOut.page, fetch, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { close(); empty.close(); signedOut.close() }
})

it('rejects a lookalike page and a provider error-page redirect', async () => {
  const unexpected = browser({ url: bestsellers.replace('www.aliexpress.com', 'example.com'), html: `<title>Bestsellers</title>
    ${product('3256812714116554', 'https://www.aliexpress.com/item/3256812714116554.html', 'Wrong page')}` })
  const blocked = browser({ url: 'https://www.aliexpress.com/s/error/404', html: '<title>404 page</title>' })
  try {
    await expect(reader()({ page: unexpected.page, fetch, args: {} })).rejects.toThrow('recognizable Bestsellers')
    await expect(reader()({ page: blocked.page, fetch, args: {} })).rejects.toThrow('recognizable Bestsellers')
  } finally { unexpected.close(); blocked.close() }
})

it('requires the AliExpress header’s signed-in actor for wishlist retention', async () => {
  const probe = wave4D20Feeds[0]?.commands.F6?.authPage
  if (!probe) throw new Error('Missing AliExpress actor probe')
  const actorCookie = 'xman_us_f=x_user=a|b|c|d|42042'
  const guest = browser({ html: '', cookies: [actorCookie] })
  const account = browser({ html: '', cookies: [actorCookie, 'xman_us_t=sign=y'] })
  const missingActor = browser({ html: '', cookies: ['xman_us_t=sign=y'] })
  try {
    await Promise.all([guest.goto(probe.url), account.goto(probe.url), missingActor.goto(probe.url)])
    await expect(probe.verifyActor(guest.page)).resolves.toBeNull()
    await expect(probe.verifyActor(account.page)).resolves.toBe('42042')
    await expect(probe.verifyActor(missingActor.page)).rejects.toThrow('did not verify the current account')
  } finally { guest.close(); account.close(); missingActor.close() }
})
