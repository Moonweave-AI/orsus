/** Projects pages edit a project and open the same task from its timeline and board, over persisted workspace records. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ORGANIZATION_PROFILE } from './customize-support.ts'
import { launchWebScaffold, watchConsole } from './scaffold.ts'

it('renders the project overview, persists edits, and opens the same task from the board', async () => {
  const scaffold = await launchWebScaffold(ORGANIZATION_PROFILE)
  try {
    const { space, principalId } = await scaffold.ctx.spaceRegistry.ensureCleanPersonalSpace('Test owner')
    const actor = { kind: 'human' as const, id: principalId, spaceId: space.id }
    const { workspaceDomain } = scaffold.ctx
    const create = async (action: 'createProject' | 'createTask', input: Record<string, unknown>) => {
      expect(await workspaceDomain.act(action, input, actor)).toMatchObject({ ok: true })
    }
    await create('createProject', {
      id: 'release', name: 'Release preparation', description: 'Publish the handoff with independently reviewed evidence.',
    })
    await create('createProject', { id: 'research', name: 'Research backlog', description: 'Record sources and follow-up questions.' })
    const today = Math.floor(Date.now() / 86_400_000)
    const titles = ['Review deployment checklist', 'Verify requirements', 'Draft release notes']
    for (const [index, title] of titles.entries()) {
      const status = index === 1 ? 'progress' : 'todo'
      await create('createTask', { title, project: 'release', status, start: today + index, due: today + index + 2 })
    }
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1249, height: 820 }, locale: 'en-US', colorScheme: 'light', reducedMotion: 'reduce' })
      const console = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.evaluate(() => { window.location.hash = '#/projects' })
      const tabs = page.getByRole('tablist', { name: 'Projects & tasks', exact: true }).getByRole('tab')
      await expect.poll(() => tabs.allTextContents()).toEqual(['Tasks', 'Projects', 'Goals', 'Calendar'])
      await tabs.first().focus()
      await page.keyboard.press('ArrowRight')
      await expect.poll(() => tabs.nth(1).getAttribute('aria-selected')).toBe('true')
      await page.keyboard.press('Home')
      await expect.poll(() => tabs.first().getAttribute('aria-selected')).toBe('true')
      await tabs.nth(1).click()
      await page.getByRole('button', { name: 'Release preparation', exact: true }).click()
      const name = page.getByRole('textbox', { name: 'Project name', exact: true })
      await name.fill('Release preparation revised')
      await name.blur()
      await expect.poll(() => workspaceDomain.get('project', 'release' as EntityId, actor)).toMatchObject({ name: 'Release preparation revised' })
      const shots = process.env.ORSUS_SHOWCASE_SHOTS
      if (shots !== undefined) {
        await mkdir(shots, { recursive: true })
        await page.screenshot({ path: join(shots, 'projects-overview-web.png'), animations: 'disabled' })
      }
      await page.getByRole('button', { name: 'View project tasks', exact: true }).click()
      await expect.poll(() => tabs.first().getAttribute('aria-selected')).toBe('true')
      await page.getByRole('button', { name: 'Timeline', exact: true }).click()
      for (const title of titles) {
        await page.getByRole('button', { name: new RegExp(`^${title}, `, 'u') }).waitFor()
      }
      if (shots !== undefined) await page.screenshot({ path: join(shots, 'projects-timeline-web.png'), animations: 'disabled' })
      await page.getByRole('button', { name: 'Board', exact: true }).click()
      const task = page.getByRole('group', { name: 'Todo', exact: true }).getByText('Review deployment checklist', { exact: true })
      await task.waitFor()
      if (shots !== undefined) await page.screenshot({ path: join(shots, 'projects-board-web.png'), animations: 'disabled' })
      await task.click()
      await page.getByText('Activity', { exact: true }).waitFor()
      await expect.poll(() => page.getByText('Review deployment checklist', { exact: true }).count()).toBeGreaterThan(1)
      if (shots !== undefined) await page.screenshot({ path: join(shots, 'task-detail-web.png'), animations: 'disabled' })
      expect(console.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})

// Skipped: the Projects pages have no relationship graph of a project's tasks.
it.skip('draws the relationship graph of a project', () => {})
