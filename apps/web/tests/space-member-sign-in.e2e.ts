/** Verify member sign-in and automatic owner binding through the Web Host's actual browser carrier. */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page, type Response } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { spaceLocalOwnerEndpoint, spacePeerBindRoute } from '../../../packages/experimental/space-peer-auth/src/protocol.ts'
import { launchWebScaffold, webSnapshotMode, type LaunchOptions, type WebScaffold } from './scaffold.ts'
import { openSpaceMembers, openSpaceMemberSignIn } from './space-sign-in.ts'
import { newEnglishPage } from './support.ts'

const overlay = fileURLToPath(new URL('./space-member-sign-in.overlay.yml', import.meta.url))
const installAnchor = fileURLToPath(new URL('../../../packages/experimental/space-peer-auth/package.json', import.meta.url))
const fixturePassword = 'space-member-test-password'
const screenshots = process.env['ORSUS_SPACE_SIGN_IN_SCREENSHOTS']

async function setup(options: Pick<LaunchOptions, 'publicMount' | 'remoteAuthority'> = {}): Promise<WebScaffold> {
  const host = await launchWebScaffold({
    profile: { hmr: false, packages: [] },
    extraOverlayPath: overlay,
    extraInstallAnchors: [installAnchor],
    ...options,
  })
  onTestFinished(() => host.close())
  await host.ctx.workspaceRegistry.create(host.workspaceCwd)
  return host
}

async function capture(page: Page, file: string): Promise<void> {
  if (screenshots !== undefined) await page.screenshot({ path: join(screenshots, file), animations: 'disabled' })
}

async function openAndReadOwner(page: Page, url: string): Promise<unknown> {
  const [response] = await Promise.all([
    page.waitForResponse(response => response.ok() && new URL(response.url()).pathname === `/api/${spaceLocalOwnerEndpoint}`,
      { timeout: 45_000 }),
    page.goto(url, { waitUntil: 'load', timeout: 45_000 }),
  ])
  return response.json()
}

