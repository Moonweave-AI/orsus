// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { SpacePublicLink, type PublicLinkActions } from '../src/client/SpacePublicLink.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const t = makeTranslate(en)

it('publishes after explicit confirmation and revokes when switching to private', async () => {
  const actions = {
    get: vi.fn<PublicLinkActions['get']>().mockResolvedValue({ ok: true, value: { available: true, enabled: false } }),
    publish: vi.fn<PublicLinkActions['publish']>().mockResolvedValue({
      ok: true, value: { url: 'http://localhost/p/test', reachability: 'local-only' },
    }),
    scope: vi.fn<PublicLinkActions['scope']>().mockResolvedValue({ ok: true, value: { available: false, enabled: false } }),
  }
  const view = render(<SpacePublicLink audience="space" spaceName="Example Space" revisionId="original-revision"
    title="Example page" hasDraft={false} actions={actions} t={t} />)
  const publicMode = await screen.findByRole('radio', { name: /Anyone with the link/ })
  fireEvent.click(publicMode)
  expect(actions.publish).not.toHaveBeenCalled()
  view.rerender(<SpacePublicLink audience="space" spaceName="Example Space" revisionId="test-revision"
    title="Example page" hasDraft={false} actions={actions} t={t} />)
  expect(screen.getByRole('button', { name: en['space.publicLinkPublish'] })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: en['confirm.cancel'] }))
  fireEvent.click(publicMode)
  fireEvent.click(screen.getByRole('button', { name: en['space.publicLinkPublish'] }))
  expect(await screen.findByRole('textbox', { name: en['space.publicLinkUrl'] })).toHaveProperty('value', 'http://localhost/p/test')
  expect(actions.publish).toHaveBeenCalledWith('test-revision', 'Example page', false)
  expect(screen.getByText(en['space.publicLinkLocal'])).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: /Private/ }))
  await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['space.publicLinkUrl'] })).toBeNull() })
  expect(actions.scope).toHaveBeenCalledWith('private')
  expect(screen.queryByRole('radio', { name: /Anyone with the link/ })).toBeNull()
  expect(screen.getByRole('radio', { name: /Private/ })).toBeTruthy()
})

it('retains an enabled link state across reopening without disclosing the stored token', async () => {
  const actions = {
    get: vi.fn<PublicLinkActions['get']>().mockResolvedValue({ ok: true, value: { available: true, enabled: true } }),
    publish: vi.fn<PublicLinkActions['publish']>(),
    scope: vi.fn<PublicLinkActions['scope']>(),
  }
  render(<SpacePublicLink audience="space" spaceName="Example Space" revisionId="test-revision" title="Example page" hasDraft={false} actions={actions} t={t} />)
  expect(await screen.findByRole('radio', { name: /Anyone with the link/ })).toHaveProperty('checked', true)
  expect(screen.queryByRole('textbox', { name: en['space.publicLinkUrl'] })).toBeNull()
  expect(screen.getByRole('button', { name: en['space.publicLinkReplace'] })).toBeTruthy()
  expect(actions.publish).not.toHaveBeenCalled()
})

it('keeps public comments on when the link is replaced', async () => {
  const actions = {
    get: vi.fn<PublicLinkActions['get']>().mockResolvedValue({ ok: true, value: { available: true, enabled: true, comments: true } }),
    publish: vi.fn<PublicLinkActions['publish']>().mockResolvedValue({
      ok: true, value: { url: 'http://localhost/p/next', reachability: 'local-only' },
    }),
    scope: vi.fn<PublicLinkActions['scope']>(),
  }
  render(<SpacePublicLink audience="space" spaceName="Example Space" revisionId="next-revision" title="Example page" hasDraft={false} actions={actions} t={t} />)
  fireEvent.click(await screen.findByRole('button', { name: en['space.publicLinkReplace'] }))
  fireEvent.click(screen.getAllByRole('button', { name: en['space.publicLinkReplace'] })[0]!)
  await waitFor(() => { expect(actions.publish).toHaveBeenCalledWith('next-revision', 'Example page', true) })
})
