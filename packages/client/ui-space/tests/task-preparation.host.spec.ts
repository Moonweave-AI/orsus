/** Store preparation uses real SQLite, permission services, and uploaded file bytes. */
import { afterEach, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { COVERAGE_TEST_TIMEOUT_ENV, coverageTestTimeoutOptions } from '../../../../scripts/coverage-partitions.ts'
import { SpaceScreenStore, type SpaceApi } from '../src/client/store.ts'
import SessionStore from '../../../core/session/src/index.ts'
import SubprocessLocal from '../../../subprocess/subprocess-local/src/index.ts'
import SandboxLocal from '../../../sandbox/sandbox-local/src/index.ts'
import SandboxPolicy from '../../../sandbox/sandbox-policy/src/index.ts'
import BashSandbox from '../../../shell/bash-sandbox/src/index.ts'
import Approval from '../../../interaction/user-approval/src/index.ts'
import PermissionPresets from '../../../interaction/permission-presets/src/index.ts'
import { intersectPreset } from '../../../api/space-controller/src/gates.ts'
import { api, taskComposerFixture } from './space-api.ts'

// Leave time to release and drain pending operations after two 5s checkpoints.
const heldResponseTimeout = Math.max(20_000, coverageTestTimeoutOptions(process.env[COVERAGE_TEST_TIMEOUT_ENV]).testTimeout ?? 0)

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => { for (const resource of resources.splice(0)) await resource.host.dispose() })
async function fixture() {
  const resource = await taskComposerFixture()
  resources.push(resource)
  return resource
}
async function mountPermissions(host: Awaited<ReturnType<typeof api>>): Promise<void> {
  await host.ctx.plugin(SessionStore)
  await host.ctx.plugin(SubprocessLocal)
  await host.ctx.plugin(SandboxLocal)
  await host.ctx.plugin(SandboxPolicy, { mode: 'workspace-write' })
  await host.ctx.plugin(BashSandbox)
  await host.ctx.plugin(Approval, { policy: 'auto' })
  await host.ctx.plugin(PermissionPresets, {})
}

it('stores uploaded input bytes beneath the requested task while another page is open', async () => {
  const { host, store, sourceId, spaceId } = await fixture()
  await store.createPage('task', 'Upload target')
  const taskId = store.getSnapshot().pageId!
  await store.selectPage(sourceId)
  const file = new File(['measured input'], 'reading.txt', { type: 'text/plain' })
  const uploadedId = await store.uploadFile(file, taskId)
  expect(uploadedId).not.toBeNull()
  const uploaded = host.space.snapshot(spaceId).pages.find(page => page.id === uploadedId)!
  expect(uploaded.parentId).toBe(taskId)
  expect(store.getSnapshot().pageId).toBe(sourceId)
  const body = await host.api.readBody({ pageId: uploaded.id })
  expect(body.ok).toBe(true)
  if (!body.ok) throw new Error(body.error.message)
  expect(body.value).toMatchObject({ kind: 'text', text: 'measured input' })
})

