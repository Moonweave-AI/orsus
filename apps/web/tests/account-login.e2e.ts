// The shipped Web Loader and a real Chromium exercise local account sign-in.
// The loopback Platform fixture supplies profile images and an expired grant.
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { credentialKey } from '@moonweaveai/orsus-credentials'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest'
import { compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

const OVERLAY_TEMPLATE = fileURLToPath(new URL('./fixtures/account-login/cordis.patch.yml', import.meta.url))
const MODE = webSnapshotMode()
const TOKEN = 'orsus_web_login_test'
const CODE = 'web-login-code'
const AVATAR_EXPECTED = fileURLToPath(new URL('./expected/account-login/avatar-retry.expected.md', import.meta.url))

/** Loopback Platform double: authorization handoff, code exchange, and the signed-in profile reads. */
async function mockPlatform() {
  const inits: Record<string, unknown>[] = []
  const pages: string[] = []
  let state: string | undefined
  let redirectUri: string | undefined
  let avatarRequests = 0
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const reply = (payload: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: payload } }))
    }
    if (url.pathname === '/dsh/authorize') {
      pages.push(url.href)
      // The user approves at once: Platform returns the browser to the Host callback.
      const callback = new URL(redirectUri ?? '/')
      callback.searchParams.set('code', CODE)
      callback.searchParams.set('state', state ?? '')
      res.writeHead(302, { location: callback.href }).end()
      return
    }
    if (url.pathname === '/dsh/authorized') {
      pages.push(url.href)
      res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Authorized</title>')
      return
    }
    if (req.method === 'POST' && url.pathname.startsWith('/auth-api/v0/dsh/')) {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => { body += chunk })
      req.on('end', () => {
        const payload = JSON.parse(body) as Record<string, unknown>
        if (url.pathname === '/auth-api/v0/dsh/auth_init') {
          inits.push(payload)
          state = String(payload.state)
          redirectUri = String(payload.redirect_uri)
          reply({ authorize_url: `${origin}/dsh/authorize?authorize_id=web`, authorize_id: 'web', expires_in: 300 })
          return
        }
        if (url.pathname === '/auth-api/v0/dsh/auth_exchange' && payload.code === CODE) {
          reply({ token: TOKEN, authorized_url: `${origin}/dsh/authorized` })
          return
        }
        res.writeHead(404).end()
      })
      return
    }
    if (url.pathname === '/avatar.svg') {
      avatarRequests++
      if (avatarRequests < 3) { res.writeHead(503, { 'cache-control': 'no-store' }).end(); return }
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=3600' })
        .end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16" fill="blue"/></svg>')
      return
    }
    if (req.headers['x-orsus-auth-token'] !== TOKEN) { res.writeHead(401).end(); return }
    if (url.pathname === '/auth-api/v0/users/current') {
      // `email` is required by the provider's profile schema even when the account has none.
      reply({ id: 'web-user', email: '', id_profile: { name: 'Web User', picture: `${origin}/platform-avatar.svg` } })
      return
    }
    if (url.pathname === '/api/v0/users/get_user_summary') {
      reply({ normal_wallets: [{ currency: 'CNY', balance: '1.00' }], bonus_wallets: [] })
      return
    }
    if (url.pathname === '/api/v0/users/get_unnotified_bonuses') { reply([]); return }
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('account login: missing mock listener')
  const origin = `http://127.0.0.1:${String(address.port)}`
  return {
    origin, inits, pages, avatarRequests: () => avatarRequests,
    close: () => new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() }),
  }
}

