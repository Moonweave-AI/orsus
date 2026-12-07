/** Exercise the opt-in organization pages through the generated Web Remote and the verified Space peer. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/cantilune-experimental-client-ui-home-inbox'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { signInSpaceMember } from './space-sign-in.ts'
import { newEnglishPage } from './support.ts'

const packages = [
  'resident', 'duty', 'human-inbox', 'space-peer-auth', 'client-ui-home-inbox',
  'org', 'agent-bus', 'space-chat',
  'workforce', 'objectives', 'automations', 'client-ui-goals-dashboards',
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
    const duty = await import(dutyPath) as typeof import('@moonweaveai/cantilune-experimental-duty')
    await scaffold.ctx.plugin(duty, duty.Config({ triageModel: 'cantilune-official/cantilune-v4-flash' }))
    await scaffold.ctx.loader.await()

    const { humanInbox, spaceRegistry } = scaffold.ctx
    const shotFolder = process.env['DSH_ALIGNMENT_SCREENSHOTS']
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
      section: 'review', title: 'Private to another member', body: 'This content belongs to the other mailbox.',
      basis: {},
    })
    const draft = await humanInbox.post({
      kind: 'draft', from: sender, to: [principalId],
      section: 'review', title: 'Approve review', body: 'Confirm the synthetic report.',
      basis: { trigger: 'Organization review' },
    })
    await humanInbox.post({
      kind: 'reminder', from: { kind: 'human', principal: 'owner' }, to: [principalId],
      section: 'review', title: 'Private member note', body: 'This content requires the member lease.',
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
      const panels = page.getByRole('navigation', { name: 'Global panels', exact: true })
      const inbox = panels.getByRole('button', { name: 'Inbox', exact: true })
      await inbox.waitFor({ state: 'visible', timeout: 30_000 })
      await signInSpaceMember(page, { space: space.title, name, password, bindPeer: true })
      expect(humanInbox.get(draft.id)?.state).toBe('open')
      const home = panels.getByRole('button', { name: 'Home', exact: true })
      await home.click()
      await page.getByRole('button', { name: 'Hide checklist', exact: true }).click()
      const capture = page.getByRole('textbox', { name: 'Quick capture' })
      await capture.waitFor()
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+j')
      await expect.poll(() => capture.evaluate(node => document.activeElement === node)).toBe(true)
      const needsYou = page.getByRole('region', { name: 'Needs you', exact: true })
      await needsYou.getByRole('heading', { name: 'Needs you', exact: true }).click()
      await screenshot(page, 'home')
      await needsYou.getByRole('button', { name: 'Approve', exact: true }).click()
      await expect.poll(() => humanInbox.get(draft.id)?.state).toBe('approved')
      for (const [panel, body] of [
        ['Home', 'Nothing needs you right now'],
        ['Planner', 'No unscheduled tasks.'],
      ] as const) {
        await panels.getByRole('button', { name: panel, exact: true }).click()
        await page.getByText(body, { exact: true }).waitFor()
      }
      await expect.poll(() => page.locator('[data-mode="week"] [data-hour="8"]').count()).toBe(7)
      await screenshot(page, 'planner')
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
