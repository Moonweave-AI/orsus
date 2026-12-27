// @vitest-environment jsdom
/** Private review lifecycle with the real controller and an isolated Remote double. */
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReviewDraftResult } from '@moonweaveai/orsus-experimental-code-review/types'
import { CodeReviewController, type CodeReviewApi } from '../src/client/controller.ts'
import { AgentReview } from '../src/client/AgentReview.tsx'
import { keyId } from '../src/client/route.ts'
import { en } from '../src/client/locales.ts'
import { detail, fakeApi, files, t } from './fixtures.client.ts'

const { key, head } = detail.item
const start = { key, head, intent: 'review' } as const
const running = { sessionId: 's9', head, state: 'running' } as const
const ready = { ...running, state: 'ready', body: 'Check the stored cursor.' } as const
const post = { key, head, verdict: 'comment', body: ready.body } as const
const ok = <T>(value: T) => ({ ok: true as const, value })
const tick = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function setup() {
  const reviewDraft = vi.fn<NonNullable<CodeReviewApi['reviewDraft']>>().mockResolvedValue(ok(ready))
  type Methods = { [Key in keyof CodeReviewApi]: Mock<NonNullable<CodeReviewApi[Key]>> }
  const api = { ...fakeApi(), reviewDraft }
  const openSession = vi.fn()
  const commands = new CodeReviewController({ api: api as Methods, openSession })
  const snapshot = () => commands.source.getSnapshot()
  const draft = () => {
    const value = snapshot().agentReviews.get(keyId(key))
    if (!value) throw new Error('Expected a review draft')
    return value
  }
  const follow = async () => {
    const stop = commands.followReview(key, draft())
    await tick()
    return stop
  }
  commands.select(key)
  await tick()
  return { commands, api, snapshot, draft, follow, openSession }
}

async function completed() {
  const h = await setup()
  expect(await h.commands.startReview(start)).toBe(true)
  const stop = await h.follow()
  stop()
  expect(h.draft()).toEqual(ready)
  return h
}

it('polls one accepted session only while followed and never posts on completion', async () => {
  const { commands, api, snapshot, draft, follow, openSession } = await setup()
  commands.setTab('changes')
  expect(await commands.startReview({ ...start, head: 'old' })).toBe(false)
  expect(await commands.startReview({ ...start, intent: 'fix' })).toBe(false)
  expect(await commands.startReview(start)).toBe(true)
  expect(snapshot().tab).toBe('summary')
  expect(draft()).toEqual(running)
  expect(await commands.startReview(start)).toBe(false)
  expect(api.askAgent).toHaveBeenCalledExactlyOnceWith(start, expect.anything())
  expect(openSession).not.toHaveBeenCalled()
  api.reviewDraft.mockResolvedValueOnce(ok(running)).mockResolvedValueOnce(ok(running))
  const stop = await follow()
  expect(api.reviewDraft).toHaveBeenCalledExactlyOnceWith({ key, sessionId: 's9' }, expect.anything())
  stop()
  await vi.advanceTimersByTimeAsync(4000)
  expect(api.reviewDraft).toHaveBeenCalledTimes(1)
  const finish = await follow()
  await vi.advanceTimersByTimeAsync(2000)
  expect(draft()).toEqual(ready)
  await vi.advanceTimersByTimeAsync(4000)
  expect(api.reviewDraft).toHaveBeenCalledTimes(3)
  expect(api.submit).not.toHaveBeenCalled()
  finish()
})

it.each([{ head: 'moved' }, { sessionId: 'other' }])('rejects a result for a different review version %j', async (patch) => {
  const { commands, api, draft, follow } = await setup()
  api.reviewDraft.mockResolvedValueOnce(ok({ ...ready, ...patch }))
  await commands.startReview(start)
  const stop = await follow()
  stop()
  expect(draft()).toEqual({ ...running, state: 'failed' })
  expect(await commands.publishReview(post)).toBe(false)
  expect(api.submit).not.toHaveBeenCalled()
})

it('retries a failed read in the same session, keeps edits on refusal and publishes only the confirmed revision', async () => {
  const { commands, api, draft, follow, snapshot } = await setup()
  api.reviewDraft.mockRejectedValueOnce(new Error('Lost connection'))
  await commands.startReview(start)
  const stop = await follow()
  stop()
  expect(draft().state).toBe('failed')
  commands.retryReview(key)
  expect(draft().state).toBe('running')
  const done = await follow()
  done()
  expect(api.askAgent).toHaveBeenCalledTimes(1)
  const edited = { ...post, body: 'Confirm recovery before advancing the cursor.' }
  commands.editReview(key, edited.body)
  commands.select(undefined)
  commands.select(key)
  await tick()
  api.submit.mockResolvedValueOnce({ ok: false, error: { code: 'code-review/invalid', message: 'Invalid comment' } })
  expect(await commands.publishReview(edited)).toBe(false)
  expect(snapshot().busy).toBe(false)
  expect(draft().editedBody).toBe(edited.body)
  expect(await commands.publishReview(edited)).toBe(true)
  expect(api.submit).toHaveBeenLastCalledWith(edited, expect.anything())
  expect(draft()).toMatchObject({ editedBody: edited.body, published: true })
  commands.editReview(key, 'Another edit')
  expect(draft().editedBody).toBe(edited.body)
  expect(await commands.publishReview(edited)).toBe(false)
  expect(api.submit).toHaveBeenCalledTimes(2)
})

