/** Ordinary Web chat discovers native planning tools and creates real project execution records. */
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import { LlmAdapter, ToolCallId, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-api-space-controller'
import { compareOrRefreshGolden, launchWebScaffold, readPersistedEvents, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, REPO_ROOT, saveFailureShot } from './support.ts'

const PROVIDER = 'native-project-semantic'
const MODEL = 'script'
const SPACE = 'Diffusion research team'
const PROJECT = 'Diffusion literature review'
const RESEARCH = 'Compare diffusion training objectives'
const WRITING = 'Draft the evidence synthesis'
const FINISHED = 'The project, active plan, assigned tasks, and native research attempt are recorded.'
const FOLLOWED_UP = 'The native research attempt submitted its evidence and awaits independent review.'
const EXPECTED_TOOLS = ['space_query', 'space_apply', 'project_query', 'project_apply', 'project_plan',
  'content_find', 'content_read', 'content_edit', 'content_organize', 'team_query', 'team_apply', 'task_query',
  'task_apply', 'task_plan', 'task_transition', 'review_decide', 'agent_dispatch', 'agent_observe', 'agent_control',
  'artifact_submit'].map(name => `canti_${name}`).sort()

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected a JSON object')
  return value as Record<string, unknown>
}
function string(value: unknown): string {
  if (typeof value !== 'string') throw new Error('expected a string')
  return value
}
function number(value: unknown): number {
  if (typeof value !== 'number') throw new Error('expected a number')
  return value
}
function items(value: unknown): Record<string, unknown>[] {
  const list = object(value).items
  if (!Array.isArray(list)) throw new Error('expected result items')
  return list.map(object)
}
function result(options: GenerateOptions): Record<string, unknown> {
  const message = options.messages.findLast(item => item.role === 'tool')
  if (message?.role !== 'tool') throw new Error('expected a real native tool result')
  const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  if (message.isError) throw new Error(`native operation failed: ${text}`)
  return object(JSON.parse(text))
}
function textChunks(text: string): StreamChunk[] {
  return [{ type: 'block-start', index: 0, blockType: 'text' },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } }]
}
function toolChunks(ordinal: number, name: string, args: Record<string, unknown>): StreamChunk[] {
  const id = ToolCallId(`native-project-${ordinal}`), argumentsJson = JSON.stringify(args)
  return [{ type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: argumentsJson },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: argumentsJson } },
    { type: 'finish', reason: { kind: 'tool-calls' } }]
}

/** Semantic replies depend on actual model schemas and the preceding persisted tool results. */
class NativeProjectAdapter extends LlmAdapter {
  parentId: SessionId | undefined
  firstNativeSchemas: string[] = []
  firstRequest: GenerateOptions | undefined
  failure: string | null = null
  private readonly failed = Promise.withResolvers<string>()
  readonly whenFailed = this.failed.promise
  projectId = ''
  readonly taskIds: string[] = []
  readonly assignees: string[] = []
  attemptId = ''
  executionSessionId = ''
  private phase = 0
  private ordinal = 0
  private spaceId = ''
  private readonly children = new Map<SessionId, { phase: number; spaceId: string; taskId: string }>()

