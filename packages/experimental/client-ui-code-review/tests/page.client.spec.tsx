// @vitest-environment jsdom
/** The Code review page over a Remote double: list, summary, changes, actions, and their failures. */
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { CodeReviewPage } from '../src/client/CodeReviewPage.tsx'
import { Changes } from '../src/client/Changes.tsx'
import { Summary } from '../src/client/Summary.tsx'
import { CodeReviewController, type CodeReviewApi, type CodeReviewModel } from '../src/client/controller.ts'
import { NO_DRAFTS } from '../src/client/drafts.ts'
import { en } from '../src/client/locales.ts'
import { mcpCodeAccounts } from '../src/client/mcp-accounts.ts'
import type { ReviewDetail, ReviewFiles } from '@moonweaveai/orsus-experimental-code-review/types'
import { detail, fakeApi, files, list, t } from './fixtures.client.ts'

const key = { provider: 'acme', repository: 'team/web', number: '41' }

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '#/review')
})

function mount(api = fakeApi(), kept?: CodeReviewController) {
  const served: CodeReviewApi = api as never
  const openSession = vi.fn()
  const connect = vi.fn()
  const commands = kept ?? new CodeReviewController({ api: served, openSession })
  const useModel = <T,>(select: (model: CodeReviewModel) => T): T =>
    useSyncExternalStore(listener => commands.source.subscribe(listener), () => select(commands.source.getSnapshot()))
  const view = render(<CodeReviewPage t={t} useModel={useModel} commands={commands} connect={connect} />)
  return { api, commands, openSession, connect, view }
}

async function openOwn() {
  const mounted = mount()
  fireEvent.click(await screen.findByRole('button', { name: /Fix login timeout/ }))
  await screen.findByRole('heading', { name: 'Fix login timeout', level: 2 })
  return mounted
}

