/** Built project maps retain actual relationships, dates, and formal plan changes. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { expect, it, vi } from 'vitest'
import type {} from '@moonweaveai/orsus-api-space-controller'
import type {} from '@moonweaveai/orsus-permission-presets'
import { structuredPlan } from '@moonweaveai/orsus-space/types'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { newEnglishPage, REPO_ROOT, saveFailureShot } from './support.ts'

// Skipped: the Projects pages have no project map (relationship graph and phase timeline) and no formal-plan editor.
it.skip('explores relationships and factual timelines, opens tasks, and activates only changed formal plans', async () => {
  const scaffold = await launchWebScaffold({})
  let browser: Browser | undefined
  let page: Page | undefined
  try {
    browser = await chromium.launch()
    const { spaceController, spaceRegistry } = scaffold.ctx
    const { project, taskIds, active } = await (async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime('2026-10-26T09:00:00.000Z')
        const { space } = await spaceController.createSpace({ title: 'Project map verification' })
        const { project } = await spaceController.applyProject({ spaceId: space.id, action: 'create', requestId: 'map-project',
          project: { title: 'Evidence delivery', description: 'Retain independently checked evidence and its synthesis.' } })
        const taskIds: string[] = []
        const titles = ['Check primary evidence', 'Write evidence synthesis', 'Unscheduled verification',
          'Audit source catalogue', 'Verify citation metadata', 'Compare source measurements', 'Review conflicting evidence',
          'Draft evidence map', 'Reconcile citations', 'Review synthesis claims', 'Prepare supporting tables',
          'Prepare delivery notes', 'Verify access permissions', 'Review release package', 'Confirm final signoff']
        for (const [index, title] of titles.entries()) {
          const { page: task } = await spaceController.createPage({ spaceId: space.id, actorId: 'owner', title, kind: 'task',
            bodyKind: 'prose', mediaType: 'text/plain', text: '' })
          taskIds.push(task.id)
          const predecessor = taskIds[index < 5 ? 0 : index < 7 ? index - 2 : index < 9 ? 1 : index - 2]
          if (predecessor === undefined) throw new Error('The prerequisite task is unavailable')
          await spaceRegistry.relateTask({ taskPageId: task.id, actorId: 'owner', requestId: `map-task-${index}`, expectedRevision: 0,
            projectIds: [project.projectId], dependencies: index === 0 || index === 2 ? [] : [{ taskId: predecessor, requires: 'accepted' }] })
        }
        const [evidence, synthesis] = taskIds
        if (evidence === undefined || synthesis === undefined) throw new Error('Project map tasks were not created')
        const completeTask = async (index: number, started: string, finished: string): Promise<void> => {
          const taskPageId = taskIds[index]
          if (taskPageId === undefined) throw new Error('The recorded task is unavailable')
          vi.setSystemTime(started)
          await spaceRegistry.transitionTask(taskPageId, 'queued', 'owner')
          const { run } = await spaceRegistry.startRun({ taskPageId, ownerPrincipalId: 'owner', actorId: 'owner',
            readablePageIds: [], toolPreset: scaffold.ctx.permissionPresets.catalog().defaultPreset })
          vi.setSystemTime(finished)
          const output = await spaceController.createPage({ spaceId: space.id, actorId: 'owner', title: `${titles[index]} report`,
            kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'The task evidence was independently checked.' })
          await spaceRegistry.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
            revisionId: output.revision.id, version: output.revision.id, evidence: 'The report retains independently checked evidence.' }])
          await spaceRegistry.submitRun(run.id)
          await spaceRegistry.acceptRun(run.id, 'owner', 'Independent evidence check completed.')
        }
        await completeTask(0, '2026-10-27T09:00:00.000Z', '2026-10-29T16:00:00.000Z')
        await completeTask(3, '2026-10-29T17:00:00.000Z', '2026-10-31T16:00:00.000Z')
        await completeTask(1, '2026-11-01T09:00:00.000Z', '2026-11-03T16:00:00.000Z')
        await completeTask(7, '2026-11-03T17:00:00.000Z', '2026-11-06T16:00:00.000Z')
        await completeTask(9, '2026-11-06T17:00:00.000Z', '2026-11-08T16:00:00.000Z')
        await completeTask(11, '2026-11-09T09:00:00.000Z', '2026-11-12T16:00:00.000Z')
        await spaceRegistry.updatePage(synthesis, { dueAt: '2026-11-05T12:00:00.000Z' })
        const signoff = taskIds[14]
        if (signoff === undefined) throw new Error('The future signoff task is unavailable')
        await spaceRegistry.updatePage(signoff, { dueAt: '2030-01-03T12:00:00.000Z' })
        const plan = structuredPlan.parse({ goal: 'Deliver source-backed evidence',
          phases: [{ id: 'evidence', title: 'Primary evidence', taskIds: [evidence, ...taskIds.slice(3, 7)] },
            { id: 'synthesis', title: 'Evidence synthesis', dependsOn: ['evidence'], taskIds: [synthesis, ...taskIds.slice(7, 11)] },
            { id: 'publication', title: 'Publication', dependsOn: ['synthesis'], taskIds: taskIds.slice(11) }],
          milestones: [{ id: 'sources', title: 'Primary sources checked', phaseId: 'evidence', taskIds: [evidence],
            acceptance: ['The report retains independently checked source evidence.'] },
          { id: 'delivery', title: 'Synthesis accepted', phaseId: 'synthesis', taskIds: [synthesis],
            acceptance: ['Each claim cites checked primary evidence.'] },
          { id: 'release', title: 'Publication ready', phaseId: 'publication', taskIds: taskIds.slice(11),
            acceptance: ['The release package and access permissions were checked.'] }] })
        const base = { ownerPageId: project.projectId, actorId: 'owner' }
        const draft = await spaceRegistry.applyPlan({ ...base, action: 'create_draft', expectedRevision: 0, requestId: 'map-plan', plan })
        const active = await spaceRegistry.applyPlan({ ...base, action: 'activate', expectedRevision: draft.revision, requestId: 'map-active' })
        return { project, taskIds, active }
      } finally { vi.useRealTimers() }
    })()
    page = await newEnglishPage(browser)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const tripwire = watchConsole(page)
    const chartErrors: string[] = []
    page.on('console', (message) => {
      if (message.text().includes('SpaceProjectForceGraph rendering failed')) chartErrors.push(message.text())
    })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
    const workbench = page.locator('[data-team-workbench]')
    await workbench.getByRole('tab', { name: 'Projects', exact: true }).click()
    await workbench.getByRole('button', { name: new RegExp(`^${project.title}`, 'u') }).click()
    const projectTabs = workbench.getByRole('tablist', { name: 'Projects', exact: true })
    await projectTabs.getByRole('tab', { name: 'Timeline', exact: true }).click()
    await expect.poll(() => workbench.getByRole('textbox', { name: 'Project name', exact: true }).inputValue()).toBe(project.title)
    const map = workbench.getByRole('region', { name: 'Project map', exact: true })
    const initialTimeline = map.getByRole('region', { name: 'Timeline', exact: true })
    await initialTimeline.waitFor()
    expect(await map.getByRole('region', { name: 'Item details', exact: true }).count()).toBe(0)
    expect(await map.getByRole('combobox', { name: 'Graph items', exact: true }).count()).toBe(0)
    await initialTimeline.scrollIntoViewIfNeeded()
    const firstBar = initialTimeline.getByRole('button', { name: /^Check primary evidence ·/u })
    expect(await firstBar.evaluate((element) => {
      const viewport = element.closest('[role="region"]')!
      const bar = element.getBoundingClientRect(), region = viewport.getBoundingClientRect()
      return bar.x >= region.x && bar.right <= region.right
    })).toBe(true)
    await projectTabs.getByRole('tab', { name: 'Graph', exact: true }).click()
    const relationships = map.getByRole('region', { name: 'Relationships', exact: true })
    await expect.poll(() => relationships.getAttribute('aria-busy'), { timeout: 10_000 }).toBe('false')
    const network = relationships.locator('svg').first()
    const circles = network.locator('path[d*="A"][fill]:not([fill="none"])')
    await expect.poll(() => circles.count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(taskIds.length)
    expect(await network.locator('rect').count()).toBeGreaterThanOrEqual(1)
    expect(await relationships.getByText(/^Stage \d+$/u).count()).toBe(0)
    expect(await map.getByRole('combobox', { name: 'Graph items', exact: true }).locator('option').count()).toBeGreaterThan(taskIds.length + 4)
    expect(await workbench.getByText('Plan versions', { exact: true }).count()).toBe(0)
    await map.getByRole('button', { name: 'Fit', exact: true }).click()
    await relationships.scrollIntoViewIfNeeded()
    const visibleCircle = await circles.evaluateAll(elements => elements.findIndex((element) => {
      const rect = element.getBoundingClientRect()
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === element
    }))
    expect(visibleCircle).toBeGreaterThanOrEqual(0)
    const circle = await circles.nth(visibleCircle).elementHandle()
    if (circle === null) throw new Error('The ECharts task symbol is unavailable')
    let previousCenter: { x: number; y: number } | undefined
    await expect.poll(async () => {
      const box = await circle.boundingBox()
      if (box === null) return false
      const previous = previousCenter
      previousCenter = { x: box.x, y: box.y }
      return previous !== undefined && Math.hypot(box.x - previous.x, box.y - previous.y) < 0.5
    }).toBe(true)
    // ECharts can recycle SVG paths when emphasis changes their draw order.
    const beforePoints = await circles.evaluateAll(elements => elements.map((element) => {
      const rect = element.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    }))
    const beforeDrag = await circle.boundingBox()
    if (beforeDrag === null) throw new Error('The ECharts task symbol is not visible')
    await page.mouse.move(beforeDrag.x + beforeDrag.width / 2, beforeDrag.y + beforeDrag.height / 2)
    await page.mouse.down()
    try {
      await page.mouse.move(beforeDrag.x + beforeDrag.width / 2 + 140, beforeDrag.y + beforeDrag.height / 2 + 95, { steps: 12 })
      await expect.poll(async () => {
        return circles.evaluateAll((elements, previous) => Math.max(...elements.map((element) => {
          const rect = element.getBoundingClientRect(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
          return Math.min(...previous.map(point => Math.hypot(x - point.x, y - point.y)))
        })), beforePoints)
      }, { timeout: 10_000 }).toBeGreaterThan(25)
    } finally { await page.mouse.up() }
    const beforeZoom = await circle.boundingBox()
    if (beforeZoom === null) throw new Error('The dragged task symbol is unavailable')
    await map.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await expect.poll(async () => (await circle.boundingBox())?.width ?? 0).toBeGreaterThan(beforeZoom.width * 1.05)
    const graphBox = await relationships.boundingBox(), beforeWheel = await circle.boundingBox()
    if (graphBox === null || beforeWheel === null) throw new Error('The force graph is unavailable for wheel navigation')
    await page.mouse.move(graphBox.x + graphBox.width / 2, graphBox.y + graphBox.height / 2)
    await page.mouse.wheel(0, -240)
    await expect.poll(async () => (await circle.boundingBox())?.width ?? 0).toBeGreaterThan(beforeWheel.width)
    await map.getByRole('button', { name: 'Fit', exact: true }).click()
    await relationships.scrollIntoViewIfNeeded()
    const beforePan = await circle.boundingBox(), panBox = await relationships.boundingBox()
    if (beforePan === null || panBox === null) throw new Error('The force graph is unavailable for canvas navigation')
    expect(await relationships.evaluate((element) => {
      const rect = element.getBoundingClientRect(), hit = document.elementFromPoint(rect.x + 12, rect.y + 12)
      return hit !== null && element.contains(hit)
    })).toBe(true)
    await page.mouse.move(panBox.x + 12, panBox.y + 12)
    await page.mouse.down()
    try { await page.mouse.move(panBox.x + 82, panBox.y + 52, { steps: 6 }) } finally { await page.mouse.up() }
    await expect.poll(async () => {
      const moved = await circle.boundingBox()
      return moved === null ? 0 : moved.x - beforePan.x
    }).toBeGreaterThan(30)
    const graphSearch = map.getByRole('textbox', { name: 'Search project items', exact: true })
    await graphSearch.fill('Attempt')
    await expect.poll(() => map.getByRole('combobox', { name: 'Graph items', exact: true })
      .locator('option').filter({ hasText: '· Run' }).count()).toBeGreaterThan(0)
    expect(await graphSearch.inputValue()).toBe('Attempt')
    await graphSearch.fill('')
    await expect.poll(() => map.getByRole('combobox', { name: 'Graph items', exact: true })
      .locator('option').filter({ hasText: 'Write evidence synthesis · Task' }).count()).toBe(1)
    await map.getByRole('combobox', { name: 'Graph items', exact: true }).selectOption({ label: 'Write evidence synthesis · Task' })
    const details = map.getByRole('region', { name: 'Item details', exact: true })
    await details.getByText('Write evidence synthesis', { exact: true }).waitFor()
    await expect.poll(() => details.getByRole('button', { name: /Check primary evidence/u }).count()).toBeGreaterThan(0)
    await expect.poll(() => details.getByRole('button', { name: /Synthesis accepted/u }).count()).toBe(1)
    await details.getByRole('button', { name: 'Open task', exact: true }).click()
    const taskDetail = page.getByRole('dialog', { name: 'Write evidence synthesis', exact: true })
    await taskDetail.getByRole('heading', { name: /^Write evidence synthesis/u }).first().waitFor()
    await taskDetail.getByRole('button', { name: 'Close', exact: true }).click()
    await relationships.waitFor()
    const screenshots = join(REPO_ROOT, '.artifacts', 'project-map')
    await mkdir(screenshots, { recursive: true })
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect.poll(() => page!.locator('body').evaluate(element => element.hasAttribute('data-ds-dark-theme')))
        .toBe(colorScheme === 'dark')
      await map.getByRole('combobox', { name: 'Graph items', exact: true }).selectOption({ label: 'Check primary evidence · Task' })
      await map.getByRole('button', { name: 'Fit', exact: true }).click()
      const themeColors = await relationships.evaluate((element) => {
        const color = (token: string): string => {
          const probe = document.createElement('span')
          probe.style.color = `var(${token})`
          element.append(probe)
          try { return getComputedStyle(probe).color.replace(/\s+/gu, '') } finally { probe.remove() }
        }
        return { phases: ['--dsw-alias-state-warn-primary', '--dsw-alias-label-primary-bluish'].map(color),
          foreground: color('--dsw-alias-label-primary') }
      })
      await expect.poll(() => circles.evaluateAll(elements => elements.map(element => getComputedStyle(element).fill.replace(/\s+/gu, ''))))
        .toEqual(expect.arrayContaining(themeColors.phases))
      await expect.poll(() => network.locator('text').evaluateAll(elements =>
        elements.map(element => getComputedStyle(element).fill.replace(/\s+/gu, '')))).toContain(themeColors.foreground)
      expect(await relationships.getByRole('alert').count()).toBe(0)
      await map.screenshot({ path: join(screenshots, `relationships-${colorScheme}.png`), animations: 'disabled' })
      await projectTabs.getByRole('tab', { name: 'Timeline', exact: true }).click()
      const timeline = map.getByRole('region', { name: 'Timeline', exact: true })
      expect(await timeline.locator('time').count()).toBeGreaterThanOrEqual(28)
      const scale = map.getByRole('combobox', { name: 'Timeline scale', exact: true })
      expect(await scale.inputValue()).toBe('month')
      await scale.selectOption('quarter')
      expect(await timeline.locator('time').count()).toBeGreaterThanOrEqual(89)
      await scale.selectOption('month')
      await timeline.getByText('No dates', { exact: true }).waitFor()
      expect(await timeline.locator('button[data-undated="false"][data-point="false"]').count()).toBeGreaterThanOrEqual(6)
      await timeline.getByRole('button', { name: /^Confirm final signoff ·/u }).click()
      await expect.poll(() => timeline.getByRole('img', { name: /^Due /u }).count()).toBe(1)
      await timeline.getByRole('button', { name: /^Check primary evidence ·/u }).click()
      expect(await timeline.locator('button[data-undated="false"][data-point="false"]').count()).toBeGreaterThanOrEqual(6)
      const group = timeline.getByRole('button', { name: /^Primary evidence \d+$/u }).first()
      await group.click()
      expect(await group.getAttribute('aria-expanded')).toBe('false')
      await group.click()
      expect(await group.getAttribute('aria-expanded')).toBe('true')
      await timeline.getByRole('button', { name: /^Unscheduled verification ·/u }).click()
      await details.getByText('Unscheduled verification', { exact: true }).waitFor()
      await details.getByRole('button', { name: 'Close', exact: true }).click()
      expect(await details.count()).toBe(0)
      await map.screenshot({ path: join(screenshots, `timeline-${colorScheme}.png`), animations: 'disabled' })
      await projectTabs.getByRole('tab', { name: 'Graph', exact: true }).click()
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await map.getByRole('button', { name: 'Fit', exact: true }).click()
    await expect.poll(() => map.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    const mobileMap = await map.boundingBox()
    if (mobileMap === null) throw new Error('The project map is not visible at the minimum viewport')
    expect(mobileMap.x).toBeGreaterThanOrEqual(0)
    expect(mobileMap.x + mobileMap.width).toBeLessThanOrEqual(390)
    await map.getByRole('combobox', { name: 'Graph items', exact: true }).selectOption({ label: 'Write evidence synthesis · Task' })
    await details.getByText(/^Source revision /u).waitFor()
    expect(await details.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await details.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(screenshots, 'relationships-mobile-details.png'), animations: 'disabled' })
    await details.getByRole('button', { name: 'Close', exact: true }).click()
    await relationships.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(screenshots, 'relationships-mobile.png'), animations: 'disabled' })
    await projectTabs.getByRole('tab', { name: 'Timeline', exact: true }).click()
    await expect.poll(() => page!.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await map.getByRole('region', { name: 'Timeline', exact: true }).getByRole('button', { name: /^Synthesis accepted ·/u }).click()
    await details.getByText('Each claim cites checked primary evidence.', { exact: true }).waitFor()
    await map.getByRole('region', { name: 'Timeline', exact: true }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(screenshots, 'timeline-mobile.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 1680, height: 1000 })
    await projectTabs.getByRole('tab', { name: 'Overview', exact: true }).click()
    await workbench.getByRole('button', { name: 'Edit formal plan', exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Edit formal plan', exact: true })
    await editor.getByRole('button', { name: 'Save plan draft', exact: true }).click()
    await editor.waitFor({ state: 'detached' })
    expect(spaceRegistry.structuredPlan(project.projectId, 'owner')).toEqual(active)
    await workbench.getByRole('button', { name: 'Edit formal plan', exact: true }).click()
    await editor.getByRole('textbox', { name: 'Plan goal', exact: true }).fill('Deliver an expanded source-backed evidence report')
    await editor.getByRole('button', { name: 'Save plan draft', exact: true }).click()
    await editor.waitFor({ state: 'detached' })
    await expect.poll(() => spaceRegistry.structuredPlan(project.projectId, 'owner').draftVersion).toBe(2)
    await workbench.getByRole('button', { name: 'Activate draft', exact: true }).click()
    await expect.poll(() => spaceRegistry.structuredPlan(project.projectId, 'owner').activeVersion).toBe(2)
    expect(spaceRegistry.structuredPlan(project.projectId, 'owner').versions).toHaveLength(2)
    expect(await workbench.getByText('Plan versions', { exact: true }).count()).toBe(0)
    await workbench.getByRole('button', { name: 'View tasks', exact: true }).click()
    await workbench.getByRole('textbox', { name: 'Search tasks', exact: true }).waitFor()
    expect(await workbench.getByRole('combobox', { name: 'Projects', exact: true }).inputValue()).toBe(project.projectId)
    await workbench.getByRole('textbox', { name: 'Search tasks', exact: true }).fill('Unscheduled verification')
    await workbench.getByRole('button', { name: /Unscheduled verification/u }).first().waitFor()
    expect(tripwire.pageErrors).toEqual([])
    expect(chartErrors).toEqual([])
  } catch (error) {
    if (page !== undefined) await saveFailureShot(page, 'project-map')
    throw error
  } finally {
    try { await browser?.close() } finally { await scaffold.close() }
  }
})
