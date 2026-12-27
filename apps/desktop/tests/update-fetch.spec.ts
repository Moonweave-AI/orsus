import { expect, it } from 'vitest'
import { environmentProxy } from '../src/update-fetch.ts'

it('turns a proxy named by the environment into Chromium rules and leaves the system setting otherwise', () => {
  expect(environmentProxy({})).toBeUndefined()
  expect(environmentProxy({ HTTPS_PROXY: 'http://user:secret@proxy.example:8080', NO_PROXY: 'corp.example, .lan' }))
    .toEqual({ proxyRules: 'https=http://proxy.example:8080', proxyBypassRules: '<local>,corp.example,.lan' })
  expect(environmentProxy({ all_proxy: 'socks5h://127.0.0.1:1080' })?.proxyRules)
    .toBe('http=socks5://127.0.0.1:1080;https=socks5://127.0.0.1:1080')
  expect(environmentProxy({ all_proxy: 'socks4://127.0.0.1:1080' })?.proxyRules)
    .toBe('http=socks4://127.0.0.1:1080;https=socks4://127.0.0.1:1080')
  expect(environmentProxy({ HTTP_PROXY: '127.0.0.1:7890', HTTPS_PROXY: 'proxy.corp.local:8080' })?.proxyRules)
    .toBe('http=http://127.0.0.1:7890;https=http://proxy.corp.local:8080')
  expect(environmentProxy({ HTTP_PROXY: 'file:///tmp/proxy' })).toBeUndefined()
})
