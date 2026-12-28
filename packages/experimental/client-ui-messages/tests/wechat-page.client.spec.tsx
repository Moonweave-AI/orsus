// @vitest-environment jsdom
/** The WeChat page over an invented account: live changes, paging, lists, details, connecting and both languages. */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WechatSetupUnavailableReason } from '@moonweaveai/orsus-feed-collector/types'
import { en, zh, type WechatKey } from '../src/client/wechat/locales.ts'
import { candidate, contact, fakeAccount, message, renderPage } from './wechat-fixture.client.tsx'

afterEach(() => { cleanup(); vi.useRealTimers() })

const log = () => screen.getByRole('log')
const openRoom = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /Reading circle/ }))
  await within(log()).findByText('line 4')
}

/** Give the scrolled conversation a size, which jsdom does not lay out. */
function scrollTo(top: number): void {
  const box = log()
  Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 1000 })
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: 300 })
  box.scrollTop = top
  fireEvent.scroll(box)
}

describe('conversation', () => {
  it('shows the newest messages, names group senders and loads older pages', async () => {
    renderPage()
    await openRoom()
    expect(within(log()).queryByText('line 1')).toBeNull()
    expect(within(log()).getAllByText('Ada')).toHaveLength(2)
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.loadOlder }))
    await within(log()).findByText('line 1')
    expect(screen.queryByRole('button', { name: en.loadOlder })).toBeNull()
  })

  it('shows a live arrival once and keeps older pages', async () => {
    const page = renderPage()
    await openRoom()
    fireEvent.click(screen.getByRole('button', { name: en.loadOlder }))
    await within(log()).findByText('line 1')
    page.data.messages['room@chatroom']!.push(message(5))
    act(() => { page.changes.push('2') })
    await within(log()).findByText('line 5')
    expect(within(log()).getAllByText('line 4')).toHaveLength(1)
    expect(within(log()).getByText('line 1')).toBeTruthy()
    await screen.findByText(en.liveLive)
  })

  it('reads further back when more than a page arrived', async () => {
    const page = renderPage()
    await openRoom()
    for (let n = 5; n <= 9; n++) page.data.messages['room@chatroom']!.push(message(n))
    act(() => { page.changes.push('2') })
    await within(log()).findByText('line 9')
    expect(within(log()).getByText('line 5')).toBeTruthy()
    expect(within(log()).getByText('line 2')).toBeTruthy()
  })

  it('offers a new messages pill to a reader who scrolled up', async () => {
    const page = renderPage()
    await openRoom()
    scrollTo(100)
    page.data.messages['room@chatroom']!.push(message(5), message(6))
    act(() => { page.changes.push('2') })
    fireEvent.click(await screen.findByRole('button', { name: '2 new messages' }))
    expect(screen.queryByRole('button', { name: '2 new messages' })).toBeNull()
    expect(log().scrollTop).toBe(1000)
  })

  it('keeps messages and offers the older page again after it failed', async () => {
    const page = renderPage()
    await openRoom()
    page.remote.messages.mockRejectedValueOnce(new Error('down'))
    fireEvent.click(screen.getByRole('button', { name: en.loadOlder }))
    await screen.findByText(en.olderFailed)
    expect(within(log()).getByText('line 4')).toBeTruthy()
  })

  it('offers a failed conversation again', async () => {
    const account = fakeAccount()
    account.remote.messages.mockRejectedValueOnce(new Error('down'))
    renderPage(account)
    fireEvent.click(await screen.findByRole('button', { name: /Reading circle/ }))
    await screen.findByText(en.conversationFailedTitle)
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await within(log()).findByText('line 4')
  })

  it('shows pictures, names other attachments with their state and renders markup as text', async () => {
    const account = fakeAccount()
    account.data.messages['room@chatroom'] = [message(1, {
      text: '<img src=x onerror=alert(1)>',
      attachments: [
        { mediaId: 'p', kind: 'image', name: 'view.png', state: 'available' },
        { mediaId: 'f', kind: 'file', name: 'plan.pdf', state: 'not_downloaded' },
        { mediaId: 'v', kind: 'video', name: null, state: 'size_limit' },
      ],
    })]
    renderPage(account)
    fireEvent.click(await screen.findByRole('button', { name: /Reading circle/ }))
    const picture = await screen.findByRole('img', { name: 'Picture view.png' })
    expect(picture.getAttribute('src')).toBe('data:image/png;base64,aGVsbG8=')
    expect(screen.getByText(en.stateNotDownloaded)).toBeTruthy()
    expect(screen.getByText(en.stateTooLarge)).toBeTruthy()
    expect(within(log()).getByText('<img src=x onerror=alert(1)>')).toBeTruthy()
    expect(account.remote.image).toHaveBeenCalledTimes(1)
  })

  it('refuses a picture that is not a raster image', async () => {
    const account = fakeAccount()
    account.remote.image.mockResolvedValue({ mediaType: 'image/svg+xml', base64: 'PHN2Zz4=' })
    account.data.messages['room@chatroom'] = [message(1, { attachments: [{ mediaId: 'p', kind: 'image', name: null, state: 'available' }] })]
    renderPage(account)
    fireEvent.click(await screen.findByRole('button', { name: /Reading circle/ }))
    await screen.findByText(en.imageFailed)
  })

  it('shows an empty conversation for a friend without stored messages', async () => {
    const page = renderPage()
    fireEvent.click(await screen.findByRole('tab', { name: 'Friends 3' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Bo/ }))
    await screen.findByText(en.emptyConversationTitle)
    expect(page.route.read()).toBe('#/wechat/chat/bo')
    fireEvent.click(screen.getByRole('button', { name: en.showDetails }))
    expect(await screen.findByText('bo_alias')).toBeTruthy()
    expect(screen.getByText('Robert', { selector: 'dd' })).toBeTruthy()
  })

  it('opens the conversation the address names', async () => {
    renderPage(fakeAccount(), { hash: '#/wechat/chat/room%40chatroom' })
    await within(await screen.findByRole('log')).findByText('line 4')
  })
})