describe.skipIf(MODE === 'record')('web e2e: Orsus account sign-in in a plain browser', () => {
  let root: string | undefined
  let scaffold: WebScaffold
  let browser: Browser
  let platform: Awaited<ReturnType<typeof mockPlatform>>

  beforeAll(async () => {
    platform = await mockPlatform()
    root = await mkdtemp(join(tmpdir(), 'orsus-web-account-login-'))
    const overlay = join(root, 'account-login.overlay.yml')
    const config = (await readFile(OVERLAY_TEMPLATE, 'utf8')).replaceAll('{{origin}}', platform.origin)
    await writeFile(overlay, config.replace('    allowLoopbackHttp: true', '    allowLoopbackHttp: true\n    authBrokerOrigin: ""\n    oauthRelayOrigin: ""\n    googleClientId: ""'))
    scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    await platform?.close()
    if (root !== undefined) await rm(root, { recursive: true, force: true })
  })

  it('offers host setup for unconfigured Google, signs in through a themed tab and retries both avatars from Settings', async () => {
    const service = scaffold.ctx.orsusAccount
    const getProfile = service.getProfile.bind(service)
    const pageOrigin = new URL(scaffold.authenticatedUrl).origin
    const email = 'web-user@example.test'
    const client = { version: '1.0.0', locale: 'en', timezoneOffsetSeconds: 0 }
    const password = 'isolated-themed-tab'
    await service.register(client, pageOrigin, 'web', email, password)
    await service.updateLocalProfile('Web User', undefined)
    await service.signOut(client)
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'en-US', colorScheme: 'dark' })
    onTestFinished(() => context.close())
    const page = await context.newPage()
    const console = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-account-login'))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    const menu = page.getByRole('button', { name: 'Account menu', exact: true })
    await menu.click()
    await page.getByRole('menuitem', { name: 'Sign in', exact: true }).click()
    // Google has no client configured here: the dialog asks for one and opens no tab.
    await page.getByRole('button', { name: 'Continue with Google', exact: true }).click()
    await page.getByRole('heading', { name: 'Connect Google on this Host', exact: true }).waitFor({ timeout: 10_000 })
    expect(context.pages()).toEqual([page])
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    const tab = context.waitForEvent('page')
    await page.getByRole('button', { name: 'Continue in browser', exact: true }).click()
    const authorization = await tab
    await authorization.waitForURL(url => url.pathname === '/dsh/authorized')
    const authorize = new URL(platform.pages[0]!)
    expect(new URL(authorization.url()).origin).toBe(platform.origin)
    expect(authorize.pathname).toBe('/dsh/authorize')
    expect(authorize.searchParams.get('theme')).toBe('dark')
    expect(await authorization.evaluate(() => window.opener === null)).toBe(true)
    await menu.getByText('Web User', { exact: true }).waitFor({ timeout: 10_000 })
    const signedIn = await service.getState()
    expect(signedIn.status).toBe('credential-stored')
    // A loopback grant is never an inference grant.
    expect(signedIn.hasPlatformGrant).not.toBe(true)
    expect(platform.inits).toHaveLength(1)
    // The avatar retries are measured over a password sign-in to the local account.
    await service.signOut(client)
    const avatarSource = `${platform.origin}/avatar.svg`
    const avatarFixture = vi.spyOn(service, 'getProfile').mockImplementation(async (metadata) => {
      const profile = await getProfile(metadata)
      return profile?.status === 'ready' ? { ...profile, value: { ...profile.value, avatarUrl: avatarSource } } : profile
    })
    onTestFinished(() => { avatarFixture.mockRestore() })
    await page.reload({ waitUntil: 'load' })
    await menu.click()
    await page.getByRole('menuitem', { name: 'Sign in', exact: true }).click()
    await page.getByLabel('Email', { exact: true }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await menu.getByText('Web User', { exact: true }).waitFor({ timeout: 10_000 })
    await expect.poll(platform.avatarRequests).toBe(1)
    expect(await menu.locator('img').count()).toBe(0)
    const settings = page.getByRole('region', { name: 'Settings', exact: true }).or(page.getByRole('dialog', { name: 'Settings', exact: true }))
    const account = settings.getByRole('region', { name: 'Account and usage', exact: true })
    const states: string[] = []
    const capture = async (stage: string): Promise<void> => {
      const sidebar = menu.locator('[data-avatar-status]')
      const mounted = await account.count() > 0
      const settingsStatus = mounted
        ? await account.locator('[data-avatar-status]').getAttribute('data-avatar-status') : 'unmounted'
      const sidebarStatus = await sidebar.count() === 0 ? 'fallback' : await sidebar.getAttribute('data-avatar-status')
      states.push(`${stage}: sidebar=${sidebarStatus}, settings=${settingsStatus}, `
        + `sidebarImages=${await menu.locator('img').count()}, settingsImages=${mounted ? await account.locator('img').count() : 0}, `
        + `requests=${platform.avatarRequests()}`)
    }
    await capture('Initial load')
    await menu.click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect.poll(platform.avatarRequests).toBe(2)
    await account.locator('[data-avatar-status="failed"]').waitFor()
    expect(await menu.locator('img').count()).toBe(0)
    expect(await account.locator('img').count()).toBe(0)
    await capture('First Settings entry')
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' })
    await menu.click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect.poll(() => menu.locator('img').count()).toBe(1)
    await expect.poll(() => account.locator('img').count()).toBe(1)
    for (const image of [menu.locator('img'), account.locator('img')]) {
      await expect.poll(() => image.evaluate(element =>
        element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0)).toBe(true)
      expect(await image.getAttribute('src')).toBe(avatarSource)
    }
    await capture('Second Settings entry')
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' })
    await menu.click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await account.waitFor()
    expect(await menu.locator('img').count()).toBe(1)
    expect(await account.locator('img').count()).toBe(1)
    expect(platform.avatarRequests()).toBe(3)
    await capture('Third Settings entry')
    await menu.locator('img').dispatchEvent('error')
    await menu.locator('img').waitFor({ state: 'detached' })
    await account.locator('[data-avatar-status="failed"]').waitFor()
    expect(await menu.locator('img').count()).toBe(0)
    expect(await account.locator('img').count()).toBe(0)
    await capture('Rendered image failure')
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' })
    await menu.click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect.poll(() => menu.locator('img').count()).toBe(1)
    await expect.poll(() => account.locator('img').count()).toBe(1)
    await capture('Settings entry after rendered failure')
    await compareOrRefreshGolden(AVATAR_EXPECTED, states.join('\n'), MODE)
    expect(console.pageErrors).toEqual([])
    await context.close()
  }, 90_000)
})