it.skipIf(webSnapshotMode() === 'record')('signs a member in after selecting a Space on a trusted remote Host', async () => {
  const host = await setup({ remoteAuthority: 'space-sign-in.localhost' })
  expect(host.ctx.connection.allowsRemoteAuthorities).toBe(true)
  await host.ctx.spaceRegistry.createSpace('Unrelated Space')
  const title = 'Release Review'
  const space = await host.ctx.spaceRegistry.createSpace(title)
  const name = 'Sam Rivera'
  await host.ctx.spaceRegistry.inviteMember(space.id, 'owner', name, 'member', fixturePassword)
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  page.setDefaultTimeout(12_000)
  await page.setViewportSize({ width: 1440, height: 900 })

  expect(await openAndReadOwner(page, host.authenticatedUrl)).toMatchObject({ result: { ok: true, value: { owner: null } } })
  const login = await openSpaceMemberSignIn(page, title)
  const username = login.getByRole('textbox', { name: 'Email or member name', exact: true })
  const password = login.getByLabel('Password', { exact: true })
  const submit = login.getByRole('button', { name: 'Sign in', exact: true })
  await username.waitFor()
  const passwordTab = login.getByRole('tab', { name: 'Name and password', exact: true })
  const ssoTab = login.getByRole('tab', { name: 'Single sign-on', exact: true })
  expect(await passwordTab.getAttribute('aria-selected')).toBe('true')
  expect(await login.locator('svg[data-variant="tasks"]').isVisible()).toBe(true)
  expect(await login.locator('svg[data-variant="agents"]').isVisible()).toBe(true)
  await capture(page, 'A7-01-password.png')
  await page.emulateMedia({ colorScheme: 'dark' })
  await capture(page, 'A7-01-password-dark.png')
  await page.emulateMedia({ colorScheme: 'light' })
  await ssoTab.click()
  const unavailable = login.getByRole('tabpanel', { name: 'Single sign-on', exact: true })
  await unavailable.getByText('Single sign-on is unavailable for this Space.', { exact: true }).waitFor()
  expect(await unavailable.getByRole('button', { name: 'Continue with single sign-on', exact: true }).isDisabled()).toBe(true)
  expect(await password.count()).toBe(0)
  await capture(page, 'A7-01-sso-unavailable.png')
  await ssoTab.press('Home')
  expect(await passwordTab.getAttribute('aria-selected')).toBe('true')
  await username.waitFor()
  await login.getByRole('button', { name: 'Use an invitation', exact: true }).click()
  await login.getByLabel('Temporary password', { exact: true }).waitFor()
  await login.getByRole('button', { name: 'Use an existing password', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await login.evaluate(dialog => dialog.scrollWidth)).toBeLessThanOrEqual(390)
  await capture(page, 'A7-01-password-narrow.png')
  await username.fill(name)
  await password.fill('wrong-password')
  await submit.click()
  await login.getByRole('alert').waitFor()
  expect(await password.inputValue()).toBe('wrong-password')

  await password.fill(fixturePassword)
  await Promise.all([
    page.waitForResponse(response => response.ok() && new URL(response.url()).pathname === spacePeerBindRoute),
    submit.click(),
  ])
  await login.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ colorScheme: 'light' })
  await openSpaceMembers(page, title)
  await page.getByText(`Signed in as ${name}`, { exact: true }).waitFor()
  await capture(page, 'A7-01-bound-member.png')

  const email = 'ari@example.invalid'
  const newMember = await host.ctx.spaceRegistry.inviteMember(space.id, 'owner', 'Ari Kim', 'member', fixturePassword, email)
  // The invited member starts Orsus in a browser of their own; a signed-in member is offered no other sign-in.
  const guest = await newEnglishPage(browser, 900)
  guest.setDefaultTimeout(12_000)
  await guest.setViewportSize({ width: 1440, height: 900 })
  await openAndReadOwner(guest, host.authenticatedUrl)
  const invitation = await openSpaceMemberSignIn(guest, title)
  await invitation.getByRole('button', { name: 'Use an invitation', exact: true }).click()
  expect(await invitation.locator('svg[data-variant="people"]').isVisible()).toBe(true)
  expect(await invitation.locator('svg[data-variant="tasks"]').count()).toBe(0)
  await invitation.getByRole('textbox', { name: 'Email', exact: true }).fill(email)
  await invitation.getByLabel('Temporary password', { exact: true }).fill(fixturePassword)
  await capture(guest, 'B4-03-invitation.png')
  await invitation.getByRole('button', { name: 'Sign in', exact: true }).click()
  const replacement = guest.getByRole('dialog', { name: 'Choose your password', exact: true })
  await replacement.waitFor()
  await capture(guest, 'B4-03-password-replacement.png')
  const newPassword = 'replacement-space-password'
  await replacement.getByLabel('New password', { exact: true }).fill(newPassword)
  await replacement.getByLabel('Confirm password', { exact: true }).fill(newPassword)
  await Promise.all([
    guest.waitForResponse(response => response.ok() && new URL(response.url()).pathname === spacePeerBindRoute),
    replacement.getByRole('button', { name: 'Open Space', exact: true }).click(),
  ])
  await replacement.waitFor({ state: 'detached' })
  expect(host.ctx.spaceRegistry.snapshot(space.id).credentials.find(item => item.principalId === newMember.principalId))
    .toMatchObject({ pendingInvitation: false })
}, 120_000)