describe('lists and details', () => {
  it('shows group details with the owner, announcement and members by page', async () => {
    renderPage()
    await openRoom()
    fireEvent.click(screen.getByRole('button', { name: en.showDetails }))
    const details = screen.getByRole('complementary', { name: en.details })
    expect(await within(details).findByText('Bring a book')).toBeTruthy()
    expect(within(details).getByText('Group nickname: Countess')).toBeTruthy()
    expect(within(details).queryByText('cy')).toBeNull()
    fireEvent.click(within(details).getByRole('button', { name: en.loadMore }))
    expect(await within(details).findByText('cy')).toBeTruthy()
    fireEvent.click(within(details).getByRole('button', { name: /close/iu }))
    expect(screen.queryByRole('complementary', { name: en.details })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.showDetails }))
    expect(screen.getByRole('complementary', { name: en.details })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.hideDetails }))
    expect(screen.queryByRole('complementary', { name: en.details })).toBeNull()
  })

  it('pages friends, searches them and reloads them when contacts change', async () => {
    const page = renderPage()
    fireEvent.click(await screen.findByRole('tab', { name: 'Friends 3' }))
    await screen.findByRole('button', { name: /^Cy/ })
    expect(screen.queryByRole('button', { name: /^Dee/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.loadMore }))
    await screen.findByRole('button', { name: /^Dee/ })
    act(() => { page.changes.push('1') })
    await screen.findByText(en.liveLive)
    page.data.friends.push(contact('eve', 'Eve'))
    page.data.friends.splice(1, 1)
    act(() => { page.changes.push('1', 'c2') })
    await waitFor(() => { expect(screen.queryByRole('button', { name: /^Cy/ })).toBeNull() })
    fireEvent.change(screen.getByRole('searchbox', { name: en.search }), { target: { value: 'ev' } })
    await screen.findByRole('button', { name: /^Eve/ })
    await waitFor(() => { expect(screen.queryByRole('button', { name: /^Dee/ })).toBeNull() })
    fireEvent.change(screen.getByRole('searchbox', { name: en.search }), { target: { value: 'zzz' } })
    await screen.findByText(en.noMatchTitle)
  })

  it('moves between rows with the arrow keys', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('tab', { name: 'Friends 3' }))
    const first = await screen.findByRole('button', { name: /^Bo/ })
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Cy/ }))
  })

  it('offers a failed list again', async () => {
    const account = fakeAccount()
    account.remote.conversations.mockRejectedValueOnce(new Error('down'))
    renderPage(account)
    await screen.findByText(en.listFailedTitle)
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await screen.findByRole('button', { name: /Reading circle/ })
  })
})

