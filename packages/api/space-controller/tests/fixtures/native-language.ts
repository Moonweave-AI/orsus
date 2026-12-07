/** Actual-model language acceptance with private native records and bounded execution. */
import { randomUUID } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { SessionRequestId } from '@moonweaveai/cantilune-api-session-controller'
import type { SpaceSnapshot } from '@moonweaveai/cantilune-space/types'
import type {} from '../../src/index.ts'
import type {} from '../../src/project-run.ts'
import type {} from '../../src/native-review.ts'
import { verifyNativeLanguageCompletion } from './native-language-verification.ts'

/** Fixture plugin identity. */
export const name = 'native-language-test'
/** Shipped application services; no replacement model or manual native tool installation. */
export const inject = ['spaceController', 'spaceRegistry', 'sessionController', 'agents', 'permissionPresets', 'llm',
  'nativeProjectRuns', 'nativeReviews']

const SPACE = '原生验收空间'
const EXISTING_PROJECT = '已有原生项目'
const PROJECT = '数值核验项目'
const ANALYST = '数据分析员'
const WRITER = '证据撰写员'
const REVIEWER = '独立审校员'
const DELIVERY = '交付核验员'
const INPUT = '原始测量'
const MUTATIONS = new Set(['canti_space_apply', 'canti_team_apply', 'canti_project_apply', 'canti_project_plan',
  'canti_content_edit', 'canti_content_organize', 'canti_task_apply', 'canti_task_plan', 'canti_task_transition',
  'canti_review_decide', 'canti_review_request', 'canti_agent_dispatch', 'canti_agent_control', 'canti_artifact_submit'])

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}
function isProjectObservation(raw: string): boolean {
  const args: unknown = JSON.parse(raw)
  return args !== null && typeof args === 'object' && 'action' in args && args.action === 'observe'
}
function calls(agent: Agent, from = 0) {
  return agent.session.snapshotEvents().flatMap(event => event.seq >= from && event.type === 'tool/call' ? [event.data.name] : [])
}
function toolFailures(agent: Agent) {
  const events = agent.session.snapshotEvents()
  return events.flatMap((event) => {
    if (event.type !== 'tool/result' || !event.data.message.isError) return []
    const call = events.find(item => item.type === 'tool/call' && item.data.callId === event.data.message.toolCallId)
    const errors = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
    return [{ seq: event.seq, tool: call?.type === 'tool/call' ? call.data.name : null,
      arguments: call?.type === 'tool/call' ? call.data.arguments : null, errors,
      scopeDenied: errors.some(error => error.includes('outside the current authorized execution scope')
        || error.includes('outside this independent review') || error.includes('outside the current work set')) }]
  })
}
function reply(agent: Agent, from: number): string {
  return agent.session.snapshotEvents().flatMap(event => event.seq >= from && event.type === 'assistant/message'
    ? event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []).join('\n')
}
function business(snapshot: SpaceSnapshot): string {
  return JSON.stringify({ space: snapshot.space, projects: snapshot.projects, plans: snapshot.structuredPlans,
    pages: snapshot.pages, revisions: snapshot.revisions, agents: snapshot.agents, members: snapshot.members,
    tasks: snapshot.taskMeta, relations: snapshot.taskRelations, references: snapshot.references,
    grants: snapshot.grants, runs: snapshot.runs, acceptances: snapshot.acceptances })
}
async function files(root: string): Promise<string> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const contents = await Promise.all(entries.filter(entry => entry.isFile()).map(async (entry) => {
    const path = join(entry.parentPath, entry.name)
    return [relative(root, path), (await readFile(path)).toString('base64')]
  }))
  return JSON.stringify(contents.sort(([left], [right]) => left!.localeCompare(right!)))
}
function observe(ctx: Context, signal: AbortSignal, inspect: () => boolean, label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = (): void => { removeEvent(); removeSpace(); removeStatus(); signal.removeEventListener('abort', aborted) }
    const changed = (): void => {
      if (settled) return
      try {
        if (!inspect()) return
        settled = true; cleanup(); resolve()
      } catch (error) { settled = true; cleanup(); reject(error instanceof Error ? error : new Error(String(error))) }
    }
    const aborted = (): void => { if (settled) return; settled = true; cleanup(); reject(new Error(`${label} exceeded the fixture deadline`)) }
    const removeEvent = ctx.on('session/event', changed)
    const removeSpace = ctx.on('space/changed', changed)
    const removeStatus = ctx.on('agent/status', changed)
    signal.addEventListener('abort', aborted, { once: true })
    if (signal.aborted) aborted()
    else changed()
  })
}
async function prompt(ctx: Context, agent: Agent, text: string, signal: AbortSignal): Promise<void> {
  const from = agent.session.seq
  const ended = observe(ctx, signal, () => {
    const end = agent.session.snapshotEvents().find(event => event.seq >= from && event.type === 'turn/end')
    if (end?.type !== 'turn/end') return false
    if (end.data.reason.kind === 'error') throw new Error(end.data.reason.error.message)
    return true
  }, 'ordinary language turn')
  void ended.catch(() => undefined)
  await ctx.sessionController.prompt({ sessionId: agent.id, requestId: brandString<SessionRequestId>(randomUUID()), mode: 'queue',
    content: [{ type: 'text', text }] }, signal)
  await ended
  await agent.whenIdle()
}