  override async listModels(provider: string) { return [{ provider, id: MODEL, name: MODEL }] }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, contextWindow: 128_000 })
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    try { yield* options.sessionId === this.parentId ? this.parent(options) : this.worker(options) }
    catch (error) {
      this.failure = error instanceof Error ? error.message : String(error)
      this.failed.resolve(this.failure)
      yield* textChunks(`NATIVE_PROJECT_SCRIPT_FAILED: ${this.failure}`)
    }
  }
  private call(name: string, args: Record<string, unknown>): StreamChunk[] {
    return toolChunks(++this.ordinal, name, args)
  }
  private task(title: string, assigneeId: string, dependencyTaskIds: string[]): StreamChunk[] {
    return this.call('canti_task_apply', { action: 'create', spaceId: this.spaceId,
      task: { title, objective: title, acceptanceCriteria: ['Cite and compare primary research sources.'], expectedOutputs: ['Evidence report'] },
      projectIds: [this.projectId], primaryProjectId: this.projectId, assignee: { principalId: assigneeId },
      relations: { dependencyTaskIds }, requestId: `create-${title}` })
  }
  private parent(options: GenerateOptions): StreamChunk[] {
    switch (this.phase++) {
      case 0: {
        this.firstRequest = options
        this.firstNativeSchemas = (options.tools ?? []).map(tool => tool.name).filter(name => name.startsWith('canti_')).sort()
        if (JSON.stringify(this.firstNativeSchemas) !== JSON.stringify(EXPECTED_TOOLS)) {
          throw new Error(`ordinary first request native schemas: ${this.firstNativeSchemas.join(', ') || '(none)'}`)
        }
        return this.call('canti_space_query', { view: 'list', limit: 20 })
      }
      case 1: {
        const space = items(result(options)).find(item => item.title === SPACE)
        if (space === undefined) throw new Error('the authorized research space was not discovered')
        this.spaceId = string(space.spaceId)
        return this.call('canti_team_query', { spaceId: this.spaceId, view: 'list', kind: 'ai', status: 'active' })
      }
      case 2: {
        const team = items(result(options))
        for (const name of ['Diffusion researcher', 'Evidence writer']) {
          const member = team.find(item => item.name === name)
          if (member === undefined || member.mayOwnTasks !== true) throw new Error(`actual team profile unavailable: ${name}`)
          this.assignees.push(string(member.id))
        }
        return this.call('canti_project_apply', { action: 'create', spaceId: this.spaceId, requestId: 'create-diffusion-project',
          project: { title: PROJECT, description: 'Compare diffusion objectives and synthesize cited evidence.',
            agentBindings: this.assignees.map((agentId, index) => ({ agentId, role: index === 0 ? 'Research' : 'Writing' })) } })
      }
      case 3:
        this.projectId = string(result(options).projectId)
        return this.call('canti_project_plan', { action: 'create_draft', projectId: this.projectId, expectedRevision: 0,
          requestId: 'draft-diffusion-plan', plan: { goal: 'Produce a source-backed diffusion literature synthesis.',
            phases: [{ id: 'evidence', title: 'Compare primary sources', acceptance: ['Citations are checked.'] },
              { id: 'synthesis', title: 'Write the synthesis', dependsOn: ['evidence'], acceptance: ['Claims cite the comparison.'] }],
            milestones: [{ id: 'comparison-reviewed', title: 'Comparison reviewed', phaseId: 'evidence', acceptance: ['Independent evidence review.'] }],
            acceptanceRules: ['A person independently accepts the work.'], taskBlueprints: [] } })
      case 4:
        return this.call('canti_project_plan', { action: 'activate', projectId: this.projectId,
          expectedRevision: number(result(options).revision), requestId: 'activate-diffusion-plan' })
      case 5:
        if (result(options).activeVersion !== 1) throw new Error('formal project plan was not activated')
        return this.task(RESEARCH, this.assignees[0]!, [])
      case 6: {
        const task = result(options); this.taskIds.push(string(task.taskId))
        return this.call('canti_task_transition', { taskId: this.taskIds[0], transition: 'ready',
          expectedRevision: number(task.revision), requestId: 'ready-research' })
      }
      case 7:
        result(options)
        return this.task(WRITING, this.assignees[1]!, [this.taskIds[0]!])
      case 8: {
        const task = result(options); this.taskIds.push(string(task.taskId))
        return this.call('canti_task_transition', { taskId: this.taskIds[1], transition: 'ready',
          expectedRevision: number(task.revision), requestId: 'ready-writing' })
      }
      case 9:
        result(options)
        return this.call('canti_agent_dispatch', { taskId: this.taskIds[0], agentProfile: this.assignees[0],
          projectBindingId: this.projectId, inputRefs: [], limits: { maxTokens: 1000 }, requestId: 'dispatch-diffusion-research' })
      case 10: {
        const attempt = result(options)
        this.attemptId = string(attempt.attemptId); this.executionSessionId = string(attempt.sessionId)
        return this.call('canti_agent_observe', { attemptId: this.attemptId, view: 'summary' })
      }
      case 11:
        result(options)
        return textChunks(FINISHED)
      case 12:
        if (!options.messages.some(message => message.role === 'user' && message.content.some(block =>
          block.type === 'text' && block.text.includes(`Native attempt ${this.attemptId} is submitted.`)))) {
          throw new Error('the continuation lacks its actual submitted attempt receipt')
        }
        return this.call('canti_agent_observe', { attemptId: this.attemptId, view: 'summary' })
      case 13:
        result(options)
        return textChunks(FOLLOWED_UP)
      default: throw new Error('the ordinary conversation requested an unexpected extra model step')
    }
  }
  private worker(options: GenerateOptions): StreamChunk[] {
    if (options.sessionId === undefined) throw new Error('native worker has no actual Session identity')
    let state = this.children.get(options.sessionId)
    if (state === undefined) {
      const text = options.messages.flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n')
      const taskId = /"taskPageId":"([^"\n]+)"/u.exec(text)?.[1]
      if (taskId === undefined) throw new Error('native worker did not receive its actual task instruction')
      state = { phase: 0, spaceId: '', taskId }; this.children.set(options.sessionId, state)
    }
    switch (state.phase++) {
      case 0: return this.call('canti_space_query', { view: 'current' })
      case 1:
        state.spaceId = string(result(options).spaceId)
        return this.call('canti_task_query', { view: 'get', spaceId: state.spaceId, taskId: state.taskId })
      case 2:
        return this.call('canti_task_transition', { taskId: state.taskId, transition: 'request_review',
          expectedRevision: number(result(options).revision), reason: 'Evidence comparison is ready for independent review.',
          requestId: 'worker-request-review' })
      case 3: result(options); return textChunks('DIFFUSION_RESEARCH_READY_FOR_REVIEW')
      default: throw new Error('the submitted worker requested an unexpected extra model step')
    }
  }
}

