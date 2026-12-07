/** The shipped single sidebar reaches real team state and a normal docked conversation. */
import { chromium, type Page } from 'playwright'
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/cantilune-api-space-controller'
import { SessionId } from '@moonweaveai/cantilune-session/types'
import { createMessage, createUserMessage } from '@moonweaveai/cantilune-llm'
import { launchWebScaffold, watchConsole, selectedSessionFixture, fixtureUserPrompts, compareOrRefreshGolden, webSnapshotMode } from './scaffold.ts'
import { openSpaceMembers, signInSpaceMember } from './space-sign-in.ts'
import { REPO_ROOT, newEnglishPage, saveFailureShot, writeComposerDraft, connectFreshWorkspace } from './support.ts'

async function setTheme(page: Page, colorScheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme })
  await expect.poll(() => page.locator('body').evaluate(element => element.hasAttribute('data-ds-dark-theme')))
    .toBe(colorScheme === 'dark')
}

/** Enter the task list using the Work panel's own navigation. */
async function openTasks(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Global panels', exact: true })
    .getByRole('button', { name: 'Projects & tasks', exact: true }).click()
  const tabs = page.getByRole('tablist', { name: 'Projects & tasks', exact: true })
  const taskTab = tabs.getByRole('tab', { name: 'Tasks', exact: true })
  if (await taskTab.getAttribute('aria-selected') !== 'true') await taskTab.click()
  await page.locator('[data-team-workbench]').getByRole('tabpanel', { name: 'List', exact: true }).waitFor()
}

/** Open the native Agent settings through search from the selected Space's landing. */
async function openAgentSettings(page: Page, space: string, name: string): Promise<void> {
  const sidebar = page.getByRole('navigation', { name: 'Workspace navigation', exact: true })
  const selectedSpace = sidebar.getByRole('region', { name: space, exact: true })
  await selectedSpace.getByRole('button', { name: 'Space overview', exact: true }).click()
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Search pages', exact: true }).click()
  const search = page.getByRole('dialog', { name: 'Search pages', exact: true })
  await search.getByRole('textbox', { name: 'Search pages', exact: true }).fill(name)
  await search.getByRole('button', { name }).first().click()
  await page.getByRole('tab', { name: 'Settings', exact: true }).click()
}

