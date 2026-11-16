/** Exercise the Space-bound owner chart through generated Web RPCs. */
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/dsh-experimental-client-ui-org'
import { launchWebScaffold, webSnapshotMode } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const packages = ['resident', 'duty', 'human-inbox', 'org', 'space-peer-auth', 'client-ui-org']

it('shows the bound owner’s chart and withdraws a loaded chart when membership ends', async () => {
  expect(webSnapshotMode()).toBe('replay')
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./organization-chart.overlay.yml', import.meta.url)),
    extraInstallAnchors: packages.map(name =>
      fileURLToPath(new URL(`../../../packages/experimental/${name}/package.json`, import.meta.url))),
  })
  try {
    const { spaceRegistry, loader } = scaffold.ctx
    const space = await spaceRegistry.createSpace('Chart scope')
    const pageTitle = 'Chart access'
    await spaceRegistry.createPage({
      spaceId: space.id, title: pageTitle, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Synthetic chart.',
    })
    const ownerName = 'Organization operator'
    const password = 'isolated-chart-password'
    const { principalId } = await spaceRegistry.inviteMember(space.id, 'owner', ownerName, 'member', password)
    const guestName = 'Other Space member'
    await spaceRegistry.inviteMember(space.id, 'owner', guestName, 'member', password)
    const orgEntry = [...loader.entries()].find(entry => entry.options.id === 'org-test-registry')
    const chartEntry = [...loader.entries()].find(entry => entry.options.id === 'org-test-chart')
    if (orgEntry === undefined || chartEntry === undefined) throw new Error('Organization fixture Loader entries are absent')
    await orgEntry.update({ config: { ownerPrincipal: principalId } })
    await chartEntry.update({ config: { spaceId: space.id } })
    // The scaffold installs the route-only model after Loader startup.
    const dutyPath = new URL('../../../packages/experimental/duty/lib/index.js', import.meta.url).href
    const duty: typeof import('@moonweaveai/dsh-experimental-duty') = await import(dutyPath)
    await scaffold.ctx.plugin(duty, duty.Config({ triageModel: 'cantilune-official/cantilune-v4-flash' }))
    await loader.await()
    const circle = await scaffold.ctx.org.createCircle({ name: 'Private engineering circle', purpose: 'Synthetic work.', domains: [] })
    await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)

    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const login = async (name: string): Promise<void> => {
        await page.getByRole('navigation', { name: 'Workspace navigation' })
          .getByRole('button', { name: pageTitle, exact: true }).click()
        await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
        const people = page.getByRole('button', { name: 'People and responsibilities', exact: true })
        if (await people.count() !== 0) await people.click()
        await page.getByRole('button', { name: 'Members', exact: true }).click()
        await page.getByLabel('Member name', { exact: true }).fill(name)
        await page.getByLabel('Password', { exact: true }).fill(password)
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
        await page.getByText(`Signed in as ${name}`, { exact: true }).waitFor()
        await page.keyboard.press('Escape')
        await page.getByRole('dialog', { name: 'Members', exact: true }).waitFor({ state: 'detached' })
      }
      const shown = page.getByRole('button', { name: `View ${circle.name}`, exact: true })
      await login(guestName)
      await page.getByRole('button', { name: 'Org chart', exact: true }).click()
      await page.getByText('This Space member cannot view the organization.', { exact: true }).waitFor()
      expect(await shown.count()).toBe(0)
      await login(ownerName)
      await page.getByRole('button', { name: 'Org chart', exact: true }).click()
      await shown.waitFor()
      expect(await page.getByRole('button', { name: 'Workforce', exact: true }).count()).toBe(0)
      await spaceRegistry.removeMember(space.id, 'owner', principalId)
      await shown.waitFor({ state: 'detached' })
      await page.getByText('Sign in as a Space member first.', { exact: true }).waitFor()
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