// The rejected grant is scoped to the loopback Platform fixture. Password sign-in uses
// the real Host account directory, and both phases run against the same browser draft.
it.skipIf(MODE === 'record')('keeps the draft visible through grant expiry, deferral and successful sign-in', async () => {
  const platform = await mockPlatform()
  onTestFinished(() => platform.close())
  const root = await mkdtemp(join(tmpdir(), 'orsus-web-expiry-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const overlay = join(root, 'account.overlay.yml')
  await writeFile(overlay, (await readFile(OVERLAY_TEMPLATE, 'utf8')).replaceAll('{{origin}}', platform.origin))
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
  onTestFinished(() => scaffold.close())
  const account = scaffold.ctx.orsusAccount
  const email = 'draft-owner@example.test'
  const password = 'isolated-draft-recovery'
  const client = { version: '1.0.0', locale: 'en', timezoneOffsetSeconds: 0 }
  await account.register(client, new URL(scaffold.authenticatedUrl).origin, 'web', email, password)
  await scaffold.ctx.credentials.modifyRecord(credentialKey('orsus-account-platform', 'default'), () => Promise.resolve({
    kind: 'grant', payload: { version: 1, token: TOKEN, issuer: platform.origin, kind: 'platform' },
  }))
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspace(page, scaffold.workspaceCwd, 'draft-recovery')
  const editor = page.locator('[data-composer-input]').first()
  const draft = 'Review the November release checklist before sending.'
  await editor.fill(draft)
  await account.rejectToken(TOKEN)
  const notice = page.getByRole('status').filter({ hasText: 'Session expired' })
  await notice.waitFor()
  expect(await page.getByRole('dialog').count()).toBe(0)
  await expect.poll(() => editor.getAttribute('contenteditable')).toBe('false')
  expect(await editor.innerText()).toBe(draft)
  const shots = process.env['ORSUS_ALIGNMENT_SCREENSHOTS']
  if (shots) await page.screenshot({ path: join(shots, 'A5-01-draft-expired.png') })
  const reopen = notice.getByRole('button', { name: 'Sign in again' })
  await reopen.click()
  const dialog = page.getByRole('dialog', { name: 'Sign in again' })
  await expect.poll(async () => {
    const sheet = await dialog.boundingBox()
    return sheet && Math.round(sheet.x + sheet.width)
  }).toBe(1280)
  await dialog.getByRole('button', { name: 'Later' }).click()
  await dialog.waitFor({ state: 'detached' })
  expect(await editor.innerText()).toBe(draft)
  await reopen.click()
  if (shots) await page.screenshot({ path: join(shots, 'A5-02-draft-sign-in.png'), animations: 'disabled' })
  await dialog.getByLabel('Email', { exact: true }).fill(email)
  await dialog.getByLabel('Password', { exact: true }).fill(password)
  const [signedIn] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/account/signInWithPassword'), { timeout: 5000 }),
    dialog.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ])
  expect(await signedIn.json()).toMatchObject({ result: { ok: true, value: { status: 'credential-stored' } } })
  await notice.waitFor({ state: 'detached' })
  await dialog.waitFor({ state: 'detached' })
  await expect.poll(() => editor.getAttribute('contenteditable')).toBe('true')
  expect(await editor.innerText()).toBe(draft)
  await editor.press('End')
  await editor.pressSequentially(' Ready.')
  expect(await editor.innerText()).toBe(draft + ' Ready.')
  expect(page.context().pages()).toEqual([page])
}, 90_000)