it('chooses existing assistant conversations A and B while retaining their separate unsent drafts across panel changes', async () => {
  const scaffold = await launchWebScaffold({})
  const browser = await chromium.launch()
  let page: Page | undefined
  try {
    await scaffold.ctx.spaceController.createSpace({ title: 'Assistant conversation choices' })
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    for (const [id, title] of [['assistant-choice-a', 'Source comparison'], ['assistant-choice-b', 'Replication review']] as const) {
      const created = await scaffold.ctx.sessionController.create({ sessionId: SessionId(id), workspaceId: workspace.id })
      const session = scaffold.ctx.agents.get(created.sessionId)?.session
      if (session === undefined) throw new Error('Existing assistant conversation did not mount')
      session.append('turn/start', { turn: 1 })
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text: title }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      session.append('step/start', { turn: 1, step: 1 })
      session.append('assistant/message', { stream: [], turn: 1, step: 1, message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Ready.' }],
        source: { kind: 'model', provider: 'cantilune-official', model: 'cantilune-v4-flash' },
      }) }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step: 1 })
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      await scaffold.ctx.sessionController.rename({ sessionId: created.sessionId, title })
      await scaffold.ctx.sessions.flush(session)
    }
    page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.getByRole('treeitem').filter({ has: page.getByText('Source comparison', { exact: true }) }).click()
    await page.getByText('Ready.', { exact: true }).waitFor()
    const before = (await scaffold.ctx.sessionController.list({}, new AbortController().signal)).items.length
    await openTasks(page)
    await page.getByRole('button', { name: 'AI assistant', exact: true }).click()
    const dock = page.locator('[data-sidebar-right-open][data-sidebar-right-session]:visible')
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
    const report = await spaceRegistry.createPage({
      spaceId: space.id, title: 'Source comparison report', kind: 'content', bodyKind: 'prose',
      mediaType: 'text/plain', text: 'Compared the corroborating primary sources.',
    })
    await spaceRegistry.registerRunArtifacts(run.id, 'owner', [{
      kind: 'page', pageId: report.page.id, revisionId: report.revision.id,
      version: '1', evidence: 'Cites the primary sources used in the comparison.',
    }])
    await spaceRegistry.submitRun(run.id)
    await spaceRegistry.acceptRun(run.id, 'owner', 'Independently checked the primary source citations.')
    expect(spaceRegistry.getRun(run.id).phase).toBe('submitted')
    page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await openTasks(page)
    const completed = page.getByRole('region', { name: 'Done', exact: true })
    const disclosure = completed.getByRole('button', { name: /^Done/u })
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click()
    const row = completed.getByRole('button', { name: /Verify the source comparison/u })
    await row.waitFor()
    expect(await row.textContent()).not.toContain('Awaiting acceptance')
    await mkdir(join(REPO_ROOT, '.artifacts', 'team-navigation'), { recursive: true })
    for (const colorScheme of ['light', 'dark'] as const) {
      await setTheme(page, colorScheme)
      await page.screenshot({ path: join(REPO_ROOT, '.artifacts', 'team-navigation', `completed-task-${colorScheme}.png`),
        fullPage: true, animations: 'disabled' })
    }
    await row.click()
    const peek = page.getByRole('dialog', { name: task.title, exact: true })
    await peek.getByText('Done', { exact: true }).first().waitFor()
    await peek.getByRole('heading', { name: 'Current progress', exact: true }).locator('..')
      .getByText('Selected version accepted', { exact: true }).waitFor()
    await peek.getByRole('tab', { name: 'Plan & run', exact: true }).click()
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

