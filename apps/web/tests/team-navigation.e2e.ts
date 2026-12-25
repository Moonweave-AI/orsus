// The assistant conversation dock over the organization profile's Projects page, and the Host record of an accepted Space task.
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright'
import { expect, it } from 'vitest'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { createMessage, createUserMessage } from '@moonweaveai/orsus-llm'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { ensurePersonalSpace, openCustomize, ORGANIZATION_PROFILE } from './customize-support.ts'
import {
  REPO_ROOT, newEnglishPage, saveFailureShot, writeComposerDraft, connectFreshWorkspace, sidebarRows,
} from './support.ts'

/** Open the Projects page from the sidebar. */
async function openProjects(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
  await page.getByRole('tablist', { name: 'Projects & tasks', exact: true }).waitFor()
}

it('chooses existing assistant conversations A and B while retaining their separate unsent drafts across panel changes', async () => {
  const scaffold = await launchWebScaffold(ORGANIZATION_PROFILE)
  const browser = await chromium.launch()
  let page: Page | undefined
  try {
    await ensurePersonalSpace(scaffold)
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
        source: { kind: 'model', provider: 'orsus-official', model: 'orsus-v4-flash' },
      }) }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step: 1 })
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      await scaffold.ctx.sessionController.rename({ sessionId: created.sessionId, title })
      await scaffold.ctx.sessions.flush(session)
    }
    page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await sidebarRows(page).filter({ has: page.getByText('Source comparison', { exact: true }) }).click()
    await page.getByText('Ready.', { exact: true }).waitFor()
    const before = (await scaffold.ctx.sessionController.list({}, new AbortController().signal)).items.length
    await openProjects(page)
    await page.getByRole('button', { name: 'Assistant', exact: true }).click()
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
    await openCustomize(page)
    expect(await dock.getAttribute('data-sidebar-right-session')).toBe('assistant-choice-b')
    await openProjects(page)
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

it('records an accepted task as done while its submitted attempt remains accepted history', async () => {
  // The Projects page reads Work entities, not Space task pages, so the accepted state is checked on the Host.
  const scaffold = await launchWebScaffold({})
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
    expect(spaceRegistry.snapshot(space.id).pages.find(item => item.id === task.id)?.status).toBe('done')
  } finally {
    await scaffold.close()
  }
})

it('connects a workspace inside the assistant while preserving the Projects page', async () => {
  const scaffold = await launchWebScaffold(ORGANIZATION_PROFILE)
  try {
    await mkdir(join(REPO_ROOT, '.artifacts', 'team-navigation'), { recursive: true })
    await ensurePersonalSpace(scaffold)
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await openProjects(page)
      await page.getByRole('button', { name: 'Assistant', exact: true }).click()
      const dock = page.locator('[data-sidebar-right-open]')
      await dock.locator('[data-conversation-content][data-content-phase="hero"]').waitFor()
      await connectFreshWorkspace(page, scaffold.workspaceCwd, 'assistant-workspace', dock)
      await dock.locator('[data-composer-input][contenteditable="true"]:visible').waitFor()
      expect(await page.getByRole('tablist', { name: 'Projects & tasks', exact: true }).count()).toBe(1)
      expect(tripwire.pageErrors).toEqual([])
      await page.screenshot({ path: join(REPO_ROOT, '.artifacts', 'team-navigation', 'assistant-first-workspace.png'), fullPage: true })
    } finally { await browser.close() }
  } finally { await scaffold.close() }
})

// The Space Work panel that opened Agent settings, task peeks and member actions beside the dock is removed.
it.skip('edits Space members and agents, reviews Work tasks, and sends through the assistant without replacing Work', () => {})

// The Projects page has no Space task agreement, "Assign work" or "Confirm execution" dialogs.
it.skip('presents task agreement and prepared execution in compact light, dark, and narrow layouts', () => {})
