/** Built workbench editing and board navigation use persisted Space records. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/dsh-api-space-controller'
import { launchWebScaffold, watchConsole } from './scaffold.ts'

it('renders the project overview, persists edits, and opens the same task from the board', async () => {
  const scaffold = await launchWebScaffold()
  try {
    const { spaceController, spaceRegistry } = scaffold.ctx
    const { space } = await spaceController.createSpace({ title: 'Product delivery' })
    const { project } = await spaceController.applyProject({
      spaceId: space.id, action: 'create', requestId: 'showcase-project',
      project: { title: 'Release preparation', description: 'Publish the handoff with independently reviewed evidence.' },
    })
    await spaceController.applyProject({
      spaceId: space.id, action: 'create', requestId: 'showcase-project-second',
      project: { title: 'Research backlog', description: 'Record sources and follow-up questions.', health: 'at_risk' },
    })
    const titles = ['Review deployment checklist', 'Verify requirements', 'Draft release notes']
    for (const [index, title] of titles.entries()) {
      const { page } = await spaceController.createPage({
        spaceId: space.id, actorId: 'owner', title, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '',
      })
      await spaceRegistry.relateTask({ taskPageId: page.id, actorId: 'owner', requestId: `showcase-task-${index}`, expectedRevision: 0, projectIds: [project.projectId] })
      await spaceRegistry.transitionTask(page.id, 'queued', 'owner')
      if (index === 1) await spaceRegistry.transitionTask(page.id, 'running', 'owner')
      await spaceRegistry.updatePage(page.id, { dueAt: `2026-12-0${index + 1}T09:00:00.000Z` })
    }
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1249, height: 820 }, locale: 'en-US', colorScheme: 'light', reducedMotion: 'reduce' })
      const console = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const projects = page.getByRole('button', { name: 'Projects & tasks', exact: true })
      const work = page.getByRole('button', { name: 'Work', exact: true })
      if (!await projects.isVisible() && await work.isVisible()) await work.click()
      await projects.click()
      const workbench = page.locator('[data-team-workbench]')
      const tabs = workbench.getByRole('tablist', { name: 'Work mode', exact: true }).getByRole('tab')
      await expect.poll(() => tabs.allTextContents()).toEqual(['Overview', 'Tasks', 'Board', 'Timeline', 'Graph'])
      const icons = await tabs.locator('svg').evaluateAll(elements => elements.map((element) => {
        const rect = element.getBoundingClientRect()
        return { width: rect.width, height: rect.height, hidden: element.getAttribute('aria-hidden') }
      }))
      expect(icons).toEqual(Array.from({ length: 5 }, () => ({ width: 14, height: 14, hidden: 'true' })))
      await tabs.first().focus()
      await page.keyboard.press('ArrowRight')
      await expect.poll(() => tabs.nth(1).getAttribute('aria-selected')).toBe('true')
      await page.keyboard.press('Home')
      await expect.poll(() => tabs.first().getAttribute('aria-selected')).toBe('true')
      await workbench.getByRole('complementary', { name: 'Work mode', exact: true })
        .getByRole('button', { name: /^Release preparation/u }).click()
      const name = workbench.getByRole('textbox', { name: 'Project name', exact: true })
      await name.fill('Release preparation revised')
      await name.blur()
      await expect.poll(() => spaceRegistry.projectOverview(project.projectId, 'owner').title).toBe('Release preparation revised')
      const shots = process.env.CANTILUNE_SHOWCASE_SHOTS
      if (shots !== undefined) {
        await mkdir(shots, { recursive: true })
        await workbench.evaluate(element => element.querySelector('[data-mode="projects"]')?.scrollTo(0, 0))
        await page.screenshot({ path: join(shots, 'projects-overview-web.png'), animations: 'disabled' })
      }
      const workModes = workbench.getByRole('tablist', { name: 'Work mode', exact: true })
      await workModes.getByRole('tab', { name: 'Timeline', exact: true }).click()
      const timelinePanel = workbench.getByRole('tabpanel', { name: 'Timeline', exact: true })
      const calendar = timelinePanel.getByRole('region', { name: 'Timeline', exact: true })
      await calendar.waitFor()
      expect(await timelinePanel.getByRole('combobox', { name: 'Projects', exact: true }).inputValue()).toBe(project.projectId)
      const previousMonth = calendar.getByTitle('November 2026', { exact: true })
      await expect.poll(() => previousMonth.textContent()).toBe('Nov')
      expect(await previousMonth.evaluate(element => getComputedStyle(element).overflow)).toBe('hidden')
      expect(await calendar.getByTitle('December 2026', { exact: true }).textContent()).toBe('December 2026')
      if (shots !== undefined) await page.screenshot({ path: join(shots, 'projects-timeline-web.png'), animations: 'disabled' })
      await workModes.getByRole('tab', { name: 'Graph', exact: true }).click()
      const graphPanel = workbench.getByRole('tabpanel', { name: 'Graph', exact: true })
      const relationships = graphPanel.getByRole('region', { name: 'Relationships', exact: true })
      await expect.poll(() => relationships.getAttribute('aria-busy')).toBe('false')
      await expect.poll(() => relationships.locator('svg').count()).toBeGreaterThan(0)
      if (shots !== undefined) {
        await relationships.scrollIntoViewIfNeeded()
        await page.screenshot({ path: join(shots, 'projects-graph-web.png'), animations: 'disabled' })
      }
      await workModes.getByRole('tab', { name: 'Board', exact: true }).click()
      const board = workbench.getByRole('tabpanel', { name: 'Board', exact: true })
      const task = board.getByRole('button', { name: /^Review deployment checklist/u })
      await task.waitFor()
      if (shots !== undefined) await page.screenshot({ path: join(shots, 'projects-board-web.png'), animations: 'disabled' })
      await task.click()
      const details = workbench.getByRole('region', { name: 'Review deployment checklist', exact: true })
      await details.getByRole('tab', { name: 'Activity', exact: true }).click()
      await details.getByRole('heading', { name: 'Activity timeline', exact: true }).waitFor()
      if (shots !== undefined) await page.screenshot({ path: join(shots, 'task-detail-web.png'), animations: 'disabled' })
      expect(console.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