async function prompt(target: WebScaffold, sessionId: SessionId): Promise<void> {
  const response = await target.hostFetch('/api/session/prompt', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: 'session/prompt', payload: { args: { request: {
      sessionId, requestId: 'ordinary-diffusion-request', mode: 'queue', content: [{ type: 'text', text:
        `Use the actual team in ${SPACE} to create a logical project called ${PROJECT}, activate a formal plan, assign research and writing tasks with a dependency, and start the research agent. Use native Cantilune operations and retain independent human acceptance.` }],
    } } } }) })
  if (!response.ok) throw new Error(`ordinary prompt failed: ${response.status}`)
  const reply = object(object(await response.json()).result)
  if (reply.ok !== true) throw new Error(`ordinary prompt was rejected: ${JSON.stringify(reply)}`)
}

it('offers native tools on the first ordinary chat request and persists its project, plan, assigned tasks, and execution Session', async () => {
  const scaffold = await launchWebScaffold({})
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  let page: Page | undefined
  try {
    const adapter = new NativeProjectAdapter()
    scaffold.ctx.effect(() => scaffold.ctx.llm.registerAdapter([PROVIDER], adapter), 'native project semantic model')
    await scaffold.ctx.agentDefaultModel.saveSelection({ provider: PROVIDER, model: MODEL })
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    const { space } = await scaffold.ctx.spaceController.createSpace({ title: SPACE })
    for (const name of ['Diffusion researcher', 'Evidence writer']) {
      await scaffold.ctx.spaceController.upsertAgent({ spaceId: space.id, actorId: 'owner', name, duty: name,
        instructions: 'Check primary sources and submit for independent review.', modelId: `${PROVIDER}/${MODEL}`,
        toolPreset: scaffold.ctx.permissionPresets.catalog().defaultPreset, mayOwnTasks: true, avatar: { kind: 'monogram' } })
    }
    const created = await scaffold.ctx.sessionController.create({ workspaceId: workspace.id })
    adapter.parentId = created.sessionId
    const parent = scaffold.ctx.agents.get(created.sessionId)
    if (parent === undefined) throw new Error('ordinary chat Session was not created')
    const completed = Promise.withResolvers<undefined>()
    scaffold.ctx.effect(() => scaffold.ctx.on('session/event', (session, event) => {
      if (session.id === created.sessionId && event.type === 'turn/end') completed.resolve(undefined)
    }), 'native project ordinary turn completion')
    await prompt(scaffold, created.sessionId)
    await completed.promise
    await parent.whenIdle()
    expect(adapter.firstNativeSchemas).toEqual(EXPECTED_TOOLS)
    expect(JSON.stringify(adapter.firstRequest?.messages)).toContain('Cantilune projects, plans, tasks, and personnel')
    expect(adapter.failure, JSON.stringify({ events: parent.session.snapshotEvents().filter(event => event.type === 'tool/call'
      || event.type === 'tool/result').slice(-4), runs: scaffold.ctx.spaceRegistry.snapshot(space.id).runs }, null, 2)).toBeNull()
    expect(adapter.executionSessionId).not.toBe(created.sessionId)
    const worker = scaffold.ctx.agents.get(SessionId(adapter.executionSessionId))
    if (worker === undefined) throw new Error('dispatch did not publish a real worker Session')
    expect(await Promise.race([worker.whenIdle().then(() => null), adapter.whenFailed])).toBeNull()
    await expect.poll(() => parent.session.snapshotEvents().some(event => event.type === 'assistant/message'
      && JSON.stringify(event.data).includes(FOLLOWED_UP))).toBe(true)
    await parent.whenIdle()
    expect(adapter.failure).toBeNull()
    const snapshot = scaffold.ctx.spaceRegistry.snapshot(space.id)
    const project = snapshot.projects.find(item => item.projectId === adapter.projectId)
    const plan = snapshot.structuredPlans.find(item => item.ownerPageId === adapter.projectId)
    const tasks = snapshot.pages.filter(item => adapter.taskIds.includes(item.id))
    const run = snapshot.runs.find(item => item.id === adapter.attemptId)
    expect(project?.title).toBe(PROJECT)
    expect(project?.taskIds).toEqual(expect.arrayContaining(adapter.taskIds))
    expect(plan).toMatchObject({ activeVersion: 1, draftVersion: null })
    expect(tasks).toHaveLength(2)
    expect(tasks.map(task => task.assigneeAgentId)).toEqual(expect.arrayContaining(adapter.assignees))
    expect(snapshot.taskRelations.find(item => item.taskPageId === adapter.taskIds[1])?.dependencyTaskIds).toEqual([adapter.taskIds[0]])
    expect(run).toMatchObject({ taskPageId: adapter.taskIds[0], ownerPrincipalId: adapter.assignees[0],
      sessionId: adapter.executionSessionId, phase: 'submitted' })
    expect(snapshot.acceptances).toEqual([])
    const events = await readPersistedEvents(scaffold, created.sessionId)
    const authored = events.find(event => event.type === 'user/message' && event.data.source.kind === 'user'
      && 'rpcId' in event.data.source && event.data.source.rpcId === 'ordinary-diffusion-request')
    expect(authored?.type === 'user/message' ? authored.data.source : null).toMatchObject({ kind: 'user', rpcId: 'ordinary-diffusion-request' })
    expect(authored?.type === 'user/message' ? authored.data.source : null).not.toHaveProperty('principal')
    expect(events.some(event => event.type === 'assistant/message' && JSON.stringify(event.data).includes(FINISHED))).toBe(true)
    const nativeCalls = events.filter(event => event.type === 'tool/call').map(event => event.data.name)
    expect(nativeCalls).toContain('canti_agent_dispatch')
    expect(events.some(event => event.type === 'user/message' && event.data.source.kind === 'native-attempt'
      && event.data.source.stage === 'changed')).toBe(true)
    await mkdir(join(REPO_ROOT, 'apps/web/tests/expected/native-project-chat'), { recursive: true })
    await compareOrRefreshGolden(join(REPO_ROOT, 'apps/web/tests/expected/native-project-chat/outcomes.expected.md'),
      `${adapter.firstNativeSchemas.join('\n')}\n\nproject: ${project?.title}\nactive plan version: ${plan?.activeVersion}\ntasks: ${tasks.map(task => task.title).sort().join('; ')}\nassigned team profiles: 2\nexecution Session: real\nrun phase: ${run?.phase}\nindependent acceptances: ${snapshot.acceptances.length}`, webSnapshotMode())
    expect(scaffold.ctx.spaceRegistry.sessionCatalog('owner').managedSessionIds).not.toContain(created.sessionId)
    page = await newEnglishPage(browser)
    await page.addInitScript((id) => { localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: id })) }, created.sessionId)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.getByRole('button', { name: 'Projects & tasks', exact: true }).click()
    const workbench = page.locator('[data-team-workbench]')
    await workbench.getByRole('tab', { name: 'Projects', exact: true }).click()
    await workbench.getByRole('button', { name: new RegExp(`^${PROJECT}`, 'u') }).click()
    await expect.poll(() => workbench.getByRole('textbox', { name: 'Project name', exact: true }).inputValue()).toBe(PROJECT)
    await workbench.getByText('Comparison reviewed').waitFor()
    await workbench.getByText(RESEARCH, { exact: true }).first().waitFor()
    const selection = vi.spyOn(scaffold.ctx.spaceController, 'selectConversationContext')
    onTestFinished(() => { selection.mockRestore() })
    await workbench.getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Project settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Project settings', exact: true })
    await settings.getByRole('button', { name: 'Open AI collaboration', exact: true }).click()
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect.poll(() => selection.mock.calls.map(call => call[0])).toContainEqual({
      sessionId: created.sessionId, spaceId: space.id, projectId: adapter.projectId, pageId: adapter.projectId })
    await expect.poll(() => scaffold.ctx.sessionProjections.stateOf(parent.session, 'nativeConversationAuthorization'))
      .toMatchObject({ spaceId: space.id, projectId: adapter.projectId, pageId: adapter.projectId })
    await mkdir(join(REPO_ROOT, '.artifacts/native-project-chat'), { recursive: true })
    await page.screenshot({ path: join(REPO_ROOT, '.artifacts/native-project-chat/project-from-ordinary-chat.png'), fullPage: true })
    expect(tripwire.pageErrors).toEqual([])
  } catch (error) {
    if (page !== undefined) await saveFailureShot(page, 'native-project-chat')
    throw error
  }
})