it('reuses the prepared selection task after a real runtime failure and preserves the source', async () => {
  const { host, store, sourceId, spaceId, agent } = await fixture()
  const before = host.space.getPage(sourceId)!
  const body = await host.api.readBody({ pageId: sourceId })
  store.requestRevision(sourceId, { text: 'this body', start: 18, end: 27, unit: 'char' })
  await store.prepareRecordRun(sourceId, { instruction: 'Rewrite this selection clearly.', inputPageIds: [sourceId], sessionId: null, agentId: agent.id })
  expect(store.getSnapshot().confirmation).toBeNull()
  expect(store.getSnapshot().error).toContain('permission presets')
  const first = host.space.snapshot(spaceId).pages.filter(page => page.kind === 'task')
  expect(first).toHaveLength(1)
  expect(store.getSnapshot().executionPageId).toBe(sourceId)
  await mountPermissions(host)
  const replacement = await host.space.upsertAgent({ spaceId, name: 'Second reviewer', duty: '', instructions: '',
    modelId: agent.modelId, toolPreset: agent.toolPreset, mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await store.refresh()
  await store.prepareRecordRun(sourceId, { instruction: 'Rewrite the selection in plain language.', inputPageIds: [sourceId],
    sessionId: null, agentId: replacement.id })
  expect(store.getSnapshot().confirmation?.kind).toBe('run')
  const snapshot = host.space.snapshot(spaceId)
  expect(snapshot.pages.filter(page => page.kind === 'task').map(page => page.id)).toEqual([first[0]!.id])
  expect(snapshot.pages.find(page => page.id === first[0]!.id)?.assigneeAgentId).toBe(replacement.id)
  expect(snapshot.taskMeta.find(meta => meta.pageId === first[0]!.id)).toMatchObject({
    objective: 'Rewrite the selection in plain language.', outputPageId: sourceId,
  })
  expect(store.getSnapshot().confirmation?.review?.inputs.map(input => input.pageId)).toEqual([sourceId])
  expect(host.space.getPage(sourceId)).toEqual(before)
  expect(await host.api.readBody({ pageId: sourceId })).toEqual(body)
  expect(snapshot.runs).toHaveLength(0)
})

it('keeps a read-only multi-block task preview unconsumed while its source has a pending edit', { timeout: heldResponseTimeout }, async () => {
  const { host, store, sourceId, spaceId, agent } = await fixture()
  await mountPermissions(host)
  const blocks = [
    { id: 'first-measurement', type: 'paragraph', text: 'Alpha measurement' },
    { id: 'second-measurement', type: 'paragraph', text: 'Beta conclusion' },
  ] as const
  expect(await store.saveDocument(sourceId, 'Alpha measurement\nBeta conclusion', blocks)).toBe(true)
  const sourceHead = host.space.getPage(sourceId)?.headRevisionId
  if (sourceHead === undefined) throw new Error('The selection source was not stored')
  const ranges = [{ blockId: blocks[0].id, start: 0, end: 5 }, { blockId: blocks[1].id, start: 0, end: 4 }]
  store.requestRevision(sourceId, { text: 'Alpha\nBeta', start: 0, end: 4, unit: 'block', allowWrite: false, ranges })
  const prepare = vi.spyOn(host.api, 'prepareRecordRun')
  const input = { instruction: 'Compare the selected measurements.', inputPageIds: [sourceId], sessionId: null, agentId: agent.id }
  expect(await store.prepareRecordRun(sourceId, input)).toBe(true)
  const confirmation = store.getSnapshot().confirmation
  if (confirmation?.kind !== 'run') throw new Error('The run preview was not opened')
  const taskId = confirmation.targetId
  const previewId = confirmation.previewId
  expect(host.space.snapshot(spaceId).taskMeta.find(item => item.pageId === taskId)).toMatchObject({ outputPageId: null })
  expect(host.space.snapshot(spaceId).previews.find(item => item.id === previewId)).toMatchObject({ status: 'open' })
  expect(confirmation.review?.inputs).toMatchObject([{ pageId: sourceId, revisionId: sourceHead }])
  expect(prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    pinRanges: ranges.map(range => ({ ...range, pageId: sourceId, expectedRevisionId: sourceHead, unit: 'block' })),
  }))
  expect(await store.prepareRecordRun(taskId, input)).toBe(true)
  expect(prepare).toHaveBeenCalledOnce()

  const release = Promise.withResolvers<undefined>()
  const edit = host.api.editBlocks.bind(host.api)
  const saving = vi.spyOn(host.api, 'editBlocks').mockImplementationOnce(async (request) => {
    await release.promise
    return edit(request)
  })
  const documentWrite = store.saveDocument(sourceId, 'Edited before confirmation', [
    { id: 'edited-measurement', type: 'paragraph', text: 'Edited before confirmation' },
  ], sourceHead)
  const pending: Promise<unknown>[] = [documentWrite]
  try {
    await expect.poll(() => saving, { timeout: 5000 }).toHaveBeenCalledOnce()
    const confirming = store.confirmOperation()
    pending.push(confirming)
    const settled = vi.fn()
    void confirming.then(settled, settled)
    await expect.poll(() => settled, { timeout: 5000 }).toHaveBeenCalledOnce()
    await confirming
    expect(store.getSnapshot().confirmation).toMatchObject({ previewId, kind: 'run', pending: false, issue: 'unsaved' })
    expect(prepare).toHaveBeenCalledOnce()
    expect(host.space.snapshot(spaceId).previews.find(item => item.id === previewId)?.status).toBe('open')
    expect(host.space.snapshot(spaceId).runs).toEqual([])
    release.resolve(undefined)
    await expect(documentWrite).resolves.toBe(true)
    await store.dismissConfirmation()
    expect(store.getSnapshot().confirmation).toBeNull()
    expect(host.space.snapshot(spaceId).previews.find(item => item.id === previewId)?.status).toBe('rejected')
    expect(host.space.snapshot(spaceId).runs).toEqual([])
    expect(await host.api.readBody({ pageId: sourceId })).toMatchObject({
      ok: true, value: { kind: 'text', text: 'Edited before confirmation' },
    })
  } finally {
    release.resolve(undefined)
    await Promise.allSettled(pending)
    saving.mockRestore()
    prepare.mockRestore()
  }
})

