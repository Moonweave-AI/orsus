import { generateKeyPairSync } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { appleClientSecret, authorizationUrl, pollGitHubDeviceToken, redeemOAuth, requestGitHubDeviceCode, verifyProviderToken, type OAuthClient } from '../src/oauth.ts'

const client: OAuthClient = {
  clientId: 'client', clientSecret: 'secret', teamId: 'team', keyId: 'key', privateKey: '',
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

it('builds provider authorization pages without putting secrets in the query', () => {
  expect(authorizationUrl('google', client, 'http://127.0.0.1:9/oauth/callback', 'state', 'challenge'))
    .toContain('https://accounts.google.com/o/oauth2/v2/auth')
  expect(authorizationUrl('github', client, 'http://127.0.0.1:9/oauth/callback', 'state', 'challenge'))
    .toContain('https://github.com/login/oauth/authorize')
  const apple = new URL(authorizationUrl('apple', client, 'http://127.0.0.1:9/oauth/callback', 'state', 'challenge'))
  expect(apple.origin).toBe('https://appleid.apple.com')
  expect(apple.searchParams.get('response_mode')).toBe('form_post')
  expect(apple.searchParams.get('client_secret')).toBeNull()
  expect(() => authorizationUrl('google', { ...client, clientId: '' }, 'http://127.0.0.1:9/oauth/callback', 's', 'c')).toThrow('oauth: client')
})

it('signs an Apple client secret and refuses an incomplete key', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const secret = appleClientSecret({ ...client, privateKey: pem }, 1_700_000_000)
  expect(secret.split('.')).toHaveLength(3)
  expect(() => appleClientSecret(client)).toThrow('oauth: apple')
})

it('redeems Google only when the email is verified', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('https://oauth2.googleapis.com/')) return json({ access_token: 'token' })
    return json({ sub: 'google-1', email: 'a@b.co', email_verified: true })
  }))
  await expect(redeemOAuth('google', client, 'http://127.0.0.1:9/oauth/callback', 'code', 'verifier', AbortSignal.timeout(1_000)))
    .resolves.toEqual({ subject: 'google-1', email: 'a@b.co', name: '', handle: 'a' })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('token') ? json({ access_token: 'token' }) : json({ sub: 'google-1', email: 'a@b.co', email_verified: false })))
  await expect(redeemOAuth('google', { ...client, clientSecret: '' }, 'http://127.0.0.1:9/oauth/callback', 'code', 'verifier', AbortSignal.timeout(1_000)))
    .rejects.toThrow('oauth: email')
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('token') ? json({ access_token: 'token' }) : json({}, 401)))
  await expect(redeemOAuth('google', client, 'http://127.0.0.1:9/oauth/callback', 'code', 'verifier', AbortSignal.timeout(1_000)))
    .rejects.toThrow('oauth: profile')
})

it('uses a verified GitHub email when the profile email is private', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('https://github.com/login/oauth/access_token')) return json({ access_token: 'token' })
    if (url === 'https://api.github.com/user') return json({ id: 9, email: null, name: null, login: 'ada' })
    return json([{ email: 'hidden@b.co', primary: true, verified: true }])
  }))
  await expect(redeemOAuth('github', client, 'http://127.0.0.1:9/oauth/callback', 'code', 'verifier', AbortSignal.timeout(1_000)))
    .resolves.toEqual({ subject: '9', email: 'hidden@b.co', name: 'ada', handle: 'ada' })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('access_token')) return json({ access_token: 'token' })
    if (url.endsWith('/user')) return json({ id: 9, email: null, name: 'Ada', login: 'ada' })
    return json([{ email: 'hidden@b.co', primary: false, verified: false }])
  }))
  await expect(redeemOAuth('github', client, 'http://127.0.0.1:9/oauth/callback', 'code', 'verifier', AbortSignal.timeout(1_000)))
    .rejects.toThrow('oauth: email')
  await expect(redeemOAuth('github', { ...client, clientSecret: '' }, 'http://127.0.0.1:9/oauth/callback', 'code', 'verifier', AbortSignal.timeout(1_000)))
    .rejects.toThrow('oauth: client')
})

it('reads the email from an Apple id token', async () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const payload = Buffer.from(JSON.stringify({ sub: 'apple-1', email: 'relay@privaterelay.appleid.com' })).toString('base64url')
  vi.stubGlobal('fetch', vi.fn(async () => json({ id_token: `header.${payload}.sig` })))
  await expect(redeemOAuth('apple', { ...client, privateKey: pem }, 'http://127.0.0.1:9/oauth/callback', 'code', 'verifier', AbortSignal.timeout(1_000)))
    .resolves.toMatchObject({ subject: 'apple-1', email: 'relay@privaterelay.appleid.com' })
  vi.stubGlobal('fetch', vi.fn(async () => json({ id_token: 'not-a-jwt' })))
  await expect(redeemOAuth('apple', { ...client, privateKey: pem }, 'http://127.0.0.1:9/oauth/callback', 'code', 'verifier', AbortSignal.timeout(1_000)))
    .rejects.toThrow('oauth: token')
  vi.stubGlobal('fetch', vi.fn(async () => json({ id_token: `header.${Buffer.from('{"sub":"apple-1"}').toString('base64url')}.sig` })))
  await expect(redeemOAuth('apple', { ...client, privateKey: pem }, 'http://127.0.0.1:9/oauth/callback', 'code', 'verifier', AbortSignal.timeout(1_000)))
    .rejects.toThrow('oauth: email')
})

it('verifies live Google and GitHub tokens including avatars and verified emails', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return json({ sub: 'g-42', email: 'ada@google.test', email_verified: true, name: 'Ada', picture: 'https://lh3.googleusercontent.com/ada.png' })
    }
    if (url === 'https://api.github.com/user') {
      return json({ id: 77, email: 'public@github.test', name: 'Octo', login: 'octo', avatar_url: 'https://avatars.githubusercontent.com/u/77' })
    }
    if (url === 'https://api.github.com/user/emails') {
      return json([{ email: 'verified@github.test', primary: true, verified: true }])
    }
    return json({}, 404)
  }))
  await expect(verifyProviderToken('google', 'google-tok', AbortSignal.timeout(1_000))).resolves.toEqual({
    subject: 'g-42', email: 'ada@google.test', name: 'Ada', handle: 'ada', picture: 'https://lh3.googleusercontent.com/ada.png',
  })
  await expect(verifyProviderToken('github', 'ghp_tok', AbortSignal.timeout(1_000))).resolves.toEqual({
    subject: '77', email: 'verified@github.test', name: 'Octo', handle: 'octo', picture: 'https://avatars.githubusercontent.com/u/77',
  })
  await expect(verifyProviderToken('github', '   ', AbortSignal.timeout(1_000))).rejects.toThrow('oauth: token')
})

it('requests and polls a GitHub device code', async () => {
  let polls = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === 'https://github.com/login/device/code') {
      return json({ device_code: 'dev-1', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 600, interval: 0.05 })
    }
    polls++
    if (polls === 1) return json({ error: 'authorization_pending' })
    return json({ access_token: 'gho_approved' })
  }))
  const code = await requestGitHubDeviceCode('gh-client', AbortSignal.timeout(2_000))
  expect(code.userCode).toBe('ABCD-1234')
  const token = await pollGitHubDeviceToken('gh-client', code.deviceCode, 0.05, Date.now() + 5_000, AbortSignal.timeout(2_000))
  expect(token).toBe('gho_approved')
  expect(polls).toBe(2)
})