it('checks both the changed files and the live detail before starting or publishing', async () => {
  const { commands, api } = await completed()
  expect(await commands.publishReview({ ...post, head: 'old' })).toBe(false)
  api.files.mockResolvedValueOnce(ok({ ...files, head: 'newer' }))
  await commands.loadFiles(key)
  expect(await commands.startReview(start)).toBe(false)
  expect(await commands.publishReview(post)).toBe(false)
  await commands.loadFiles(key)
  api.detail.mockResolvedValueOnce(ok({ ...detail, item: { ...detail.item, head: 'newer' } }))
  await commands.loadDetail(key)
  expect(await commands.publishReview(post)).toBe(false)
  expect(await commands.publishReview({ ...post, head: 'newer' })).toBe(false)
  expect(api.askAgent).toHaveBeenCalledTimes(1)
  expect(api.submit).not.toHaveBeenCalled()
})

it('drops late draft reads and newly accepted sessions when the Space member changes', async () => {
  const { commands, api, snapshot, follow } = await setup()
  const read = Promise.withResolvers<{ ok: true; value: ReviewDraftResult }>()
  api.reviewDraft.mockReturnValueOnce(read.promise)
  await commands.startReview(start)
  const stop = await follow()
  commands.reset()
  expect(api.reviewDraft.mock.calls[0]?.[1]?.aborted).toBe(true)
  read.resolve(ok(ready))
  await tick()
  stop()
  expect(snapshot().agentReviews.size).toBe(0)
  commands.select(key)
  await tick()
  const accepted = Promise.withResolvers<{ ok: true; value: { sessionId: string } }>()
  api.askAgent.mockReturnValueOnce(accepted.promise)
  const starting = commands.startReview(start)
  commands.reset()
  accepted.resolve(ok({ sessionId: 'old-member' }))
  expect(await starting).toBe(false)
  expect(snapshot().agentReviews.size).toBe(0)
  expect(snapshot().busy).toBe(false)
})

it('locks edits and duplicate posts even if the member leaves the page and returns before acknowledgment', async () => {
  const { commands, api, draft } = await completed()
  const accepted = Promise.withResolvers<{ ok: true; value: null }>()
  api.submit.mockReturnValueOnce(accepted.promise)
  const publishing = commands.publishReview(post)
  commands.select(undefined)
  commands.select(key)
  await tick()
  commands.editReview(key, 'Do not replace the pending post')
  commands.dismissReview(key)
  expect(draft()).toEqual(ready)
  expect(await commands.publishReview(post)).toBe(false)
  accepted.resolve(ok(null))
  await publishing
  expect(draft().published).toBe(true)
  expect(await commands.publishReview(post)).toBe(false)
  expect(api.submit).toHaveBeenCalledTimes(1)
})

const uncertain = ['rejection', 'gateway/internal', 'gateway/peer-disposed', 'code-review/failed']
it.each(uncertain)('requires manual verification after %s', async (failure) => {
  const { commands, api, snapshot, draft } = await completed()
  if (failure === 'rejection') api.submit.mockRejectedValueOnce(new Error('Transport closed'))
  else api.submit.mockResolvedValueOnce({ ok: false, error: { code: failure, message: 'No response' } })
  commands.editReview(key, 'Edited')
  const edited = { ...post, body: 'Edited' }
  expect(await commands.publishReview(edited)).toBe(false)
  expect(snapshot().busy).toBe(false)
  expect(draft()).toMatchObject({ unconfirmed: true, editedBody: edited.body })
  commands.confirmUnpublished(key, 'unrelated')
  commands.retryReview(key)
  expect(await commands.startReview(start)).toBe(false)
  expect(await commands.publishReview(edited)).toBe(false)
  const stop = commands.followReview(key, draft())
  await tick()
  stop()
  expect(api.reviewDraft).toHaveBeenCalledTimes(1)
  const element = () => createElement(AgentReview, { model: snapshot(), detail, files, t, commands })
  const view = render(element())
  expect(screen.queryByRole('button', { name: en['draft.preview'] })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['draft.verify'] }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['draft.absent'] }))
  view.rerender(element())
  expect(snapshot().failure).toBeUndefined()
  expect(screen.getByRole('button', { name: en['draft.preview'] })).toBeTruthy()
  expect(api.submit).toHaveBeenCalledTimes(1)
  expect(await commands.publishReview(edited)).toBe(true)
  expect(api.submit).toHaveBeenCalledTimes(2)
})