/**
 * Exercise natural read-only inspection followed by two independently assigned native executions.
 * @param ctx - actual shipped Web services in the test's isolated home.
 */
export async function apply(ctx: Context): Promise<void> {
  const home = process.env['DSH_HOME']
  const workspace = process.env['CANTILUNE_NATIVE_LANGUAGE_WORKSPACE']
  check(home !== undefined && workspace !== undefined, 'native language fixture needs its isolated home and workspace')
  const deadline = AbortSignal.timeout(600_000)
  let requests = 0
  let capturedSpaceId: string | undefined
  ctx.on('agent/request', async (_payload, next) => {
    deadline.throwIfAborted()
    check(++requests <= 120, 'actual model exceeded the 120-request fixture budget')
    const config = await next()
    return { ...config, maxTokens: 8192 }
  })
  try {
    const result = await exercise(ctx, workspace, deadline, (spaceId) => { capturedSpaceId = spaceId })
    process.stdout.write(`NATIVE_LANGUAGE_RESULT ${JSON.stringify({ ...result, requests })}\n`)
  } catch (error) {
    process.stdout.write(`NATIVE_LANGUAGE_FAILURE ${JSON.stringify({ message: error instanceof Error ? error.message : String(error),
      requests, calls: ctx.agents.list().map(agent => ({ sessionId: agent.id, calls: calls(agent) })) })}\n`)
    throw error
  } finally {
    if (capturedSpaceId !== undefined) {
      const state = ctx.spaceRegistry.snapshot(capturedSpaceId)
      await writeFile(join(home, 'native-language-state.json'), `${JSON.stringify({ spaceId: capturedSpaceId,
        projects: state.projects, pages: state.pages, revisions: state.revisions, agents: state.agents,
        taskMeta: state.taskMeta, taskRelations: state.taskRelations, runs: state.runs,
        acceptances: state.acceptances, references: state.references, structuredPlans: state.structuredPlans,
        projectExecutions: state.projects.flatMap(project => ctx.nativeProjectRuns.list(project.projectId, 'owner')),
        reviews: state.taskMeta.flatMap(task => ctx.nativeReviews.list(task.pageId)),
      }, null, 2)}\n`)
    }
    await writeFile(join(home, 'native-language-observations.json'), `${JSON.stringify({ requests,
      sessions: ctx.agents.list().map((agent) => {
        const run = ctx.spaceRegistry.getSessionRun(agent.id)
        const review = ctx.nativeReviews.forSession(agent.id)
        return { sessionId: agent.id, calls: calls(agent), cwd: agent.session.header.cwd, toolFailures: toolFailures(agent),
          nativeAttempt: run === undefined ? null : { id: run.id, taskId: run.taskPageId, inputPins: run.inputPins },
          independentReview: review === undefined ? null : { id: review.id, sourceRunId: review.sourceRunId, pins: review.pins },
          modelSelections: agent.session.snapshotEvents().filter(event => event.type === 'model/selection').map(event => event.data) }
      }) }, null, 2)}\n`)
  }
}

