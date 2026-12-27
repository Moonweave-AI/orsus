import { expect, it, vi } from 'vitest'
import { apply } from '../src/index.ts'
import { SHARE_CHECK_PATH } from '../src/types.ts'

it('serves the page check only while a connection is mounted', () => {
  const inject = vi.fn()
  apply({ inject } as never)
  expect(inject).toHaveBeenCalledExactlyOnceWith(['connection'], expect.any(Function))
})

it('says a tab can be shared only when the agent browser can drive it for that Session', async () => {
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  const mounted: { browser?: { hostTabReady?(session: string): boolean } } = {}
  apply({
    get: () => mounted.browser,
    inject: (_services: string[], mount: (scope: unknown) => void) => {
      mount({ effect: (run: () => unknown) => run(), connection: { fetch: { register:
        (route: { path: string; fetch: (request: Request) => Promise<Response> }) => { routes.set(route.path, route.fetch) } } } })
    },
  } as never)
  const usable = async (session: string): Promise<unknown> =>
    (await routes.get(SHARE_CHECK_PATH)!(new Request(`http://orsus.internal${SHARE_CHECK_PATH}?session=${session}`))).json()
  expect(await usable('a')).toEqual({ usable: false })
  mounted.browser = { hostTabReady: session => session === 'a' }
  expect(await usable('a')).toEqual({ usable: true })
  expect(await usable('b')).toEqual({ usable: false })
})
