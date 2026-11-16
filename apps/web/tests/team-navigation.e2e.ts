/** The shipped single sidebar reaches real team state and a normal docked conversation. */
import { chromium, type Page } from 'playwright'
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/dsh-api-space-controller'
import { SessionId } from '@moonweaveai/dsh-session/types'
import { launchWebScaffold, watchConsole, selectedSessionFixture, fixtureUserPrompts, compareOrRefreshGolden, webSnapshotMode } from './scaffold.ts'
import { REPO_ROOT, newEnglishPage, saveFailureShot, writeComposerDraft, connectFreshWorkspace } from './support.ts'

async function setTheme(page: Page, colorScheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme })
  await expect.poll(() => page.locator('body').evaluate(element => element.hasAttribute('data-ds-dark-theme')))
    .toBe(colorScheme === 'dark')
}

/** Existing member-management scenarios enter the retained people view from the project workbench. */
async function revealPeople(page: Page): Promise<void> {
  const entry = page.getByRole('button', { name: 'People and responsibilities', exact: true })
  if (await entry.count() !== 0) await entry.click()
}

it('chooses existing assistant conversations A and B while retaining their separate unsent drafts across panel changes', async () => {
  const scaffold = await launchWebScaffold({})
  const browser = await chromium.launch()
  let page: Page | undefined
  try {
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    for (const [id, title] of [['assistant-choice-a', 'Source comparison'], ['assistant-choice-b', 'Replication review']] as const) {
      const created = await scaffold.ctx.sessionController.create({ sessionId: SessionId(id), workspaceId: workspace.id })
      await scaffold.ctx.sessionController.rename({ sessionId: created.sessionId, title })
    }
    page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    const before = (await scaffold.ctx.sessionController.list({}, new AbortController().signal)).items.length
    await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
    await page.getByRole('button', { name: 'AI assistant', exact: true }).click()
    const dock = page.locator('[data-sidebar-right-session]:visible').first()
    const choose = async (query: string, title: string, id: string): Promise<void> => {
      await dock.getByRole('button', { name: 'Choose an existing conversation', exact: true }).click()
      await page!.getByRole('textbox', { name: 'Search conversations', exact: true }).fill(query)
      await page!.getByRole('menuitem', { name: title, exact: true }).click()
      await expect.poll(() => dock.getAttribute('data-sidebar-right-session')).toBe(id)
    }
    await choose('Source', 'Source comparison', 'assistant-choice-a')
    await writeComposerDraft(page, dock.locator('[data-composer-input]'), 'Draft A stays unsent.')
    await choose('Replication', 'Replication review', 'assistant-choice-b')
    await writeComposerDraft(page, dock.locator('[data-composer-input]'), 'Draft B stays unsent.')
    await page.getByRole('button', { name: 'Plugins', exact: true }).click()
    expect(await dock.getAttribute('data-sidebar-right-session')).toBe('assistant-choice-b')
    await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
    await choose('Source', 'Source comparison', 'assistant-choice-a')
    expect(await dock.locator('[data-composer-input]').innerText()).toContain('Draft A stays unsent.')
    await choose('Replication', 'Replication review', 'assistant-choice-b')
    expect(await dock.locator('[data-composer-input]').innerText()).toContain('Draft B stays unsent.')
    expect((await scaffold.ctx.sessionController.list({}, new AbortController().signal)).items).toHaveLength(before)
    expect(tripwire.pageErrors).toEqual([])
    await mkdir(join(REPO_ROOT, '.artifacts', 'team-navigation'), { recursive: true })
    await page.screenshot({ path: join(REPO_ROOT, '.artifacts', 'team-navigation', 'assistant-conversation-choice.png'), fullPage: true })
  } catch (error) {
    if (page !== undefined) await saveFailureShot(page, 'assistant-conversation-choice')
    throw error
  } finally {
    await browser.close()
    await scaffold.close()
  }
})

