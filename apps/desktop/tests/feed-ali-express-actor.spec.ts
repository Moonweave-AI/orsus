/** Current native account-model guest responses and isolated identity-parser fixtures. */
import { readFile } from 'node:fs/promises'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { aliExpressActorPage } from '../src/feed-sources/wave7/ali-express-actor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const config = { pageName: 'an-account', pageVersion: '106caa4cbe72523855928e514237a62a', needLogin: true, data: { timeZone: 'GMT+0000' } }
const capturedGuest: unknown = JSON.parse(await readFile(new URL('./fixtures/ali-express-actor/guest-account.json', import.meta.url), 'utf8'))
const capturedSignOut: unknown = JSON.parse(await readFile(new URL('./fixtures/ali-express-actor/not-login.json', import.meta.url), 'utf8'))

function model(profile: object, extraInfo = false) {
  return { success: true, data: { data: {
    info_1888: { type: 'info', fields: { info: profile } },
    info_9999: { type: 'info', fields: { info: { userId: '999' } } },
  }, hierarchy: { root: 'root', structure: { root: extraInfo ? ['info_1888', 'info_9999'] : ['info_1888'] } } } }
}

function browser(body: unknown, pageConfig: object = config) {
  const dom = new JSDOM('', { url: aliExpressActorPage.url, runScripts: 'outside-only' })
  const request = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body)))
  Reflect.set(dom.window, '_dida_config_', pageConfig)
  Reflect.set(dom.window, 'fetch', request)
  dom.window.document.cookie = 'xman_us_t=sign=y; Path=/'
  dom.window.document.cookie = 'xman_us_f=x_user=a|b|c|d|999; Path=/'
  const page = feedPageFixture({ evaluate: async (script: string | ((...args: never[]) => unknown), ...args: unknown[]) =>
    dom.window.eval(buildEvaluateExpression(script, args)) })
  return { page, request, close: () => { dom.window.close() } }
}

it.each([capturedSignOut, capturedGuest])('rejects captured native guest responses despite a signed-in cookie marker', async (body) => {
  const current = browser(body)
  try { await expect(aliExpressActorPage.verifyActor(current.page)).resolves.toBeNull() } finally { current.close() }
})

it('reads the server profile without sending cookie or page-supplied actor IDs', async () => {
  const current = browser(model({ userId: '42042' }), { ...config, data: { ...config.data, memberSeq: '999', buyerAliId: '999' } })
  try {
    await expect(aliExpressActorPage.verifyActor(current.page)).resolves.toBe('42042')
    expect(current.request.mock.calls).toEqual([[
      'https://www.aliexpress.com/fn/an-account/index?pageVersion=106caa4cbe72523855928e514237a62a&needLogin=true&timeZone=GMT%2B0000',
      { credentials: 'include', redirect: 'error', cache: 'no-store' },
    ]])
  } finally { current.close() }
})

it.each([model({ userId: '42042', isGuAeGuest: true }), model({ userId: '42042', isGuAeGuest: 'true' })])('rejects guest-marked server identities', async (body) => {
  const current = browser(body)
  try { await expect(aliExpressActorPage.verifyActor(current.page)).resolves.toBeNull() } finally { current.close() }
})

it.each([model({ userId: '42042' }, true), model({ userId: 'not-an-id' }), { success: true, data: {} }])('rejects ambiguous or malformed account models', async (body) => {
  const current = browser(body)
  try { await expect(aliExpressActorPage.verifyActor(current.page)).rejects.toThrow() } finally { current.close() }
})

it.each([{ ...config, needLogin: false }, { ...config, pageVersion: 'old' }, { ...config, pageName: 'another-page' }])('rejects an unmatched native page producer', async (pageConfig) => {
  const current = browser(model({ userId: '42042' }), pageConfig)
  try {
    await expect(aliExpressActorPage.verifyActor(current.page)).rejects.toThrow('current profile request')
    expect(current.request).not.toHaveBeenCalled()
  } finally { current.close() }
})
