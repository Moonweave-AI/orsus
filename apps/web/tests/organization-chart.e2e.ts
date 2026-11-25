/** Exercise the Space-bound owner chart through generated Web RPCs. */
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/dsh-experimental-client-ui-org'
import { launchWebScaffold, webSnapshotMode } from './scaffold.ts'
import { signInSpaceMember } from './space-sign-in.ts'
import { newEnglishPage } from './support.ts'

const packages = ['resident', 'duty', 'human-inbox', 'org', 'space-peer-auth', 'workforce', 'client-ui-org']

it('shows the bound owner’s chart and withdraws a loaded chart when membership ends', async () => {
  expect(webSnapshotMode()).toBe('replay')
  const scaffold = await launchWebScaffold({
    // The fixture applies the generated Space and member IDs after startup.
    profile: { packages: [], hmr: false },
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
    const workforceEntry = [...loader.entries()].find(entry => entry.options.id === 'org-test-workforce')
    const chartEntry = [...loader.entries()].find(entry => entry.options.id === 'org-test-chart')
    if (orgEntry === undefined || workforceEntry === undefined || chartEntry === undefined) throw new Error('Organization fixture Loader entries are absent')
    await orgEntry.update({ config: { ownerPrincipal: principalId } })
    await workforceEntry.update({ config: { ownerPrincipal: principalId } })
    // The scaffold installs the route-only model after Loader startup.
    const dutyPath = new URL('../../../packages/experimental/duty/lib/index.js', import.meta.url).href
    const duty: typeof import('@moonweaveai/dsh-experimental-duty') = await import(dutyPath)
    await scaffold.ctx.plugin(duty, duty.Config({ triageModel: 'cantilune-official/cantilune-v4-flash' }))
    await loader.await()
    await chartEntry.update({ config: { spaceId: space.id } })
    await loader.await()
    const org = scaffold.ctx.org
    const circle = await org.createCircle({ name: 'Private engineering circle', purpose: 'Synthetic work.', domains: [] })
    await org.createRole({ circleId: circle.id, name: 'Release planner', purpose: 'Coordinate releases.', accountabilities: [] })
    await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)

    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      page.setDefaultTimeout(10_000)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const login = (page: Page, name: string): Promise<void> =>
        signInSpaceMember(page, { space: space.title, name, password, bindPeer: true })
      const shown = page.getByRole('button', { name: `View ${circle.name}`, exact: true })
      const openChart = async (page: Page): Promise<void> => {
        const panels = page.getByRole('navigation', { name: 'Global panels', exact: true })
        const group = panels.getByRole('button', { name: 'Organization', exact: true })
        if (await group.count() && await group.getAttribute('aria-expanded') === 'false') await group.click()
        await panels.getByRole('button', { name: 'Org chart', exact: true }).click()
      }
      await login(page, ownerName)
      await openChart(page)
      await shown.waitFor()
      await page.getByRole('button', { name: 'View role Release planner (Vacant)', exact: true }).click()
      await page.getByRole('button', { name: 'Hire an agent', exact: true }).click()
      await page.getByRole('heading', { name: 'Which agent do you need?', exact: true }).waitFor()
      const draft = page.locator('[data-composer-input]').first()
      await expect.poll(() => draft.innerText()).toContain('Help me hire an agent for Release planner in Private engineering circle.')
      await page.getByRole('navigation', { name: 'Navigation path', exact: true })
        .getByRole('button', { name: 'Workforce', exact: true }).click()
      await page.getByRole('heading', { name: 'Workforce', exact: true }).waitFor()
      await page.getByRole('tab', { name: /^Hiring(?:\s*0)?$/u, selected: true }).waitFor()
      await openChart(page)
      await page.getByRole('button', { name: 'Create circle', exact: true }).click()
      const create = page.getByRole('dialog', { name: 'Create circle', exact: true })
      await create.getByRole('textbox', { name: 'Circle name' }).fill('Support')
      await create.getByRole('textbox', { name: 'Purpose' }).fill('Support the team')
      await create.getByRole('combobox', { name: 'Parent circle' }).selectOption(circle.id)
      const written = page.waitForResponse(response => new URL(response.url()).pathname === '/api/orgChart/createCircle')
      await create.getByRole('button', { name: 'Create circle', exact: true }).click()
      expect(await (await written).json()).toMatchObject({ result: { ok: true } })
      await page.getByRole('heading', { name: 'Support', exact: true }).waitFor()
      expect(org.circles()).toContainEqual(expect.objectContaining({ name: 'Support', parent: circle.id }))
      await spaceRegistry.removeMember(space.id, 'owner', principalId)
      await shown.waitFor({ state: 'detached' })
      await page.getByText('Sign in as a Space member first.', { exact: true }).waitFor()
      // The guest uses a distinct browser connection from the one whose member lease was revoked.
      const guest = await newEnglishPage(browser)
      await guest.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await login(guest, guestName)
      await openChart(guest)
      await guest.getByText('This Space member cannot view the organization.', { exact: true }).waitFor()
      expect(await guest.getByRole('button', { name: `View ${circle.name}`, exact: true }).count()).toBe(0)
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
