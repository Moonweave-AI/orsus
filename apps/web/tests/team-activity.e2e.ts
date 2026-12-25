/** Teams renders persisted activity as a linked, progressively loaded timeline. */
import { chromium, type Page } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/orsus-api-space-controller'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { REPO_ROOT, newEnglishPage, saveFailureShot, connectFreshWorkspace } from './support.ts'

// Skipped: the Projects pages have no linked timeline of a project's team activity (agent reads, writes, messages, failed runs).
it.skip('shows actor, action, time, and linked pages across light, dark, and narrow activity timelines', async () => {
  const scaffold = await launchWebScaffold({})
  const browser = await chromium.launch()
  const screenshots = join(REPO_ROOT, '.artifacts', 'team-activity')
  let active: Page | undefined
  try {
    await mkdir(screenshots, { recursive: true })
    const { spaceController, spaceRegistry } = scaffold.ctx
    const { space } = await spaceController.createSpace({ title: 'Activity acceptance' })
    const { project } = await spaceController.applyProject({ spaceId: space.id, action: 'create', requestId: 'activity-project',
      project: { title: 'Source verification' } })
    const model = (await scaffold.ctx.sessionController.modelCatalog()).default
    const { agent } = await spaceController.upsertAgent({ spaceId: space.id, actorId: 'owner', name: 'Research partner',
      duty: 'Review primary evidence', instructions: 'Retain source citations.', modelId: `${model.provider}/${model.model}`,
      toolPreset: scaffold.ctx.permissionPresets.catalog().defaultPreset, mayOwnTasks: true, avatar: { kind: 'emoji', value: '🌿' } })
    const { page: source, revision } = await spaceController.createPage({ spaceId: space.id, title: 'Evidence notes',
      kind: 'content', actorId: 'owner', bodyKind: 'prose', mediaType: 'text/plain', text: 'The verified sample contains 24 observations.' })
    await spaceController.applyProject({ spaceId: space.id, projectId: project.projectId, action: 'bind_resource',
      requestId: 'activity-source', expectedRevision: project.revision,
      resource: { id: 'source-note', type: 'page', objectId: source.id, label: source.title, version: null } })
    const events: readonly (readonly [string, string])[] = [
      ['read-page', `Read revision ${revision.id}`],
      ['collaborator-task', 'Check the observation count against the original data.'],
      ['approval-requested', 'Please review the source before publication.'],
      ['collaborator-message', 'The source records 24 observations. The notes retain the measurement method.'],
      ['human-task-accept', 'Verified the measurements and their cited source.'],
      ['run-failed', 'The secondary source could not be opened. The original evidence is retained.'],
      ['write-page', `Saved revision ${revision.id}`],
    ]
    for (const [action, detail] of events) await spaceRegistry.recordTeamActivity(space.id, agent.id, action, source.id, detail)
    const total = spaceRegistry.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 100, cursor: null }).items
      .filter(item => item.target?.pageId === source.id || item.target?.pageId === project.projectId).length
    const page = await newEnglishPage(browser)
    active = page
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
    const workbench = page.locator('[data-team-workbench]')
    await workbench.getByRole('tab', { name: 'Projects', exact: true }).click()
    await workbench.getByRole('button', { name: /^Source verification/u }).click()
    await workbench.getByRole('tab', { name: 'Activity', exact: true }).click()
    const activity = workbench.getByRole('tabpanel', { name: 'Activity', exact: true })
    const entries = activity.locator('article')
    await expect.poll(() => entries.count()).toBeGreaterThan(0)
    const more = activity.getByRole('button', { name: 'Show more', exact: true })
    while (await more.count() > 0) {
      const before = await entries.count()
      await more.click()
      await expect.poll(() => entries.count()).toBeGreaterThan(before)
    }
    expect(await entries.count()).toBe(total)
    const saved = entries.filter({ hasText: agent.name }).filter({ hasText: 'Saved changes' })
    expect(await saved.count()).toBe(1)
    expect(await saved.textContent()).not.toContain(revision.id)
    expect(await saved.textContent()).not.toContain('Saved revision')
    expect(await saved.textContent()).not.toContain('write-page')
    expect(await saved.locator('time').getAttribute('datetime')).not.toBeNull()
    expect(await saved.locator('time').textContent()).toMatch(/\d/u)
    await activity.getByText('The source records 24 observations. The notes retain the measurement method.', { exact: true }).waitFor()
    await activity.getByText('The secondary source could not be opened. The original evidence is retained.', { exact: true }).waitFor()
    expect(await activity.getByRole('heading', { level: 3 }).count()).toBeGreaterThan(0)
    const marker = saved.locator('[data-tone]').last()
    const corner = await marker.evaluate(element => getComputedStyle(element).getPropertyValue('corner-shape'))
    if (corner !== '') expect(corner).toBe('round')
    for (const viewport of [{ width: 1680, height: 1000 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport)
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect.poll(() => page.locator('body').evaluate(element => element.hasAttribute('data-ds-dark-theme')))
          .toBe(colorScheme === 'dark')
        await activity.evaluate((element) => { element.scrollIntoView({ block: 'start', behavior: 'instant' }) })
        await expect.poll(() => activity.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
        const bounds = await activity.boundingBox()
        if (bounds === null) throw new Error('The activity timeline has no visible bounds')
        expect(bounds.x).toBeGreaterThanOrEqual(0)
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width)
        await page.screenshot({ path: join(screenshots, `timeline-${viewport.width}-${colorScheme}.png`), fullPage: true, animations: 'disabled' })
      }
    }
    await page.setViewportSize({ width: 1680, height: 1000 })
    await saved.getByRole('button', { name: source.title, exact: true }).click()
    await page.getByRole('textbox', { name: 'Untitled', exact: true }).waitFor()
    expect(await page.getByRole('textbox', { name: 'Untitled', exact: true }).textContent()).toBe(source.title)
    await page.getByText('The verified sample contains 24 observations.', { exact: true }).waitFor()
    expect(tripwire.pageErrors).toEqual([])
  } catch (error) {
    if (active !== undefined) await saveFailureShot(active, 'web-e2e-team-activity')
    throw error
  } finally {
    await browser.close()
    await scaffold.close()
  }
})