describe('list', () => {
  it('groups the reviews and keeps the team folded', async () => {
    mount()
    await screen.findByRole('button', { name: /Cache the search index/ })
    expect(screen.queryByRole('button', { name: /Team chore/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['group.team'] }))
    expect(screen.getByRole('button', { name: /Team chore/ })).toBeTruthy()
  })

  it('offers to connect a code server when none is connected', async () => {
    const api = fakeApi()
    api.list.mockResolvedValue({ ok: true, value: { ...list, items: [], providers: [], hasServer: false } })
    const { connect } = mount(api)
    fireEvent.click(await screen.findByRole('button', { name: en['empty.connect'] }))
    expect(connect).toHaveBeenCalled()
  })

  it('names a server connected through MCP only and opens its app page to add a token', async () => {
    const accounts = mcpCodeAccounts([
      { id: 'mcp:hub', kind: 'connector', installed: true, on: true, name: 'hub', url: 'https://api.githubcopilot.com/mcp/' },
      { id: 'mcp:off', kind: 'connector', installed: true, on: false, name: 'GitLab' },
      // Only mentions a product in its description, so it is no code server.
      { id: 'mcp:notes', kind: 'connector', installed: true, on: true, name: 'notes', desc: 'Links notes to GitHub issues' },
    ] as never)
    expect(accounts).toEqual([{ id: 'mcp:hub', name: 'hub', product: 'github' }])
    const api = fakeApi()
    api.list.mockResolvedValue({ ok: true, value: { ...list, items: [], providers: [], hasServer: false } })
    const { commands, connect } = mount(api)
    act(() => { commands.setLinked(accounts) })
    fireEvent.click(await screen.findByRole('button', { name: en['mcp.add'] }))
    expect(connect).toHaveBeenCalledWith('github')
  })

  it('shows what answered and names the source that did not', async () => {
    const api = fakeApi()
    api.list.mockResolvedValue({ ok: true, value: { ...list, notices: [{ provider: 'lab', source: 'lab.test', problem: 'failed', message: { en: 'Sign in again.', zh: '请重新登录。' } }] } })
    mount(api)
    fireEvent.click(await screen.findByRole('button', { name: 'Source issues · 1' }))
    expect(screen.getByText('lab.test')).toBeTruthy()
    expect(screen.getByText('Sign in again.')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Cache the search index/ })).toBeTruthy()
  })

  it('offers connection management without claiming an unread account is empty', async () => {
    const api = fakeApi()
    api.list.mockResolvedValue({ ok: true, value: { ...list, items: [], notices: [
      { provider: 'acme', source: 'git.acme.test', problem: 'signed-out', message: { en: 'Sign in again.', zh: '请重新登录。' } },
    ] } })
    const { connect } = mount(api)
    // With nothing to list, the reason and its repair are shown without opening anything.
    expect(await screen.findByText('git.acme.test · chika')).toBeTruthy()
    expect(screen.getByText('Sign in again.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Source issues/ })).toBeNull()
    expect(screen.queryByText(en['empty.none.open'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['notice.manage'] }))
    expect(connect).toHaveBeenCalled()
  })

  it('keeps partial results and the open review through a source retry and returns focus on dismissal', async () => {
    const api = fakeApi()
    const message = { en: 'Access denied.', zh: '无权访问。' }
    const sources = ['lab', 'hub', 'tea'].map(id => ({ id, account: 'owner', source: id, kind: 'github' }))
    const notices = sources.map(({ id }) => ({ provider: id, source: id, problem: 'denied', message }))
    const partial = {
      ...list, providers: [...list.providers, ...sources], notices: [
        { ...notices[0], details: [
          { step: 'authored', problem: 'denied', message: { ...message, en: 'Could not read authored reviews.' } },
          { step: 'requested', problem: 'denied', message: { ...message, en: 'Could not read requests.' } },
        ] },
        ...notices.slice(1),
      ],
    }
    api.list.mockResolvedValue({ ok: true, value: partial })
    const { commands, connect } = mount(api)
    const status = await screen.findByRole('button', { name: 'Source issues · 3' })
    expect(status.getAttribute('aria-label')).toBe('Source issues · 3')
    expect(status.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Access denied.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Fix login timeout/ }))
    await waitFor(() => { expect(commands.source.getSnapshot().detail.data).toBe(detail) })
    fireEvent.click(status)
    expect(screen.getByText('Could not read requests.')).toBeTruthy()
    expect(screen.getByText('Could not read authored reviews.')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Retry all' }), { key: 'Escape' })
    expect(document.activeElement).toBe(status)
    expect(commands.source.getSnapshot().selected).toEqual(key)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss source issues' }))
    const reopen = screen.getByRole('button', { name: 'Source issues · 3' })
    expect(document.activeElement).toBe(reopen)
    await act(async () => { await commands.loadList(true) })
    expect(screen.queryByRole('button', { name: 'Dismiss source issues' })).toBeNull()
    fireEvent.click(reopen)
    fireEvent.click(screen.getByRole('button', { name: 'Manage connections' }))
    expect(connect).toHaveBeenCalledOnce()
    const other = { ...list.items[0]!, key: { ...key, provider: 'lab' }, title: 'Recovered review' }
    api.list.mockResolvedValueOnce({ ok: true, value: { ...partial, items: [other], notices: [], totals: { 'needs-you': 1, yours: 0, team: 0 } } })
    fireEvent.click(screen.getByRole('button', { name: 'Retry lab · owner' }))
    expect(await screen.findByRole('button', { name: /Recovered review/ })).toBeTruthy()
    expect(api.list).toHaveBeenLastCalledWith({ state: 'open', provider: 'lab', refresh: true }, expect.anything())
    expect(screen.getByRole('button', { name: /Fix login timeout/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Source issues · 2' }).getAttribute('aria-label')).toBe('Source issues · 2')
    expect(commands.source.getSnapshot().detail.data).toBe(detail)
    api.list.mockResolvedValueOnce({ ok: true, value: list })
    fireEvent.click(screen.getByRole('button', { name: 'Retry all' }))
    await waitFor(() => { expect(screen.queryByRole('button', { name: /Source issues/ })).toBeNull() })
    expect(api.list).toHaveBeenLastCalledWith({ state: 'open', refresh: true }, expect.anything())
  })

  it('rearms notices after recovery or account replacement without retaining another account’s reviews', async () => {
    const api = fakeApi()
    const { commands } = mount(api)
    await screen.findByRole('button', { name: /Fix login timeout/ })
    const notices = [{ provider: 'acme', source: 'git.acme.test', problem: 'failed', message: { en: 'Retry later.', zh: '稍后重试。' } }]
    const failed = { ...list, items: [], notices }
    api.list.mockResolvedValue({ ok: true, value: failed })
    const read = () => act(async () => { await commands.loadList(true) })
    await read()
    expect(screen.getByRole('button', { name: /Fix login timeout/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss source issues' }))
    api.list.mockResolvedValueOnce({ ok: true, value: list })
    await read()
    await read()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss source issues' }))
    api.list.mockResolvedValueOnce({ ok: true, value: { ...failed, providers: [{ ...list.providers[0], account: 'other' }] } })
    await read()
    expect(screen.getByRole('button', { name: en['notice.manage'] })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Fix login timeout/ })).toBeNull()
  })

  it('resumes combined pages after a targeted retry without using a provider cursor or duplicating rows', async () => {
    const api = fakeApi()
    const account = { id: 'lab', source: 'lab.test', account: '', kind: 'gitlab' }
    const providers = [...list.providers, account]
    const message = { en: 'Failed.', zh: '失败。' }
    const page = { ...list, items: [list.items[0]], providers, cursor: 'combined-before' }
    const recovered = { ...list.items[0], key: { ...key, provider: 'lab' }, title: 'Recovered' }
    api.list.mockResolvedValueOnce({ ok: true, value: {
      ...page, notices: [{ provider: account.id, source: account.source, problem: 'failed', message }],
    } }).mockResolvedValueOnce({ ok: true, value: { ...page, items: [recovered], cursor: 'source-only' } })
      .mockResolvedValueOnce({ ok: true, value: { ...page, items: [recovered, list.items[0]], cursor: 'combined-after' } })
      .mockResolvedValueOnce({ ok: true, value: { ...list, providers, items: [list.items[1]] } })
    mount(api)
    fireEvent.click(await screen.findByRole('button', { name: 'Source issues · 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Retry lab.test' }))
    await screen.findByRole('button', { name: /Recovered/ })
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await screen.findByRole('button', { name: /Fix login timeout/ })
    expect(screen.getAllByRole('button', { name: /Cache the search index/ })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: /Recovered/ })).toHaveLength(1)
    expect(api.list).toHaveBeenLastCalledWith({ state: 'open', cursor: 'combined-after' }, expect.anything())
  })

  it('ignores a late retry after a different filter supersedes it', async () => {
    const { api, commands } = mount()
    await screen.findByRole('button', { name: /Fix login timeout/ })
    const pending = Promise.withResolvers<{ ok: true; value: typeof list }>()
    api.list.mockReturnValueOnce(pending.promise)
    let retry: Promise<void> | undefined
    await act(async () => {
      retry = commands.loadList(true, undefined, 'acme')
      api.list.mockResolvedValueOnce({ ok: true, value: { ...list, items: [] } })
      commands.setFilter({ state: 'closed' })
    })
    await act(async () => {
      pending.resolve({ ok: true, value: list })
      await retry
    })
    expect(commands.source.getSnapshot().list.data?.items).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /Fix login timeout/ })).toBeNull()
  })

  it('reports a failed read and reads again on request', async () => {
    const api = fakeApi()
    api.list.mockResolvedValueOnce({ ok: false, error: { code: 'code-review/failed', message: 'The server is unreachable.' } })
    mount(api)
    fireEvent.click(await screen.findByRole('button', { name: en.retry }))
    expect(await screen.findByRole('button', { name: /Cache the search index/ })).toBeTruthy()
  })

  it('explains an empty list and clears the search and filters from it', async () => {
    const api = fakeApi()
    api.list.mockResolvedValue({ ok: true, value: { ...list, items: [] } })
    mount(api)
    expect(await screen.findByRole('heading', { name: en['empty.none.open'] })).toBeTruthy()
    const search = screen.getByRole('searchbox', { name: en['search.label'] })
    fireEvent.change(search, { target: { value: 'nothing' } })
    fireEvent.click(await screen.findByRole('button', { name: en['empty.none.clear'] }))
    expect((search as HTMLInputElement).value).toBe('')
    expect(await screen.findByRole('heading', { name: en['empty.none.open'] })).toBeTruthy()
  })

  it('uses the selected account for pasted links on a shared host', async () => {
    const { commands, api } = mount()
    await screen.findByRole('button', { name: /Cache the search index/ })
    await act(async () => { commands.setFilter({ provider: 'acme' }) })
    const url = 'https://git.acme.test/team/web/pulls/41'
    await act(async () => { await commands.openLink(url) })
    expect(api.resolveLink).toHaveBeenCalledWith({ url, provider: 'acme' }, expect.anything())
  })

  it('opens a pasted address and says when no source has it', async () => {
    const { api } = mount()
    const search = await screen.findByRole('searchbox', { name: en['search.label'] })
    fireEvent.paste(search, { clipboardData: { getData: () => 'https://other.test/pr/1' } })
    expect(await screen.findByText(en['search.noMatch'])).toBeTruthy()
    api.resolveLink.mockResolvedValue({ ok: true, value: key })
    fireEvent.paste(search, { clipboardData: { getData: () => 'https://git.acme.test/team/web/pulls/41' } })
    await waitFor(() => { expect(window.location.hash).toBe('#/review/acme/team%2Fweb/41') })
  })
})

