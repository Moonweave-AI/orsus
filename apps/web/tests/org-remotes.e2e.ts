/** Exercise the opt-in organization pages through the generated Web Remote and the verified Space peer. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/orsus-experimental-client-ui-home-inbox'
import { ORGANIZATION_PROFILE } from './customize-support.ts'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { signInSpaceMember } from './space-sign-in.ts'
import { newEnglishPage } from './support.ts'

const packages = [
  'resident', 'duty', 'human-inbox', 'space-peer-auth', 'client-ui-home-inbox',
  'org', 'agent-bus', 'space-chat',
  'workforce', 'objectives', 'autonomy', 'automations', 'client-ui-goals-dashboards',
  'workspace-domain', 'workspace-comms', 'client-workspace-store',
]

it('opens organization panels and sends decisions as the signed-in Space member', async () => {
  expect(webSnapshotMode()).toBe('replay')
  const scaffold = await launchWebScaffold({
    profile: { hmr: false, packages: [] },
    extraOverlayPath: fileURLToPath(new URL('./org-remotes.overlay.yml', import.meta.url)),
    extraInstallAnchors: packages.map(name =>
      fileURLToPath(new URL(`../../../packages/experimental/${name}/package.json`, import.meta.url))),
  })
  try {
    // The scaffold installs its route-only model after Loader startup. Duty resolves its model when mounted.
    const dutyPath = new URL('../../../packages/experimental/duty/lib/index.js', import.meta.url).href
    const duty = await import(dutyPath) as typeof import('@moonweaveai/orsus-experimental-duty')
    await scaffold.ctx.plugin(duty, duty.Config({ triageModel: 'orsus-official/orsus-v4-flash' }))
    await scaffold.ctx.loader.await()

    const { humanInbox, spaceRegistry } = scaffold.ctx
    const shotFolder = process.env['ORSUS_ALIGNMENT_SCREENSHOTS']
    const screenshot = async (page: Awaited<ReturnType<typeof newEnglishPage>>, name: string) => {
      if (shotFolder !== undefined) await page.screenshot({ path: join(shotFolder, `daily-${name}-product.png`) })
    }
    const space = await spaceRegistry.createSpace('Organization review')
    const pagesEntry = [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'org-test-goals-pages')
    if (pagesEntry === undefined) throw new Error('Organization pages fixture Loader entry is absent')
    await pagesEntry.update({ config: { spaceId: space.id } })
    await scaffold.ctx.loader.await()
    const title = 'Review work'
    await spaceRegistry.createPage({
      spaceId: space.id, title, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Synthetic review.',
    })
    const name = 'Organization reviewer'
    const password = 'isolated-test-password'
    const { principalId } = await spaceRegistry.inviteMember(space.id, 'owner', name, 'member', password)
    const collaborator = await spaceRegistry.inviteMember(space.id, 'owner', 'Product teammate', 'member', password)
    const sender = { kind: 'human', principal: collaborator.principalId } as const
    const otherSpace = await spaceRegistry.createSpace('Unrelated organization')
    const other = await spaceRegistry.inviteMember(otherSpace.id, 'owner', 'Other reviewer', 'member', password)
    await humanInbox.post({
      kind: 'draft', from: { kind: 'human', principal: 'owner' }, to: [other.principalId],
      section: 'review', title: 'Private to another member', spaceId: otherSpace.id, body: 'This content belongs to the other mailbox.',
      basis: {},
    })
    const draft = await humanInbox.post({
      kind: 'draft', from: sender, to: [principalId],
      section: 'review', title: 'Approve review', spaceId: space.id, body: 'Confirm the synthetic report.',
      basis: { trigger: 'Organization review' },
    })
    await humanInbox.post({
      kind: 'reminder', from: { kind: 'human', principal: 'owner' }, to: [principalId],
      section: 'review', title: 'Private member note', spaceId: space.id, body: 'This content requires the member lease.',
      basis: {},
    })
    await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)

    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      if (shotFolder !== undefined) await page.setViewportSize({ width: 1440, height: 900 })
      page.setDefaultTimeout(8_000)
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 })
      const panels = page.getByRole('navigation', { name: 'Shortcuts', exact: true })
      const home = panels.getByRole('button', { name: 'Home', exact: true })
      await home.waitFor({ state: 'visible', timeout: 30_000 })
      await signInSpaceMember(page, { space: space.title, name, password, bindPeer: true })
      expect(humanInbox.get(draft.id)?.state).toBe('open')
      await home.click()
      const capture = page.getByRole('textbox', { name: 'Quick capture' })
      await capture.waitFor()
      const needsYou = page.getByRole('region', { name: 'Waiting for you', exact: true })
      await needsYou.getByRole('heading', { name: 'Waiting for you', exact: true }).click()
      await screenshot(page, 'home')
      // Home lists the request; the decision is made on the Inbox page it opens.
      await needsYou.getByRole('button', { name: /Approve review/u }).click()
      await page.getByRole('button', { name: 'Yes, go ahead', exact: true }).click()
      await expect.poll(() => humanInbox.get(draft.id)?.state).toBe('approved')
      await home.click()
      // Nothing waits and nothing was started yet, so Home offers the first steps in its place.
      await page.getByRole('heading', { name: 'Make it yours', exact: true }).waitFor()
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})

it('opens the week of a due task on the Calendar tab of Projects & tasks', async () => {
  const scaffold = await launchWebScaffold(ORGANIZATION_PROFILE)
  try {
    const { space, principalId } = await scaffold.ctx.spaceRegistry.ensureCleanPersonalSpace('Test owner')
    const actor = { kind: 'human' as const, id: principalId, spaceId: space.id }
    const task = { title: 'Send the report', due: Math.floor(Date.now() / 86_400_000) }
    expect(await scaffold.ctx.workspaceDomain.act('createTask', task, actor)).toMatchObject({ ok: true })
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.evaluate(() => { window.location.hash = '#/calendar' })
      await page.getByRole('button', { name: 'Week', exact: true }).click()
      await expect.poll(() => page.getByRole('button', { name: /^08:00 /u }).count()).toBe(7)
      await expect.poll(() => page.getByText('Send the report', { exact: true }).count()).toBeGreaterThan(0)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