it('keeps a newer composer open when an older selection task creation returns', { timeout: heldResponseTimeout }, async () => {
  const { host, store, sourceId, spaceId, agent } = await fixture()
  await store.createPage('content', 'New selection')
  const nextId = store.getSnapshot().pageId
  if (nextId === null) throw new Error('The second source was not opened')
  const release = Promise.withResolvers<undefined>()
  const create = host.api.createPage.bind(host.api)
  let storedTaskId: string | undefined
  const creating = vi.spyOn(host.api, 'createPage').mockImplementationOnce(async (request) => {
    const saved = await create(request)
    if (saved.ok) storedTaskId = saved.value.page.id
    await release.promise
    return saved
  })
  const prepare = vi.spyOn(host.api, 'prepareRecordRun')
  store.requestRevision(sourceId, { text: 'this body', start: 18, end: 27, unit: 'char' })
  const older = store.prepareRecordRun(sourceId, {
    instruction: 'Check the old selection.', inputPageIds: [sourceId], sessionId: null, agentId: agent.id,
  })
  const pending: Promise<unknown>[] = [older]
  try {
    await expect.poll(() => storedTaskId, { timeout: 5000 }).toBeDefined()
    store.dismissExecution()
    const newer = store.prepareRecordRun(nextId)
    pending.push(newer)
    const settled = vi.fn()
    void newer.then(settled, settled)
    await expect.poll(() => settled, { timeout: 5000 }).toHaveBeenCalledOnce()
    await expect(newer).resolves.toBe(true)
    release.resolve(undefined)
    await expect(older).resolves.toBe(false)
    expect(store.getSnapshot()).toMatchObject({ executionPageId: nextId, executionCreatedPageId: null, confirmation: null })
    expect(prepare).not.toHaveBeenCalled()
    const snapshot = host.space.snapshot(spaceId)
    expect(snapshot.pages.filter(page => page.kind === 'task')).toEqual([
      expect.objectContaining({ id: storedTaskId, parentId: sourceId, assigneeAgentId: agent.id }),
    ])
    expect(snapshot.previews).toEqual([])
    expect(snapshot.runs).toEqual([])
  } finally {
    release.resolve(undefined)
    await Promise.allSettled(pending)
    creating.mockRestore()
    prepare.mockRestore()
  }
})

it('previews only explicit requirements and selected inputs without defaulting to the page body', async () => {
  const { host, store, sourceId, spaceId, agent } = await fixture()
  await mountPermissions(host)
  await store.assign(sourceId, agent.id)
  await store.prepareRecordRun(sourceId, { instruction: 'Explain the supplied title.', inputPageIds: [], sessionId: null })
  const review = store.getSnapshot().confirmation?.review
  expect(review?.instruction).toContain('Explain the supplied title.')
  expect(review?.instruction).not.toContain('Do not treat this body')
  expect(review?.inputs).toEqual([])
  expect(host.space.snapshot(spaceId).runs).toHaveLength(0)
  expect(host.space.getPage(sourceId)?.kind).toBe('content')
})

