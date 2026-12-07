/** A directory agent's run refusals reach the screen as localized copy at the preview and at the confirmation. */
import { afterEach, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import { SpaceScreenStore } from '../src/client/store.ts'
import type { SpaceApi } from '../src/client/store-types.ts'
import { taskComposerFixture } from './space-api.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { runFailureKey } from '../src/client/run-failure.ts'
import { directoryRunRefusalCopy } from '../src/client/run-refusal.ts'

const hosts: Awaited<ReturnType<typeof taskComposerFixture>>['host'][] = []
afterEach(async () => { for (const host of hosts.splice(0)) await host.dispose() })

const refusal = (reason: string) => ({ ok: false as const,
  error: new RemoteError('space/directory-run-refused', 'The Host refused the run', { reason } as never) })
type Prepare = SpaceApi['prepareRecordRun']

async function fixture(prepare: (base: SpaceApi, store: () => SpaceScreenStore) => Prepare) {
  const resource = await taskComposerFixture()
  hosts.push(resource.host)
  const store: SpaceScreenStore = new SpaceScreenStore({ ...resource.host.api,
    prepareRecordRun: request => prepare(resource.host.api, () => store)(request) })
  await store.createSpace('Directory runs')
  await store.createPage('task', 'Directory task')
  const taskId = store.getSnapshot().pageId!
  return { ...resource, store, taskId, input: { instruction: 'Run it.', inputPageIds: [], sessionId: null } }
}

it('shows the refusal at the preview as composer copy and clears the failure banner', async () => {
  const f = await fixture(() => async () => refusal('read-only'))
  await f.store.prepareRecordRun(f.taskId)
  expect(await f.store.prepareRecordRun(f.taskId, f.input)).toBe(true)
  expect(f.store.getSnapshot()).toMatchObject({ executionIssue: 'run.refusal.readOnly', error: null })
})

it('shows another failure at the preview as the screen error', async () => {
  const f = await fixture(() => async () => ({ ok: false as const, error: new RemoteError('space/forbidden', 'No run for you', {}) }))
  await f.store.prepareRecordRun(f.taskId)
  await f.store.prepareRecordRun(f.taskId, f.input)
  expect(f.store.getSnapshot()).toMatchObject({ error: 'No run for you' })
  expect(f.store.getSnapshot().executionIssue).toBeUndefined()
})

it('keeps a refusal at the confirmation inside the dialog and refuses further confirmation', async () => {
  let calls = 0
  const f = await fixture(() => async () => {
    calls++
    return calls === 1 ? { ok: true as const, value: { previewId: 'preview-1', review: undefined } as object as never } : refusal('unwritable')
  })
  await f.store.prepareRecordRun(f.taskId, f.input)
  expect(f.store.getSnapshot().confirmation).toMatchObject({ kind: 'run', previewId: 'preview-1' })
  await f.store.confirmOperation()
  expect(f.store.getSnapshot().confirmation).toMatchObject({ pending: false, issue: 'run.refusal.unwritable' })
  const before = calls
  await f.store.confirmOperation()
  expect(calls).toBe(before)
})

it('names the copy for every refusal reason and ignores other failures', () => {
  const copies: Record<string, SpaceKey> = { unavailable: 'run.refusal.unavailable', inactive: 'run.refusal.inactive',
    widening: 'run.refusal.widening', unwritable: 'run.refusal.unwritable', 'read-only': 'run.refusal.readOnly' }
  for (const [reason, key] of Object.entries(copies)) {
    expect(directoryRunRefusalCopy(refusal(reason).error)).toBe(key)
    expect(en[key]).not.toBe('')
  }
  expect(directoryRunRefusalCopy(new RemoteError('space/forbidden', 'No', {}))).toBeUndefined()
})

it.each([
  ['directory', 'directory-run-admission', 'run.failure.admission'],
  ['directory', 'directory-run-interrupted', 'run.failure.interrupted'],
  ['directory', 'BUDGET_LIMIT_EXCEEDED', 'run.failure.budget'],
  ['directory', 'BUDGET_ACCOUNT_REQUIRED', 'run.failure.budget'],
  ['directory', 'BUDGET_ACCOUNT_CLOSED', 'run.failure.budget'],
  ['directory', 'CONTEXT_WINDOW_EXCEEDED', undefined],
  ['agent', 'directory-run-admission', undefined],
])('explains a %s run that failed with %s as %s', (assigneeSource, code, key) => {
  expect(runFailureKey({ assigneeSource, failure: { code, message: 'raw' } } as object as Parameters<typeof runFailureKey>[0])).toBe(key)
})

it('has no explanation for a directory run without a failure', () => {
  expect(runFailureKey({ assigneeSource: 'directory', failure: null } as object as Parameters<typeof runFailureKey>[0])).toBeUndefined()
})