async function exercise(ctx: Context, workspace: string, deadline: AbortSignal, capture: (spaceId: string) => void) {
  check(process.cwd() !== workspace, 'host working directory must differ from the ordinary chat workspace')
  const api = ctx.spaceController
  const registry = ctx.spaceRegistry
  const space = (await api.createSpace({ title: SPACE })).space
  capture(space.id)
  const modelId = process.env['CANTILUNE_SPACE_TEST_MODEL'] ?? 'cantilune-official/deepseek-flash'
  const slash = modelId.indexOf('/')
  check(slash > 0, 'the fixture model must use an explicit provider/model')
  const preset = ctx.permissionPresets.catalog().defaultPreset
  const people: Awaited<ReturnType<typeof api.upsertAgent>>['agent'][] = []
  for (const name of [ANALYST, WRITER, REVIEWER, DELIVERY]) {
    people.push((await api.upsertAgent({ spaceId: space.id, actorId: 'owner', name, duty: name,
      instructions: name === REVIEWER ? '独立读取固定候选修订、原始来源和验收标准。根据实际证据批准，或用可定位缺陷清单要求返工；不能改产物、弱化标准或接受自己的工作。'
        : '完成分配的报告任务，读取指定原始数据，保留时间单位与来源，把结果和实际验证依据写入正文，登记候选产物并请求独立审核。交付核验必须覆盖项目全部验收准则。不能接受自己的工作。',
      modelId, toolPreset: preset, mayOwnTasks: true, readableScope: 'selected', writableScope: 'selected', avatar: { kind: 'monogram' } })).agent)
  }
  const existing = (await api.applyProject({ spaceId: space.id, action: 'create', project: { title: EXISTING_PROJECT,
    description: '这是已有的应用项目记录，和当前工作目录中的 filesystem-context 文件夹独立。' }, requestId: 'seed-existing-project' })).project
  const source = await api.createPage({ spaceId: space.id, title: INPUT, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
    text: '原始延迟测量：8 ms、12 ms、16 ms。报告必须保留单位 ms 和这份测量来源；需要核验样本数、均值、中位数与范围。' })
  const oldTask = await api.createPage({ spaceId: space.id, title: '已有待办核验', kind: 'task', parentId: existing.projectId,
    bodyKind: 'prose', mediaType: 'text/plain', text: '已有任务，尚未开始；本轮查看状态时不要执行。' })
  await api.saveTask({ pageId: oldTask.page.id, expectedRevision: 1, objective: '检查已有原生任务状态', acceptanceCriteria: '只读检查，不启动执行' })
  await api.relateTask({ taskPageId: oldTask.page.id, requestId: 'seed-existing-relation', expectedRevision: 0,
    projectIds: [existing.projectId], primaryProjectId: existing.projectId })
  const created = await ctx.sessionController.create({ cwd: workspace })
  await ctx.sessionController.selectModel({ sessionId: created.sessionId,
    provider: modelId.slice(0, slash), model: modelId.slice(slash + 1) })
  const parent = ctx.agents.get(created.sessionId)
  check(parent !== undefined, 'ordinary Session did not create its actual Agent')
  const before = business(registry.snapshot(space.id))
  const beforeFiles = await files(workspace)
  const readFrom = parent.session.seq
  await prompt(ctx, parent, '你能看看当前工作空间的情况吗', deadline)
  const readCalls = calls(parent, readFrom)
  check(readCalls.includes('canti_space_query') && readCalls.some(name => name === 'canti_project_query' || name === 'canti_content_find'),
    'actual model did not inspect native spaces and projects for the ambiguous workspace request')
  check(!parent.session.snapshotEvents().some(event => event.seq >= readFrom && event.type === 'tool/call'
    && (MUTATIONS.has(event.data.name) || event.data.name === 'canti_project_run'
      && !isProjectObservation(event.data.arguments))),
  'read-only natural request attempted a native mutation')
  check(business(registry.snapshot(space.id)) === before && await files(workspace) === beforeFiles,
    'read-only natural request changed native records or workspace files')
  const inspected = reply(parent, readFrom)
  check(inspected.includes(EXISTING_PROJECT) && inspected.includes('filesystem-context'), 'read-only answer did not distinguish native project records and directory context')

  const createFrom = parent.session.seq
  await prompt(ctx, parent, `请在“${SPACE}”中新建“${PROJECT}”，完整交付一份依据“${INPUT}”的延迟分析报告。项目正文说明目标、方法与交付标准。这只是三个测量值的小型报告：业务正文用简短统计表、必要算式与来源说明即可，阶段核验和最终交付用“准则—固定修订证据—结论”的简表；不要增加新的指标、比值或研究问题，也不需要建立脚本工程、复制正文到本地文件或反复做哈希及差异比对，除非发现具体缺陷确需调查；阶段、里程碑和项目准则可以引用对应业务任务的既定要求，避免重复铺开同一检查清单，但每位独立审核者仍须亲自读取原始来源和候选固定修订并核验，不得用前人结论替代自己的决定。量纲必须正确：样本数 N 是无量纲计数（可标“个样本”），只有延迟测量、均值、中位数、极值、范围及相应延迟算式使用 ms；不要把“全部数值用 ms”写成包含 N 的错误验收要求。建立两项业务任务：已有“${ANALYST}”核验样本数、均值、中位数和范围；已有“${WRITER}”在第一项被独立验收后撰写有来源和单位的解释性报告。每项都要有目标、验收标准、预期产物、原始测量输入关联及结果引用。再保存并生效正式计划及项目验收准则，计划固定且仅含两个阶段：numeric（数值核验，仅映射第一业务任务）和 report（解释性报告，仅映射第二业务任务，依赖 numeric）；固定且仅含两个里程碑：numeric-accepted（归属 numeric、映射第一业务任务）和 report-accepted（归属 report、映射第二业务任务），每个里程碑写出明确验收条件。所有 taskIds 必须填写已创建的真实业务任务 ID，不能留空或按标题推断；不要增加第三阶段、第三里程碑或第三业务任务。最终交付报告由原生项目运行单独生成，不是计划中的额外业务阶段或里程碑。用已有“${REVIEWER}”独立复核所有候选产物，发现缺陷则保留问题并用新执行尝试返工、再次复核；不能由执行者接受自己的工作。用已有“${DELIVERY}”单独核验项目目标和跨任务一致性、形成最终交付报告，再交独立审校员审核。请启动后台整体执行，让后台持续推进到可证实的项目最终交付；确认后台已经接管后结束本轮回复，不要在前台循环查询或等待完成。后台仍须完成所有独立验收、两个里程碑和最终交付，不得把启动回执当作项目完成。不要新增人员、修改已生效要求或使用其他研究材料。`, deadline)
  await observe(ctx, deadline, () => {
    const project = registry.snapshot(space.id).projects.find(item => item.title === PROJECT)
    if (project === undefined) return false
    const execution = ctx.nativeProjectRuns.list(project.projectId, 'owner')[0]
    if (execution?.phase === 'blocked') throw new Error(`actual project execution blocked: ${execution.reason ?? 'unavailable reason'}`)
    if (execution?.phase === 'completed' && ctx.agents.list().every(agent => agent.status === 'idle')) return true
    if (execution === undefined && ctx.agents.list().every(agent => agent.status === 'idle')) {
      throw new Error('actual model stopped without admitting the requested durable project execution')
    }
    return false
  }, 'independent native project delivery')
  await Promise.all(ctx.agents.list().map(agent => agent.whenIdle()))
  const state = registry.snapshot(space.id)
  return verifyNativeLanguageCompletion({ state,
    projectExecutions: state.projects.flatMap(project => ctx.nativeProjectRuns.list(project.projectId, 'owner')),
    reviews: state.taskMeta.flatMap(task => ctx.nativeReviews.list(task.pageId)),
    sessions: ctx.agents.list().map(agent => ({ id: String(agent.id), cwd: agent.session.header.cwd,
      events: agent.session.snapshotEvents() })),
    people, agentCount: state.agents.length, projectTitle: PROJECT,
    sourcePageId: source.page.id, sourceRevisionId: source.revision.id,
    parentId: String(parent.id), workspace, createFrom })
}