it('rejects a canceled preparation response without closing the newer composer', async () => {
  const { host, store, sourceId, spaceId, agent } = await fixture()
  await mountPermissions(host)
  await store.assign(sourceId, agent.id)
  await store.createPage('content', 'Next source')
  const nextId = store.getSnapshot().pageId!
  const reached = Promise.withResolvers<Awaited<ReturnType<typeof host.api.prepareRecordRun>>>()
  const release = Promise.withResolvers<undefined>()
  const prepare = host.api.prepareRecordRun.bind(host.api)
  // Only delivery is held: authorization and preview persistence run through the real controller.
  host.api.prepareRecordRun = async (request) => {
    const result = await prepare(request)
    reached.resolve(result)
    await release.promise
    return result
  }
  await store.prepareRecordRun(sourceId)
  const pending = store.prepareRecordRun(sourceId, {
    instruction: 'Review the first source.', inputPageIds: [], sessionId: null,
  })
  try {
    const prepared = await reached.promise
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) throw new Error(prepared.error.message)
    const previewId = prepared.value.previewId
    expect(previewId).not.toBeNull()
    store.dismissExecution()
    store.requestRevision(nextId, { text: 'Next', start: 0, end: 4, unit: 'char' })
    const currentSelection = store.getSnapshot().executionSelection
    release.resolve(undefined)
    await pending
    expect(store.getSnapshot().executionPageId).toBe(nextId)
    expect(store.getSnapshot().executionSelection).toEqual(currentSelection)
    expect(store.getSnapshot().confirmation).toBeNull()
    const snapshot = host.space.snapshot(spaceId)
    expect(snapshot.previews.find(preview => preview.id === previewId)?.status).toBe('rejected')
    expect(snapshot.runs).toHaveLength(0)
  } finally {
    release.resolve(undefined)
    await pending
    host.api.prepareRecordRun = prepare
  }
})

it('refuses a captured selection after its source has a different saved revision', async () => {
  const { host, store, sourceId, spaceId, agent } = await fixture()
  await mountPermissions(host)
  const capturedHead = host.space.getPage(sourceId)!.headRevisionId
  store.requestRevision(sourceId, { text: 'this body', start: 18, end: 27, unit: 'char' })
  const updated = 'The document now contains unrelated replacement text.'
  await store.saveDocument(sourceId, updated, [{ id: 'paragraph', type: 'paragraph', text: updated }])
  await store.refresh()
  expect(host.space.getPage(sourceId)!.headRevisionId).not.toBe(capturedHead)
  expect(store.getSnapshot().documentDrafts[sourceId]).toBeUndefined()
  await store.prepareRecordRun(sourceId, {
    instruction: 'Rewrite the captured passage.', inputPageIds: [sourceId], sessionId: null, agentId: agent.id,
  })
  expect(store.getSnapshot().executionIssue).toBe('sourceChanged')
  expect(store.getSnapshot().confirmation).toBeNull()
  const snapshot = host.space.snapshot(spaceId)
  expect(snapshot.previews).toHaveLength(0)
  expect(snapshot.runs).toHaveLength(0)
  expect(snapshot.pages.filter(page => page.kind === 'task')).toHaveLength(0)
  expect(host.space.getPage(sourceId)?.kind).toBe('content')
  const body = await host.api.readBody({ pageId: sourceId })
  expect(body.ok).toBe(true)
  if (!body.ok) throw new Error(body.error.message)
  expect(body.value).toMatchObject({ kind: 'text', text: updated })
})

it('reports a failed real startup on the confirmation and never resubmits a consumed preview', async () => {
  const { host, store, sourceId, spaceId, agent } = await fixture()
  await mountPermissions(host)
  await store.assign(sourceId, agent.id)
  await store.prepareRecordRun(sourceId, { instruction: 'Attempt this explicit work.', inputPageIds: [], sessionId: null })
  const previewId = store.getSnapshot().confirmation?.previewId
  expect(previewId).toBeDefined()
  const first = store.confirmOperation()
  expect(store.getSnapshot().confirmation?.pending).toBe(true)
  const repeated = store.confirmOperation()
  await Promise.all([first, repeated])
  expect(store.getSnapshot().confirmation).toMatchObject({ previewId, pending: false,
    error: 'task execution requires the session and permission services' })
  const snapshot = host.space.snapshot(spaceId)
  expect(snapshot.runs).toHaveLength(1)
  expect(snapshot.runs[0]).toMatchObject({ phase: 'failed', failure: { code: 'execution' } })
  expect(store.getSnapshot().snapshot?.runs[0]?.phase).toBe('failed')
  await store.confirmOperation()
  expect(host.space.snapshot(spaceId).runs).toHaveLength(1)
  await store.dismissConfirmation()
  expect(store.getSnapshot().confirmation).toBeNull()
})