it.skipIf(webSnapshotMode() === 'record')('binds the returned member after browser sign-in at the configured SAML provider', async () => {
  const host = await setup({
    publicMount: { prefix: '/', startupOverlays: publicBaseUrl => [
      { id: 'sign-in-space-peer', config: { saml: { publicBaseUrl } } },
    ] },
  })
  const name = 'SSO reviewer'
  const title = 'Enterprise Release'
  const space = await host.ctx.spaceRegistry.createSpace(title)
  const { launchSamlIdp } = await import('../../../packages/experimental/space-peer-auth/tests/fixtures/saml-idp.ts')
  const idp = await launchSamlIdp({ subject: name })
  onTestFinished(() => idp.close())
  await host.ctx.spaceRegistry.updateSettings(space.id, space.settings.revision, { samlMetadataUrl: idp.metadataUrl })
  const peerRow = [...host.ctx.loader.entries()].find(entry => entry.options.id === 'sign-in-space-peer')
  if (peerRow === undefined) throw new Error('The browser sign-in fixture did not load the Space peer adapter')
  expect(peerRow.fiber?.config).toMatchObject({ saml: { publicBaseUrl: host.baseUrl } })
  expect(host.ctx.spaceRegistry.getSpace(space.id)?.settings.samlMetadataUrl).toBe(idp.metadataUrl)

  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  page.setDefaultTimeout(30_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  onTestFailed(() => capture(page, 'A7-sso-browser-failure.png'))
  expect(await openAndReadOwner(page, host.authenticatedUrl)).toMatchObject({ result: { ok: true, value: { owner: null } } })
  const availability: Response[] = []
  const recordAvailability = (response: Response): void => {
    if (new URL(response.url()).pathname === '/space-sso/status') availability.push(response)
  }
  page.on('response', recordAvailability)
  const form = await openSpaceMemberSignIn(page, title)
  const passwordTab = form.getByRole('tab', { name: 'Name and password', exact: true })
  const ssoTab = form.getByRole('tab', { name: 'Single sign-on', exact: true })
  const ssoPanel = form.getByRole('tabpanel', { name: 'Single sign-on', exact: true })
  const sso = ssoPanel.getByRole('button', { name: 'Continue with single sign-on', exact: true })
  try {
    expect(await passwordTab.getAttribute('aria-selected')).toBe('true')
    expect(await sso.count()).toBe(0)
    await passwordTab.press('ArrowRight')
    expect(await ssoTab.getAttribute('aria-selected')).toBe('true')
    expect(await form.getByLabel('Password', { exact: true }).count()).toBe(0)
    await ssoPanel.getByText('Single sign-on is configured for this Space.', { exact: true }).waitFor()
    expect(await sso.isEnabled()).toBe(true)
  } finally {
    page.off('response', recordAvailability)
  }
  const [status] = availability
  if (status === undefined) throw new Error('The SSO control appeared without a Host availability response')
  expect(status.status()).toBe(200)
  expect(new URLSearchParams(status.request().postData() ?? '').get('spaceId')).toBe(space.id)
  expect(await status.json()).toEqual({ available: true })
  await capture(page, 'entry-space-sso.png')
  await sso.click()
  const approve = page.getByRole('button', { name: 'Sign in at test identity provider', exact: true })
  await approve.waitFor()
  expect(new URL(page.url()).origin).toBe(new URL(idp.metadataUrl).origin)
  expect(idp.approvals).toBe(0)
  const bound: Response[] = []
  const recordBinding = (response: Response): void => {
    if (new URL(response.url()).pathname === spacePeerBindRoute) bound.push(response)
  }
  page.on('response', recordBinding)
  try {
    const [finished] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/space-sso/finish'),
      approve.click(),
    ])
    expect(finished.status()).toBe(200)
    await page.getByRole('heading', { name: title, exact: true }).waitFor()
  } finally {
    page.off('response', recordBinding)
  }
  expect(bound.map(response => response.status())).toEqual([200])
  expect(idp.approvals).toBe(1)
  expect(new URL(page.url()).searchParams.has('spaceSaml')).toBe(false)
  await openSpaceMembers(page, title)
  await page.getByText(`Signed in as ${name}`, { exact: true }).waitFor()
  await capture(page, 'A7-01-sso-bound.png')
}, 120_000)

it.skipIf(webSnapshotMode() === 'record')('opens the Space with the loopback Host owner binding and no member sign-in', async () => {
  const host = await setup()
  expect(host.ctx.connection.allowsRemoteAuthorities).toBe(false)
  const title = 'Local Production'
  const space = await host.ctx.spaceRegistry.createSpace(title)
  const member = await host.ctx.spaceRegistry.inviteMember(space.id, 'owner', 'Local Owner', 'owner', fixturePassword)
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 900)
  page.setDefaultTimeout(12_000)
  expect(await openAndReadOwner(page, host.authenticatedUrl)).toMatchObject({
    result: { ok: true, value: { owner: { spaceId: space.id, principalId: member.principalId } } },
  })
  await openSpaceMembers(page, title)
  await page.getByRole('button', { name: title, exact: true }).click()
  await page.getByRole('heading', { name: title, exact: true }).waitFor()
  expect(await page.getByRole('dialog', { name: `Sign in to ${title}`, exact: true }).count()).toBe(0)
  expect(await page.getByRole('tablist', { name: 'Sign-in method', exact: true }).count()).toBe(0)
  await capture(page, 'A7-02-local-owner.png')
}, 120_000)