it('edits Space members and agents, reviews Work tasks, and sends through the assistant without replacing Work', async () => {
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
      const openWork = () => openTasks(page)
      const tasks = page.locator('[data-team-workbench]').getByRole('tabpanel', { name: 'List', exact: true })
      const workRows = tasks.getByRole('button', { name: /^Review task [0-6]$/u })
      await openWork()
      await expect.poll(() => workRows.count()).toBe(7)
      for (const index of [5, 6]) {
        const title = `Review task ${index}`
        await tasks.getByRole('button', { name: title, exact: true }).click()
        const task = page.getByRole('dialog', { name: title, exact: true })
        await expect.poll(() => task.getByRole('textbox', { name: 'Description', exact: true }).inputValue()).toBe(`Review source ${index}`)
        await task.getByRole('button', { name: 'Close', exact: true }).click()
        await task.waitFor({ state: 'detached' })
      }
      await page.screenshot({ path: join(screenshots, 'overview.png'), fullPage: true })
      const sidebar = page.getByRole('navigation', { name: 'Workspace navigation', exact: true })
      await sidebar.getByRole('button', { name: `Space · ${space.title}`, exact: true }).waitFor()

      await openAgentSettings(page, space.title, agent.name)
      const duty = page.getByRole('textbox', { name: 'Duty', exact: true })
      const prompt = page.getByRole('textbox', { name: 'System prompt', exact: true })
      await expect.poll(() => duty.inputValue()).toBe('Review evidence')
      await duty.fill('Review primary evidence')
      await duty.press('Tab')
      const storedAgent = () => spaceRegistry.snapshot(space.id).agents.find(item => item.id === agent.id)
      await expect.poll(() => storedAgent()?.duty).toBe('Review primary evidence')
      await duty.focus()
      await duty.dispatchEvent('compositionstart', { data: '' })
      await duty.fill('核验一手资料')
      await duty.press('Tab')
      expect(storedAgent()?.duty).toBe('Review primary evidence')
      await duty.dispatchEvent('compositionend', { data: '核验一手资料' })
      await expect.poll(() => storedAgent()?.duty).toBe('核验一手资料')
      await prompt.fill('Compare primary sources and preserve citations.')
      await prompt.press('Tab')
      await expect.poll(() => storedAgent()?.instructions).toBe('Compare primary sources and preserve citations.')
      await openWork()
      await openAgentSettings(page, space.title, agent.name)
      expect(await duty.inputValue()).toBe('核验一手资料')
      expect(await prompt.inputValue()).toBe('Compare primary sources and preserve citations.')

      const agentName = page.getByRole('textbox', { name: 'Agent name', exact: true })
      await agentName.fill('Research partner revised')
      const initial = storedAgent()
      if (initial === undefined) throw new Error('The editable agent is missing')
      await spaceController.upsertAgent({ ...initial, actorId: 'owner', agentId: agent.id,
        expectedName: initial.name, name: 'Research partner elsewhere' })
      await agentName.press('Tab')
      const retry = page.getByRole('button', { name: 'Retry', exact: true })
      await retry.waitFor()
      expect(await agentName.inputValue()).toBe('Research partner revised')
      expect(storedAgent()?.name).toBe('Research partner elsewhere')
      await openWork()
      await openAgentSettings(page, space.title, 'Research partner elsewhere')
      await retry.waitFor()
      expect(await agentName.inputValue()).toBe('Research partner revised')
      const conflicting = storedAgent()
      if (conflicting === undefined) throw new Error('The competing update did not save')
      await spaceController.upsertAgent({ ...conflicting, actorId: 'owner', agentId: agent.id,
        expectedName: conflicting.name, name: initial.name })
      await retry.click()
      await expect.poll(() => storedAgent()?.name).toBe('Research partner revised')
      await retry.waitFor({ state: 'detached' })

      await page.getByText('Accessible pages', { exact: true }).click()
      for (const [label, title] of [['Readable pages', 'Review task 0'], ['Writable', 'Review task 1']] as const) {
        await page.getByRole('button', { name: label, exact: true }).click()
        const picker = page.getByRole('dialog', { name: label, exact: true })
        await picker.getByRole('checkbox', { name: title, exact: true }).check()
        await page.keyboard.press('Escape')
        await picker.waitFor({ state: 'detached' })
      }
      const firstTask = spaceRegistry.snapshot(space.id).pages.find(item => item.title === 'Review task 0')?.id
      const secondTask = spaceRegistry.snapshot(space.id).pages.find(item => item.title === 'Review task 1')?.id
      const savedWorkSet = () => spaceRegistry.snapshot(space.id).workSets.filter(item => item.aiMemberId === agent.id
        && item.runId === null && item.sessionId === null).sort((a, b) => b.revision - a.revision)[0]
      await expect.poll(() => savedWorkSet()?.readablePageIds).toEqual([firstTask])
      await expect.poll(() => savedWorkSet()?.writablePageIds).toEqual([secondTask])
      await page.screenshot({ path: join(screenshots, 'member.png'), fullPage: true })
      await setTheme(page, 'light')
      await page.screenshot({ path: join(screenshots, 'member-light.png'), fullPage: true })
      await setTheme(page, 'dark')
      await page.screenshot({ path: join(screenshots, 'member-dark.png'), fullPage: true })
      await setTheme(page, 'light')
      await openWork()
      await tasks.getByRole('button', { name: /Review task 0/u }).click()
      const peek = page.getByRole('dialog', { name: 'Review task 0', exact: true })
      await expect.poll(() => peek.getByRole('textbox', { name: 'Description', exact: true }).inputValue()).toBe('Review source 0')
      expect(await peek.getByText('Link the verified source.', { exact: true }).count()).toBe(1)
      await page.screenshot({ path: join(screenshots, 'task-peek.png'), fullPage: true })
      await peek.getByRole('button', { name: 'Start run', exact: true }).click()
      const execution = page.getByRole('dialog', { name: 'Assign work', exact: true })
      await execution.waitFor()
      expect(spaceRegistry.snapshot(space.id).runs).toHaveLength(0)
      await execution.getByRole('button', { name: 'Cancel', exact: true }).last().click()
      await execution.waitFor({ state: 'detached' })
      await peek.getByRole('tab', { name: 'Plan & run', exact: true }).click()
      await peek.getByText('No execution yet', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await peek.waitFor({ state: 'detached' })
      await openSpaceMembers(page, space.title)
      const memberRow = page.getByRole('row').filter({ hasText: 'Project owner' })
      await memberRow.getByRole('button', { name: 'Actions for Project owner', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Edit display name', exact: true }).click()
      const editName = page.getByRole('dialog', { name: 'Edit display name', exact: true })
      await editName.getByRole('textbox', { name: 'Display name for Project owner', exact: true }).fill('Research owner')
      await editName.getByRole('button', { name: 'Save changes', exact: true }).click()
      await editName.waitFor({ state: 'detached' })
      await expect.poll(() => spaceRegistry.snapshot(space.id).principals.find(item => item.id === person.principalId)?.displayName)
        .toBe('Research owner')
      const roleDescription = 'Make the final evidence and publication decisions.'
      const roleActions = page.getByRole('row').filter({ hasText: 'Research owner' })
        .getByRole('button', { name: 'Actions for Research owner', exact: true })
      await roleActions.click()
      await page.getByRole('menuitem', { name: 'Edit role description', exact: true }).click()
      const editRole = page.getByRole('dialog', { name: 'Edit role description', exact: true })
      await editRole.getByRole('textbox', { name: 'Role description', exact: true }).fill(roleDescription)
      await editRole.getByRole('button', { name: 'Save changes', exact: true }).click()
      await editRole.waitFor({ state: 'detached' })
      await expect.poll(() => spaceRegistry.snapshot(space.id).members
        .find(item => item.principalId === person.principalId)?.roleDescription)
        .toBe(roleDescription)
      await page.getByRole('row').filter({ hasText: 'Research owner' }).getByText(roleDescription, { exact: true }).waitFor()
      const manual = await scaffold.ctx.teamController.sendMessage({ spaceId: space.id, actorId: 'owner',
        targetPrincipalId: person.principalId, requestId: 'manual-review-task', text: 'Review the research methodology' })
      if (manual.taskPageId === null) throw new Error('Manual task dispatch did not create a task')
      const login = async (name: string, password: string): Promise<void> => {
        await signInSpaceMember(page, { space: space.title, name, password })
        await openWork()
        await page.getByRole('textbox', { name: 'Search tasks', exact: true }).fill('Review the research methodology')
        await tasks.getByRole('button', { name: 'Review the research methodology', exact: true }).click()
      }
      await login('Research owner', 'isolated-test-password')
      const humanPeek = page.getByRole('dialog', { name: 'Review the research methodology', exact: true })
      await humanPeek.getByRole('tab', { name: 'Plan & run', exact: true }).click()
      await humanPeek.getByRole('button', { name: 'Start task', exact: true }).click()
      await humanPeek.getByLabel('Submission note', { exact: true }).fill('Checked the methodology against its primary sources.')
      await humanPeek.getByRole('button', { name: 'Submit for review', exact: true }).click()
      await humanPeek.getByText('Checked the methodology against its primary sources.', { exact: true }).waitFor()
      expect(await humanPeek.getByRole('button', { name: 'Accept', exact: true }).count()).toBe(0)
      await page.screenshot({ path: join(screenshots, 'human-submission.png'), fullPage: true })
      await page.keyboard.press('Escape')
      await login('Evidence reviewer', 'isolated-review-password')
      await humanPeek.getByRole('tab', { name: 'Plan & run', exact: true }).click()
      await humanPeek.getByLabel('Acceptance basis', { exact: true }).fill('Independently checked the cited primary sources.')
      await humanPeek.getByRole('button', { name: 'Accept', exact: true }).click()
      await expect.poll(() => spaceRegistry.snapshot(space.id).pages.find(item => item.id === manual.taskPageId)?.status).toBe('done')
      await humanPeek.getByRole('button', { name: 'Accept', exact: true }).waitFor({ state: 'detached' })
      expect(spaceRegistry.snapshot(space.id).taskMeta.find(item => item.pageId === manual.taskPageId)?.humanTask?.acceptance?.acceptedBy)
        .toBe(reviewer.principalId)
      expect(spaceRegistry.snapshot(space.id).runs.filter(run => run.taskPageId === manual.taskPageId)).toHaveLength(0)
      await humanPeek.getByText('Done', { exact: true }).first().waitFor()
      await page.screenshot({ path: join(screenshots, 'human-accepted.png'), fullPage: true })
      await page.keyboard.press('Escape')
      await humanPeek.waitFor({ state: 'detached' })
      const doneGroup = tasks.getByRole('region', { name: 'Done', exact: true })
      const done = doneGroup.getByRole('button', { name: /^Done/u })
      if (await done.getAttribute('aria-expanded') === 'false') await done.click()
      await doneGroup.getByRole('button', { name: 'Review the research methodology', exact: true }).waitFor()
      await page.getByRole('textbox', { name: 'Search tasks', exact: true }).fill('')
      await page.getByRole('button', { name: 'New task', exact: true }).click()
      const creation = page.getByRole('dialog', { name: 'New task', exact: true })
      await creation.getByRole('textbox', { name: 'Title', exact: true }).fill('Nested navigation review')
      await creation.getByRole('button', { name: 'Projects', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Review task 0', exact: true }).click()
      await creation.getByRole('button', { name: 'Create task', exact: true }).click()
      await expect.poll(() => spaceRegistry.snapshot(space.id).pages.find(item => item.title === 'Nested navigation review')?.parentId)
        .toBe(spaceRegistry.snapshot(space.id).pages.find(item => item.title === 'Review task 0')?.id)
      const createdTask = page.getByRole('dialog', { name: 'Nested navigation review', exact: true })
      await createdTask.getByRole('button', { name: 'Close', exact: true }).click()
      await openTasks(page)
      await setTheme(page, 'dark')
      await page.screenshot({ path: join(screenshots, 'overview-dark.png'), fullPage: true })
      await setTheme(page, 'light')
      await page.screenshot({ path: join(screenshots, 'overview-light.png'), fullPage: true })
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
      await dock.getByRole('button', { name: 'Choose an existing conversation', exact: true }).waitFor()
      const heroGeometry = await content.evaluate((element) => {
        const outer = element.closest('[data-sidebar-right-open]')?.getBoundingClientRect()
        const picker = element.previousElementSibling?.getBoundingClientRect()
        const body = element.getBoundingClientRect()
        const seat = element.querySelector('[data-composer-seat]')?.getBoundingClientRect()
        if (outer === undefined || picker === undefined || seat === undefined) throw new Error('Assistant layout elements are missing')
        return { topGap: body.top - picker.bottom, bottomGap: outer.bottom - body.bottom,
          center: (seat.top + seat.height / 2 - body.top) / body.height }
      })
      expect(Math.abs(heroGeometry.topGap)).toBeLessThanOrEqual(2)
      expect(Math.abs(heroGeometry.bottomGap)).toBeLessThanOrEqual(2)
      expect(heroGeometry.center).toBeGreaterThanOrEqual(0.35)
      expect(heroGeometry.center).toBeLessThanOrEqual(0.65)
      await composer.waitFor()
      expect(await page.getByRole('heading', { name: 'Projects & tasks', exact: true }).count()).toBe(1)
      const sessionId = await content.getAttribute('data-conversation-session')
      if (sessionId === null) throw new Error('The assistant did not select a conversation')
      const draft = fixtureUserPrompts(await readFile(fixture, 'utf8'))[0]
      if (draft === undefined) throw new Error('The recorded dock prompt is missing')
      const ended = scaffold.whenTurnSettled()
      await writeComposerDraft(page, composer, draft)
      await dock.getByRole('button', { name: 'Send message', exact: true }).click()
      await expect.poll(() => scaffold.ctx.agents.get(SessionId(sessionId))?.session.snapshotEvents().some(event => event.type === 'user/message'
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
      expect(await page.getByRole('heading', { name: 'Projects & tasks', exact: true }).count()).toBe(1)
      await openAgentSettings(page, space.title, 'Research partner revised')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator('[data-sidebar-collapsed]').waitFor()
      await expect.poll(() => page.locator('[data-sidebar-collapsed]').evaluate(element =>
        Number.parseFloat(getComputedStyle(element).gridTemplateColumns))).toBeLessThanOrEqual(80)
      await expect.poll(async () => (await duty.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(180)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await prompt.waitFor()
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
      await openTasks(page)
      await page.getByRole('button', { name: 'AI assistant', exact: true }).click()
      const dock = page.locator('[data-sidebar-right-open]')
      await dock.locator('[data-conversation-content][data-content-phase="hero"]').waitFor()
      await connectFreshWorkspace(page, scaffold.workspaceCwd, 'assistant-workspace', dock)
      await dock.locator('[data-composer-input][contenteditable="true"]:visible').waitFor()
      expect(await page.getByRole('heading', { name: 'Projects & tasks', exact: true }).count()).toBe(1)
      expect(await page.getByRole('tabpanel', { name: 'List', exact: true }).count()).toBe(1)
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
      const list = page.locator('[data-team-workbench]').getByRole('tabpanel', { name: 'List', exact: true })
      await list.getByRole('button', { name: /Review the research evidence/u }).click()
      const peek = page.getByRole('dialog', { name: task.title, exact: true })
      await expect.poll(() => peek.getByRole('textbox', { name: 'Description', exact: true }).inputValue())
        .toBe('Verify the measured evidence against its source.')
      await peek.getByText('Cite the measurements and identify any unresolved questions.', { exact: true }).waitFor()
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
      await peek.getByRole('tab', { name: 'Details', exact: true }).focus()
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
      await expect.poll(() => spaceRegistry.teamActivity({ spaceId: space.id, actorId: 'owner', limit: 30, cursor: null })
        .items.some(item => item.target?.pageId === task.id && (item.action === 'run' || item.action === 'start-run') && item.detail === 'denied: confirm')).toBe(true)
      expect(spaceRegistry.snapshot(space.id).runs).toHaveLength(0)
      expect(await review.getByRole('region', { name: 'Attached context', exact: true }).textContent()).toContain(source.title)
      const confirmHeight = await review.getByRole('button', { name: 'Confirm', exact: true })
        .evaluate(button => Number.parseFloat(getComputedStyle(button).height))
      const cancelHeight = await review.getByRole('button', { name: 'Cancel', exact: true }).last()
        .evaluate(button => Number.parseFloat(getComputedStyle(button).height))
      expect(confirmHeight).toBeGreaterThan(0)
      expect(confirmHeight).toBe(cancelHeight)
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
      if (await execution.isVisible()) await execution.getByRole('button', { name: 'Cancel', exact: true }).last().click()
      if (!await peek.isVisible()) await list.getByRole('button', { name: /Review the research evidence/u }).click()
      await peek.getByRole('tab', { name: 'Plan & run', exact: true }).click()
      const basis = peek.getByRole('textbox', { name: 'Acceptance basis', exact: true })
      const accept = peek.getByRole('button', { name: 'Accept and complete', exact: true })
      await basis.fill('Checked the measurements and their source citations.')
      await accept.waitFor({ state: 'visible' })
      const fieldGeometry = await basis.evaluate((element) => {
        const field = element.parentElement!
        return { background: getComputedStyle(field).backgroundColor, height: getComputedStyle(field).height,
          font: getComputedStyle(element).fontSize }
      })
      const actionGeometry = await accept.evaluate(element => ({ height: getComputedStyle(element).height,
        font: getComputedStyle(element).fontSize }))
      expect(fieldGeometry.background).not.toBe('rgba(0, 0, 0, 0)')
      expect(fieldGeometry.height).toBe(actionGeometry.height)
      expect(fieldGeometry.font).toBe(actionGeometry.font)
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