it('retains agreement text after a real connection interruption and retries against refreshed unchanged fields', async () => {
  const host = await api()
  let disconnected = true
  let loseAcknowledgement = false
  const server = createServer((request, response) => {
    if (disconnected) { request.socket.destroy(); return }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    request.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Parameters<SpaceApi['saveTask']>[0]
      void host.api.saveTask(payload).then((result) => {
        if (loseAcknowledgement) { request.socket.destroy(); return }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify(result))
      }, (error: unknown) => { response.destroy(error instanceof Error ? error : new Error(String(error))) })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  try {
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('Task transport did not bind TCP')
    const store = new SpaceScreenStore({ ...host.api, saveTask: async (request) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/agreement`, {
        method: 'POST', body: JSON.stringify(request), headers: { 'content-type': 'application/json' },
      })
      return await response.json() as Awaited<ReturnType<SpaceApi['saveTask']>>
    } })
    await store.createSpace('Agreement recovery')
    await store.createPage('task', 'Disconnected instruction')
    const pageId = store.getSnapshot().pageId!
    const initialized = await host.api.saveTask({ pageId, expectedRevision: 1, objective: 'Initial instruction' })
    expect(initialized.ok).toBe(true)
    await store.refresh()
    const before = store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === pageId)!
    await store.saveAgreement({ objective: 'Keep this instruction' }, before.revision, pageId, { objective: before.objective })
    expect(store.getSnapshot().agreementDrafts[pageId]).toMatchObject({ status: 'error', request: {
      pageId, objective: 'Keep this instruction', expectedRevision: before.revision,
    } })
    expect(store.getSnapshot().agreementDrafts[pageId]?.error).toBeTruthy()
    expect(await store.prepareRecordRun(pageId)).toBe(false)
    expect(store.getSnapshot().confirmation).toBeNull()
    expect(store.getSnapshot().snapshot?.runs).toHaveLength(0)
    const external = await host.api.saveTask({ pageId, expectedRevision: before.revision, acceptanceCriteria: 'Independently updated criteria' })
    expect(external.ok).toBe(true)
    disconnected = false
    expect(await store.retryAgreement(pageId)).toBe(true)
    expect(store.getSnapshot().agreementDrafts[pageId]).toBeUndefined()
    expect(host.space.snapshot(store.getSnapshot().spaceId!).taskMeta.find(item => item.pageId === pageId))
      .toMatchObject({ objective: 'Keep this instruction', acceptanceCriteria: 'Independently updated criteria' })
    const acknowledged = store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === pageId)!
    loseAcknowledgement = true
    await store.saveAgreement({ objective: 'Saved before acknowledgement was lost' }, acknowledged.revision, pageId,
      { objective: acknowledged.objective })
    expect(store.getSnapshot().agreementDrafts[pageId]).toMatchObject({ status: 'error', issue: 'transport' })
    const persisted = host.space.snapshot(store.getSnapshot().spaceId!).taskMeta.find(item => item.pageId === pageId)!
    expect(persisted.objective).toBe('Saved before acknowledgement was lost')
    loseAcknowledgement = false
    expect(await store.retryAgreement(pageId)).toBe(true)
    expect(store.getSnapshot().agreementDrafts[pageId]).toBeUndefined()
    expect(host.space.snapshot(store.getSnapshot().spaceId!).taskMeta.find(item => item.pageId === pageId)?.revision)
      .toBe(persisted.revision)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve() }) })
    await host.dispose()
  }
})


it('persists the final queued objective and acceptance criteria through real agreement acknowledgements', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Queued task instructions')
    await store.createPage('task', 'Concurrent fields')
    await store.saveAgreement({ objective: 'Original objective', acceptanceCriteria: 'Original criteria' })
    const pageId = store.getSnapshot().pageId!
    const original = store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === pageId)!
    const first = store.saveAgreement({ objective: 'First edit' }, original.revision, pageId, { objective: original.objective })
    await Promise.resolve()
    expect(store.getSnapshot().agreementDrafts[pageId]?.status).toBe('saving')
    const second = store.saveAgreement({ objective: 'Final edit' }, original.revision, pageId, { objective: original.objective })
    const criteria = store.saveAgreement({ acceptanceCriteria: 'Final criteria' }, original.revision, pageId,
      { acceptanceCriteria: original.acceptanceCriteria })
    await Promise.all([first, second, criteria])
    expect(store.getSnapshot().agreementDrafts[pageId]).toBeUndefined()
    expect(host.space.snapshot(store.getSnapshot().spaceId!).taskMeta.find(item => item.pageId === pageId))
      .toMatchObject({ objective: 'Final edit', acceptanceCriteria: 'Final criteria' })
  } finally { await host.dispose() }
})

it.each(['before submission', 'during the preceding write'] as const)(
  'preserves external criteria when an older field edit joins a newer objective %s', async (timing) => {
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api)
      await store.createSpace('Mixed agreement baselines')
      await store.createPage('task', 'Review external criteria')
      await store.saveAgreement({ objective: 'Original objective', acceptanceCriteria: 'Original criteria' })
      const pageId = store.getSnapshot().pageId!
      const original = store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === pageId)!
      const changed = await host.api.saveTask({ pageId, expectedRevision: original.revision,
        acceptanceCriteria: 'Externally changed criteria' })
      expect(changed.ok).toBe(true)
      await store.refresh()
      const current = store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === pageId)!
      const objective = store.saveAgreement({ objective: 'New local objective' }, current.revision, pageId,
        { objective: original.objective })
      if (timing === 'during the preceding write') await Promise.resolve()
      const criteria = store.saveAgreement({ acceptanceCriteria: 'Older local criteria' }, original.revision, pageId,
        { acceptanceCriteria: original.acceptanceCriteria })
      await Promise.all([objective, criteria])
      expect(host.space.snapshot(store.getSnapshot().spaceId!).taskMeta.find(item => item.pageId === pageId)?.acceptanceCriteria)
        .toBe('Externally changed criteria')
      expect(store.getSnapshot().agreementDrafts[pageId]).toMatchObject({ status: 'error', issue: 'conflict',
        request: { acceptanceCriteria: 'Older local criteria' } })
      expect(await store.prepareRecordRun(pageId)).toBe(false)
      expect(store.getSnapshot().confirmation).toBeNull()
    } finally { await host.dispose() }
  },
)

it.each(['same field', 'other field', 'same field through a second interrupted request'] as const)(
  'recovers a lost acknowledgement without discarding a queued edit to the %s', async (field) => {
    const host = await api()
    const committed = Promise.withResolvers<undefined>()
    const disconnect = Promise.withResolvers<undefined>()
    let holdResponse = true
    let disconnectBeforeWrite = false
    const server = createServer((request, response) => {
      if (disconnectBeforeWrite) { request.socket.destroy(); return }
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      request.on('end', () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Parameters<SpaceApi['saveTask']>[0]
        void host.api.saveTask(payload).then(async (result) => {
          if (holdResponse) {
            holdResponse = false
            committed.resolve(undefined)
            await disconnect.promise
            request.socket.destroy()
            return
          }
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(JSON.stringify(result))
        }, (error: unknown) => { response.destroy(error instanceof Error ? error : new Error(String(error))) })
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => { resolve() })
    })
    try {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('Task acknowledgement transport did not bind TCP')
      const store = new SpaceScreenStore({ ...host.api, saveTask: async (request) => {
        const response = await fetch(`http://127.0.0.1:${address.port}/agreement`, {
          method: 'POST', body: JSON.stringify(request), headers: { 'content-type': 'application/json' },
        })
        return await response.json() as Awaited<ReturnType<SpaceApi['saveTask']>>
      } })
      await store.createSpace('Pending acknowledgement')
      await store.createPage('task', 'Keep queued work')
      const pageId = store.getSnapshot().pageId!
      expect((await host.api.saveTask({ pageId, expectedRevision: 1,
        objective: 'Initial objective', acceptanceCriteria: 'Initial criteria' })).ok).toBe(true)
      await store.refresh()
      const original = store.getSnapshot().snapshot!.taskMeta.find(item => item.pageId === pageId)!
      const first = store.saveAgreement({ objective: 'Committed objective' }, original.revision, pageId,
        { objective: original.objective })
      await committed.promise
      expect(host.space.snapshot(store.getSnapshot().spaceId!).taskMeta.find(item => item.pageId === pageId)?.objective)
        .toBe('Committed objective')
      const pending = field !== 'other field'
        ? store.saveAgreement({ objective: 'Latest objective' }, original.revision, pageId, { objective: original.objective })
        : store.saveAgreement({ acceptanceCriteria: 'Latest criteria' }, original.revision, pageId,
          { acceptanceCriteria: original.acceptanceCriteria })
      disconnect.resolve(undefined)
      await Promise.all([first, pending])
      expect(store.getSnapshot().agreementDrafts[pageId]).toMatchObject({ status: 'error', issue: 'transport' })
      if (field === 'same field through a second interrupted request') {
        disconnectBeforeWrite = true
        expect(await store.retryAgreement(pageId)).toBe(false)
        expect(store.getSnapshot().agreementDrafts[pageId]).toMatchObject({ status: 'error', issue: 'transport',
          request: { objective: 'Latest objective' } })
        expect(host.space.snapshot(store.getSnapshot().spaceId!).taskMeta.find(item => item.pageId === pageId)?.objective)
          .toBe('Committed objective')
        disconnectBeforeWrite = false
      }
      expect(await store.retryAgreement(pageId)).toBe(true)
      expect(store.getSnapshot().agreementDrafts[pageId]).toBeUndefined()
      expect(host.space.snapshot(store.getSnapshot().spaceId!).taskMeta.find(item => item.pageId === pageId))
        .toMatchObject(field !== 'other field'
          ? { objective: 'Latest objective', acceptanceCriteria: 'Initial criteria' }
          : { objective: 'Committed objective', acceptanceCriteria: 'Latest criteria' })
    } finally {
      disconnect.resolve(undefined)
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve() }) })
      await host.dispose()
    }
  },
)