describe('live status', () => {
  it('reports a lost stream and reconnects with a growing delay', async () => {
    vi.useFakeTimers()
    const page = renderPage()
    await act(async () => { page.changes.push('1'); await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText(en.liveLive)).toBeTruthy()
    await act(async () => { page.changes.fail(); await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText(en.liveProblem)).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(page.remote.follow).toHaveBeenCalledTimes(2)
    await act(async () => { page.changes.fail(); await vi.advanceTimersByTimeAsync(199) })
    expect(page.remote.follow).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(page.remote.follow).toHaveBeenCalledTimes(3)
    await act(async () => { page.changes.push('1'); await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText(en.liveLive)).toBeTruthy()
  })

  it('stops following when the page is left', async () => {
    const page = renderPage()
    await waitFor(() => { expect(page.remote.follow).toHaveBeenCalled() })
    const signal = page.remote.follow.mock.calls[0]![1]
    page.view.unmount()
    expect(signal.aborted).toBe(true)
  })

  it('says that part of the chats cannot be read', async () => {
    const account = fakeAccount()
    account.data.locked = 2
    const page = renderPage(account)
    const notice = await screen.findByText(en.locked)
    fireEvent.click(within(notice).getByRole('button', { name: en.settings }))
    expect(page.openSettings).toHaveBeenCalled()
  })

  it('shows no locked notice when every database is readable', async () => {
    renderPage()
    await screen.findByRole('button', { name: /Reading circle/ })
    expect(screen.queryByText(en.locked)).toBeNull()
  })
})

describe('connecting', () => {
  const disconnected = () => {
    const account = fakeAccount()
    account.data.accounts = []
    return account
  }

  it('discovers accounts, connects the chosen one and opens its chats', async () => {
    const account = disconnected()
    account.remote.connect.mockImplementation(async () => {
      account.data.accounts = ['wxid_invented']
      return { ...account.ready, connected: candidate }
    })
    renderPage(account)
    const radio = await screen.findByRole('radio', { name: 'invented account' })
    expect(radio).toHaveProperty('checked', true)
    fireEvent.click(screen.getByRole('button', { name: en.connect }))
    await screen.findByRole('button', { name: /Reading circle/ })
    expect(account.remote.connect).toHaveBeenCalledWith(candidate, expect.any(AbortSignal))
  })

  it('says that the first read is still running', async () => {
    const account = disconnected()
    account.remote.connect.mockResolvedValue({ ...account.ready, connected: candidate })
    renderPage(account)
    fireEvent.click(await screen.findByRole('button', { name: en.connect }))
    await screen.findByText(en.connectedWaiting)
  })

  const reasons: [WechatSetupUnavailableReason, WechatKey][] = [
    ['unsupported-host', 'reasonUnsupportedHost'], ['native-runtime-missing', 'reasonRuntimeMissing'],
    ['permission-required', 'reasonPermission'], ['no-local-account', 'reasonNoAccount'], ['setup-failed', 'reasonSetupFailed'],
    ['authorization-required', 'reasonAuthorization'], ['provider-disabled', 'reasonDisabled'],
    ['restart-required', 'reasonRestart'], ['profile-read-only', 'reasonReadOnly'], ['profile-conflict', 'reasonConflict'],
    ['needs-supported-authorization', 'reasonNeedsAuthorization'], ['configured-not-connected', 'reasonNotConnected'],
  ]
  it.each(reasons)('explains %s with a next step', async (reason, key) => {
    const account = disconnected()
    account.remote.discover.mockResolvedValue({ status: 'unavailable', reason })
    const page = renderPage(account)
    await screen.findByText(en[key])
    fireEvent.click(screen.getByRole('button', { name: en.settings, hidden: false }))
    expect(page.openSettings).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en.checkAgain }))
    await waitFor(() => { expect(account.remote.discover).toHaveBeenCalledTimes(2) })
  })

  it('keeps the account choice after a refused connection', async () => {
    const account = disconnected()
    account.remote.connect.mockResolvedValue({ status: 'unavailable', reason: 'needs-supported-authorization' })
    renderPage(account)
    fireEvent.click(await screen.findByRole('button', { name: en.connect }))
    await screen.findByText(en.reasonNeedsAuthorization)
    expect(screen.getByRole('radio', { name: 'invented account' })).toBeTruthy()
  })

  it('says that a request did not finish', async () => {
    const account = disconnected()
    account.remote.discover.mockRejectedValue(new Error('down'))
    renderPage(account)
    await screen.findByText(en.requestFailed)
  })

  it('offers retry and connecting when the accounts cannot be read', async () => {
    const account = fakeAccount()
    account.remote.accounts.mockRejectedValueOnce(new Error('down'))
    renderPage(account)
    await screen.findByText(en.failedTitle)
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await screen.findByRole('button', { name: /Reading circle/ })
  })
})

describe('Chinese', () => {
  it('renders the page, a group and the connect view in Chinese', async () => {
    renderPage(fakeAccount(), { language: 'zh' })
    fireEvent.click(await screen.findByRole('button', { name: /Reading circle/ }))
    await screen.findByText(zh.readOnly)
    expect(screen.getByRole('tab', { name: '好友 3' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh.showDetails }))
    expect(await screen.findByText(zh.announcement)).toBeTruthy()
    cleanup()
    const account = fakeAccount()
    account.data.accounts = []
    account.remote.discover.mockResolvedValue({ status: 'unavailable', reason: 'no-local-account' })
    renderPage(account, { language: 'zh' })
    await screen.findByText(zh.reasonNoAccount)
  })
})