it('shows an accepted task as Done in the completed list while its submitted attempt remains accepted history', async () => {
  const scaffold = await launchWebScaffold({})
  const browser = await chromium.launch()
  let page: Page | undefined
  try {
    const { spaceController, spaceRegistry } = scaffold.ctx
    const { space } = await spaceController.createSpace({ title: 'Completed evidence review' })
    const model = (await scaffold.ctx.sessionController.modelCatalog()).default
    const { agent } = await spaceController.upsertAgent({ spaceId: space.id, actorId: 'owner', name: 'Evidence reviewer',
      duty: 'Check primary sources', instructions: 'Preserve source citations.', modelId: `${model.provider}/${model.model}`,
      toolPreset: scaffold.ctx.permissionPresets.catalog().defaultPreset, mayOwnTasks: true, avatar: { kind: 'emoji', value: '🌿' } })
    const { page: task } = await spaceController.createPage({ spaceId: space.id, title: 'Verify the source comparison', kind: 'task',
      actorId: 'owner', bodyKind: 'prose', mediaType: 'text/plain', text: '', assigneeAgentId: agent.id,
      taskAgreement: { requestId: 'completed-source-comparison', objective: 'Compare primary source evidence.',
        acceptanceCriteria: 'Explain the comparison and cite each source.' } })
    await spaceRegistry.transitionTask(task.id, 'queued', 'owner')
    const { run } = await spaceRegistry.startRun({ taskPageId: task.id, ownerPrincipalId: agent.id, actorId: 'owner',
      readablePageIds: [], toolPreset: agent.toolPreset })
    await spaceRegistry.submitRun(run.id)
    await spaceRegistry.acceptRun(run.id, 'owner', 'Independently checked the primary source citations.')
    expect(spaceRegistry.getRun(run.id).phase).toBe('submitted')
    page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
    await revealPeople(page)
    const completed = page.getByRole('button', { name: /^Recently completed/u })
    if (await completed.getAttribute('aria-expanded') === 'false') await completed.click()
    const row = page.getByRole('region', { name: 'Tasks', exact: true }).getByRole('button', { name: /Verify the source comparison/u })
    await row.getByText('Done', { exact: true }).waitFor()
    expect(await row.textContent()).not.toContain('Awaiting acceptance')
    await mkdir(join(REPO_ROOT, '.artifacts', 'team-navigation'), { recursive: true })
    for (const colorScheme of ['light', 'dark'] as const) {
      await setTheme(page, colorScheme)
      await page.screenshot({ path: join(REPO_ROOT, '.artifacts', 'team-navigation', `completed-task-${colorScheme}.png`),
        fullPage: true, animations: 'disabled' })
    }
    await row.click()
    const peek = page.getByRole('dialog', { name: task.title, exact: true })
    await peek.getByRole('heading', { name: 'Current progress', exact: true }).locator('..').getByText('Done', { exact: true }).waitFor()
    await peek.getByRole('tab', { name: 'Execution', exact: true }).click()
    await peek.getByText('Accepted', { exact: true }).first().waitFor()
    expect(tripwire.pageErrors).toEqual([])
  } catch (error) {
    if (page !== undefined) await saveFailureShot(page, 'completed-task-status')
    throw error
  } finally {
    await browser.close()
    await scaffold.close()
  }
})

