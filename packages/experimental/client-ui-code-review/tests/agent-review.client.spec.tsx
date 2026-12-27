// @vitest-environment jsdom
/** Private review, commit-bound preview, explicit posting and optional inline feedback. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReviewDetail, ReviewFiles } from '@moonweaveai/orsus-experimental-code-review/types'
import { AgentReview } from '../src/client/AgentReview.tsx'
import { CodeReviewController, type CodeReviewModel, type AgentReviewState } from '../src/client/controller.ts'
import { inlineFeedback } from '../src/client/inline-feedback.ts'
import { en } from '../src/client/locales.ts'
import { keyId } from '../src/client/route.ts'
import { detail, fakeApi, files, list, t } from './fixtures.client.ts'

afterEach(cleanup)

const { key, head } = detail.item
const body = '- [P1] `src/session.ts:42` Verify restore when offline.'
const ready = { state: 'ready', sessionId: 's7', head, body } as const
const github: ReviewDetail = {
  ...detail, item: { ...detail.item, kind: 'github' },
  abilities: { ...detail.abilities, reviewComments: { able: true } },
}
const button = (name: string) => screen.getByRole('button', { name })
const dialog = () => within(screen.getByRole('dialog'))
const publish = () => dialog().getByRole('button', { name: en['draft.publish'] })
const preview = () => { fireEvent.click(button(en['draft.preview'])) }

function mount(draft: AgentReviewState = ready, review: ReviewDetail = github) {
  const open = vi.fn()
  const commands = new CodeReviewController({ api: fakeApi() as never, openSession: open })
  const post = vi.spyOn(commands, 'publishReview').mockResolvedValue(true)
  const retry = vi.spyOn(commands, 'retryReview').mockImplementation(vi.fn())
  const remove = vi.spyOn(commands, 'dismissReview').mockImplementation(vi.fn())
  const edit = vi.spyOn(commands, 'editReview').mockImplementation(vi.fn())
  const state = (value: AgentReviewState) => new Map([[keyId(key), value]])
  const show = (patch: Partial<CodeReviewModel> = {}, target = review, changes: ReviewFiles = files) => {
    const model: CodeReviewModel = {
      ...commands.source.getSnapshot(), selected: key, list: { loading: false, data: list },
      detail: { loading: false, data: target }, files: { loading: false, data: changes }, agentReviews: state(draft), ...patch,
    }
    return <AgentReview model={model} commands={commands} detail={target} files={changes} t={t} />
  }
  const view = render(show())
  return { post, open, retry, remove, edit, state, update: (...args: Parameters<typeof show>) => { view.rerender(show(...args)) } }
}

it('shows a running session, failed attempt and published outcome without a publish action', () => {
  const { open, post, retry, remove, state, update } = mount({ sessionId: ready.sessionId, head, state: 'running' })
  expect(screen.getByText(en['draft.running'])).toBeTruthy()
  fireEvent.click(button(en['draft.session']))
  expect(open).toHaveBeenCalledWith('s7')
  update({ agentReviews: state({ ...ready, state: 'failed', failure: { code: 'failed', message: 'Local failure' } }) })
  expect(screen.getByRole('alert').textContent).toContain('Local failure')
  fireEvent.click(button(en.retry))
  expect(retry).toHaveBeenCalledWith(key)
  update({ agentReviews: state({ ...ready, published: true }) })
  expect(screen.getByText(en['draft.published'])).toBeTruthy()
  expect(screen.queryByRole('button', { name: en['draft.preview'] })).toBeNull()
  fireEvent.click(button(en['draft.dismiss']))
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(button(en['draft.remove']))
  expect(remove).toHaveBeenCalledWith(key)
  update({ agentReviews: new Map() })
  expect(screen.queryByRole('button', { name: en['draft.session'] })).toBeNull()
  expect(post).not.toHaveBeenCalled()
})

it('shows the exact outgoing Markdown and identity, and posts only the body by default', async () => {
  const { post } = mount()
  preview()
  expect(dialog().getByText(/chika on git\.acme\.test/u)).toBeTruthy()
  expect(dialog().getByText(key.repository)).toBeTruthy()
  expect(dialog().getByText('#41')).toBeTruthy()
  expect(dialog().getByText('Orsus Review')).toBeTruthy()
  expect(dialog().getByText('src/session.ts:42', { selector: 'code[dir]' })).toBeTruthy()
  expect(dialog().getByRole<HTMLInputElement>('checkbox').checked).toBe(false)
  fireEvent.click(button(en['draft.markdown']))
  const outgoing = '## Orsus Review\n\nCommit `' + head + '`\n\n' + body
  expect(dialog().getByText(/## Orsus Review/u).textContent).toBe(outgoing)
  expect(post).not.toHaveBeenCalled()
  fireEvent.click(publish())
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(post).toHaveBeenCalledExactlyOnceWith({ key, head, body: outgoing, verdict: 'comment' })
  expect(screen.getByText(en['draft.published'])).toBeTruthy()
})

it('requires fresh consent to include the line comments after editing', async () => {
  const { post, edit, update, state } = mount()
  preview()
  fireEvent.click(dialog().getByRole('checkbox'))
  fireEvent.click(dialog().getByRole('button', { name: en['draft.edit'] }))
  expect(dialog().queryByRole('button', { name: en['draft.publish'] })).toBeNull()
  const editedBody = body + ' Retest with cached data.'
  fireEvent.change(dialog().getByRole('textbox'), { target: { value: editedBody } })
  expect(edit).toHaveBeenCalledWith(key, editedBody)
  update({ agentReviews: state({ ...ready, editedBody }) })
  fireEvent.click(dialog().getByRole('button', { name: en['draft.preview'] }))
  const checkbox = dialog().getByRole<HTMLInputElement>('checkbox')
  expect(checkbox.checked).toBe(false)
  const comments = inlineFeedback(editedBody, files)
  expect(comments).toHaveLength(1)
  expect(dialog().getByText(comments[0]!.body, { selector: 'pre' })).toBeTruthy()
  fireEvent.click(checkbox)
  fireEvent.click(publish())
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(post).toHaveBeenCalledExactlyOnceWith({
    key, head, verdict: 'comment', body: '## Orsus Review\n\nCommit `' + head + '`\n\n' + editedBody, comments,
  })
})

it('blocks posting across an offline, permission, head or selection change while previewing', () => {
  const { post, update } = mount()
  preview()
  const denied = { ...github, abilities: { ...github.abilities, comment: { able: false } } }
  const blocked = (reason: string) => {
    expect(dialog().getByText(reason)).toBeTruthy()
    fireEvent.click(publish())
    expect(post).not.toHaveBeenCalled()
  }
  update({ online: false })
  blocked(en['draft.offline'])
  update({}, denied)
  blocked(en['draft.commentUnavailable'])
  update({}, { ...github, item: { ...github.item, head: 'changed' } })
  blocked(en['draft.stale'])
  update({}, github, { ...files, head: 'changed' })
  blocked(en['draft.stale'])
  update({ selected: { ...key, number: 'other' } })
  blocked(en['draft.stale'])
  update({}, detail)
  expect(dialog().queryByRole('checkbox')).toBeNull()
  fireEvent.click(button(en['draft.back']))
  expect(post).not.toHaveBeenCalled()
})

it('keeps a failed submission open and guards double clicks while a post is in flight', async () => {
  const { post } = mount()
  const gate = Promise.withResolvers<boolean>()
  post.mockReturnValue(gate.promise)
  preview()
  const send = publish()
  fireEvent.click(send)
  fireEvent.click(send)
  expect(post).toHaveBeenCalledOnce()
  gate.resolve(false)
  expect((await dialog().findByRole('alert')).textContent).toContain(en['action.failed'])
  expect(post).toHaveBeenCalledOnce()
  fireEvent.click(dialog().getByRole('button', { name: 'Dismiss error' }))
  expect(dialog().queryByRole('alert')).toBeNull()
})

it('keeps the unconfirmed publication notice and server link non-dismissible until verified', () => {
  mount({ ...ready, unconfirmed: true })
  expect(screen.getByRole('alert').textContent).toContain(en['draft.uncertain'])
  expect(screen.queryByRole('button', { name: 'Dismiss error' })).toBeNull()
})

it('resolves independent P0–P3 findings only on distinct visible additions, outside fenced examples', () => {
  const findings = [
    'Summary of the change.', '',
    '````md', body, '```', body, '````', '~~~example', body, '~~~',
    '- [P0] `src/session.ts:41` Context.',
    '- [P4] `src/session.ts:42` Not a supported priority.',
    '- [P2] `session.ts:42` Not the changed path.',
    '- [P3] `src/session.ts:9007199254740992` Out of bounds.',
    '- [P2] `src/session.ts:43` A multiline finding', '  continues here.', '',
    body, body, '- [P3] `src/session.ts:42` Same location.',
    '- [P0] `src/session.ts:43` Unchecked result.',
    '- [P3] `src/session.ts:44` Context after.',
  ].join('\r\n')
  expect(inlineFeedback(findings, files)).toEqual([
    { path: 'src/session.ts', line: 42, body: '[P1] Verify restore when offline.' },
    { path: 'src/session.ts', line: 43, body: '[P0] Unchecked result.' },
  ])
  expect(inlineFeedback('~~~\n' + body, files)).toEqual([])
  expect(inlineFeedback(body, { ...files, files: files.files.map(file => ({ ...file, status: 'deleted' })) })).toEqual([])
  expect(inlineFeedback(body, { ...files, files: files.files.map(file => ({
    ...file, diff: file.diff.kind === 'text' ? { ...file.diff, coarse: true } : file.diff,
  })) })).toEqual([])
})

it('keeps the original text available after edits, and never submits a blank or local review', () => {
  const { update, state, post, edit } = mount({ ...ready, editedBody: '   ' })
  fireEvent.click(button(en['draft.edit']))
  expect(dialog().getByText(en['draft.empty'])).toBeTruthy()
  fireEvent.click(button(en['draft.restore']))
  expect(edit).toHaveBeenCalledWith(key, body)
  update({ agentReviews: state(ready) }, { ...detail, item: { ...detail.item, kind: 'local' } })
  fireEvent.click(dialog().getByRole('button', { name: en['draft.preview'] }))
  expect(dialog().getByText(en['draft.local'])).toBeTruthy()
  fireEvent.click(publish())
  expect(post).not.toHaveBeenCalled()
})