it('confirms an execution root without changing task placement or implicitly selecting its content', async () => {
  const { host, store, sourceId, spaceId, agent } = await fixture()
  await mountPermissions(host)
  const root = await host.space.createPage({ spaceId, title: 'Separate execution root', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Not an implicit input' })
  await host.space.updatePage(sourceId, { assigneeAgentId: agent.id })
  const originalParent = host.space.getPage(sourceId)?.parentId
  await store.refresh()
  await store.prepareRecordRun(sourceId)
  expect(await store.prepareRecordRun(sourceId, { instruction: 'Create nested work under the selected root.',
    inputPageIds: [], sessionId: null, executionRootPageId: root.page.id })).toBe(true)
  expect(store.getSnapshot().error).toBeNull()
  expect(store.getSnapshot().confirmation?.review).toMatchObject({
    executionRoot: { pageId: root.page.id, title: root.page.title }, inputs: [],
  })
  expect(host.space.getPage(sourceId)?.parentId).toBe(originalParent)
  expect(host.space.snapshot(spaceId).runs).toEqual([])
  const preview = host.space.snapshot(spaceId).previews.at(-1)
  expect(preview).toMatchObject({ pageId: sourceId, status: 'open', op: 'run' })
})

it('intersects approval policies strictly across ask, auto, and never presets', async () => {
  const { host } = await fixture()
  await mountPermissions(host)
  const presets = host.ctx.permissionPresets
  expect(intersectPreset(presets, 'workspace-write', 'workspace-write')).toBe('workspace-write')
  expect(intersectPreset(presets, 'workspace-write', 'danger-full-access')).toBe('workspace-write')
  expect(intersectPreset(presets, 'danger-full-access', 'workspace-write')).toBe('workspace-write')
  expect(intersectPreset(presets, 'read-only', 'workspace-write')).toBe('read-only')
  expect(intersectPreset(presets, 'workspace-write', 'read-only')).toBe('read-only')
  expect(intersectPreset(presets, 'danger-full-access', 'danger-full-access')).toBe('danger-full-access')
})