it('opens member roles and paged tasks from Teams, then sends through the existing conversation dock without replacing Teams', async () => {
  const fixture = await selectedSessionFixture(fileURLToPath(new URL('../../../snapshots/web/fresh-round-trip/session.v4.jsonl', import.meta.url)))
  const scaffold = await launchWebScaffold({ replayFixture: fixture, compareReplaySession: false })
  const screenshots = join(REPO_ROOT, '.artifacts', 'team-navigation')
  let scenarioError: unknown
  try {
    await mkdir(screenshots, { recursive: true })
    const { spaceController, spaceRegistry } = scaffold.ctx
    const { space } = await spaceController.createSpace({ title: 'Navigation acceptance' })
    const { member: person } = await spaceController.inviteMember({ spaceId: space.id, actorId: 'owner', name: 'Project owner',
      role: 'owner', password: 'isolated-test-password' })
    const { member: reviewer } = await spaceController.inviteMember({ spaceId: space.id, actorId: 'owner', name: 'Evidence reviewer',
      role: 'owner', password: 'isolated-review-password' })
    const model = (await scaffold.ctx.sessionController.modelCatalog()).default
    const { agent } = await spaceController.upsertAgent({ spaceId: space.id, actorId: 'owner', name: 'Research partner', duty: 'Review evidence',
      instructions: 'Check source documents before reporting conclusions.', modelId: `${model.provider}/${model.model}`,
      toolPreset: scaffold.ctx.permissionPresets.catalog().defaultPreset, mayOwnTasks: true, avatar: { kind: 'emoji', value: '🌿' } })
    for (let index = 0; index < 7; index++) {
      const { page } = await spaceController.createPage({ spaceId: space.id, title: `Review task ${index}`, kind: 'task', actorId: 'owner',
        bodyKind: 'prose', mediaType: 'text/plain', text: '', assigneeAgentId: agent.id,
        taskAgreement: { requestId: `review-${index}`, objective: `Review source ${index}`, acceptanceCriteria: 'Link the verified source.' } })
      await spaceRegistry.recordTeamActivity(space.id, 'owner', 'team-task-created', page.id, page.title)
    }
    const browser = await chromium.launch()
    let failurePage: Page | undefined
    try {
      const page = await newEnglishPage(browser)
      failurePage = page
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await connectFreshWorkspace(page, scaffold.workspaceCwd)
      await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
      await revealPeople(page)
      await page.getByRole('heading', { name: 'People', exact: true }).waitFor()
      await page.getByRole('region', { name: 'Tasks', exact: true }).getByRole('button', { name: /Review task/u }).first().waitFor()
      await page.screenshot({ path: join(screenshots, 'overview.png'), fullPage: true })
      expect(await page.getByRole('navigation', { name: 'Workspace navigation' }).count()).toBe(1)
      const sidebar = page.getByRole('navigation', { name: 'Workspace navigation' })
      expect(await sidebar.getByText('Spaces', { exact: true }).count()).toBe(1)
      expect(await sidebar.getByText('Projects', { exact: true }).count()).toBe(1)
      await page.getByRole('button', { name: /Research partner.*Collaborators/u }).click()
      await page.getByRole('region', { name: 'Role', exact: true }).waitFor()
      const role = page.getByRole('region', { name: 'Role', exact: true })
      expect(await role.getByRole('button', { name: 'Duty', exact: true }).textContent()).toBe('Review evidence')
      expect(await role.getByRole('combobox', { name: /^Readable scope/u }).inputValue()).toBe('space')
      expect(await page.getByRole('region', { name: 'Tasks', exact: true }).count()).toBe(0)
      expect(await role.getByRole('button', { name: 'Save', exact: true }).count()).toBe(0)
      await role.getByRole('button', { name: 'Duty', exact: true }).click()
      await role.getByRole('textbox', { name: 'Duty', exact: true }).fill('Review primary evidence')
      await page.getByRole('heading', { name: 'Activity', exact: true }).click()
      await expect.poll(() => spaceRegistry.snapshot(space.id).agents.find(member => member.id === agent.id)?.duty).toBe('Review primary evidence')
      await role.getByRole('button', { name: 'Duty', exact: true }).click()
      const dutyInput = role.getByRole('textbox', { name: 'Duty', exact: true })
      await dutyInput.dispatchEvent('compositionstart', { data: '' })
      await dutyInput.fill('核验一手资料')
      await page.getByRole('heading', { name: 'Activity', exact: true }).click()
      expect(spaceRegistry.snapshot(space.id).agents.find(member => member.id === agent.id)?.duty).toBe('Review primary evidence')
      await dutyInput.dispatchEvent('compositionend', { data: '核验一手资料' })
      await expect.poll(() => spaceRegistry.snapshot(space.id).agents.find(member => member.id === agent.id)?.duty).toBe('核验一手资料')
      await role.getByRole('button', { name: 'Duty', exact: true }).click()
      await role.getByRole('textbox', { name: 'Duty', exact: true }).fill('Review primary evidence')
      await page.getByRole('heading', { name: 'Activity', exact: true }).click()
      await role.getByRole('button', { name: 'System prompt', exact: true }).click()
      await role.getByRole('textbox', { name: 'System prompt', exact: true }).fill('Compare primary sources and preserve citations.')
      await page.getByRole('heading', { name: 'Activity', exact: true }).click()
      await expect.poll(() => spaceRegistry.snapshot(space.id).agents.find(member => member.id === agent.id)?.instructions)
        .toBe('Compare primary sources and preserve citations.')
      await page.getByRole('button', { name: 'Teams', exact: true }).last().click()
      await revealPeople(page)
      await page.getByRole('button', { name: /Research partner.*Collaborators/u }).click()
      await role.getByRole('button', { name: 'Duty', exact: true }).waitFor()
      expect(await role.getByRole('button', { name: 'Duty', exact: true }).textContent()).toBe('Review primary evidence')
      expect(await role.getByRole('button', { name: 'System prompt', exact: true }).textContent())
        .toBe('Compare primary sources and preserve citations.')
      await role.getByRole('button', { name: 'Agent name', exact: true }).click()
      await role.getByRole('textbox', { name: 'Agent name', exact: true }).fill('Research partner revised')
      const beforeConflict = spaceRegistry.snapshot(space.id).agents.find(item => item.id === agent.id)
      if (beforeConflict === undefined) throw new Error('The editable member is missing')
      await spaceController.upsertAgent({ ...beforeConflict, actorId: 'owner', agentId: agent.id,
        expectedName: beforeConflict.name, name: 'Research partner elsewhere' })
      await page.getByRole('button', { name: 'Teams', exact: true }).last().click()
      await revealPeople(page)
      await page.getByRole('button', { name: /Research partner elsewhere.*Collaborators/u }).click()
      await role.getByRole('alert').waitFor()
      expect(await role.getByRole('button', { name: 'Agent name', exact: true }).textContent()).toBe('Research partner revised')
      const conflicted = spaceRegistry.snapshot(space.id).agents.find(item => item.id === agent.id)
      if (conflicted === undefined) throw new Error('The conflicting member is missing')
      await spaceController.upsertAgent({ ...conflicted, actorId: 'owner', agentId: agent.id,
        expectedName: conflicted.name, name: beforeConflict.name })
      await role.getByRole('button', { name: 'Retry', exact: true }).click()
      await expect.poll(() => spaceRegistry.snapshot(space.id).agents.find(item => item.id === agent.id)?.name).toBe('Research partner revised')
      await role.getByRole('alert').waitFor({ state: 'detached' })
      await role.getByRole('combobox', { name: 'Readable scope', exact: true }).selectOption('selected')
      await role.getByRole('button', { name: 'Readable pages', exact: true }).click()
      await page.getByRole('dialog', { name: 'Readable pages', exact: true }).getByRole('checkbox', { name: 'Review task 0', exact: true }).check()
      await page.getByRole('heading', { name: 'Activity', exact: true }).click()
      await role.getByRole('combobox', { name: 'Writable scope', exact: true }).selectOption('selected')
      await role.getByRole('button', { name: 'Writable', exact: true }).click()
      await page.getByRole('dialog', { name: 'Writable', exact: true }).getByRole('checkbox', { name: 'Review task 1', exact: true }).check()
      await page.getByRole('heading', { name: 'Activity', exact: true }).click()
      const firstTask = spaceRegistry.snapshot(space.id).pages.find(item => item.title === 'Review task 0')?.id
      const secondTask = spaceRegistry.snapshot(space.id).pages.find(item => item.title === 'Review task 1')?.id
      await expect.poll(() => spaceRegistry.snapshot(space.id).workSets.filter(item => item.aiMemberId === agent.id
        && item.runId === null && item.sessionId === null).sort((a, b) => b.revision - a.revision)[0]?.readablePageIds).toEqual([firstTask])
      await expect.poll(() => spaceRegistry.snapshot(space.id).workSets.filter(item => item.aiMemberId === agent.id
        && item.runId === null && item.sessionId === null).sort((a, b) => b.revision - a.revision)[0]?.writablePageIds)
        .toEqual([secondTask])
      await role.getByRole('combobox', { name: 'Readable scope', exact: true }).selectOption('space')
      await role.getByRole('combobox', { name: 'Writable scope', exact: true }).selectOption('space')
      await page.screenshot({ path: join(screenshots, 'member.png'), fullPage: true })
      await setTheme(page, 'light')
      await page.screenshot({ path: join(screenshots, 'member-light.png'), fullPage: true })
      await setTheme(page, 'dark')
      await page.screenshot({ path: join(screenshots, 'member-dark.png'), fullPage: true })
      await setTheme(page, 'light')
      await page.getByRole('button', { name: 'Teams', exact: true }).last().click()
      await revealPeople(page)
      const tasks = page.getByRole('region', { name: 'Tasks', exact: true })
      await tasks.getByRole('button', { name: /Review task/u }).first().waitFor()
      expect(await tasks.getByRole('button', { name: /Review task/u }).count()).toBe(5)
      await tasks.getByRole('button', { name: 'Show more', exact: true }).click()
      await expect.poll(() => tasks.getByRole('button', { name: /Review task/u }).count()).toBe(7)
      await tasks.getByRole('button', { name: /Review task 0/u }).click()
      const peek = page.getByRole('dialog', { name: 'Review task 0', exact: true })
      await peek.getByText('Review source 0', { exact: true }).waitFor()
      expect(await peek.getByText('Link the verified source.', { exact: true }).count()).toBe(1)
      await page.screenshot({ path: join(screenshots, 'task-peek.png'), fullPage: true })
      await peek.getByRole('button', { name: 'Start run', exact: true }).click()
      const execution = page.getByRole('dialog', { name: 'Assign work', exact: true })
      await execution.waitFor()
      expect(spaceRegistry.snapshot(space.id).runs).toHaveLength(0)
      await execution.getByRole('button', { name: 'Cancel', exact: true }).last().click()
      await execution.waitFor({ state: 'detached' })
      await tasks.getByRole('button', { name: /Review task 0/u }).click()
      await peek.getByRole('tab', { name: 'Execution', exact: true }).click()
      await peek.getByText('No execution yet', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await peek.waitFor({ state: 'detached' })
      await page.getByRole('button', { name: /Project owner.*Human/u }).click()
      await role.getByRole('button', { name: 'Name', exact: true }).click()
      await role.getByRole('textbox', { name: 'Name', exact: true }).fill('Research owner')
      await role.getByRole('button', { name: 'Role description', exact: true }).click()
      await role.getByRole('textbox', { name: 'Role description', exact: true }).fill('Make the final evidence and publication decisions.')
      await page.getByRole('heading', { name: 'Activity', exact: true }).click()
      await expect.poll(() => spaceRegistry.snapshot(space.id).principals.find(item => item.id === person.principalId)?.displayName)
        .toBe('Research owner')
      await expect.poll(() => spaceRegistry.snapshot(space.id).members
        .find(item => item.principalId === person.principalId)?.roleDescription)
        .toBe('Make the final evidence and publication decisions.')
      await page.getByRole('button', { name: 'Teams', exact: true }).last().click()
      await revealPeople(page)
      const manual = await scaffold.ctx.teamController.sendMessage({ spaceId: space.id, actorId: 'owner',
        targetPrincipalId: person.principalId, requestId: 'manual-review-task', text: 'Review the research methodology' })
      if (manual.taskPageId === null) throw new Error('Manual task dispatch did not create a task')
      const login = async (name: string, password: string): Promise<void> => {
        await page.getByRole('button', { name: 'Members', exact: true }).click()
        await page.getByLabel('Member name', { exact: true }).fill(name)
        await page.getByLabel('Password', { exact: true }).fill(password)
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
        await page.getByText(`Signed in as ${name}`, { exact: true }).waitFor()
        await page.keyboard.press('Escape')
        await page.getByRole('dialog', { name: 'Members', exact: true }).waitFor({ state: 'detached' })
        await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
        await revealPeople(page)
        await page.getByRole('textbox', { name: 'Search tasks', exact: true }).fill('Review the research methodology')
        await page.getByRole('region', { name: 'Tasks', exact: true })
          .getByRole('button', { name: /Review the research methodology/u }).click()
      }
      await login('Research owner', 'isolated-test-password')
      const humanPeek = page.getByRole('dialog', { name: 'Review the research methodology', exact: true })
      await humanPeek.getByRole('button', { name: 'Start task', exact: true }).click()
      await humanPeek.getByLabel('Submission note', { exact: true }).fill('Checked the methodology against its primary sources.')
      await humanPeek.getByRole('button', { name: 'Submit for review', exact: true }).click()
      await humanPeek.getByText('Checked the methodology against its primary sources.', { exact: true }).waitFor()
      expect(await humanPeek.getByRole('button', { name: 'Accept', exact: true }).count()).toBe(0)
      await page.screenshot({ path: join(screenshots, 'human-submission.png'), fullPage: true })
      await page.keyboard.press('Escape')
      await login('Evidence reviewer', 'isolated-review-password')
      await humanPeek.getByLabel('Acceptance basis', { exact: true }).fill('Independently checked the cited primary sources.')
      await humanPeek.getByRole('button', { name: 'Accept', exact: true }).click()
      await expect.poll(() => spaceRegistry.snapshot(space.id).pages.find(item => item.id === manual.taskPageId)?.status).toBe('done')
      await humanPeek.getByRole('button', { name: 'Accept', exact: true }).waitFor({ state: 'detached' })
      expect(spaceRegistry.snapshot(space.id).taskMeta.find(item => item.pageId === manual.taskPageId)?.humanTask?.acceptance?.acceptedBy)
        .toBe(reviewer.principalId)
      expect(spaceRegistry.snapshot(space.id).runs.filter(run => run.taskPageId === manual.taskPageId)).toHaveLength(0)
      await humanPeek.getByText('Done', { exact: true }).first().waitFor()
      await expect.poll(() => page.getByText('Completed this week', { exact: false }).textContent()).toMatch(/Completed this week\s*1$/u)
      await page.screenshot({ path: join(screenshots, 'human-accepted.png'), fullPage: true })
      await page.keyboard.press('Escape')
      await humanPeek.waitFor({ state: 'detached' })
      await page.getByRole('textbox', { name: 'Search tasks', exact: true }).fill('')
      await page.getByRole('button', { name: 'New task', exact: true }).click()
      const creation = page.getByRole('dialog', { name: 'New task', exact: true })
      await creation.getByRole('textbox', { name: 'Task title', exact: true }).fill('Nested navigation review')
      await creation.getByRole('button', { name: 'Task location', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Review task 0', exact: true }).click()
      await creation.getByRole('button', { name: 'Create', exact: true }).click()
      await expect.poll(() => spaceRegistry.snapshot(space.id).pages.find(item => item.title === 'Nested navigation review')?.parentId)
        .toBe(spaceRegistry.snapshot(space.id).pages.find(item => item.title === 'Review task 0')?.id)
      await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
      await revealPeople(page)
      await page.getByRole('heading', { name: 'People', exact: true }).waitFor()
      await setTheme(page, 'dark')
      await page.screenshot({ path: join(screenshots, 'overview-dark.png'), fullPage: true })
      await setTheme(page, 'light')
      await page.screenshot({ path: join(screenshots, 'overview-light.png'), fullPage: true })
      const before = new Set(scaffold.ctx.agents.list().map(item => item.session.id))
      const launcher = page.getByRole('button', { name: 'AI assistant', exact: true })
      const launcherStyle = await launcher.evaluate((element) => {
        const style = getComputedStyle(element)
        const bounds = element.getBoundingClientRect()
        return { radius: style.borderRadius, corner: style.getPropertyValue('corner-shape'), width: bounds.width, height: bounds.height }
      })
      expect(launcherStyle).toMatchObject({ radius: '50%', width: 48, height: 48 })
      if (launcherStyle.corner !== '') expect(launcherStyle.corner).toBe('round')
      await launcher.click()
      const dock = page.locator('[data-sidebar-right-open]')
      const composer = dock.locator('[data-composer-input][contenteditable="true"]')
      const content = dock.locator('[data-conversation-content]')
      await content.locator('[data-composer-seat]').waitFor()
      await expect.poll(() => content.getAttribute('data-content-phase')).toBe('hero')
      const heroGeometry = await content.evaluate((element) => {
        const outer = element.closest('[data-sidebar-right-open]')?.getBoundingClientRect()
        const body = element.getBoundingClientRect()
        const seat = element.querySelector('[data-composer-seat]')?.getBoundingClientRect()
        if (outer === undefined || seat === undefined) throw new Error('Assistant layout elements are missing')
        return { outer: outer.height, body: body.height, center: (seat.top + seat.height / 2 - body.top) / body.height }
      })
      expect(heroGeometry.body).toBeGreaterThanOrEqual(heroGeometry.outer - 60)
      expect(heroGeometry.center).toBeGreaterThanOrEqual(0.35)
      expect(heroGeometry.center).toBeLessThanOrEqual(0.65)
      await composer.waitFor()
      expect(await page.getByRole('heading', { name: 'Teams', exact: true }).count()).toBe(1)
      const session = scaffold.ctx.agents.list().find(item => !before.has(item.session.id))?.session
      expect(session).toBeDefined()
      const draft = fixtureUserPrompts(await readFile(fixture, 'utf8'))[0]
      if (draft === undefined) throw new Error('The recorded dock prompt is missing')
      const ended = scaffold.whenTurnSettled()
      await writeComposerDraft(page, composer, draft)
      await dock.getByRole('button', { name: 'Send message', exact: true }).click()
      await expect.poll(() => session?.snapshotEvents().some(event => event.type === 'user/message'
        && event.data.content.some(block => block.type === 'text' && block.text === draft))).toBe(true)
      await ended
      await dock.getByText('DONE', { exact: true }).waitFor()
      await dock.getByText(draft, { exact: true }).waitFor()
      await expect.poll(() => content.getAttribute('data-content-phase')).toBe('active')
      const bottomGap = await content.evaluate((element) => {
        const seat = element.querySelector('[data-composer-seat]')?.getBoundingClientRect()
        if (seat === undefined) throw new Error('Assistant composer seat is missing')
        return element.getBoundingClientRect().bottom - seat.bottom
      })
      expect(Math.abs(bottomGap)).toBeLessThanOrEqual(4)
      await page.screenshot({ path: join(screenshots, 'assistant.png'), fullPage: true })
      await page.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
      expect(await page.getByRole('heading', { name: 'Teams', exact: true }).count()).toBe(1)
      await page.getByRole('button', { name: /Research partner.*Collaborators/u }).click()
      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator('[data-sidebar-collapsed]').waitFor()
      await expect.poll(() => page.locator('[data-sidebar-collapsed]').evaluate(element =>
        Number.parseFloat(getComputedStyle(element).gridTemplateColumns))).toBeLessThanOrEqual(80)
      await expect.poll(async () => (await role.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(270)
      const memberName = role.getByRole('button', { name: 'Agent name', exact: true })
      expect((await memberName.boundingBox())?.width).toBeGreaterThanOrEqual(180)
      expect((await memberName.boundingBox())?.height).toBeLessThanOrEqual(96)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await role.getByRole('button', { name: 'System prompt', exact: true }).waitFor()
      await page.screenshot({ path: join(screenshots, 'member-mobile.png'), fullPage: true })
      expect(tripwire.pageErrors).toEqual([])
    } catch (error) {
      if (failurePage !== undefined) await saveFailureShot(failurePage, 'web-e2e-team-navigation')
      throw error
    } finally { await browser.close() }
  } catch (error) { scenarioError = error; throw error }
  finally {
    try { await scaffold.close() } catch (error) {
      if (scenarioError !== undefined) throw new AggregateError([scenarioError, error], 'Teams navigation and cleanup failed')
      throw error
    }
  }
})

it('connects the first workspace inside the assistant while preserving the Teams screen', async () => {
  const scaffold = await launchWebScaffold({})
  try {
    await mkdir(join(REPO_ROOT, '.artifacts', 'team-navigation'), { recursive: true })
    await scaffold.ctx.spaceController.createSpace({ title: 'First assistant workspace' })
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
      await revealPeople(page)
      await page.getByRole('heading', { name: 'People', exact: true }).waitFor()
      await page.getByRole('button', { name: 'AI assistant', exact: true }).click()
      const dock = page.locator('[data-sidebar-right-open]')
      await dock.locator('[data-conversation-content][data-content-phase="hero"]').waitFor()
      await connectFreshWorkspace(page, scaffold.workspaceCwd, 'assistant-workspace', dock)
      await dock.locator('[data-composer-input][contenteditable="true"]:visible').waitFor()
      expect(await page.getByRole('heading', { name: 'Teams', exact: true }).count()).toBe(1)
      expect(await page.getByRole('heading', { name: 'People', exact: true }).count()).toBe(1)
      expect(tripwire.pageErrors).toEqual([])
      await page.screenshot({ path: join(REPO_ROOT, '.artifacts', 'team-navigation', 'assistant-first-workspace.png'), fullPage: true })
    } finally { await browser.close() }
  } finally { await scaffold.close() }
})


it('presents task agreement and prepared execution in compact light, dark, and narrow layouts', async () => {
  const scaffold = await launchWebScaffold({})
  const screenshots = join(REPO_ROOT, '.artifacts', 'team-navigation')
  try {
    await mkdir(screenshots, { recursive: true })
    await mkdir(join(REPO_ROOT, 'apps/web/tests/expected/team-navigation'), { recursive: true })
    const { spaceController, spaceRegistry } = scaffold.ctx
    const { space } = await spaceController.createSpace({ title: 'Task review acceptance' })
    const model = (await scaffold.ctx.sessionController.modelCatalog()).default
    const { agent } = await spaceController.upsertAgent({ spaceId: space.id, actorId: 'owner', name: 'Evidence partner',
      duty: 'Review evidence', instructions: 'Preserve source citations.', modelId: `${model.provider}/${model.model}`,
      toolPreset: scaffold.ctx.permissionPresets.catalog().defaultPreset, mayOwnTasks: true, avatar: { kind: 'emoji', value: '🌿' } })
    const { page: source } = await spaceController.createPage({ spaceId: space.id, title: 'Research notes', kind: 'content', actorId: 'owner',
      bodyKind: 'prose', mediaType: 'text/plain', text: 'A source with measured evidence.' })
    const { page: task } = await spaceController.createPage({ spaceId: space.id, title: 'Review the research evidence', kind: 'task', actorId: 'owner',
      bodyKind: 'prose', mediaType: 'text/plain', text: '', assigneeAgentId: agent.id,
      taskAgreement: { requestId: 'visual-evidence-review', objective: 'Verify the measured evidence against its source.',
        acceptanceCriteria: 'Cite the measurements and identify any unresolved questions.' } })
    const browser = await chromium.launch()
    let failurePage: Page | undefined
    try {
      const page = await newEnglishPage(browser)
      failurePage = page
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await connectFreshWorkspace(page, scaffold.workspaceCwd)
      await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
      await revealPeople(page)
      await page.getByRole('region', { name: 'Tasks', exact: true }).getByRole('button', { name: /Review the research evidence/u }).click()
      const peek = page.getByRole('dialog', { name: task.title, exact: true })
      await peek.getByText('Verify the measured evidence against its source.', { exact: true }).waitFor()
      await compareOrRefreshGolden(join(REPO_ROOT, 'apps/web/tests/expected/team-navigation/task-peek.expected.md'),
        await peek.ariaSnapshot(), webSnapshotMode())
      const desktopViewport = page.viewportSize()!
      for (const colorScheme of ['light', 'dark'] as const) {
        await setTheme(page, colorScheme)
        await page.screenshot({ path: join(screenshots, `task-peek-${colorScheme}.png`), fullPage: true, animations: 'disabled' })
      }
      await page.setViewportSize({ width: 390, height: 844 })
      await expect.poll(() => peek.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      const mobilePeek = await peek.boundingBox()
      expect(mobilePeek).not.toBeNull()
      expect(mobilePeek!.x + mobilePeek!.width).toBeLessThanOrEqual(390)
      await page.screenshot({ path: join(screenshots, 'task-peek-mobile.png'), fullPage: true, animations: 'disabled' })
      await page.setViewportSize(desktopViewport)
      await setTheme(page, 'light')
      await peek.getByRole('tab', { name: 'Overview', exact: true }).focus()
      await page.keyboard.press('ArrowRight')
      await peek.getByText('No execution yet', { exact: true }).waitFor()
      await peek.getByRole('button', { name: 'Start run', exact: true }).click()
      const execution = page.getByRole('dialog', { name: 'Assign work', exact: true })
      await execution.getByRole('textbox', { name: 'Task instructions', exact: true }).fill('Verify the attached evidence and preserve its source citations.')
      await execution.getByRole('checkbox', { name: source.title, exact: true }).check()
      await execution.getByRole('button', { name: 'Execution root page', exact: true }).click()
      await page.getByRole('menuitem', { name: source.title, exact: true }).click()
      await execution.getByRole('button', { name: 'Conversation', exact: true }).click()
      await page.getByRole('menuitem', { name: 'New conversation', exact: true }).click()
      await execution.getByRole('button', { name: 'Review and confirm', exact: true }).click()
      const review = page.getByRole('dialog', { name: 'Confirm execution', exact: true })
      await review.getByRole('region', { name: 'Task instructions', exact: true }).waitFor()
      expect(await review.getByText(agent.name, { exact: true }).count()).toBe(1)
      const activity = page.getByRole('region', { name: 'Activity', exact: true })
      await activity.getByText('Requested execution', { exact: true }).waitFor()
      expect(await activity.textContent()).toContain('Waiting for confirmation')
      expect(await activity.textContent()).not.toContain('Started a task')
      expect(await review.getByRole('region', { name: 'Attached context', exact: true }).textContent()).toContain(source.title)
      const confirmGeometry = await review.getByRole('button', { name: 'Confirm', exact: true }).boundingBox()
      const cancelGeometry = await review.getByRole('button', { name: 'Cancel', exact: true }).last().boundingBox()
      expect(confirmGeometry?.height).toBe(cancelGeometry?.height)
      await compareOrRefreshGolden(join(REPO_ROOT, 'apps/web/tests/expected/team-navigation/execution-review.expected.md'),
        await review.ariaSnapshot(), webSnapshotMode())
      for (const colorScheme of ['light', 'dark'] as const) {
        await setTheme(page, colorScheme)
        await page.screenshot({ path: join(screenshots, `execution-review-${colorScheme}.png`), fullPage: true, animations: 'disabled' })
      }
      await page.setViewportSize({ width: 390, height: 844 })
      await expect.poll(() => review.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      const mobileReview = await review.boundingBox()
      expect(mobileReview).not.toBeNull()
      expect(mobileReview!.x).toBeGreaterThanOrEqual(24)
      expect(mobileReview!.x + mobileReview!.width).toBeLessThanOrEqual(366)
      await review.getByRole('button', { name: 'Confirm', exact: true }).waitFor({ state: 'visible' })
      await page.screenshot({ path: join(screenshots, 'execution-review-mobile.png'), fullPage: true, animations: 'disabled' })
      expect(spaceRegistry.snapshot(space.id).runs).toHaveLength(0)
      await review.getByRole('button', { name: 'Cancel', exact: true }).last().click()
      await review.waitFor({ state: 'detached' })
      expect(spaceRegistry.snapshot(space.id).runs).toHaveLength(0)
      await page.setViewportSize(desktopViewport)
      await setTheme(page, 'light')
      await spaceRegistry.transitionTask(task.id, 'queued', 'owner')
      const { run } = await spaceRegistry.startRun({ taskPageId: task.id, ownerPrincipalId: agent.id, actorId: 'owner',
        readablePageIds: [source.id], toolPreset: scaffold.ctx.permissionPresets.catalog().defaultPreset })
      await spaceRegistry.submitRun(run.id, null)
      const attention = page.getByRole('region', { name: 'Tasks', exact: true }).getByRole('button', { name: /^Needs attention/u })
      if (await attention.getAttribute('aria-expanded') === 'false') await attention.click()
      await page.getByRole('region', { name: 'Tasks', exact: true }).getByRole('button', { name: /Review the research evidence/u }).click()
      const basis = peek.getByRole('textbox', { name: 'Acceptance basis', exact: true })
      await basis.fill('Checked the measurements and their source citations.')
      await peek.getByRole('tab', { name: 'Overview', exact: true }).click()
      const fieldGeometry = await basis.evaluate((element) => {
        const field = element.parentElement!
        const action = field.closest('form')!.querySelector('button')!
        return { background: getComputedStyle(field).backgroundColor,
          fieldHeight: field.getBoundingClientRect().height, actionHeight: action.getBoundingClientRect().height,
          fieldFont: getComputedStyle(element).fontSize, actionFont: getComputedStyle(action).fontSize }
      })
      expect(fieldGeometry.background).toBe('rgba(0, 0, 0, 0)')
      expect(fieldGeometry.fieldHeight).toBe(fieldGeometry.actionHeight)
      expect(fieldGeometry.fieldFont).toBe(fieldGeometry.actionFont)
      for (const colorScheme of ['light', 'dark'] as const) {
        await setTheme(page, colorScheme)
        await page.screenshot({ path: join(screenshots, `task-acceptance-${colorScheme}.png`), fullPage: true, animations: 'disabled' })
      }
      await page.setViewportSize({ width: 390, height: 844 })
      await expect.poll(() => peek.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      await page.screenshot({ path: join(screenshots, 'task-acceptance-mobile.png'), fullPage: true, animations: 'disabled' })
      expect(spaceRegistry.snapshot(space.id).acceptances).toHaveLength(0)
      expect(tripwire.pageErrors).toEqual([])
    } catch (error) {
      if (failurePage !== undefined) await saveFailureShot(failurePage, 'task-review-acceptance')
      throw error
    } finally { await browser.close() }
  } finally { await scaffold.close() }
})