describe('summary', () => {
  it('opens the review a hash names', async () => {
    window.history.replaceState(null, '', '#/review/acme/team%2Fweb/41')
    const { api } = mount()
    await screen.findByRole('heading', { name: 'Fix login timeout', level: 2 })
    expect(api.detail).toHaveBeenCalledWith({ key: { provider: 'acme', repository: 'team/web', number: '41' } }, expect.anything())
  })

  it('requests a remote image of the description only on demand', async () => {
    const { view } = await openOwn()
    expect(view.container.querySelector('img[src*="evil.test"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Load image from evil.test' }))
    expect(view.container.querySelector('img[src*="evil.test"]')).not.toBeNull()
  })

  it('says why an action is off', async () => {
    await openOwn()
    fireEvent.click(screen.getByRole('button', { name: en['action.approve'] }))
    const approve = screen.getByRole<HTMLButtonElement>('menuitem', { name: /^Approve/ })
    expect(approve.disabled).toBe(true)
    expect(approve.textContent).toContain('You opened this pull request.')
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: en['verdict.comment'] }).disabled).toBe(false)
  })

  it('merges the head the member saw after showing what happens', async () => {
    const { api } = await openOwn()
    fireEvent.click(screen.getByRole('button', { name: en['action.merge'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['method.squash'] }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Squash and merge: fix/login into main.')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: en['merge.confirm'] }))
    await waitFor(() => {
      expect(api.merge).toHaveBeenCalledWith({ key, method: 'squash', head: 'abc123456789' }, expect.anything())
    })
  })

  it('asks to look again when the branch moved', async () => {
    const { api } = await openOwn()
    api.merge.mockResolvedValue({ ok: false, error: { code: 'code-review/head-moved', message: 'moved' } })
    fireEvent.click(screen.getByRole('button', { name: en['action.merge'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['method.merge'] }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['merge.confirm'] }))
    expect(await screen.findByText(en.moved)).toBeTruthy()
    const before = api.detail.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: en['moved.reload'] }))
    await waitFor(() => { expect(api.detail.mock.calls.length).toBeGreaterThan(before) })
  })

  it('keeps the text of a verdict that could not be sent, and gives no other review its dialog', async () => {
    const { api, commands } = await openOwn()
    api.submit.mockResolvedValueOnce({ ok: false, error: { code: 'code-review/unavailable', message: 'No answer' } })
    const openVerdict = () => {
      fireEvent.click(screen.getByRole('button', { name: en['action.approve'] }))
      fireEvent.click(screen.getByRole('menuitem', { name: en['verdict.comment'] }))
      return within(screen.getByRole('dialog'))
    }
    const text = () => openVerdict().getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(text(), { target: { value: 'Please split this' } })
    fireEvent.click(screen.getByRole('button', { name: en['verdict.send'] }))
    expect((await screen.findByRole('alert')).textContent).toContain('No answer')
    expect(screen.queryByRole('dialog')).toBeNull()

    expect(text().value).toBe('Please split this')
    act(() => { commands.select({ ...key, number: 99 as never }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { commands.select(key) })
    await screen.findByRole('heading', { name: 'Fix login timeout', level: 2 })
    expect(text().value).toBe('Please split this')
    fireEvent.click(screen.getByRole('button', { name: en['verdict.send'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(text().value).toBe('')
  })

  it('sends a comment, changes labels, and opens the Session an agent starts', async () => {
    const { api, openSession } = await openOwn()
    fireEvent.change(screen.getByRole('textbox', { name: en['comment.placeholder'] }), { target: { value: 'Looks good' } })
    fireEvent.click(screen.getByRole('button', { name: en['comment.send'] }))
    await waitFor(() => { expect(api.comment).toHaveBeenCalledWith({ key, body: 'Looks good' }, expect.anything()) })
    fireEvent.click(screen.getByRole('button', { name: en['side.labels.add'] }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'chore' }))
    await waitFor(() => { expect(api.setLabels).toHaveBeenCalledWith({ key, labels: ['bug', 'chore'] }, expect.anything()) })
    // Ren only commented and is not asked again.
    fireEvent.click(screen.getByRole('button', { name: en['side.reviewers.add'] }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Mio' }))
    await waitFor(() => { expect(api.setReviewers).toHaveBeenCalledWith({ key, reviewers: ['Io', 'Mio'] }, expect.anything()) })
    await waitFor(() => { expect(screen.getByRole('button', { name: en['action.ask'] }).getAttribute('aria-disabled')).toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: en['action.ask'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['ask.fix'] }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['ask.start'] }))
    await waitFor(() => { expect(openSession).toHaveBeenCalledWith('s9') })
  })

  it('shows why a whole action is off when it is activated', async () => {
    const api = fakeApi()
    api.detail.mockResolvedValue({ ok: true, value: { ...detail, abilities: { ...detail.abilities, merge: { able: false, reason: { en: 'Checks have not passed.', zh: '检查未通过。' } } } } })
    mount(api)
    fireEvent.click(await screen.findByRole('button', { name: /Fix login timeout/ }))
    await screen.findByRole('heading', { name: 'Fix login timeout', level: 2 })
    fireEvent.click(screen.getByRole('button', { name: en['action.merge'] }))
    expect(screen.getByRole('status').textContent).toContain('Checks have not passed.')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('pauses changes while offline', async () => {
    const { commands } = await openOwn()
    act(() => { commands.setOnline(false) })
    expect(screen.getByText(en.offline)).toBeTruthy()
    expect(screen.getByRole('button', { name: en['action.merge'] }).getAttribute('aria-disabled')).toBe('true')
  })
})

async function openChanges() {
  const mounted = await openOwn()
  fireEvent.click(screen.getByRole('tab', { name: en['tab.changes'] }))
  await screen.findByRole('region', { name: 'src/session.ts' })
  return mounted
}

describe('changes', () => {
  it('draws the difference with its thread and folds a generated file', async () => {
    const { api } = await openChanges()
    expect(screen.getByText('A 401 is retried too.')).toBeTruthy()
    expect(screen.getByText(en['file.generated'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['thread.resolve'] }))
    await waitFor(() => { expect(api.resolve).toHaveBeenCalledWith({ key, thread: 'th', resolved: true }, expect.anything()) })
  })

  it('sends an agent to a thread without repeating the comments as words of the member', async () => {
    const { api } = await openChanges()
    fireEvent.click(screen.getByRole('button', { name: en['ask.fix'] }))
    await waitFor(() => {
      expect(api.askAgent).toHaveBeenCalledWith(
        { key, intent: 'fix', note: 'Only the review thread th at line 42 of "src/session.ts".' }, expect.anything())
    })
  })

  it('comments on a range of lines of the shown head', async () => {
    const { api } = await openChanges()
    fireEvent.click(screen.getByRole('button', { name: 'Comment on line 42' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comment on line 43' }), { shiftKey: true })
    fireEvent.change(screen.getByRole('textbox', { name: en['composer.placeholder'] }), { target: { value: 'Why twice?' } })
    fireEvent.click(screen.getByRole('button', { name: en['composer.send'] }))
    await waitFor(() => {
      expect(api.comment).toHaveBeenCalledWith({
        key, body: 'Why twice?', path: 'src/session.ts', side: 'new', line: 43, startLine: 42, head: 'abc123456789',
      }, expect.anything())
    })
  })

  it('keeps unsent text across a tab switch', async () => {
    await openChanges()
    fireEvent.click(screen.getByRole('button', { name: en['thread.reply'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['thread.replyPlaceholder'] }), { target: { value: 'Half a reply' } })
    fireEvent.click(screen.getByRole('button', { name: 'Comment on line 42' }))
    fireEvent.change(screen.getByRole('textbox', { name: en['composer.placeholder'] }), { target: { value: 'Half a comment' } })
    fireEvent.click(screen.getByRole('tab', { name: en['tab.summary'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['comment.placeholder'] }), { target: { value: 'Half a summary' } })
    fireEvent.click(screen.getByRole('tab', { name: en['tab.changes'] }))
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['thread.replyPlaceholder'] }).value).toBe('Half a reply')
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['composer.placeholder'] }).value).toBe('Half a comment')
    fireEvent.click(screen.getByRole('tab', { name: en['tab.summary'] }))
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['comment.placeholder'] }).value).toBe('Half a summary')
  })

  it('keeps unsent text while the member is on another page', async () => {
    const { commands } = await openOwn()
    fireEvent.change(screen.getByRole('textbox', { name: en['comment.placeholder'] }), { target: { value: 'Half a summary' } })
    cleanup()
    mount(undefined, commands)
    expect((await screen.findByRole<HTMLTextAreaElement>('textbox', { name: en['comment.placeholder'] })).value).toBe('Half a summary')
    act(() => { commands.reset() })
    expect(commands.source.getSnapshot().drafts.size).toBe(0)
  })

  it('keeps a typed reply when its row is removed and drawn again', async () => {
    await openChanges()
    fireEvent.click(screen.getByRole('button', { name: en['thread.reply'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['thread.replyPlaceholder'] }), { target: { value: 'Half a reply' } })
    fireEvent.click(screen.getByRole('button', { name: `${en['file.hide']}: src/session.ts` }))
    expect(screen.queryByRole('textbox', { name: en['thread.replyPlaceholder'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: `${en['file.show']}: src/session.ts` }))
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['thread.replyPlaceholder'] }).value).toBe('Half a reply')
  })

  it('keeps a viewed mark and folds the file', async () => {
    await openChanges()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mark src/session.ts as viewed' }))
    expect(screen.getByText(en['file.viewedNote'])).toBeTruthy()
    expect(screen.queryByText('A 401 is retried too.')).toBeNull()
  })

  it('opens a comment on the next change with the keyboard', async () => {
    await openChanges()
    fireEvent.keyDown(window, { key: 'c' })
    expect(screen.getByRole('group', { name: /Comment on src\/session\.ts, line/ })).toBeTruthy()
  })

  it('draws only the rows near the visible part of a large file', async () => {
    const api = fakeApi()
    const lines = Array.from({ length: 400 }, (_, at) => `+row ${at}`)
    const hunks = [0, 1, 2, 3, 4, 5].map(at => ({ oldStart: 1, oldLines: 0, newStart: at * 400 + 1, newLines: 400, lines }))
    const big = { ...files.files[0]!, additions: 400, diff: { ...files.files[0]!.diff, hunks } }
    api.files.mockResolvedValue({ ok: true, value: { ...files, files: [big], threads: [] } })
    const { view } = mount(api)
    fireEvent.click(await screen.findByRole('button', { name: /Fix login timeout/ }))
    fireEvent.click(await screen.findByRole('tab', { name: en['tab.changes'] }))
    const region = await screen.findByRole('region', { name: 'src/session.ts' })
    fireEvent.click(within(region).getByRole('button', { name: en['file.show'] }))
    const drawn = view.container.querySelectorAll('[data-diff-line]').length
    expect(drawn).toBeGreaterThan(10)
    expect(drawn).toBeLessThan(200)
  })

  it('clips 1 MB diff lines and folds files by actual hunk line count', () => {
    const oneMbLine = `+${'A'.repeat(1_048_576)}`
    const manyContextLines = ['+changed', ...Array.from({ length: 5000 }, (_, i) => ` context_${i}`)]
    const filesData: ReviewFiles = {
      head: 'abc12345',
      more: false,
      threads: [],
      files: [
        {
          path: 'src/huge-line.ts',
          status: 'modified',
          additions: 1,
          deletions: 0,
          generated: false,
          diff: {
            kind: 'text',
            path: 'src/huge-line.ts',
            display: 'src/huge-line.ts',
            before: true,
            after: true,
            coarse: false,
            hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: [oneMbLine] }],
          },
        },
        {
          path: 'src/context-bomb.ts',
          status: 'modified',
          additions: 1,
          deletions: 0,
          generated: false,
          diff: {
            kind: 'text',
            path: 'src/context-bomb.ts',
            display: 'src/context-bomb.ts',
            before: true,
            after: true,
            coarse: false,
            hunks: [{ oldStart: 1, oldLines: 5000, newStart: 1, newLines: 5001, lines: manyContextLines }],
          },
        },
      ],
    }
    const model: CodeReviewModel = {
      online: true, query: '', state: 'open', list: { loading: false }, unmatched: false, needs: 0,
      tab: 'changes', detail: { loading: false }, files: { loading: false, data: filesData }, busy: false, viewed: {}, drafts: new Map(), agentReviews: new Map(),
    }
    const view = render(
      <Changes
        files={filesData}
        detail={undefined}
        model={model}
        now={Date.now()}
        drafts={NO_DRAFTS}
        onDrafts={() => {}}
        actions={{
          comment: async () => true, reply: async () => true, resolve: () => {},
          fix: () => {}, setViewed: () => {}, retry: () => {},
        }}
        onReason={() => {}}
        t={t}
      />,
    )

    const maxRenderedTextLen = Math.max(
      0,
      ...[...view.container.querySelectorAll('[data-diff-line]')].map(el => el.textContent?.length ?? 0),
    )
    expect(maxRenderedTextLen).toBeLessThan(100_000)
    const foldBtn = view.getByRole('button', { name: `${en['file.show']}: src/context-bomb.ts` })
    expect(foldBtn.getAttribute('aria-expanded')).toBe('false')
  })

  it('renders diff rows for a file named constructor without prototype fold collisions', () => {
    const ctorFiles: ReviewFiles = {
      head: 'abc',
      more: false,
      threads: [],
      files: [{
        path: 'constructor',
        status: 'added',
        additions: 1,
        deletions: 0,
        generated: false,
        diff: {
          kind: 'text',
          path: 'constructor',
          display: 'constructor',
          before: false,
          after: true,
          coarse: false,
          hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+malicious_payload()'] }],
        },
      }],
    }
    const model: CodeReviewModel = {
      online: true, query: '', state: 'open', list: { loading: false }, unmatched: false, needs: 0,
      tab: 'changes', detail: { loading: false }, files: { loading: false, data: ctorFiles }, busy: false, viewed: {}, drafts: new Map(), agentReviews: new Map(),
    }
    const view = render(
      <Changes
        files={ctorFiles}
        detail={undefined}
        model={model}
        now={Date.now()}
        drafts={NO_DRAFTS}
        onDrafts={() => {}}
        actions={{
          comment: async () => true, reply: async () => true, resolve: () => {},
          fix: () => {}, setViewed: () => {}, retry: () => {},
        }}
        onReason={() => {}}
        t={t}
      />,
    )
    expect(view.container.textContent).toContain('malicious_payload()')
  })

  it('handles null review description and comment bodies without throwing', () => {
    const nullDetail: ReviewDetail = {
      ...detail,
      description: null as never,
      activity: [{ id: 'a1', kind: 'comment' as const, author: 'bob', body: null as never, at: Date.now() }],
    }

    expect(() => {
      render(
        <Summary
          detail={nullDetail}
          now={Date.now()}
          busy={false}
          comment=""
          onComment={() => {}}
          actions={{ comment: async () => true, setLabels: () => {}, setReviewers: () => {}, openSession: () => {} }}
          onReason={() => {}}
          t={t}
        />,
      )
    }).not.toThrow()
    expect(screen.getByText(en['description.empty'])).toBeTruthy()
  })
})
